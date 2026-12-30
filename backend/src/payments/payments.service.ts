import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ChargeStatus,
  PaymentMethod,
  PaymentSource,
  Prisma,
} from '@prisma/client';
import {
  paymentAcademicYearWhere,
  requireAcademicYear,
} from '../academic-years/academic-years.service';
import { lockCharges } from '../charges/charge-lock';
import { tenantContext } from '../core/tenant/tenant.context';
import { buildPaymentGroupsWorkbookBuffer } from '../common/excel/payment-groups-sheet.export';
import { MailService } from '../mail/mail.service';
import { paymentDay, paymentDayRange } from '../common/billing/payment-day';
import { PrismaService } from '../prisma/prisma.service';
import { AttachBoletaDto } from './dto/attach-boleta.dto';
import { CreatePaymentBatchDto } from './dto/create-payment-batch.dto';
import { CreatePaymentDto } from './dto/create-payment.dto';
import { FilterPaymentsDto } from './dto/filter-payments.dto';
import { MarkChargePaidDto } from './dto/mark-charge-paid.dto';
import { UpdatePaymentGroupDto } from './dto/update-payment-group.dto';
import {
  lockGroupCharges,
  revokePrepayments,
} from './annual-prepayment.revoke';
import {
  buildSafeBoletaFilename,
  isExternalBoletaUrl,
  resolveVerifiedLocalBoletaFile,
} from './boleta-storage.util';

export type ResolvedBoletaDownload = {
  filePath: string;
  size: number;
  filename: string;
};

const RELATED_RECORD_NOT_FOUND =
  'Registro relacionado no encontrado o pertenece a otro colegio';

const paymentLineInclude = {
  student: { include: { course: true, guardian: true } },
  concept: true,
  charge: {
    select: {
      isEnrollmentFee: true,
      prepaymentId: true,
      enrollment: {
        select: {
          academicYearId: true,
          course: true,
          academicYear: { select: { label: true } },
        },
      },
    },
  },
} as const;

const paymentGroupInclude = {
  payments: {
    where: { deletedAt: null },
    include: paymentLineInclude,
    orderBy: { id: 'asc' as const },
  },
} as const;

type PaymentGroupWithLines = Prisma.PaymentGroupGetPayload<{
  include: typeof paymentGroupInclude;
}>;

