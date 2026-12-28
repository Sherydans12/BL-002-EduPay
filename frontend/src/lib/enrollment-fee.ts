import type {
  AcademicYear,
  AccountStatementPayment,
  Charge,
  PaymentMethod,
  StudentAccountStatement,
} from "./api";

/** Fecha civil de hoy en Chile, `YYYY-MM-DD`. */
export function todayInChile(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Santiago",
  }).format(now);
}

/**
 * Año cuya matrícula se cobra: el próximo que aún no comienza y, si no hay
 * ninguno, el vigente. No depende del año de trabajo elegido en pantalla.
 */
export function enrollmentYear(
  years: AcademicYear[],
  today = todayInChile(),
): AcademicYear | undefined {
  const open = years.filter(
    ({ status }) => status === "DRAFT" || status === "ACTIVE",
  );
  return (
    open
      .filter(({ startDate }) => startDate.slice(0, 10) > today)
      .sort((a, b) => a.startDate.localeCompare(b.startDate))[0] ??
    open.find(({ isInstitutional }) => isInstitutional)
  );
}

export type EnrollmentFee =
  | { state: "PAYABLE"; charge: Charge; balance: number }
  | { state: "PAID"; charge: Charge; payment?: AccountStatementPayment }
  /** Sin cargo emitido, o con varios vigentes: se resuelve fuera del cobro. */
  | { state: "MISSING" | "DUPLICATED" };

/**
 * Estado de la matrícula de un año. El cargo se reconoce por
 * `isEnrollmentFee` y por el año de su matrícula, nunca por su vencimiento.
 */
export function enrollmentFee(
  statement: Pick<StudentAccountStatement, "charges" | "payments">,
  academicYearId: number,
): EnrollmentFee {
  const fees = statement.charges.filter(
    (charge) =>
      charge.isEnrollmentFee &&
      charge.status !== "CANCELLED" &&
      charge.enrollment?.academicYear.id === academicYearId,
  );
  if (fees.length === 0) return { state: "MISSING" };
  if (fees.length > 1) return { state: "DUPLICATED" };
  const [charge] = fees;
  const balance = charge.amount - charge.paidAmount;
  if (balance > 0) return { state: "PAYABLE", charge, balance };
  return {
    state: "PAID",
    charge,
    payment: statement.payments
      .filter(({ chargeId }) => chargeId === charge.id)
      .at(-1),
  };
}

/** Saldo por cobrar de años anteriores, para avisarlo sin bloquear el cobro. */
export function otherYearsDebt(
  charges: Charge[],
  academicYearId: number,
): { labels: string[]; amount: number } {
  const labels = new Set<string>();
  let amount = 0;
  for (const charge of charges) {
    const year = charge.enrollment?.academicYear;
    const balance = charge.amount - charge.paidAmount;
    if (
      !year ||
      year.id === academicYearId ||
      charge.status === "CANCELLED" ||
      charge.status === "PAID" ||
      balance <= 0
    )
      continue;
    labels.add(year.label);
    amount += balance;
  }
  return { labels: [...labels].sort(), amount };
}

export type BoletaChoice = "ATTACHED" | "PENDING";

export interface EnrollmentPaymentDraft {
  method: PaymentMethod | null;
  paymentDate: string;
  boleta: BoletaChoice;
  boletaNumber: string;
  boletaFile: File | null;
}

export type DraftField = "method" | "paymentDate" | "boletaNumber" | "boletaFile";

/** Errores por campo; vacío si el pago se puede registrar. */
export function validateDraft(
  draft: EnrollmentPaymentDraft,
  today = todayInChile(),
): Partial<Record<DraftField, string>> {
  const errors: Partial<Record<DraftField, string>> = {};
  if (!draft.method) errors.method = "Elige el medio de pago.";
  if (!draft.paymentDate) errors.paymentDate = "Indica la fecha del pago.";
  else if (draft.paymentDate > today)
    errors.paymentDate = "La fecha no puede ser posterior a hoy.";
  if (draft.boleta === "ATTACHED") {
    if (!draft.boletaNumber.trim())
      errors.boletaNumber = "Escribe el número de la boleta.";
    if (!draft.boletaFile) errors.boletaFile = "Adjunta el PDF de la boleta.";
  }
  return errors;
}
