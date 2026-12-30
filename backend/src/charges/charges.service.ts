import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  ChargeStatus,
  FinancialSetupStatus,
  Prisma,
  type AnnualPrepayment,
  type Charge,
  type NotificationLog,
  type Payment,
  type PaymentConcept,
  type PaymentGroup,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  AcademicYearsService,
  institutionalDate,
} from '../academic-years/academic-years.service';
import { tenantContext } from '../core/tenant/tenant.context';
import {
  activeDiscountIds,
  chargePricing,
  chargeTerms,
  pricingSelect,
  type ChargePricing,
} from './charge-pricing';
import { isEnrollmentConcept } from './enrollment-concept';
import {
  PreviewEnrollmentFeesDto,
  FinancialPlanPaymentAllocationDto,
  SetupFinancialPlanDto,
  UpdateFinancialPlanDto,
} from './dto/create-charge.dto';

export interface StudentAccountStatement {
  summary: {
    totalInvoiced: number;
    totalPaid: number;
    totalOverdue: number;
    totalPending: number;
  };
  charges: Array<
    Charge & {
      concept: PaymentConcept;
      enrollment: { academicYear: { id: number; label: string } };
      /** Normal amount and discount; null at the normal amount (ADR-0035). */
      pricing: ChargePricing | null;
    }
  >;
  payments: Array<Payment & { paymentGroup: PaymentGroup | null }>;
  logs: NotificationLog[];
  /** Annual prepayments, voided ones included (ADR-0034). */
  prepayments: Array<
    Pick<
      AnnualPrepayment,
      | 'id'
      | 'monthlyAmount'
      | 'installments'
      | 'discountAmount'
      | 'enrollmentFeeAmount'
      | 'enrollmentFeeCredited'
      | 'paidAmount'
      | 'createdByName'
      | 'createdAt'
      | 'revokedByName'
      | 'revokedAt'
    > & { enrollment: { academicYear: { label: string } } }
  >;
}

