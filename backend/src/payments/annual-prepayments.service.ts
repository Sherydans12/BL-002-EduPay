import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ChargeStatus, PaymentSource, Prisma } from '@prisma/client';

import { lockCharges } from '../charges/charge-lock';
import {
  chargePricing,
  pricingSelect,
  type ChargePricing,
} from '../charges/charge-pricing';
import { todayInChile } from '../common/today-in-chile';
import { tenantContext } from '../core/tenant/tenant.context';
import { PrismaService } from '../prisma/prisma.service';
import {
  isDiscountAmount,
  isDiscountPercent,
  percentToAmount,
  PREPAYMENT_TERMS,
  prepaymentDueDates,
  prepaymentOffer,
  quotePrepayment,
  STANDARD_DISCOUNT_AMOUNT,
  type PrepaymentOffer,
  type PrepaymentQuote,
} from './annual-prepayment.offer';
import { RegisterAnnualPrepaymentDto } from './dto/register-annual-prepayment.dto';
import { PaymentsService } from './payments.service';

type Actor = { id: string; name: string };

type Candidate = {
  studentId: number;
  enrollmentId: number;
  guardianId: number;
  name: string;
  feeChargeId: number | null;
  /** Unpaid monthly charges the promotion replaces (ADR-0035). */
  replaced: Array<{ id: number; amount: number }>;
  /** Discount those charges had, for the operator to compare. */
  replacedDiscount: Pick<ChargePricing, 'name' | 'percent'> | null;
  /** Has a sibling enrolled in the year, so another discount is possible. */
  hasSibling: boolean;
  /** Why the promotion does not apply; null when it does. */
  reason: string | null;
  quote: PrepaymentQuote | null;
};

const enrollmentSelect = {
  id: true,
  studentId: true,
  status: true,
  financialSetup: true,
  student: {
    select: { name: true, status: true, deletedAt: true, guardianId: true },
  },
  charges: {
    where: { deletedAt: null, status: { not: ChargeStatus.CANCELLED } },
    select: {
      ...pricingSelect,
      id: true,
      paidAmount: true,
      prepaymentId: true,
      concept: { select: { name: true } },
    },
  },
} satisfies Prisma.EnrollmentSelect;

type EnrollmentRow = Prisma.EnrollmentGetPayload<{
  select: typeof enrollmentSelect;
}>;

function clp(amount: number): string {
  return `$${amount.toLocaleString('es-CL')}`;
}

/** Discounts in the order of the students: percentages or pesos, not both. */
type Discounts = { discountPercents?: number[]; discountAmounts?: number[] };

/**
 * Discount in pesos of each student; without a list everyone gets the
 * promotion's.
 */
function discountsByStudent(
  studentIds: number[],
  { discountPercents, discountAmounts }: Discounts,
): Map<number, number> {
  if (discountPercents && discountAmounts)
    throw new BadRequestException(
      'Envía el descuento en porcentaje o en pesos, no ambos.',
    );
  const { minDiscountPercent: min, maxDiscountPercent: max } = PREPAYMENT_TERMS;
  if (discountPercents && !discountPercents.every(isDiscountPercent))
    throw new BadRequestException(
      `El descuento debe estar entre ${min}% y ${max}%, con dos decimales como máximo.`,
    );
  if (discountAmounts && !discountAmounts.every(isDiscountAmount))
    throw new BadRequestException(
      `El descuento debe estar entre ${clp(percentToAmount(min))} y ${clp(percentToAmount(max))} y terminar en 0, para repartirlo en ${PREPAYMENT_TERMS.installments} mensualidades iguales.`,
    );
  const amounts = discountAmounts ?? discountPercents?.map(percentToAmount);
  if (!amounts) return new Map();
  if (amounts.length !== studentIds.length)
    throw new BadRequestException('Falta el descuento de un alumno.');
  return new Map(studentIds.map((id, index) => [id, amounts[index]]));
}

