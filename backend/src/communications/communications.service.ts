import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { isEmail } from 'class-validator';
import {
  ChargeStatus,
  CommunicationType,
  DeliveryStatus,
  EnrollmentStatus,
  Prisma,
} from '@prisma/client';
import { tenantContext } from '../core/tenant/tenant.context';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { FindSentCommunicationsQueryDto } from './dto/find-sent-communications-query.dto';
import { LogCommunicationDto } from './dto/log-communication.dto';
import { SendCustomCommunicationDto } from './dto/send-custom-communication.dto';
import {
  AcademicYearCommunicationProgressDto,
  SendAcademicYearCommunicationDto,
} from './dto/send-academic-year-communication.dto';
import { UpdateTenantEmailConfigDto } from './dto/update-tenant-email-config.dto';

type SentCommunicationFilters = Pick<
  FindSentCommunicationsQueryDto,
  'search' | 'status' | 'type'
>;

const academicYearBatchSize = 100;
const annualBlockMessages = {
  ACADEMIC_YEAR_MAIL_QUOTA: 'Resend rechazó el envío por cuota agotada.',
  ACADEMIC_YEAR_MAIL_DISABLED:
    'El envío está desactivado en la configuración de correo.',
  ACADEMIC_YEAR_MAIL_REJECTED: 'Resend rechazó este intento de envío.',
} as const;
type AnnualBlockCode = keyof typeof annualBlockMessages;

