import type {
  Charge,
  PaymentGroup,
  PrepaymentOffer,
  PrepaymentQuote,
} from "./api";

export const PREPAYMENT_NAME = "Año completo por adelantado";

/** Matrícula sin costo por la promoción: queda pagada con monto 0. */
export function isCoveredFee(
  charge: Pick<Charge, "amount" | "isEnrollmentFee" | "prepaymentId">,
): boolean {
  return Boolean(
    charge.isEnrollmentFee && charge.prepaymentId && charge.amount === 0,
  );
}

/** Pago que creó la promoción; el de una matrícula descontada no lo es. */
export function isPrepaymentGroup(group: Pick<PaymentGroup, "payments">) {
  return Boolean(
    group.payments?.some(
      ({ charge }) => charge?.prepaymentId && !charge.isEnrollmentFee,
    ),
  );
}

/** Las anuladas y las de la promoción son historial: el plan no las edita. */
export function editablePlanCharges(charges: Charge[]): Charge[] {
  return charges.filter(
    ({ status, prepaymentId }) => status !== "CANCELLED" && !prepaymentId,
  );
}

export interface PrepaymentSummary {
  students: number;
  normalAnnual: number;
  discount: number;
  /** Matrículas que quedan sin costo y no estaban pagadas. */
  waivedFees: number;
  /** Matrículas ya pagadas que se descuentan del total. */
  creditedFees: number;
  total: number;
  saving: number;
}

/** Suma de lo calculado por el servidor para los alumnos elegidos. */
export function summarizeQuotes(quotes: PrepaymentQuote[]): PrepaymentSummary {
  const sum = (pick: (quote: PrepaymentQuote) => number) =>
    quotes.reduce((total, quote) => total + pick(quote), 0);
  return {
    students: quotes.length,
    normalAnnual: sum((quote) => quote.normalAnnualAmount),
    discount: sum((quote) => quote.discountAmount),
    waivedFees: sum(
      (quote) => quote.enrollmentFeeAmount - quote.enrollmentFeeCredited,
    ),
    creditedFees: sum((quote) => quote.enrollmentFeeCredited),
    total: sum((quote) => quote.totalAmount),
    saving: sum((quote) => quote.discountAmount + quote.enrollmentFeeAmount),
  };
}

/**
 * Mensualidad más frecuente del último año anterior. Pagos no guarda quién
 * tiene arancel rebajado: esta pista ayuda a detectarlo antes de confirmar.
 */
export function previousMonthly(
  charges: Charge[],
  yearLabel: string,
): { label: string; amount: number } | null {
  const monthly = charges.filter(
    ({ isEnrollmentFee, status, enrollment }) =>
      !isEnrollmentFee &&
      status !== "CANCELLED" &&
      enrollment &&
      enrollment.academicYear.label < yearLabel,
  );
  const label = monthly
    .map(({ enrollment }) => enrollment!.academicYear.label)
    .sort()
    .at(-1);
  if (!label) return null;
  const counts = new Map<number, number>();
  for (const { amount, enrollment } of monthly)
    if (enrollment!.academicYear.label === label)
      counts.set(amount, (counts.get(amount) ?? 0) + 1);
  const [[amount]] = [...counts].sort((a, b) => b[1] - a[1]);
  return { label, amount };
}

/** `2027-01-15` como `15-01-2027`. */
export function civilDate(value: string): string {
  return value.split("-").reverse().join("-");
}

export function deadlineError(
  offer: Pick<PrepaymentOffer, "deadline">,
  paymentDate: string,
): string | undefined {
  return paymentDate > offer.deadline
    ? `La promoción solo admite pagos hasta el ${civilDate(offer.deadline)}.`
    : undefined;
}