@Injectable()
export class ChargesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly academicYears: AcademicYearsService,
  ) {}

  private enrollmentFeeScope(
    academicYearId: number,
  ): Prisma.AcademicYearWhereInput & { tenantId: string } {
    const tenantId = tenantContext.getStore()?.tenantId;
    if (!tenantId) {
      throw new ForbiddenException(
        'Selecciona un colegio para configurar sus matrículas.',
      );
    }
    return {
      id: academicYearId,
      tenantId,
      status: { in: ['DRAFT', 'ACTIVE'] },
    };
  }

  async getEnrollmentFeeDraft(academicYearId: number) {
    const scope = this.enrollmentFeeScope(academicYearId);
    const year = await this.prisma.academicYear.findFirst({
      where: scope,
      select: { enrollmentFeeDraft: true },
    });
    if (!year)
      throw new NotFoundException('Año académico no disponible para cobrar.');
    return { draft: year.enrollmentFeeDraft };
  }

  async saveEnrollmentFeeDraft({
    academicYearId,
    conceptId,
    amount,
    dueDate,
  }: PreviewEnrollmentFeesDto) {
    const scope = this.enrollmentFeeScope(academicYearId);
    const concept = await this.prisma.paymentConcept.findFirst({
      where: {
        id: conceptId,
        tenantId: scope.tenantId,
        isActive: true,
        deletedAt: null,
      },
      select: { name: true },
    });
    if (!concept || !isEnrollmentConcept(concept.name)) {
      throw new BadRequestException(
        'Selecciona un concepto de matrícula activo.',
      );
    }
    const draft = { conceptId, amount, dueDate };
    const { count } = await this.prisma.academicYear.updateMany({
      where: scope,
      data: { enrollmentFeeDraft: draft },
    });
    if (!count)
      throw new NotFoundException('Año académico no disponible para cobrar.');
    return { draft };
  }

  async issueEnrollmentFees(
    { academicYearId, conceptId, amount, dueDate }: PreviewEnrollmentFeesDto,
    expectedFingerprint?: string,
  ) {
    const scope = this.enrollmentFeeScope(academicYearId);
    const { tenantId } = scope;
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const [year, concepts] = await Promise.all([
            tx.academicYear.findFirst({
              where: scope,
              select: { label: true },
            }),
            tx.paymentConcept.findMany({
              where: { tenantId },
              select: { id: true, name: true, isActive: true, deletedAt: true },
            }),
          ]);
          if (!year)
            throw new NotFoundException(
              'Año académico no disponible para cobrar.',
            );
          const enrollmentConcepts = concepts.filter(({ name }) =>
            isEnrollmentConcept(name),
          );
          const concept = enrollmentConcepts.find(
            ({ id, isActive, deletedAt }) =>
              id === conceptId && isActive && deletedAt === null,
          );
          if (!concept) {
            throw new BadRequestException(
              'Selecciona un concepto de matrícula activo.',
            );
          }

          const roster = await tx.enrollment.findMany({
            where: {
              tenantId,
              academicYearId,
              status: 'ACTIVE',
              student: { tenantId, deletedAt: null, status: 'ACTIVE' },
            },
            select: {
              id: true,
              studentId: true,
              student: {
                select: {
                  guardianId: true,
                  guardian: { select: { tenantId: true, deletedAt: true } },
                },
              },
              charges: {
                where: {
                  tenantId,
                  OR: [
                    { isEnrollmentFee: true },
                    {
                      conceptId: { in: enrollmentConcepts.map(({ id }) => id) },
                    },
                  ],
                  deletedAt: null,
                  status: { not: 'CANCELLED' },
                },
                select: { id: true },
                take: 1,
              },
            },
            orderBy: { id: 'asc' },
          });
          const eligible = roster.filter(
            ({ student }) =>
              student.guardian?.tenantId === tenantId &&
              student.guardian.deletedAt === null,
          );
          const toIssue = eligible.filter(
            ({ charges }) => charges.length === 0,
          );
          const fingerprint = createHash('sha256')
            .update(
              JSON.stringify({
                tenantId,
                academicYearId,
                conceptId,
                amount,
                dueDate,
                roster: roster.map(({ id, student, charges }) => [
                  id,
                  student.guardianId,
                  student.guardian?.tenantId,
                  student.guardian?.deletedAt,
                  charges[0]?.id,
                ]),
              }),
            )
            .digest('hex');
          if (
            expectedFingerprint &&
            toIssue.length &&
            fingerprint !== expectedFingerprint
          ) {
            throw new ConflictException(
              'El padrón o los cargos cambiaron. Revisa una nueva vista previa.',
            );
          }
          if (expectedFingerprint && toIssue.length) {
            await tx.charge.createMany({
              data: toIssue.map(({ id, studentId }) => ({
                tenantId,
                studentId,
                enrollmentId: id,
                conceptId,
                isEnrollmentFee: true,
                amount,
                dueDate: new Date(dueDate),
              })),
            });
            await tx.enrollment.updateMany({
              where: { tenantId, id: { in: toIssue.map(({ id }) => id) } },
              data: { financialSetup: 'CONFIGURED' },
            });
            if (await this.isActiveYear(tx, tenantId, academicYearId)) {
              await tx.student.updateMany({
                where: {
                  tenantId,
                  id: { in: toIssue.map(({ studentId }) => studentId) },
                },
                data: { financialSetup: 'CONFIGURED' },
              });
            }
          }
          return {
            fingerprint,
            academicYearLabel: year.label,
            conceptName: concept.name,
            rosterCount: roster.length,
            withoutGuardianCount: roster.length - eligible.length,
            existingCount: eligible.length - toIssue.length,
            pendingCount: toIssue.length,
            issuedCount: expectedFingerprint ? toIssue.length : 0,
          };
        },
        { isolationLevel: 'Serializable', timeout: 30_000 },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034'
      ) {
        throw new ConflictException(
          'Hubo otro cambio en el padrón o en los cobros. Revisa una nueva vista previa.',
        );
      }
      throw error;
    }
  }

  /** Whether the year is the tenant's ACTIVE one (it mirrors into Student). */
  private async isActiveYear(
    tx: Prisma.TransactionClient,
    tenantId: string,
    academicYearId: number,
  ): Promise<boolean> {
    const active = await this.academicYears.institutionalYear(tenantId, tx);
    return active?.id === academicYearId;
  }

  private async requireStudent(studentId: number) {
    const student = await this.prisma.student.findFirst({
      where: { id: studentId, deletedAt: null },
      select: { id: true },
    });
    if (!student) {
      throw new NotFoundException(`Student #${studentId} not found`);
    }
  }

  private async enrollmentConceptIds(
    tx: Prisma.TransactionClient,
    tenantId: string,
    charges: Array<{ conceptId: number }>,
  ): Promise<Set<number>> {
    const ids = new Set(charges.map(({ conceptId }) => conceptId));
    const concepts = await tx.paymentConcept.findMany({
      where: { tenantId, id: { in: [...ids] } },
      select: { id: true, name: true },
    });
    if (concepts.length !== ids.size) {
      throw new BadRequestException(
        'Uno de los conceptos no pertenece al colegio.',
      );
    }
    return new Set(
      concepts
        .filter(({ name }) => isEnrollmentConcept(name))
        .map(({ id }) => id),
    );
  }

  private resolveStatusFromPaidAmount(
    amount: number,
    paidAmount: number,
  ): ChargeStatus {
    if (paidAmount >= amount) return ChargeStatus.PAID;
    if (paidAmount > 0) return ChargeStatus.PARTIALLY_PAID;
    return ChargeStatus.PENDING;
  }

  private async recalculateCharges(
    tx: Prisma.TransactionClient,
    chargeIds: number[],
  ): Promise<void> {
    const uniqueChargeIds = [...new Set(chargeIds.filter(Boolean))];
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
              : this.resolveStatusFromPaidAmount(charge.amount, paidAmount),
        },
      });
    }
  }

  private async applyPaymentAllocations(
    tx: Prisma.TransactionClient,
    studentId: number,
    enrollmentId: number,
    allocations: FinancialPlanPaymentAllocationDto[] | undefined,
    chargeIdsByIndex: number[],
  ): Promise<void> {
    if (!allocations || allocations.length === 0) return;

    const paymentIds = allocations.map((allocation) => allocation.paymentId);
    if (new Set(paymentIds).size !== paymentIds.length) {
      throw new BadRequestException(
        'No se puede asignar el mismo pago más de una vez',
      );
    }

    const payments = await tx.payment.findMany({
      where: {
        id: { in: paymentIds },
        studentId,
        deletedAt: null,
        paymentGroup: { is: { deletedAt: null } },
      },
      select: {
        id: true,
        chargeId: true,
        charge: { select: { enrollmentId: true, prepaymentId: true } },
      },
    });

    if (payments.length !== paymentIds.length) {
      throw new BadRequestException(
        'Uno o más pagos no pertenecen al alumno o fueron eliminados',
      );
    }

    const paymentsById = new Map(
      payments.map((payment) => [payment.id, payment]),
    );
    if (
      payments.some(
        ({ charge }) => charge && charge.enrollmentId !== enrollmentId,
      )
    ) {
      throw new BadRequestException(
        'Hay pagos asociados a una matrícula de otro año.',
      );
    }
    if (payments.some(({ charge }) => charge && charge.prepaymentId !== null)) {
      throw new BadRequestException(
        'Los pagos de la promoción Año completo por adelantado no se pueden reasignar.',
      );
    }
    const touchedChargeIds = new Set<number>();

    for (const allocation of allocations) {
      const payment = paymentsById.get(allocation.paymentId);
      if (!payment) continue;

      const targetChargeId =
        allocation.chargeIndex == null
          ? null
          : chargeIdsByIndex[allocation.chargeIndex];

      if (allocation.chargeIndex != null && !targetChargeId) {
        throw new BadRequestException(
          'La cuota seleccionada para un pago no existe',
        );
      }

      if (payment.chargeId && !targetChargeId)
        throw new BadRequestException(
          'Un pago siempre pertenece a una cuota: elige la que corresponde.',
        );

      if (payment.chargeId) touchedChargeIds.add(payment.chargeId);
      if (targetChargeId) touchedChargeIds.add(targetChargeId);

      if (!targetChargeId) continue;
      const { conceptId } = await tx.charge.findUniqueOrThrow({
        where: { id: targetChargeId },
        select: { conceptId: true },
      });
      await tx.payment.update({
        where: { id: allocation.paymentId },
        data: { chargeId: targetChargeId, conceptId },
      });
    }

    await this.recalculateCharges(tx, [...touchedChargeIds]);
  }

  async setupStudentFinancialPlan(
    studentId: number,
    dto: SetupFinancialPlanDto,
    academicYearId?: number,
  ) {
    await this.requireStudent(studentId);
    const result = await this.prisma.$transaction(
      async (tx) => {
        const enrollment = await this.academicYears.writableEnrollment(
          tx,
          studentId,
          academicYearId,
        );

        if (enrollment.financialSetup !== FinancialSetupStatus.PENDING) {
          throw new BadRequestException(
            `Student #${studentId} financial plan is already configured for this academic year`,
          );
        }

        const enrollmentConcepts = await this.enrollmentConceptIds(
          tx,
          enrollment.tenantId,
          dto.charges,
        );
        if (
          dto.charges.filter(({ conceptId }) =>
            enrollmentConcepts.has(conceptId),
          ).length > 1
        ) {
          throw new BadRequestException(
            'El plan admite un cargo de matrícula.',
          );
        }
        const discounts = await activeDiscountIds(tx, enrollment.tenantId);
        const createdChargeIds: number[] = [];

        for (const charge of dto.charges) {
          const isEnrollmentFee = enrollmentConcepts.has(charge.conceptId);
          const createdCharge = await tx.charge.create({
            data: {
              studentId,
              enrollmentId: enrollment.id,
              conceptId: charge.conceptId,
              isEnrollmentFee,
              amount: charge.amount,
              ...chargeTerms(charge, isEnrollmentFee, discounts),
              dueDate: new Date(charge.dueDate),
              status: this.resolveStatusFromPaidAmount(charge.amount, 0),
            },
            select: { id: true },
          });
          createdChargeIds.push(createdCharge.id);
        }

        await this.applyPaymentAllocations(
          tx,
          studentId,
          enrollment.id,
          dto.paymentAllocations,
          createdChargeIds,
        );

        await tx.enrollment.update({
          where: { id: enrollment.id },
          data: { financialSetup: FinancialSetupStatus.CONFIGURED },
        });
        if (
          await this.isActiveYear(
            tx,
            enrollment.tenantId,
            enrollment.academicYearId,
          )
        ) {
          await tx.student.update({
            where: { id: studentId },
            data: { financialSetup: FinancialSetupStatus.CONFIGURED },
          });
        }

        return createdChargeIds.length;
      },
      { isolationLevel: 'Serializable' },
    );

    return {
      message: 'Financial plan configured successfully',
      count: result,
    };
  }

  async findPlanByStudent(studentId: number, academicYearId?: number) {
    const enrollment = await this.academicYears.enrollmentFor(
      this.prisma,
      studentId,
      academicYearId,
    );
    return this.prisma.charge.findMany({
      where: { studentId, enrollmentId: enrollment.id, deletedAt: null },
      include: { concept: true },
      orderBy: { dueDate: 'asc' },
    });
  }

  /**
   * Without `academicYearId` the statement covers every year (unchanged
   * behaviour). With it, only that year's charges and the payments allocated
   * to them.
   */
  async getStudentAccountStatement(
    studentId: number,
    academicYearId?: number,
  ): Promise<StudentAccountStatement> {
    const enrollmentId =
      academicYearId === undefined
        ? undefined
        : (
            await this.academicYears.enrollmentFor(
              this.prisma,
              studentId,
              academicYearId,
            )
          ).id;
    const [charges, payments, logs, prepayments] = await Promise.all([
      this.prisma.charge.findMany({
        where: {
          studentId,
          deletedAt: null,
          ...(enrollmentId !== undefined ? { enrollmentId } : {}),
        },
        include: {
          concept: true,
          discount: pricingSelect.discount,
          prepayment: pricingSelect.prepayment,
          enrollment: {
            select: { academicYear: { select: { id: true, label: true } } },
          },
        },
        orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.payment.findMany({
        where: {
          studentId,
          deletedAt: null,
          paymentGroup: { is: { deletedAt: null } },
          ...(enrollmentId !== undefined
            ? { charge: { is: { enrollmentId } } }
            : {}),
        },
        include: { paymentGroup: true, concept: true },
        orderBy: [{ paymentDate: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.notificationLog.findMany({
        where: {
          studentId,
          deletedAt: null,
          ...(enrollmentId === undefined
            ? {}
            : {
                paymentGroup: {
                  payments: {
                    some: {
                      studentId,
                      deletedAt: null,
                      charge: { enrollmentId },
                    },
                  },
                },
              }),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 5,
      }),
      this.prisma.annualPrepayment.findMany({
        where: {
          studentId,
          ...(enrollmentId !== undefined ? { enrollmentId } : {}),
        },
        select: {
          id: true,
          monthlyAmount: true,
          installments: true,
          discountAmount: true,
          enrollmentFeeAmount: true,
          enrollmentFeeCredited: true,
          paidAmount: true,
          createdByName: true,
          createdAt: true,
          revokedByName: true,
          revokedAt: true,
          enrollment: { select: { academicYear: { select: { label: true } } } },
        },
        orderBy: { id: 'desc' },
      }),
    ]);

    const today = institutionalDate();

    const totalInvoiced = charges.reduce(
      (total, charge) =>
        total + (charge.status === ChargeStatus.CANCELLED ? 0 : charge.amount),
      0,
    );
    const totalPaid = payments.reduce(
      (total, payment) => total + payment.amount,
      0,
    );
    const totalOverdue = charges.reduce((total, charge) => {
      if (
        charge.status === ChargeStatus.CANCELLED ||
        charge.status === ChargeStatus.PAID ||
        charge.dueDate >= today
      ) {
        return total;
      }

      return total + Math.max(charge.amount - charge.paidAmount, 0);
    }, 0);
    const totalPending = charges.reduce(
      (total, charge) =>
        charge.status === ChargeStatus.CANCELLED ||
        charge.status === ChargeStatus.PAID
          ? total
          : total + Math.max(charge.amount - charge.paidAmount, 0),
      0,
    );

    return {
      summary: { totalInvoiced, totalPaid, totalOverdue, totalPending },
      charges: charges.map(({ discount, prepayment, ...charge }) => ({
        ...charge,
        pricing: chargePricing({ ...charge, discount, prepayment }),
      })),
      payments,
      logs,
      prepayments,
    };
  }

  async updateStudentFinancialPlan(
    studentId: number,
    dto: UpdateFinancialPlanDto,
    actor: { id: string; name: string },
    academicYearId?: number,
  ) {
    await this.requireStudent(studentId);
    return this.prisma.$transaction(
      async (tx) => {
        const enrollment = await this.academicYears.writableEnrollment(
          tx,
          studentId,
          academicYearId,
        );

        if (enrollment.financialSetup !== FinancialSetupStatus.CONFIGURED) {
          throw new BadRequestException(
            `Student #${studentId} financial plan is not configured for this academic year`,
          );
        }

        // Only this year's charges: editing the 2027 plan never touches 2026.
        const currentCharges = await tx.charge.findMany({
          where: { studentId, enrollmentId: enrollment.id, deletedAt: null },
          orderBy: { dueDate: 'asc' },
        });

        const payloadChargeIds = new Set(
          dto.charges
            .map((charge) => charge.id)
            .filter((id): id is number => typeof id === 'number'),
        );

        const chargesToDelete = currentCharges.filter(
          // Cancelled charges are history: the plan editor never removes them.
          // Neither does it touch an annual prepayment (ADR-0034).
          (charge) =>
            charge.status !== ChargeStatus.CANCELLED &&
            charge.prepaymentId === null &&
            !payloadChargeIds.has(charge.id),
        );

        if (
          chargesToDelete.some(
            (charge) =>
              charge.paidAmount > 0 ||
              // A charge at $0 is settled without any payment.
              (charge.status === ChargeStatus.PAID && charge.amount > 0) ||
              charge.isEnrollmentFee,
          )
        ) {
          throw new BadRequestException(
            'Conserva los cargos de matrícula y las cuotas que ya tienen pagos.',
          );
        }

        const deletedAt = new Date();
        if (chargesToDelete.length > 0) {
          if (!dto.removalReason)
            throw new BadRequestException(
              'Indica por qué quitas cuotas del plan. Si no ves dónde escribirlo, actualiza la página.',
            );
          await tx.charge.updateMany({
            where: { id: { in: chargesToDelete.map((charge) => charge.id) } },
            data: {
              deletedAt,
              deletionReason: dto.removalReason,
              deletedById: actor.id,
              deletedByName: actor.name.slice(0, 200),
            },
          });
        }

        const currentChargesById = new Map(
          currentCharges.map((charge) => [charge.id, charge]),
        );
        const enrollmentConcepts = await this.enrollmentConceptIds(
          tx,
          enrollment.tenantId,
          dto.charges,
        );
        if (
          dto.charges.filter(
            ({ id, conceptId }) =>
              enrollmentConcepts.has(conceptId) &&
              (!id ||
                currentChargesById.get(id)?.status !== ChargeStatus.CANCELLED),
          ).length > 1
        )
          throw new BadRequestException(
            'El plan admite un cargo de matrícula vigente.',
          );
        const prepaidConcepts = new Set(
          currentCharges
            .filter(({ prepaymentId }) => prepaymentId !== null)
            .map(({ conceptId }) => conceptId),
        );
        if (
          prepaidConcepts.size > 0 &&
          dto.charges.some(({ id, conceptId }) => {
            const current = id ? currentChargesById.get(id) : undefined;
            return (
              (prepaidConcepts.has(conceptId) ||
                enrollmentConcepts.has(conceptId)) &&
              current?.status !== ChargeStatus.CANCELLED &&
              !current?.prepaymentId
            );
          })
        )
          throw new BadRequestException(
            'La promoción Año completo por adelantado ya cubre la matrícula y las mensualidades de este año.',
          );
        const discounts = await activeDiscountIds(tx, enrollment.tenantId);
        const chargeIdsByPayloadIndex: number[] = [];

        for (const [index, payloadCharge] of dto.charges.entries()) {
          if (!payloadCharge.id) {
            const isEnrollmentFee = enrollmentConcepts.has(
              payloadCharge.conceptId,
            );
            const createdCharge = await tx.charge.create({
              data: {
                studentId,
                enrollmentId: enrollment.id,
                conceptId: payloadCharge.conceptId,
                isEnrollmentFee,
                amount: payloadCharge.amount,
                ...chargeTerms(payloadCharge, isEnrollmentFee, discounts),
                dueDate: new Date(payloadCharge.dueDate),
                status: ChargeStatus.PENDING,
              },
              select: { id: true },
            });
            chargeIdsByPayloadIndex[index] = createdCharge.id;
            continue;
          }

          const currentCharge = currentChargesById.get(payloadCharge.id);
          if (!currentCharge) {
            throw new BadRequestException(
              `Charge #${payloadCharge.id} no pertenece al alumno o fue eliminada`,
            );
          }
          // Left untouched and without an index, so no payment can target it.
          if (
            currentCharge.status === ChargeStatus.CANCELLED ||
            currentCharge.prepaymentId !== null
          )
            continue;
          if (
            currentCharge.isEnrollmentFee &&
            payloadCharge.conceptId !== currentCharge.conceptId
          ) {
            throw new BadRequestException(
              'El cargo de matrícula debe conservar su concepto.',
            );
          }

          if (payloadCharge.amount < currentCharge.paidAmount) {
            throw new BadRequestException(
              'El monto de la cuota no puede ser menor al monto ya pagado',
            );
          }

          const isEnrollmentFee =
            currentCharge.isEnrollmentFee ||
            enrollmentConcepts.has(payloadCharge.conceptId);
          await tx.charge.update({
            where: { id: currentCharge.id },
            data: {
              conceptId: payloadCharge.conceptId,
              isEnrollmentFee,
              amount: payloadCharge.amount,
              ...chargeTerms(
                payloadCharge,
                isEnrollmentFee,
                discounts,
                currentCharge,
              ),
              dueDate: new Date(payloadCharge.dueDate),
            },
          });
          chargeIdsByPayloadIndex[index] = currentCharge.id;
        }

        await this.applyPaymentAllocations(
          tx,
          studentId,
          enrollment.id,
          dto.paymentAllocations,
          chargeIdsByPayloadIndex,
        );
        await this.recalculateCharges(tx, chargeIdsByPayloadIndex);

        return tx.charge.findMany({
          where: { studentId, enrollmentId: enrollment.id, deletedAt: null },
          include: { concept: true },
          orderBy: { dueDate: 'asc' },
        });
      },
      { isolationLevel: 'Serializable' },
    );
  }

  async findPendingByStudent(studentId: number, academicYearId?: number) {
    const year =
      academicYearId === undefined
        ? undefined
        : await this.academicYears.requireYear(academicYearId);
    return this.prisma.charge.findMany({
      where: {
        studentId,
        ...(year
          ? { enrollment: { academicYearId: year.id, tenantId: year.tenantId } }
          : {}),
        deletedAt: null,
        status: {
          in: [
            ChargeStatus.PENDING,
            ChargeStatus.PARTIALLY_PAID,
            ChargeStatus.OVERDUE,
          ],
        },
      },
      include: {
        concept: true,
        enrollment: {
          select: { academicYear: { select: { id: true, label: true } } },
        },
      },
      orderBy: { dueDate: 'asc' },
    });
  }
}