function hashCommunicationParts(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function academicYearDeliveryId(parts: unknown): string {
  const hex = hashCommunicationParts(parts);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

type CommunicationMetadata = {
  isCustomMessage?: boolean;
  academicYearId?: number;
  amount?: number;
  boletaNumber?: string;
  boletaUrl?: string;
  conceptName?: string;
  dueDate?: string;
  paymentDate?: string;
  paymentGroupId?: number;
  studentId?: number;
  studentName?: string;
};

type DeliveryUpdate = {
  status: DeliveryStatus;
  resendEmailId?: string | null;
  errorMessage?: string | null;
};

@Injectable()
export class CommunicationsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(forwardRef(() => MailService))
    private readonly mailService: MailService,
  ) {}

  logCommunication(data: LogCommunicationDto) {
    const tenantId = this.getCurrentTenantId();

    return this.prisma.sentCommunication.create({
      data: {
        tenantId,
        recipientEmail: data.recipientEmail.trim(),
        recipientName: data.recipientName?.trim() || null,
        type: data.type,
        subject: data.subject,
        status: data.status,
        resendEmailId: data.resendEmailId ?? null,
        metadata: data.metadata,
        errorMessage: data.errorMessage ?? null,
      },
    });
  }

  async getSentCommunications(
    page = 1,
    limit = 20,
    filters: SentCommunicationFilters = {},
  ) {
    const tenantId = this.getCurrentTenantId();
    const normalizedSearch = filters.search?.trim();
    const where: Prisma.SentCommunicationWhereInput = {
      tenantId,
      ...(normalizedSearch
        ? {
            OR: [
              {
                recipientEmail: {
                  contains: normalizedSearch,
                  mode: 'insensitive',
                },
              },
              {
                recipientName: {
                  contains: normalizedSearch,
                  mode: 'insensitive',
                },
              },
              {
                subject: {
                  contains: normalizedSearch,
                  mode: 'insensitive',
                },
              },
            ],
          }
        : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.type ? { type: filters.type } : {}),
    };

    const [data, total] = await Promise.all([
      this.prisma.sentCommunication.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.sentCommunication.count({ where }),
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

  async getCommunicationStats() {
    const tenantId = this.getCurrentTenantId();
    const now = new Date();

    const [
      totalSent,
      deliveredCount,
      bouncedCount,
      failedCount,
      sentViaResendCount,
      acceptedByProvider,
      overdueCharges,
    ] = await Promise.all([
      this.prisma.sentCommunication.count({ where: { tenantId } }),
      this.prisma.sentCommunication.count({
        where: {
          tenantId,
          status: DeliveryStatus.DELIVERED,
          resendEmailId: { not: null },
        },
      }),
      this.prisma.sentCommunication.count({
        where: { tenantId, status: DeliveryStatus.BOUNCED },
      }),
      this.prisma.sentCommunication.count({
        where: {
          tenantId,
          status: { in: [DeliveryStatus.FAILED, DeliveryStatus.COMPLAINED] },
        },
      }),
      this.prisma.sentCommunication.count({
        where: { tenantId, status: DeliveryStatus.SENT },
      }),
      this.prisma.sentCommunication.count({
        where: { tenantId, resendEmailId: { not: null } },
      }),
      this.prisma.charge.findMany({
        where: {
          deletedAt: null,
          status: {
            in: [
              ChargeStatus.PENDING,
              ChargeStatus.PARTIALLY_PAID,
              ChargeStatus.OVERDUE,
            ],
          },
          dueDate: { lte: now },
          student: {
            deletedAt: null,
            guardian: {
              deletedAt: null,
              email: { not: null },
            },
          },
        },
        select: {
          amount: true,
          paidAmount: true,
          studentId: true,
        },
      }),
    ]);

    const totalOverdueAmount = overdueCharges.reduce(
      (acc, c) => acc + Math.max(c.amount - c.paidAmount, 0),
      0,
    );
    const uniqueStudentsWithOverdue = new Set(
      overdueCharges.map((c) => c.studentId),
    ).size;

    const deliveryRate =
      acceptedByProvider > 0
        ? Math.round((deliveredCount / acceptedByProvider) * 100)
        : 0;

    return {
      totalSent,
      deliveredCount,
      bouncedCount,
      failedCount,
      sentViaResendCount,
      deliveryRate,
      pendingRemindersCount: uniqueStudentsWithOverdue,
      totalOverdueAmount,
    };
  }

  async sendCustomCommunication(dto: SendCustomCommunicationDto) {
    let studentName: string | undefined;
    let courseName: string | undefined;

    if (dto.studentId) {
      const student = await this.prisma.student.findFirst({
        where: { id: dto.studentId, deletedAt: null },
        include: { course: true, guardian: true },
      });
      if (student) {
        studentName = student.name;
        courseName = student.course?.name;
      }
    }

    await this.mailService.sendCustomMessage({
      to: dto.recipientEmail.trim(),
      recipientName: dto.recipientName?.trim(),
      studentName,
      studentId: dto.studentId,
      courseName,
      subject: dto.subject.trim(),
      message: dto.message.trim(),
    });

    return {
      success: true,
      message: 'Comunicación enviada exitosamente',
    };
  }

  async getAcademicYearAudience(yearId: number) {
    const { preview } = await this.resolveAcademicYearAudience(yearId);
    return preview;
  }

  private async prepareAcademicYearDelivery(
    yearId: number,
    dto: AcademicYearCommunicationProgressDto,
  ) {
    const tenantId = this.getCurrentTenantId();
    const subject = dto.subject.trim();
    const message = dto.message.trim();
    if (!subject || !message) {
      throw new BadRequestException('Completa el asunto y el mensaje');
    }

    const { preview, recipients } =
      await this.resolveAcademicYearAudience(yearId);
    if (preview.version !== dto.audienceVersion) {
      throw new ConflictException(
        'La lista de apoderados cambió. Revisa los destinatarios nuevamente.',
      );
    }
    const deliveries = recipients.map((email) => ({
      email,
      id: academicYearDeliveryId([tenantId, yearId, subject, message, email]),
    }));
    return { tenantId, subject, message, preview, deliveries };
  }

  async getAcademicYearProgress(
    yearId: number,
    dto: AcademicYearCommunicationProgressDto,
  ) {
    const { tenantId, deliveries } = await this.prepareAcademicYearDelivery(
      yearId,
      dto,
    );
    const confirmed = await this.prisma.sentCommunication.count({
      where: {
        tenantId,
        id: { in: deliveries.map(({ id }) => id) },
        resendEmailId: { not: null },
      },
    });
    return { confirmed, total: deliveries.length };
  }

  async sendAcademicYearBatch(
    yearId: number,
    dto: SendAcademicYearCommunicationDto,
  ) {
    const { tenantId, subject, message, preview, deliveries } =
      await this.prepareAcademicYearDelivery(yearId, dto);
    if (
      dto.offset >= deliveries.length ||
      dto.offset % academicYearBatchSize !== 0
    ) {
      throw new BadRequestException('No hay destinatarios en este lote');
    }

    const batch = deliveries.slice(
      dto.offset,
      dto.offset + academicYearBatchSize,
    );
    const registered = await this.prisma.sentCommunication.findMany({
      where: {
        tenantId,
        id: { in: batch.map(({ id }) => id) },
        resendEmailId: { not: null },
      },
      select: { id: true },
    });
    const registeredIds = new Set(registered.map(({ id }) => id));
    const pending = batch.filter(({ id }) => !registeredIds.has(id));

    if (pending.length) {
      const metadata = {
        isCustomMessage: true,
        academicYearId: yearId,
        academicYear: preview.label,
        totalRecipients: preview.deliverable,
      };
      let ids: string[];
      try {
        ids = await this.mailService.sendAcademicYearMessageBatch({
          recipients: pending.map(({ email }) => email),
          subject,
          message,
          idempotencyKey: `academic-year/${hashCommunicationParts(pending.map(({ id }) => id))}`,
        });
      } catch (error) {
        const response =
          error instanceof HttpException ? error.getResponse() : null;
        const code =
          response && typeof response === 'object' && 'code' in response
            ? response.code
            : null;
        if (
          code !== 'ACADEMIC_YEAR_MAIL_QUOTA' &&
          code !== 'ACADEMIC_YEAR_MAIL_DISABLED' &&
          code !== 'ACADEMIC_YEAR_MAIL_REJECTED'
        )
          throw error;
        await this.recordBlockedBatch(
          tenantId,
          subject,
          pending,
          metadata,
          code,
        );
        // Older clients expect an HTTP error to stop iterating batches.
        if (!dto.reportBlocked) throw error;
        return {
          sent: 0,
          previouslySent: registered.length,
          nextOffset: dto.offset,
          blocked: { code, count: pending.length },
        };
      }
      await this.prisma.sentCommunication.createMany({
        data: pending.map(({ id, email }, index) => ({
          id,
          tenantId,
          recipientEmail: email,
          type: CommunicationType.ACCOUNT_STATEMENT,
          subject,
          status: DeliveryStatus.SENT,
          resendEmailId: ids[index],
          metadata,
        })),
        skipDuplicates: true,
      });
    }

    return {
      sent: pending.length,
      previouslySent: registered.length,
      nextOffset: dto.offset + batch.length,
    };
  }

  private async recordBlockedBatch(
    tenantId: string,
    subject: string,
    pending: Array<{ id: string; email: string }>,
    metadata: Prisma.InputJsonObject,
    code: AnnualBlockCode,
  ) {
    await this.prisma.sentCommunication.createMany({
      data: pending.map(({ id, email }) => ({
        id: academicYearDeliveryId(['blocked', id, code]),
        tenantId,
        recipientEmail: email,
        type: CommunicationType.ACCOUNT_STATEMENT,
        subject,
        status: DeliveryStatus.FAILED,
        errorMessage: annualBlockMessages[code],
        metadata: { ...metadata, annualBlockCode: code },
      })),
      skipDuplicates: true,
    });
  }

  async syncDeliveryStatuses() {
    const tenantId = this.getCurrentTenantId();
    const pending = await this.prisma.sentCommunication.findMany({
      where: {
        tenantId,
        status: DeliveryStatus.SENT,
        resendEmailId: { not: null },
      },
      select: { resendEmailId: true },
      orderBy: { createdAt: 'desc' },
      take: 400,
    });
    const emailIds = new Set(
      pending.flatMap(({ resendEmailId }) => resendEmailId ?? []),
    );
    const delivery = await this.mailService.getRecentDeliveryStatuses(emailIds);
    const counts = await this.prisma.$transaction(
      Object.entries(delivery.byStatus).map(([status, ids]) =>
        this.prisma.sentCommunication.updateMany({
          where: {
            tenantId,
            status: DeliveryStatus.SENT,
            resendEmailId: { in: ids },
          },
          data: {
            status: status as DeliveryStatus,
            ...(status === DeliveryStatus.BOUNCED
              ? { errorMessage: 'Resend informó que el correo rebotó.' }
              : {}),
          },
        }),
      ),
    );
    return {
      checked: delivery.checked,
      updated: counts.reduce((sum, { count }) => sum + count, 0),
    };
  }

  private async resolveAcademicYearAudience(yearId: number) {
    const tenantId = this.getCurrentTenantId();
    const year = await this.prisma.academicYear.findFirst({
      where: { id: yearId, tenantId },
      select: { label: true },
    });
    if (!year)
      throw new NotFoundException('El año académico no existe en este colegio');

    const guardians = await this.prisma.guardian.findMany({
      where: {
        tenantId,
        deletedAt: null,
        students: {
          some: {
            tenantId,
            deletedAt: null,
            enrollments: {
              some: {
                tenantId,
                academicYearId: yearId,
                status: EnrollmentStatus.ACTIVE,
              },
            },
          },
        },
      },
      select: { id: true, email: true },
      orderBy: { id: 'asc' },
    });
    const addresses = new Set<string>();
    let withoutEmail = 0;
    let sharedEmail = 0;
    for (const { email } of guardians) {
      const address = email?.trim().toLowerCase();
      if (!address || !isEmail(address)) {
        withoutEmail++;
      } else if (addresses.has(address)) {
        sharedEmail++;
      } else {
        addresses.add(address);
      }
    }
    const recipients = [...addresses].sort();
    return {
      recipients,
      preview: {
        label: year.label,
        version: hashCommunicationParts([
          tenantId,
          yearId,
          year.label,
          guardians,
        ]),
        totalGuardians: guardians.length,
        deliverable: recipients.length,
        withoutEmail,
        sharedEmail,
      },
    };
  }

  getEmailSettings() {
    const tenantId = this.getCurrentTenantId();

    return this.prisma.tenantEmailConfig.upsert({
      where: { tenantId },
      create: { tenantId },
      update: {},
    });
  }

  updateEmailSettings(dto: UpdateTenantEmailConfigDto) {
    const tenantId = this.getCurrentTenantId();
    const data = this.buildEmailSettingsData(dto);

    return this.prisma.tenantEmailConfig.upsert({
      where: { tenantId },
      create: { tenantId, ...data },
      update: data,
    });
  }

  /**
   * Actualiza un registro que ya fue correlacionado con Resend. Este método no
   * obtiene el tenant del contexto porque también lo usa el webhook público.
   */
  updateDelivery(id: string, data: DeliveryUpdate) {
    return this.prisma.sentCommunication.update({
      where: { id },
      data: {
        status: data.status,
        ...(data.resendEmailId !== undefined
          ? { resendEmailId: data.resendEmailId }
          : {}),
        ...(data.errorMessage !== undefined
          ? { errorMessage: data.errorMessage }
          : {}),
      },
    });
  }

  async retryCommunication(id: string) {
    const tenantId = this.getCurrentTenantId();
    const communication = await this.prisma.sentCommunication.findFirst({
      where: { id, tenantId },
    });

    if (!communication) {
      throw new NotFoundException('La comunicación no existe');
    }

    if (
      communication.status !== DeliveryStatus.FAILED &&
      communication.status !== DeliveryStatus.BOUNCED
    ) {
      throw new BadRequestException(
        'Solo se pueden reintentar comunicaciones fallidas o rebotadas',
      );
    }

    const metadata = this.readMetadata(communication.metadata);
    if (metadata.isCustomMessage && metadata.academicYearId) {
      throw new BadRequestException(
        'Para reenviar un comunicado anual a una dirección corregida, redacta un mensaje individual.',
      );
    }
    const student = await this.findStudentForRetry(metadata.studentId);
    const recipientName = communication.recipientName ?? student.guardian.name;
    const studentName = metadata.studentName ?? student.name;

    switch (communication.type) {
      case CommunicationType.BOLETA_EMITTED: {
        const paymentGroupId = this.requiredNumber(
          metadata.paymentGroupId,
          'paymentGroupId',
        );
        const boletaFileUrl = this.requiredString(
          metadata.boletaUrl,
          'boletaUrl',
        );

        await this.mailService.sendBoletaNotification({
          to: communication.recipientEmail,
          recipientName,
          studentName,
          studentId: student.id,
          paymentGroupId,
          boletaNumber: metadata.boletaNumber,
          boletaFileUrl,
          trackingCommunicationId: communication.id,
        });
        break;
      }
      case CommunicationType.MANUAL_PAYMENT_RECEIPT: {
        const paymentDateValue = this.requiredString(
          metadata.paymentDate,
          'paymentDate',
        );
        const paymentDate = new Date(paymentDateValue);
        if (Number.isNaN(paymentDate.getTime())) {
          throw new BadRequestException('paymentDate no es una fecha válida');
        }

        await this.mailService.sendPaymentConfirmation({
          to: communication.recipientEmail,
          recipientName,
          studentName,
          studentId: student.id,
          paymentGroupId: metadata.paymentGroupId,
          amount: this.requiredNumber(metadata.amount, 'amount'),
          paymentDate,
          boletaFileUrl: metadata.boletaUrl,
          trackingCommunicationId: communication.id,
        });
        break;
      }
      case CommunicationType.PAYMENT_REMINDER: {
        const dueDate = metadata.dueDate
          ? new Date(metadata.dueDate)
          : undefined;
        if (dueDate && Number.isNaN(dueDate.getTime())) {
          throw new BadRequestException('dueDate no es una fecha válida');
        }

        await this.mailService.sendReminder({
          to: communication.recipientEmail,
          recipientName,
          studentName,
          studentId: student.id,
          amount: this.requiredNumber(metadata.amount, 'amount'),
          dueDate,
          conceptName: metadata.conceptName,
          trackingCommunicationId: communication.id,
        });
        break;
      }
      case CommunicationType.ACCOUNT_STATEMENT:
        throw new BadRequestException(
          'El reintento de estados de cuenta aún no está disponible',
        );
      default:
        throw new BadRequestException('Tipo de comunicación no soportado');
    }

    return this.prisma.sentCommunication.findFirstOrThrow({
      where: { id, tenantId },
    });
  }

  private getCurrentTenantId(): string {
    const tenantId = tenantContext.getStore()?.tenantId;

    if (!tenantId) {
      throw new ForbiddenException(
        'Debe seleccionar un colegio para consultar comunicaciones',
      );
    }

    return tenantId;
  }

  private readMetadata(
    metadata: Prisma.JsonValue | null,
  ): CommunicationMetadata {
    if (!metadata || Array.isArray(metadata) || typeof metadata !== 'object') {
      return {};
    }

    return metadata as CommunicationMetadata;
  }

  private requiredNumber(value: unknown, field: string): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new BadRequestException(`La metadata no contiene ${field}`);
    }

    return value;
  }

  private requiredString(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) {
      throw new BadRequestException(`La metadata no contiene ${field}`);
    }

    return value;
  }

  private async findStudentForRetry(studentId: unknown) {
    const id = this.requiredNumber(studentId, 'studentId');
    const student = await this.prisma.student.findFirst({
      where: { id, deletedAt: null },
      include: { guardian: true },
    });

    if (!student) {
      throw new NotFoundException('El alumno asociado ya no existe');
    }

    return student;
  }

  private buildEmailSettingsData(dto: UpdateTenantEmailConfigDto) {
    return {
      ...(dto.senderName !== undefined
        ? { senderName: dto.senderName.trim() }
        : {}),
      ...(dto.senderEmail !== undefined
        ? { senderEmail: dto.senderEmail?.trim() || null }
        : {}),
      ...(dto.replyToEmail !== undefined
        ? { replyToEmail: dto.replyToEmail?.trim() || null }
        : {}),
      ...(dto.emailFooter !== undefined
        ? { emailFooter: dto.emailFooter?.trim() || null }
        : {}),
      ...(dto.enableAllEmails !== undefined
        ? { enableAllEmails: dto.enableAllEmails }
        : {}),
      ...(dto.enableManualPaymentEmails !== undefined
        ? { enableManualPaymentEmails: dto.enableManualPaymentEmails }
        : {}),
      ...(dto.enableBoletaEmails !== undefined
        ? { enableBoletaEmails: dto.enableBoletaEmails }
        : {}),
      ...(dto.enableReminderEmails !== undefined
        ? { enableReminderEmails: dto.enableReminderEmails }
        : {}),
    };
  }
}
