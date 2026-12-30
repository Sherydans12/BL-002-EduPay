import type {
  Charge,
  CoursePlanStudent,
  Discount,
  PaymentConcept,
  PlanChargeInput,
  StudentPlan,
} from "./api";
import { formatPercent } from "./annual-prepayment";
import { formatCLP } from "./currency-utils";

/** Monto de una cuota: lo normal, el motivo de la rebaja y lo que se cobra. */
export interface Price {
  /** Null en cargos antiguos, que no guardaban el monto normal. */
  listAmount: number | null;
  discountId: number | null;
  amount: number;
}

const normalize = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

export const isEnrollmentConcept = (name: string) =>
  normalize(name).includes("matricula");

/** `15`, `12,5` o `12.5`; null si no es un porcentaje entre 0 y 100. */
export function parsePercent(text: string): number | null {
  const value = text.trim().replace(/\s*%$/, "");
  if (!/^\d{1,3}([.,]\d{1,2})?$/.test(value)) return null;
  const percent = Number(value.replace(",", "."));
  return percent <= 100 ? percent : null;
}

export function discountedAmount(listAmount: number, percent: number): number {
  return Math.round((listAmount * (100 - percent)) / 100);
}

/** Rebaja en porcentaje, con dos decimales; 0 si paga lo normal. */
export function pricePercent({ listAmount, amount }: Price): number {
  return listAmount && amount < listAmount
    ? Math.round((1 - amount / listAmount) * 10_000) / 100
    : 0;
}

/** Rebaja en pesos; 0 si paga lo normal. */
export function priceDiscount({ listAmount, amount }: Price): number {
  return listAmount ? Math.max(listAmount - amount, 0) : 0;
}

export function withDiscountAmount(price: Price, discountAmount: number): Price {
  const listAmount = price.listAmount ?? price.amount;
  return { ...price, listAmount, amount: Math.max(listAmount - discountAmount, 0) };
}

export function withPercent(price: Price, percent: number): Price {
  const listAmount = price.listAmount ?? price.amount;
  return { ...price, listAmount, amount: discountedAmount(listAmount, percent) };
}

/**
 * Elegir un descuento propone su porcentaje, salvo que solo falte el motivo de
 * un monto ya rebajado. Quitarlo vuelve a lo normal. `discountAmount` es la
 * rebaja exacta que se escribió al crearlo.
 */
export function withDiscount(
  price: Price,
  discount: Discount | null,
  discountAmount?: number,
): Price {
  const listAmount = price.listAmount ?? price.amount;
  if (!discount) return { listAmount, discountId: null, amount: listAmount };
  const next = { ...price, listAmount, discountId: discount.id };
  if (discountAmount) return withDiscountAmount(next, discountAmount);
  const needsReason = price.discountId === null && pricePercent(price) > 0;
  return discount.percent === null || needsReason
    ? next
    : withPercent(next, discount.percent);
}

/** Cambiar el monto normal conserva la proporción ya acordada. */
export function withListAmount(price: Price, listAmount: number): Price {
  // El mismo monto no se recalcula: redondearía una rebaja escrita en pesos.
  if (listAmount === price.listAmount) return price;
  return withPercent({ ...price, listAmount }, pricePercent(price));
}

/** Lo mismo que exige el servidor, antes de enviar. */
export function priceError(
  { listAmount, discountId, amount }: Price,
  isEnrollmentFee = false,
): string | undefined {
  if (amount === 0 && isEnrollmentFee)
    return "La matrícula no puede quedar en $0.";
  if (listAmount === null)
    return amount === 0 ? "Ingresa el monto." : undefined;
  if (listAmount === 0) return "Ingresa el monto normal.";
  if (amount > listAmount)
    return `Supera el monto normal de ${formatCLP(listAmount)}. Cambia también el normal si subió.`;
  if (amount < listAmount && !discountId)
    return "Elige el descuento que explica el monto rebajado.";
  if (amount === listAmount && discountId)
    return "Falta la rebaja: escribe el porcentaje o el monto a cobrar.";
  return undefined;
}

/** Campos que se envían; los cargos sin monto normal conservan el suyo. */
export function priceInput(
  price: Price,
): Pick<PlanChargeInput, "amount" | "listAmount" | "discountId"> {
  if (price.listAmount === null) return { amount: price.amount };
  return {
    amount: price.amount,
    listAmount: price.listAmount,
    ...(price.discountId && price.amount < price.listAmount
      ? { discountId: price.discountId }
      : {}),
  };
}

