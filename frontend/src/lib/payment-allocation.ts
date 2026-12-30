import type { Charge } from "./api";
import { civilDay } from "./chile-date";

type Debt = Pick<Charge, "amount" | "paidAmount" | "dueDate">;

export const chargeBalance = ({
  amount,
  paidAmount,
}: Pick<Charge, "amount" | "paidAmount">): number =>
  Math.max(amount - paidAmount, 0);

/**
 * Reparte lo que entregó el apoderado: primero la cuota que venció antes, y la
 * última puede quedar con saldo. `left` es lo que sobra sin deuda que cubrir.
 */
export function allocatePayment<T extends Debt>(
  charges: T[],
  received: number,
): { lines: Array<{ charge: T; amount: number }>; left: number } {
  let left = received;
  const lines: Array<{ charge: T; amount: number }> = [];
  for (const charge of charges
    .filter((item) => chargeBalance(item) > 0)
    .sort((a, b) => civilDay(a.dueDate).localeCompare(civilDay(b.dueDate)))) {
    if (left <= 0) break;
    const amount = Math.min(left, chargeBalance(charge));
    lines.push({ charge, amount });
    left -= amount;
  }
  return { lines, left };
}
