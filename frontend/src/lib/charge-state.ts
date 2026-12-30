import type { Charge } from "./api";
import { civilDay, todayInChile } from "./chile-date";
import { formatCLP } from "./currency-utils";
import { chargeBalance } from "./payment-allocation";

export interface ChargeState {
  label: string;
  variant: "success" | "destructive" | "warning" | "secondary";
  settled: boolean;
  overdue: boolean;
}

/** Estado de una cuota para mostrar: un abono se ve aunque esté vencida. */
export function chargeState(
  charge: Pick<Charge, "amount" | "paidAmount" | "dueDate" | "status">,
  today = todayInChile(),
): ChargeState {
  const state = (
    label: string,
    variant: ChargeState["variant"],
    overdue = false,
    settled = false,
  ): ChargeState => ({ label, variant, settled, overdue });
  if (charge.status === "CANCELLED") return state("Anulada", "secondary");
  if (charge.amount === 0) return state("Cubierta", "success", false, true);
  if (charge.status === "PAID" || chargeBalance(charge) === 0)
    return state("Pagada", "success", false, true);
  const partial = charge.paidAmount > 0;
  if (charge.status === "OVERDUE" || civilDay(charge.dueDate) < today)
    return state(partial ? "Vencida con abono" : "Vencida", "destructive", true);
  return partial ? state("Abonada", "warning") : state("Pendiente", "secondary");
}

/** `Abonado $100.000 de $240.000, saldo $140.000`; vacío si no hay abono. */
export function partialPaymentText(
  charge: Pick<Charge, "amount" | "paidAmount" | "status">,
): string {
  const balance = chargeBalance(charge);
  return charge.status !== "CANCELLED" && charge.paidAmount > 0 && balance > 0
    ? `Abonado ${formatCLP(charge.paidAmount)} de ${formatCLP(charge.amount)}, saldo ${formatCLP(balance)}`
    : "";
}

/** «Matrícula 2027» ya dice el año: no se repite. */
export function conceptWithYear(name: string, yearLabel?: string): string {
  return !yearLabel || name.includes(yearLabel) ? name : `${name} ${yearLabel}`;
}