/** Conceptos para mensualidades, con el del año primero. */
export function monthlyConcepts(
  concepts: PaymentConcept[],
  yearLabel = "",
): PaymentConcept[] {
  const ofYear = ({ name }: PaymentConcept) =>
    Number(yearLabel !== "" && name.includes(yearLabel));
  return concepts
    .filter(
      ({ isActive, name }) =>
        isActive &&
        !isEnrollmentConcept(name) &&
        /mensualidad|colegiatura/.test(normalize(name)),
    )
    .sort((a, b) => ofYear(b) - ofYear(a) || a.name.localeCompare(b.name, "es"));
}

/** `$240.000` o `$180.000 a $240.000` si los meses son distintos. */
export function planAmount({ minAmount, maxAmount }: StudentPlan): string {
  return minAmount === maxAmount
    ? formatCLP(maxAmount)
    : `${formatCLP(minAmount)} a ${formatCLP(maxAmount)}`;
}

/** `10 cuotas de $204.000 · Segundo hijo 15%`. */
export function describePlan(plan: StudentPlan): string {
  const cuotas = plan.installments === 1 ? "cuota" : "cuotas";
  return [
    `${plan.installments} ${cuotas} de ${planAmount(plan)}`,
    plan.discountName &&
      `${plan.discountName} ${formatPercent(plan.discountPercent ?? 0)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Hay algo que sugiere que este alumno no paga lo normal. */
export function needsReview(student: CoursePlanStudent): boolean {
  return (
    !student.plan &&
    ((student.previous?.percent ?? 0) > 0 || student.siblings.length > 0)
  );
}

/** Motivo de años anteriores como nombre de descuento; vacío si no dice nada. */
export function reasonName(reason: string): string {
  const name = reason
    .replace(/\b(mensualidad|colegiatura|general|normal|20\d\d)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return name && name[0].toUpperCase() + name.slice(1);
}

/**
 * Repite la rebaja del año anterior. El motivo se elige solo si el catálogo
 * tiene uno con el mismo nombre: un porcentaje igual no basta para suponerlo.
 */
export function repeatPrevious(
  price: Price,
  previous: NonNullable<CoursePlanStudent["previous"]>,
  discounts: Discount[],
): Price {
  const name = normalize(reasonName(previous.reason));
  const discount = discounts.find(
    (item) => item.isActive && normalize(item.name) === name,
  );
  return {
    ...withPercent(price, previous.percent),
    discountId: discount?.id ?? null,
  };
}

/** El monto que más se repite: el del plan, aunque algún mes sea distinto. */
export function commonPrice(prices: Price[]): Price | undefined {
  const counts = new Map<string, number>();
  let common: Price | undefined;
  let most = 0;
  for (const price of prices) {
    const key = `${price.listAmount}/${price.discountId}/${price.amount}`;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if (count > most) [common, most] = [price, count];
  }
  return common;
}

export const monthName = (month: number) =>
  new Intl.DateTimeFormat("es-CL", { month: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2027, month - 1, 1)),
  );

export interface BillingTerms {
  /** Normal - descuentos = a cobrar. */
  listAmount: number;
  discountAmount: number;
  billedAmount: number;
  items: Array<{
    name: string;
    /** Menor y mayor porcentaje, por si un mes se ajustó aparte. */
    percents: [number, number];
    count: number;
    amount: number;
  }>;
}

/** Cuánto se rebajó y por qué, en los cargos vigentes de un alumno. */
export function billingTerms(
  charges: Array<Pick<Charge, "amount" | "status" | "pricing">>,
): BillingTerms {
  const terms: BillingTerms = {
    listAmount: 0,
    discountAmount: 0,
    billedAmount: 0,
    items: [],
  };
  for (const { amount, status, pricing } of charges) {
    if (status === "CANCELLED") continue;
    terms.billedAmount += amount;
    terms.listAmount += pricing?.listAmount ?? amount;
    if (!pricing) continue;
    const { name, percent, discountAmount } = pricing;
    terms.discountAmount += discountAmount;
    let item = terms.items.find((entry) => entry.name === name);
    if (!item) {
      item = { name, percents: [percent, percent], count: 0, amount: 0 };
      terms.items.push(item);
    }
    item.percents = [
      Math.min(item.percents[0], percent),
      Math.max(item.percents[1], percent),
    ];
    item.count += 1;
    item.amount += discountAmount;
  }
  return terms;
}

/** `15%` o `10% a 15%`. */
export function percentRange([min, max]: [number, number]): string {
  return min === max
    ? formatPercent(max)
    : `${formatPercent(min)} a ${formatPercent(max)}`;
}
