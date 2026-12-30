import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export const PROMOTION_NAME = 'Promoción Año completo por adelantado';
export const UNNAMED_DISCOUNT = 'Descuento';

/** What `chargePricing` needs from a charge. */
export const pricingSelect = {
  amount: true,
  listAmount: true,
  isEnrollmentFee: true,
  discountId: true,
  discount: { select: { name: true } },
  prepayment: {
    select: {
      monthlyAmount: true,
      installments: true,
      discountAmount: true,
      enrollmentFeeAmount: true,
    },
  },
} satisfies Prisma.ChargeSelect;

export type PricedCharge = Prisma.ChargeGetPayload<{
  select: typeof pricingSelect;
}>;

export type ChargePricing = {
  /** Normal amount of the charge. */
  listAmount: number;
  /** What the student saves in this charge. */
  discountAmount: number;
  /** Up to two decimals. */
  percent: number;
  /** Reason, e.g. "Segundo hijo". */
  name: string;
  /** The benefit comes from the annual prepayment (ADR-0034). */
  isPromotion: boolean;
};

function percentOf(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 10_000) / 100 : 0;
}

/**
 * Discount of a charge, or null when it is billed at the normal amount or the
 * normal amount is unknown (charges issued before ADR-0035). Every screen and
 * every contract (Portal, Dirección) reads it from here.
 */
export function chargePricing(charge: PricedCharge): ChargePricing | null {
  const { amount, prepayment } = charge;
  if (prepayment) {
    const listAmount = charge.isEnrollmentFee
      ? prepayment.enrollmentFeeAmount
      : prepayment.monthlyAmount;
    if (amount >= listAmount) return null;
    return {
      listAmount,
      discountAmount: listAmount - amount,
      // The monthly amount may also deduct a fee already paid: the percentage
      // is the one agreed, not the one the amounts would give.
      percent: charge.isEnrollmentFee
        ? 100
        : percentOf(
            prepayment.discountAmount,
            prepayment.monthlyAmount * prepayment.installments,
          ),
      name: PROMOTION_NAME,
      isPromotion: true,
    };
  }
  const { listAmount } = charge;
  if (listAmount == null || amount >= listAmount) return null;
  return {
    listAmount,
    discountAmount: listAmount - amount,
    percent: percentOf(listAmount - amount, listAmount),
    name: charge.discount?.name ?? UNNAMED_DISCOUNT,
    isPromotion: false,
  };
}

type Terms = { listAmount: number | null; discountId: number | null };

/**
 * Checks and completes what the operator sent for one charge. A lower amount
 * always needs its reason, so no reduced fee stays unexplained.
 */
export function chargeTerms(
  row: {
    amount: number;
    listAmount?: number | null;
    discountId?: number | null;
  },
  isEnrollmentFee: boolean,
  activeDiscounts: ReadonlySet<number>,
  current?: Terms & { amount: number },
): Terms {
  const { amount } = row;
  if (amount === 0 && isEnrollmentFee)
    throw new BadRequestException('La matrícula no puede quedar en $0.');
  if (row.listAmount == null) {
    if (amount === 0)
      throw new BadRequestException(
        'Una cuota en $0 necesita su monto normal y el descuento que la explica.',
      );
    return current?.amount === amount
      ? { listAmount: current.listAmount, discountId: current.discountId }
      : { listAmount: null, discountId: null };
  }
  if (row.listAmount < amount)
    throw new BadRequestException(
      'El monto normal no puede ser menor que el monto a cobrar.',
    );
  if (row.listAmount === amount)
    return { listAmount: row.listAmount, discountId: null };
  if (
    !row.discountId ||
    !(
      activeDiscounts.has(row.discountId) ||
      row.discountId === current?.discountId
    )
  )
    throw new BadRequestException(
      'Elige el descuento que explica el monto rebajado.',
    );
  return { listAmount: row.listAmount, discountId: row.discountId };
}

/** Ids of the discounts the school can apply now. */
export async function activeDiscountIds(
  client: Prisma.TransactionClient,
  tenantId: string,
): Promise<Set<number>> {
  const rows = await client.discount.findMany({
    where: { tenantId, isActive: true },
    select: { id: true },
  });
  return new Set(rows.map(({ id }) => id));
}
