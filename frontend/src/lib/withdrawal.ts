import type { WithdrawalCharge } from "./api";

/** Impagas que se pueden anular; con `after`, solo las que vencen después. */
export function selectableChargeIds(
  charges: WithdrawalCharge[],
  after?: string,
): number[] {
  return charges
    .filter(
      (charge) => charge.cancellable && (!after || charge.dueDate > after),
    )
    .map((charge) => charge.id);
}

export function withdrawalTotals(
  charges: WithdrawalCharge[],
  selected: ReadonlySet<number>,
) {
  const debt = charges.reduce((total, { balance }) => total + balance, 0);
  const cancelled = charges.reduce(
    (total, { id, balance }) => total + (selected.has(id) ? balance : 0),
    0,
  );
  return { cancelled, remaining: debt - cancelled };
}

/** Fecha civil `YYYY-MM-DD` como `DD-MM-YYYY`, sin pasar por zona horaria. */
export function formatCivilDate(value: string): string {
  return value.slice(0, 10).split("-").reverse().join("-");
}