function evaluate(
  enrollment: EnrollmentRow,
  { year, concept }: PrepaymentOffer,
  hasSibling: boolean,
  discountAmount: number = STANDARD_DISCOUNT_AMOUNT,
): Candidate {
  const { student, charges } = enrollment;
  const fees = charges.filter(({ isEnrollmentFee }) => isEnrollmentFee);
  const [fee] = fees;
  const monthly = charges.filter(({ isEnrollmentFee }) => !isEnrollmentFee);
  const normalFee = PREPAYMENT_TERMS.enrollmentFeeAmount;

  const discount = monthly.map(chargePricing).find(Boolean);

  let reason: string | null = null;
  if (
    enrollment.status !== 'ACTIVE' ||
    student.deletedAt ||
    student.status !== 'ACTIVE'
  )
    reason = `Su matrícula ${year} no está activa.`;
  else if (charges.some(({ prepaymentId }) => prepaymentId !== null))
    reason = 'Ya tiene la promoción registrada.';
  else if (fees.length === 0)
    reason = `No tiene cargo de matrícula ${year}. Emítelo primero.`;
  else if (fees.length > 1)
    reason = `Tiene más de un cargo de matrícula ${year}. Revisa su ficha financiera.`;
  else if (enrollment.financialSetup !== 'CONFIGURED')
    reason = `Su plan ${year} no está configurado. Revísalo primero.`;
  else if (monthly.some(({ paidAmount }) => paidAmount > 0))
    reason = `Ya pagó cuotas ${year}. La promoción exige el año completo sin pagos.`;
  else if (monthly.some((charge) => charge.concept.name !== concept))
    reason = `Tiene cuotas ${year} de otro concepto. Revisa su plan antes de aplicar la promoción.`;
  else if (fee.amount !== normalFee)
    reason = `Su matrícula es de ${clp(fee.amount)} y la promoción exige la normal de ${clp(normalFee)}.`;
  else if (fee.paidAmount !== 0 && fee.paidAmount !== fee.amount)
    reason = 'Tiene un abono en la matrícula. Resuélvelo primero.';
  else if (!hasSibling && discountAmount !== STANDARD_DISCOUNT_AMOUNT)
    reason = `El descuento de hermanos exige otro hijo del apoderado con matrícula ${year} activa.`;

  return {
    studentId: enrollment.studentId,
    enrollmentId: enrollment.id,
    guardianId: student.guardianId,
    name: student.name,
    feeChargeId: fee?.id ?? null,
    replaced: monthly.map(({ id, amount }) => ({ id, amount })),
    replacedDiscount: discount
      ? { name: discount.name, percent: discount.percent }
      : null,
    hasSibling,
    reason,
    quote: reason
      ? null
      : quotePrepayment(fee.paidAmount === fee.amount, discountAmount),
  };
}

/**
 * "Año completo por adelantado" (ADR-0034): ten monthly charges paid at once
 * with 7% off, or the discount agreed for a sibling, and the enrollment fee at
 * no cost.
 */