@Injectable()
export class PaymentsService implements OnModuleInit {
  private readonly tenantContext = tenantContext;
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.migrateLegacyPayments();
  }

  /** Migra pagos sin grupo a un PaymentGroup 1:1 (idempotente). */
  async migrateLegacyPayments(): Promise<void> {
    const tenants = await this.prisma.tenant.findMany({
      where: { isActive: true },
    });

    for (const tenant of tenants) {
      await this.tenantContext.run(
        { tenantId: tenant.id, isSuperAdmin: false },
        async () => {
          const orphans = await this.prisma.payment.findMany({
            where: { paymentGroupId: null, deletedAt: null },
            orderBy: { id: 'asc' },
          });
          if (orphans.length === 0) return;

          await this.prisma.$transaction(async (tx) => {
            for (const p of orphans) {
              const group = await tx.paymentGroup.create({
                data: {
                  totalAmount: p.amount,
                  method: p.method,
                  source: p.source,
                  paymentDate: p.paymentDate,
                  boletaFileUrl: p.boletaFileUrl,
                  boletaNumber: p.boletaNumber,
                  notes: p.notes,
                },
              });
              await tx.payment.update({
                where: { id: p.id },
                data: { paymentGroupId: group.id },
              });
            }
          });
        },
      );
    }
  }

  private async assertPaymentRelationsExist(
    studentId: number,
    conceptId?: number | null,
    chargeId?: number | null,
  ): Promise<void> {
    const [student, concept, charge] = await Promise.all([
      this.prisma.student.findFirst({
        where: { id: studentId, deletedAt: null },
        select: { id: true },
      }),
      conceptId
        ? this.prisma.paymentConcept.findFirst({
            where: { id: conceptId, deletedAt: null },
            select: { id: true },
          })
        : Promise.resolve({ id: null }),
      chargeId
        ? this.prisma.charge.findFirst({
            where: { id: chargeId, studentId, deletedAt: null },
            select: { id: true },
          })
        : Promise.resolve({ id: null }),
    ]);

    if (!student || !concept || !charge) {
      throw new NotFoundException(RELATED_RECORD_NOT_FOUND);
    }
  }

  private async assertBatchPaymentRelationsExist(
    allocations: CreatePaymentBatchDto['allocations'],
  ): Promise<void> {
    await Promise.all(
      allocations.map((allocation) =>
        this.assertPaymentRelationsExist(
          allocation.studentId,
          allocation.conceptId,
          allocation.chargeId,
        ),
      ),
    );
  }

  private resolveChargeStatus(
    amount: number,
    paidAmount: number,
  ): ChargeStatus {
    if (paidAmount >= amount) return ChargeStatus.PAID;
    if (paidAmount > 0) return ChargeStatus.PARTIALLY_PAID;
    return ChargeStatus.PENDING;
  }

  /**
   * ADR-0033: a settled charge never takes another payment. Paying more than
   * the balance stays allowed for installments (credit in favour), but not for
   * the enrollment fee, which is charged once.
   */
  private assertChargeAcceptsPayment(
    charge: { amount: number; paidAmount: number; isEnrollmentFee: boolean },
    amount: number,
  ): void {
    const balance = charge.amount - charge.paidAmount;
    if (balance <= 0) {
      throw new ConflictException(
        charge.isEnrollmentFee
          ? 'La matrícula ya está pagada. No se registró un nuevo cobro.'
          : 'La cuota ya está pagada. No se registró un nuevo cobro.',
      );
    }
    if (charge.isEnrollmentFee && amount > balance) {
      throw new ConflictException(
        'El monto supera el saldo de la matrícula. Actualiza el estado del alumno antes de cobrar.',
      );
    }
  }

  /**
   * Adds the amount to its charge, already locked. A payment always belongs to
   * a charge and takes its concept (ADR-0036).
   */
  private async applyToCharge(
    tx: Prisma.TransactionClient,
    {
      chargeId,
      studentId,
      amount,
    }: { chargeId: number; studentId: number; amount: number },
  ): Promise<{ conceptId: number }> {
    const charge = await tx.charge.findFirst({
      where: { id: chargeId, studentId, deletedAt: null },
      select: {
        id: true,
        conceptId: true,
        amount: true,
        paidAmount: true,
        status: true,
        isEnrollmentFee: true,
      },
    });
    if (!charge) throw new NotFoundException(RELATED_RECORD_NOT_FOUND);
    if (charge.status === ChargeStatus.CANCELLED)
      throw new BadRequestException('No se puede pagar una cuota anulada');
    this.assertChargeAcceptsPayment(charge, amount);

    const paidAmount = charge.paidAmount + amount;
    await tx.charge.update({
      where: { id: charge.id },
      data: {
        paidAmount,
        status: this.resolveChargeStatus(charge.amount, paidAmount),
      },
    });
    return { conceptId: charge.conceptId };
  }

  private async recalculateCharges(
    tx: Prisma.TransactionClient,
    chargeIds: Array<number | null | undefined>,
  ): Promise<void> {
    const uniqueChargeIds = [...new Set(chargeIds.filter(Boolean) as number[])];
    if (uniqueChargeIds.length === 0) return;

    const charges = await tx.charge.findMany({
      where: { id: { in: uniqueChargeIds }, deletedAt: null },
      select: { id: true, amount: true, status: true },
    });

    for (const charge of charges) {
      const aggregate = await tx.payment.aggregate({
        where: {
          chargeId: charge.id,
          deletedAt: null,
          paymentGroup: { is: { deletedAt: null } },
        },
        _sum: { amount: true },
      });
      const paidAmount = aggregate._sum.amount ?? 0;

      await tx.charge.update({
        where: { id: charge.id },
        data: {
          paidAmount,
          // A cancelled charge never becomes debt again (ADR-0032).
          status:
            charge.status === ChargeStatus.CANCELLED
              ? ChargeStatus.CANCELLED
              : this.resolveChargeStatus(charge.amount, paidAmount),
        },
      });
    }
  }

  async create(dto: CreatePaymentDto, boletaFileUrl?: string) {
    await this.assertPaymentRelationsExist(
      dto.studentId,
      dto.conceptId,
      dto.chargeId,
    );

    const paymentDate = new Date(dto.paymentDate);
    const resolvedBoletaUrl = boletaFileUrl ?? null;
    const boletaNumber = dto.boletaNumber?.trim() || null;
    const isBoletaPending = !boletaNumber;

    const payment = await this.prisma.$transaction(async (tx) => {
      await lockCharges(tx, [dto.chargeId]);
      const group = await tx.paymentGroup.create({
        data: {
          totalAmount: dto.amount,
          method: dto.method,
          source: PaymentSource.MANUAL,
          paymentDate,
          boletaFileUrl: resolvedBoletaUrl,
          boletaNumber,
          isBoletaPending,
          notes: dto.notes ?? null,
        },
      });

      const { conceptId } = await this.applyToCharge(tx, dto);
      return tx.payment.create({
        data: {
          amount: dto.amount,
          method: dto.method,
          source: PaymentSource.MANUAL,
          paymentDate,
          studentId: dto.studentId,
          conceptId,
          chargeId: dto.chargeId,
          paymentGroupId: group.id,
          payerName: dto.payerName || null,
          payerRut: dto.payerRut || null,
          referenceCode: dto.referenceCode || null,
          notes: null,
          boletaNumber: null,
          boletaFileUrl: null,
        },
        include: paymentLineInclude,
      });
    });

    if (
      payment.source === PaymentSource.MANUAL &&
      dto.sendEmailNotification !== false
    ) {
      void this.sendManualPaymentReceipt(payment, resolvedBoletaUrl);
    }

    return payment;
  }

  private async sendManualPaymentReceipt(
    payment: {
      id: number;
      amount: number;
      source: PaymentSource;
      paymentDate: Date;
      student: {
        name: string;
        guardian: { name: string; email: string | null };
      };
      paymentGroupId?: number | null;
      studentId?: number;
    },
    boletaFileUrl: string | null,
  ): Promise<void> {
    const guardianEmail = payment.student.guardian.email?.trim();
    if (
      payment.source !== PaymentSource.MANUAL ||
      !guardianEmail ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guardianEmail)
    ) {
      return;
    }

    try {
      await this.mailService.sendPaymentConfirmation({
        to: guardianEmail,
        recipientName: payment.student.guardian.name,
        studentName: payment.student.name,
        studentId: payment.studentId,
        paymentGroupId: payment.paymentGroupId ?? undefined,
        amount: payment.amount,
        paymentDate: payment.paymentDate,
        boletaFileUrl: boletaFileUrl ?? undefined,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Error de correo desconocido';
      this.logger.error(
        `No fue posible enviar el comprobante del pago manual #${payment.id}: ${message}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  async createBatch(dto: CreatePaymentBatchDto, boletaFileUrl?: string) {
    await this.assertBatchPaymentRelationsExist(dto.allocations);

    const paymentDate = new Date(dto.paymentDate);
    const resolvedBoletaUrl = boletaFileUrl ?? dto.boletaFileUrl ?? null;
    const boletaNumber = dto.boletaNumber?.trim() || null;
    const isBoletaPending = !boletaNumber;

    const result = await this.prisma.$transaction(async (tx) => {
      await lockCharges(
        tx,
        dto.allocations.map(({ chargeId }) => chargeId),
      );

      const group = await tx.paymentGroup.create({
        data: {
          totalAmount: dto.totalAmount,
          method: dto.method,
          source: PaymentSource.MANUAL,
          paymentDate,
          boletaFileUrl: resolvedBoletaUrl,
          boletaNumber,
          isBoletaPending,
          notes: dto.notes ?? null,
        },
      });

      for (const allocation of dto.allocations) {
        const { conceptId } = await this.applyToCharge(tx, allocation);
        await tx.payment.create({
          data: {
            amount: allocation.amount,
            method: dto.method,
            source: PaymentSource.MANUAL,
            paymentDate,
            studentId: allocation.studentId,
            conceptId,
            chargeId: allocation.chargeId,
            paymentGroupId: group.id,
            boletaFileUrl: null,
            boletaNumber: null,
            notes: null,
          },
        });
      }

      return tx.paymentGroup.findUniqueOrThrow({
        where: { id: group.id },
        include: paymentGroupInclude,
      });
    });

    if (!dto.isBoletaPending && dto.boletaNumber && resolvedBoletaUrl) {
      this.sendBoletaNotifications(result);
    }

    return result;
  }

  /** Reads a group registered elsewhere and sends its receipt when complete. */
  async completeRegisteredGroup(id: number) {
    const group = await this.prisma.paymentGroup.findUniqueOrThrow({
      where: { id },
      include: paymentGroupInclude,
    });
    if (group.boletaNumber) this.sendBoletaNotifications(group);
    return group;
  }

  async markChargePaid(chargeId: number, dto: MarkChargePaidDto) {
    const method = dto.method ?? PaymentMethod.TRANSFER;
    const paymentDate = dto.paymentDate
      ? new Date(dto.paymentDate)
      : new Date();

    return this.prisma.$transaction(async (tx) => {
      await lockCharges(tx, [chargeId]);
      const charge = await tx.charge.findFirst({
        where: { id: chargeId, deletedAt: null },
        include: { concept: true },
      });

      if (!charge) {
        throw new NotFoundException(`Charge #${chargeId} not found`);
      }

      if (charge.status === ChargeStatus.CANCELLED) {
        throw new BadRequestException('No se puede pagar una cuota anulada');
      }

      const remainingAmount = Math.max(charge.amount - charge.paidAmount, 0);
      if (remainingAmount <= 0) {
        throw new BadRequestException('La cuota ya se encuentra pagada');
      }

      const notes =
        dto.notes?.trim() ||
        `Pago rápido registrado para ${charge.concept.name}`;

      const group = await tx.paymentGroup.create({
        data: {
          totalAmount: remainingAmount,
          method,
          source: PaymentSource.MANUAL,
          paymentDate,
          isBoletaPending: true,
          notes,
        },
      });

      await tx.payment.create({
        data: {
          amount: remainingAmount,
          method,
          source: PaymentSource.MANUAL,
          paymentDate,
          studentId: charge.studentId,
          conceptId: charge.conceptId,
          chargeId: charge.id,
          paymentGroupId: group.id,
          notes: null,
          boletaFileUrl: null,
          boletaNumber: null,
        },
      });

      await this.recalculateCharges(tx, [charge.id]);

      return tx.paymentGroup.findUniqueOrThrow({
        where: { id: group.id },
        include: paymentGroupInclude,
      });
    });
  }

  async resolvePendingBoleta(
    id: number,
    boletaNumber: string,
    boletaFileUrl?: string,
  ) {
    const trimmedBoletaNumber = boletaNumber?.trim();

    if (!trimmedBoletaNumber) {
      throw new BadRequestException('El número de boleta es requerido');
    }

    const group = await this.prisma.paymentGroup.findFirst({
      where: { id, deletedAt: null },
      select: { id: true },
    });

    if (!group) {
      throw new NotFoundException(`PaymentGroup #${id} not found`);
    }

    const updatedGroup = await this.prisma.paymentGroup.update({
      where: { id },
      data: {
        boletaNumber: trimmedBoletaNumber,
        ...(boletaFileUrl ? { boletaFileUrl } : {}),
        isBoletaPending: false,
      },
      include: paymentGroupInclude,
    });

    this.sendBoletaNotifications(updatedGroup);

    return updatedGroup;
  }

  async attachBoleta(
    id: number,
    dto: AttachBoletaDto,
    uploadedFileUrl?: string,
  ) {
    const tenantId = this.tenantContext.getStore()?.tenantId;
    if (!tenantId) {
      throw new ForbiddenException(
        'Debe seleccionar un colegio para adjuntar una boleta',
      );
    }

    const boletaFileUrl = uploadedFileUrl ?? dto.boletaFileUrl?.trim();
    if (!boletaFileUrl) {
      throw new BadRequestException(
        'Debe adjuntar un archivo PDF o indicar boletaFileUrl',
      );
    }

    const paymentGroup = await this.prisma.paymentGroup.findFirst({
      where: { id, tenantId, deletedAt: null },
      include: paymentGroupInclude,
    });

    if (!paymentGroup) {
      throw new NotFoundException(`PaymentGroup #${id} not found`);
    }

    if (!paymentGroup.isBoletaPending) {
      throw new BadRequestException(
        'La transacción ya tiene su boleta resuelta',
      );
    }

    const updatedGroup = await this.prisma.paymentGroup.update({
      where: { id, tenantId },
      data: {
        boletaFileUrl,
        isBoletaPending: false,
      },
      include: paymentGroupInclude,
    });

    this.sendBoletaNotifications(updatedGroup);

    return updatedGroup;
  }

  async updateGroupDetails(
    id: number,
    dto: UpdatePaymentGroupDto,
    boletaFileUrl?: string,
  ) {
    const group = await this.prisma.paymentGroup.findFirst({
      where: { id, deletedAt: null },
      select: { source: true, method: true, paymentDate: true },
    });

    if (!group) {
      throw new NotFoundException(`PaymentGroup #${id} not found`);
    }

    const day = dto.paymentDate?.slice(0, 10);
    const changesMethod = Boolean(dto.method && dto.method !== group.method);
    // The form may also resend the stored UTC day of a Webpay payment.
    const changesDate = Boolean(
      day &&
      day !== paymentDay(group.paymentDate) &&
      day !== group.paymentDate.toISOString().slice(0, 10),
    );
    if (group.source === PaymentSource.PORTAL && (changesMethod || changesDate))
      throw new ConflictException(
        'El medio y la fecha de un pago del Portal los confirma Webpay y no se pueden cambiar.',
      );

    const trimmedBoletaNumber = dto.boletaNumber?.trim();
    const data: Prisma.PaymentGroupUpdateInput = {};

    // An unchanged day keeps the real time of the payment.
    if (changesMethod) data.method = dto.method;
    if (changesDate) data.paymentDate = new Date(day!);
    if (dto.notes !== undefined) data.notes = dto.notes.trim() || null;
    if (trimmedBoletaNumber !== undefined) {
      data.boletaNumber = trimmedBoletaNumber || null;
    }
    if (boletaFileUrl) data.boletaFileUrl = boletaFileUrl;
    if (dto.isBoletaPending !== undefined) {
      data.isBoletaPending = dto.isBoletaPending;
    } else if (trimmedBoletaNumber) {
      data.isBoletaPending = false;
    }

    return this.prisma.$transaction(async (tx) => {
      const updatedGroup = await tx.paymentGroup.update({
        where: { id },
        data,
      });

      if (changesMethod || changesDate) {
        await tx.payment.updateMany({
          where: { paymentGroupId: id, deletedAt: null },
          data: {
            ...(changesMethod ? { method: dto.method } : {}),
            ...(changesDate ? { paymentDate: new Date(day!) } : {}),
          },
        });
      }

      return tx.paymentGroup.findUniqueOrThrow({
        where: { id: updatedGroup.id },
        include: paymentGroupInclude,
      });
    });
  }

  private sendBoletaNotifications(group: PaymentGroupWithLines): void {
    if (!group.boletaFileUrl) return;

    const recipients = new Map<
      string,
      {
        recipientName: string;
        studentNames: string[];
        studentId: number;
      }
    >();

    for (const payment of group.payments) {
      const email = payment.student.guardian.email?.trim();
      if (!email) continue;

      const existing = recipients.get(email);
      if (existing) {
        if (!existing.studentNames.includes(payment.student.name)) {
          existing.studentNames.push(payment.student.name);
        }
        continue;
      }

      recipients.set(email, {
        recipientName: payment.student.guardian.name,
        studentNames: [payment.student.name],
        studentId: payment.studentId,
      });
    }

    for (const [to, recipient] of recipients) {
      void this.mailService
        .sendBoletaNotification({
          to,
          recipientName: recipient.recipientName,
          studentName: recipient.studentNames.join(', '),
          studentId: recipient.studentId,
          paymentGroupId: group.id,
          boletaNumber: group.boletaNumber,
          boletaFileUrl: group.boletaFileUrl,
        })
        .catch((error: unknown) => {
          this.logger.error(
            `No fue posible enviar la boleta del PaymentGroup #${group.id}: ${
              error instanceof Error ? error.message : 'Error desconocido'
            }`,
            error instanceof Error ? error.stack : undefined,
          );
        });
    }
  }

  private buildPaymentGroupWhere(
    filters: FilterPaymentsDto,
    lineWhere: Prisma.PaymentWhereInput,
  ): Prisma.PaymentGroupWhereInput {
    const { dateFrom, dateTo, method, isBoletaPending } = filters;
    const where: Prisma.PaymentGroupWhereInput = { deletedAt: null };

    if (method) {
      where.method = method;
    }

    if (isBoletaPending !== undefined) {
      where.isBoletaPending = isBoletaPending;
    }

    Object.assign(where, paymentDayRange(dateFrom, dateTo));

    where.payments = { some: lineWhere };
    return where;
  }

  private async paymentLineWhere(
    filters: FilterPaymentsDto,
  ): Promise<Prisma.PaymentWhereInput> {
    const { academicYearId, courseId, studentId } = filters;
    const year =
      academicYearId === undefined
        ? undefined
        : await requireAcademicYear(this.prisma, academicYearId);
    return {
      ...(studentId ? { studentId } : {}),
      deletedAt: null,
      student: year
        ? { tenantId: year.tenantId }
        : courseId
          ? { courseId }
          : {},
      ...(year ? paymentAcademicYearWhere(year, courseId) : {}),
    };
  }

  async findGroups(filters: FilterPaymentsDto) {
    const { page = 1, limit = 50 } = filters;
    const lineWhere = await this.paymentLineWhere(filters);
    const where = this.buildPaymentGroupWhere(filters, lineWhere);

    const [data, total] = await Promise.all([
      this.prisma.paymentGroup.findMany({
        where,
        orderBy: { paymentDate: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: paymentGroupInclude,
      }),
      this.prisma.paymentGroup.count({ where }),
    ]);

    const { academicYearId, courseId, studentId } = filters;
    return {
      data:
        academicYearId === undefined
          ? data
          : data.map((group) => ({
              ...group,
              periodAmount: group.payments
                .filter(
                  (line) =>
                    line.charge?.enrollment.academicYearId === academicYearId &&
                    (!courseId ||
                      line.charge.enrollment.course.id === courseId) &&
                    (!studentId || line.studentId === studentId),
                )
                .reduce((sum, line) => sum + line.amount, 0),
            })),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findAll(filters: FilterPaymentsDto) {
    const { dateFrom, dateTo, method, page = 1, limit = 50 } = filters;

    const where: Prisma.PaymentWhereInput = {
      ...(await this.paymentLineWhere(filters)),
      paymentGroup: { is: { deletedAt: null } },
      ...(method ? { method } : {}),
    };

    Object.assign(where, paymentDayRange(dateFrom, dateTo));

    const [data, total] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        orderBy: { paymentDate: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          ...paymentLineInclude,
          paymentGroup: true,
        },
      }),
      this.prisma.payment.count({ where }),
    ]);

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: number) {
    const payment = await this.prisma.payment.findFirst({
      where: {
        id,
        deletedAt: null,
        paymentGroup: { is: { deletedAt: null } },
        student: { deletedAt: null },
      },
      include: {
        student: { include: { course: true, guardian: true } },
        concept: true,
        paymentGroup: true,
      },
    });
    if (!payment) {
      throw new NotFoundException(`Payment #${id} not found`);
    }
    return payment;
  }

  private resolveBoletaTenantId(): string {
    const store = this.tenantContext.getStore();
    const tenantId = store?.tenantId?.trim() || null;

    if (!tenantId) {
      if (store?.isSuperAdmin) {
        throw new BadRequestException(
          'Debe seleccionar un colegio para descargar una boleta',
        );
      }
      throw new NotFoundException('Boleta no encontrada');
    }

    return tenantId;
  }

  private async resolveBoletaDownload(
    boletaFileUrl: string | null | undefined,
    boletaNumber: string | null | undefined,
    fallbackId: number,
  ): Promise<ResolvedBoletaDownload> {
    const rawUrl = boletaFileUrl?.trim();
    if (!rawUrl || isExternalBoletaUrl(rawUrl)) {
      throw new NotFoundException('Boleta no encontrada');
    }

    const uploadDir =
      this.config?.get<string>('UPLOAD_DIR') ?? process.env.UPLOAD_DIR;
    const resolved = await resolveVerifiedLocalBoletaFile(rawUrl, uploadDir);

    if (resolved.status === 'invalid_path') {
      throw new BadRequestException('Ruta de boleta inválida');
    }
    if (resolved.status !== 'ok') {
      throw new NotFoundException('Boleta no encontrada');
    }

    return {
      filePath: resolved.filePath,
      size: resolved.size,
      filename: buildSafeBoletaFilename(boletaNumber, fallbackId),
    };
  }

  async getPaymentBoletaFile(
    paymentId: number,
  ): Promise<ResolvedBoletaDownload> {
    const tenantId = this.resolveBoletaTenantId();

    const payment = await this.prisma.payment.findFirst({
      where: {
        id: paymentId,
        tenantId,
        deletedAt: null,
        OR: [
          { paymentGroupId: null },
          { paymentGroup: { is: { deletedAt: null, tenantId } } },
        ],
      },
      select: {
        id: true,
        tenantId: true,
        boletaFileUrl: true,
        boletaNumber: true,
        paymentGroup: {
          select: {
            id: true,
            tenantId: true,
            boletaFileUrl: true,
            boletaNumber: true,
          },
        },
      },
    });

    if (
      !payment ||
      payment.tenantId !== tenantId ||
      (payment.paymentGroup && payment.paymentGroup.tenantId !== tenantId)
    ) {
      throw new NotFoundException('Boleta no encontrada');
    }

    const boletaFileUrl =
      payment.paymentGroup?.boletaFileUrl ?? payment.boletaFileUrl;
    const boletaNumber =
      payment.paymentGroup?.boletaNumber ?? payment.boletaNumber;

    return this.resolveBoletaDownload(
      boletaFileUrl,
      boletaNumber,
      payment.paymentGroup?.id ?? payment.id,
    );
  }

  async getPaymentGroupBoletaFile(
    groupId: number,
  ): Promise<ResolvedBoletaDownload> {
    const tenantId = this.resolveBoletaTenantId();

    const group = await this.prisma.paymentGroup.findFirst({
      where: {
        id: groupId,
        tenantId,
        deletedAt: null,
      },
      select: {
        id: true,
        tenantId: true,
        boletaFileUrl: true,
        boletaNumber: true,
      },
    });

    if (!group || group.tenantId !== tenantId) {
      throw new NotFoundException('Boleta no encontrada');
    }

    return this.resolveBoletaDownload(
      group.boletaFileUrl,
      group.boletaNumber,
      group.id,
    );
  }

  async removeGroup(
    id: number,
    actor: { id: string; name: string },
    reason: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const group = await tx.paymentGroup.findFirst({
        where: { id, deletedAt: null },
        include: {
          payments: {
            where: { deletedAt: null },
            select: { chargeId: true },
          },
        },
      });

      if (!group) {
        throw new NotFoundException(`PaymentGroup #${id} not found`);
      }

      const chargeIds = group.payments.map((payment) => payment.chargeId);
      await lockGroupCharges(tx, id, chargeIds);
      const deletedAt = new Date();
      await revokePrepayments(tx, id, chargeIds, actor, deletedAt);

      const updatedGroup = await tx.paymentGroup.update({
        where: { id },
        data: {
          deletedAt,
          deletionReason: reason,
          deletedById: actor.id,
          deletedByName: actor.name.slice(0, 200),
        },
      });

      await tx.payment.updateMany({
        where: { paymentGroupId: id, deletedAt: null },
        data: { deletedAt },
      });

      await this.recalculateCharges(tx, chargeIds);

      return updatedGroup;
    });
  }

  /** Grupos de pago para exportación (sin paginación), alineado con filtros de la UI. */
  async findAllGroupsForExport(
    filters: FilterPaymentsDto,
    periodLinesOnly = false,
  ) {
    const lineWhere = await this.paymentLineWhere(filters);
    const where = this.buildPaymentGroupWhere(filters, lineWhere);
    const annual = periodLinesOnly && filters.academicYearId !== undefined;
    const groups = await this.prisma.paymentGroup.findMany({
      where,
      orderBy: [{ paymentDate: 'desc' }, { id: 'desc' }],
      include: annual
        ? { payments: { ...paymentGroupInclude.payments, where: lineWhere } }
        : paymentGroupInclude,
    });
    return annual
      ? groups.map((group) => ({
          ...group,
          totalAmount: group.payments.reduce(
            (sum, payment) => sum + payment.amount,
            0,
          ),
        }))
      : groups;
  }

  /** Genera buffer XLSX con cabecera-detalle y celdas combinadas por transacción. */
  async exportToXlsx(filters: FilterPaymentsDto): Promise<Buffer> {
    const groups = await this.findAllGroupsForExport(filters, true);
    return buildPaymentGroupsWorkbookBuffer(groups, 'Historial de Pagos');
  }

  /** Resumen agrupado por curso */
  async summaryByCourse(
    dateFrom?: string,
    dateTo?: string,
    academicYearId?: number,
  ) {
    const where: Prisma.PaymentWhereInput = {
      deletedAt: null,
      paymentGroup: { is: { deletedAt: null } },
      ...(await this.paymentLineWhere({ academicYearId })),
    };
    Object.assign(where, paymentDayRange(dateFrom, dateTo));

    const payments = await this.prisma.payment.findMany({
      where,
      include: paymentLineInclude,
    });

    const grouped: Record<
      string,
      { courseName: string; total: number; count: number }
    > = {};
    for (const p of payments) {
      const course = p.charge?.enrollment.course ?? p.student.course;
      const key = course.id.toString();
      if (!grouped[key]) {
        grouped[key] = {
          courseName: course.name,
          total: 0,
          count: 0,
        };
      }
      grouped[key].total += p.amount;
      grouped[key].count += 1;
    }

    return Object.entries(grouped).map(([courseId, data]) => ({
      courseId: Number(courseId),
      ...data,
    }));
  }
}
