import { Logger } from '@nestjs/common';

/**
 * "Año completo por adelantado" (ADR-0034). The amounts are part of the code
 * on purpose: the operator only picks the discount of a sibling, as a
 * percentage or in pesos, within these limits. Totals are never received.
 */
export const PREPAYMENT_TERMS = {
  monthlyAmount: 240_000,
  installments: 10,
  discountPercent: 7,
  /** Limits of the special discount for families with several children. */
  minDiscountPercent: 1,
  maxDiscountPercent: 50,
  enrollmentFeeAmount: 240_000,
  /** March to December, due on the 5th. */
  firstMonth: 3,
  dueDay: 5,
} as const;

export type PrepaymentQuote = {
  normalAnnualAmount: number;
  /** Rounded to two decimals; the amount below is the exact one. */
  discountPercent: number;
  discountAmount: number;
  enrollmentFeeAmount: number;
  /** Enrollment fee already paid, deducted from the total. */
  enrollmentFeeCredited: number;
  installmentAmount: number;
  totalAmount: number;
};

/** Up to two decimals, so every monthly charge stays in whole pesos. */
export function isDiscountPercent(value: number): boolean {
  const { minDiscountPercent, maxDiscountPercent } = PREPAYMENT_TERMS;
  return (
    value >= minDiscountPercent &&
    value <= maxDiscountPercent &&
    Number(value.toFixed(2)) === value
  );
}

const NORMAL_ANNUAL_AMOUNT =
  PREPAYMENT_TERMS.monthlyAmount * PREPAYMENT_TERMS.installments;

/** Hundredths of a percent: 8.2 * 100 is not exact in floating point. */
export function percentToAmount(percent: number): number {
  return (NORMAL_ANNUAL_AMOUNT * Math.round(percent * 100)) / 10_000;
}

/** Discount of the promotion itself, the only one that needs no sibling. */
export const STANDARD_DISCOUNT_AMOUNT = percentToAmount(
  PREPAYMENT_TERMS.discountPercent,
);

/** Same limits in pesos, and a total that splits into equal installments. */
export function isDiscountAmount(value: number): boolean {
  return (
    Number.isInteger(value) &&
    value >= percentToAmount(PREPAYMENT_TERMS.minDiscountPercent) &&
    value <= percentToAmount(PREPAYMENT_TERMS.maxDiscountPercent) &&
    value % PREPAYMENT_TERMS.installments === 0
  );
}

/** What one student pays; `feePaid` when the enrollment fee is settled. */
export function quotePrepayment(
  feePaid: boolean,
  discountAmount: number = STANDARD_DISCOUNT_AMOUNT,
): PrepaymentQuote {
  const { installments, enrollmentFeeAmount } = PREPAYMENT_TERMS;
  const normalAnnualAmount = NORMAL_ANNUAL_AMOUNT;
  const enrollmentFeeCredited = feePaid ? enrollmentFeeAmount : 0;
  const totalAmount =
    normalAnnualAmount - discountAmount - enrollmentFeeCredited;
  const installmentAmount = totalAmount / installments;
  if (!Number.isInteger(discountAmount) || !Number.isInteger(installmentAmount))
    throw new Error('The prepayment terms do not split into whole pesos.');
  return {
    normalAnnualAmount,
    discountPercent:
      Math.round((discountAmount / normalAnnualAmount) * 10_000) / 100,
    discountAmount,
    enrollmentFeeAmount,
    enrollmentFeeCredited,
    installmentAmount,
    totalAmount,
  };
}

/** Due dates of the monthly charges of a school year, `YYYY-MM-DD`. */
export function prepaymentDueDates(yearLabel: string): string[] {
  const { installments, firstMonth, dueDay } = PREPAYMENT_TERMS;
  return Array.from({ length: installments }, (_, index) =>
    [
      yearLabel,
      String(firstMonth + index).padStart(2, '0'),
      String(dueDay).padStart(2, '0'),
    ].join('-'),
  );
}

export type PrepaymentOffer = {
  /** Academic year label, e.g. "2027". */
  year: string;
  /** Last payment date accepted, `YYYY-MM-DD`. */
  deadline: string;
  /** Exact name of the active monthly payment concept. */
  concept: string;
};

const logger = new Logger('AnnualPrepaymentOffer');

function isCivilDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/**
 * Offer of a school, from `ANNUAL_PREPAYMENT_OFFERS`. Without the variable, or
 * with anything unexpected in it, the promotion stays off.
 */
export function prepaymentOffer(
  tenantId: string,
  raw = process.env.ANNUAL_PREPAYMENT_OFFERS,
): PrepaymentOffer | null {
  if (!raw?.trim()) return null;
  try {
    const offers = JSON.parse(raw) as Record<string, Partial<PrepaymentOffer>>;
    if (!Object.hasOwn(offers, tenantId)) return null;
    const { year, deadline, concept } = offers[tenantId];
    if (
      typeof year !== 'string' ||
      !/^\d{4}$/.test(year) ||
      typeof deadline !== 'string' ||
      !isCivilDate(deadline) ||
      typeof concept !== 'string' ||
      !concept.trim()
    )
      throw new Error('invalid offer');
    return { year, deadline, concept: concept.trim() };
  } catch {
    logger.error(
      `ANNUAL_PREPAYMENT_OFFERS is invalid; the promotion is off for ${tenantId}.`,
    );
    return null;
  }
}