@Injectable()
export class AnnualPrepaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
  ) {}

  /** Terms and eligibility shown before confirming. */
  async preview(
    academicYearId: number,
    studentIds: number[],
    requested: Discounts = {},
  ) {
    const tenantId = this.tenantId();
    const discounts = discountsByStudent(studentIds, requested);
    const offer = await this.offerFor(this.prisma, tenantId, academicYearId);
    if (!offer) return { offer: null, students: [] };
    const candidates = await this.candidates(
      this.prisma,
      tenantId,
      academicYearId,
      studentIds,
      offer,
      discounts,
    );
    return {
      offer: {
        year: offer.year,
        deadline: offer.deadline,
        expired: todayInChile() > offer.deadline,
        conceptName: offer.concept,
        monthlyAmount: PREPAYMENT_TERMS.monthlyAmount,
        installments: PREPAYMENT_TERMS.installments,
        discountPercent: PREPAYMENT_TERMS.discountPercent,
        minDiscountPercent: PREPAYMENT_TERMS.minDiscountPercent,
        maxDiscountPercent: PREPAYMENT_TERMS.maxDiscountPercent,
      },
      students: candidates.map(
        ({
          studentId,
          hasSibling,
          reason,
          quote,
          replaced,
          replacedDiscount,
        }) => ({
          studentId,
          hasSibling,
          reason,
          quote,
          // Monthly charges already issued that this payment settles.
          replacedInstallments: replaced.length,
          replacedDiscount,
        }),
      ),
    };
  }

  async register(
    dto: RegisterAnnualPrepaymentDto,
    actor: Actor,
    boletaFileUrl?: string,
  ) {
    const tenantId = this.tenantId();
    if (dto.paymentDate > todayInChile()) {
      throw new BadRequestException(
        'La fecha del pago no puede ser posterior a hoy.',
      );
    }
    const discounts = discountsByStudent(dto.studentIds, dto);
    const boletaNumber = dto.boletaNumber?.trim() || null;

    const groupId = await this.prisma.$transaction(
      async (tx) => {
        const offer = await this.offerFor(tx, tenantId, dto.academicYearId);
        if (!offer) {
          throw new ConflictException(
            'La promoción no está habilitada para este año.',
          );
        }
        if (dto.paymentDate > offer.deadline) {
          throw new ConflictException(
            `La promoción terminó el ${offer.deadline.split('-').reverse().join('-')}.`,
          );
        }
        const concept = await tx.paymentConcept.findMany({
          where: {
            tenantId,
            name: offer.concept,
            isActive: true,
            deletedAt: null,
          },
          select: { id: true },
        });
        if (concept.length !== 1) {
          throw new ConflictException(
            `La promoción necesita un único concepto de pago activo llamado «${offer.concept}».`,
          );
        }
        const conceptId = concept[0].id;

        // The fee is the row every other path touches (desk, Webpay, plan
        // editor), so locking it and reading again settles who came first.
        const before = await this.enrollments(
          tx,
          tenantId,
          dto.academicYearId,
          dto.studentIds,
        );
        if (before.length !== dto.studentIds.length) {
          throw new NotFoundException('Alumno no encontrado en este año.');
        }
        await lockCharges(
          tx,
          before.flatMap(({ charges }) => charges.map(({ id }) => id)),
        );
        const candidates = await this.candidates(
          tx,
          tenantId,
          dto.academicYearId,
          dto.studentIds,
          offer,
          discounts,
        );

        const blocked = candidates.find(({ reason }) => reason);
        if (blocked) {
          throw new ConflictException(`${blocked.name}: ${blocked.reason}`);
        }
        if (new Set(candidates.map(({ guardianId }) => guardianId)).size > 1) {
          throw new BadRequestException(
            'Los alumnos deben tener el mismo apoderado.',
          );
        }
        const totalAmount = candidates.reduce(
          (total, { quote }) => total + quote!.totalAmount,
          0,
        );
        if (totalAmount !== dto.expectedAmount) {
          throw new ConflictException(
            `El total cambió a ${clp(totalAmount)}. Revisa el detalle actualizado antes de confirmar.`,
          );
        }

        const paymentDate = new Date(dto.paymentDate);
        const group = await tx.paymentGroup.create({
          data: {
            tenantId,
            totalAmount,
            method: dto.method,
            source: PaymentSource.MANUAL,
            paymentDate,
            boletaFileUrl: boletaFileUrl ?? null,
            boletaNumber,
            isBoletaPending: !boletaNumber,
            notes: `Promoción Año completo por adelantado ${offer.year}`,
          },
          select: { id: true },
        });

        for (const {
          studentId,
          enrollmentId,
          feeChargeId,
          quote,
          replaced,
        } of candidates) {
          await this.apply(tx, {
            tenantId,
            studentId,
            enrollmentId,
            feeChargeId: feeChargeId!,
            quote: quote!,
            replacedIds: replaced.map(({ id }) => id),
            conceptId,
            groupId: group.id,
            method: dto.method,
            paymentDate,
            offer,
            actor,
          });
        }
        return group.id;
      },
      { timeout: 30_000 },
    );

    return this.payments.completeRegisteredGroup(groupId);
  }

  private async apply(
    tx: Prisma.TransactionClient,
    input: {
      tenantId: string;
      studentId: number;
      enrollmentId: number;
      feeChargeId: number;
      quote: PrepaymentQuote;
      replacedIds: number[];
      conceptId: number;
      groupId: number;
      method: RegisterAnnualPrepaymentDto['method'];
      paymentDate: Date;
      offer: PrepaymentOffer;
      actor: Actor;
    },
  ): Promise<void> {
    const { tenantId, studentId, enrollmentId, quote, conceptId } = input;
    const prepayment = await tx.annualPrepayment.create({
      data: {
        tenantId,
        studentId,
        enrollmentId,
        paymentGroupId: input.groupId,
        monthlyAmount: PREPAYMENT_TERMS.monthlyAmount,
        installments: PREPAYMENT_TERMS.installments,
        discountAmount: quote.discountAmount,
        enrollmentFeeAmount: quote.enrollmentFeeAmount,
        enrollmentFeeCredited: quote.enrollmentFeeCredited,
        paidAmount: quote.totalAmount,
        createdById: input.actor.id,
        createdByName: input.actor.name,
      },
      select: { id: true },
    });

    // Linked to the promotion, so voiding its payment brings them back.
    await tx.charge.updateMany({
      where: { tenantId, id: { in: input.replacedIds } },
      data: { deletedAt: new Date(), prepaymentId: prepayment.id },
    });
    await tx.charge.createMany({
      data: prepaymentDueDates(input.offer.year).map((dueDate) => ({
        tenantId,
        studentId,
        enrollmentId,
        conceptId,
        amount: quote.installmentAmount,
        paidAmount: quote.installmentAmount,
        status: ChargeStatus.PAID,
        dueDate: new Date(dueDate),
        prepaymentId: prepayment.id,
      })),
    });
    const installments = await tx.charge.findMany({
      where: { tenantId, prepaymentId: prepayment.id, deletedAt: null },
      orderBy: { dueDate: 'asc' },
      select: { id: true },
    });
    await tx.payment.createMany({
      data: installments.map(({ id }) => ({
        tenantId,
        amount: quote.installmentAmount,
        method: input.method,
        source: PaymentSource.MANUAL,
        paymentDate: input.paymentDate,
        studentId,
        conceptId,
        chargeId: id,
        paymentGroupId: input.groupId,
      })),
    });

    // A fee already paid keeps its amount, payment and receipt.
    await tx.charge.update({
      where: { id: input.feeChargeId },
      data: {
        prepaymentId: prepayment.id,
        ...(quote.enrollmentFeeCredited
          ? {}
          : { amount: 0, paidAmount: 0, status: ChargeStatus.PAID }),
      },
    });
  }

  private async offerFor(
    client: Prisma.TransactionClient,
    tenantId: string,
    academicYearId: number,
  ): Promise<PrepaymentOffer | null> {
    const offer = prepaymentOffer(tenantId);
    if (!offer) return null;
    const year = await client.academicYear.findFirst({
      where: {
        id: academicYearId,
        tenantId,
        label: offer.year,
        status: { in: ['DRAFT', 'ACTIVE'] },
      },
      select: { id: true },
    });
    return year ? offer : null;
  }

  private async candidates(
    client: Prisma.TransactionClient,
    tenantId: string,
    academicYearId: number,
    studentIds: number[],
    offer: PrepaymentOffer,
    discounts: ReadonlyMap<number, number>,
  ): Promise<Candidate[]> {
    const rows = await this.enrollments(
      client,
      tenantId,
      academicYearId,
      studentIds,
    );
    const family = await client.enrollment.findMany({
      where: {
        tenantId,
        academicYearId,
        status: 'ACTIVE',
        student: {
          guardianId: { in: rows.map(({ student }) => student.guardianId) },
          status: 'ACTIVE',
          deletedAt: null,
        },
      },
      select: { studentId: true, student: { select: { guardianId: true } } },
    });
    return rows.map((row) =>
      evaluate(
        row,
        offer,
        family.some(
          ({ studentId, student }) =>
            studentId !== row.studentId &&
            student.guardianId === row.student.guardianId,
        ),
        discounts.get(row.studentId),
      ),
    );
  }

  private enrollments(
    client: Prisma.TransactionClient,
    tenantId: string,
    academicYearId: number,
    studentIds: number[],
  ) {
    return client.enrollment.findMany({
      where: { tenantId, academicYearId, studentId: { in: studentIds } },
      orderBy: { id: 'asc' },
      select: enrollmentSelect,
    });
  }

  private tenantId(): string {
    const tenantId = tenantContext.getStore()?.tenantId;
    if (!tenantId) {
      throw new ForbiddenException(
        'Selecciona un colegio para usar la promoción.',
      );
    }
    return tenantId;
  }
}
