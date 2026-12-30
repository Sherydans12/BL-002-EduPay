import { ChargeStatus } from '@prisma/client';

import { todayInChile } from '../common/today-in-chile';

/**
 * Status of a charge after its payments, amount or due date change. The daily
 * process moves unpaid charges to OVERDUE and reminds the family once, so an
 * overdue charge stays there while it has debt: going back to PARTIALLY_PAID
 * would send the same reminder again after every partial payment (ADR-0037).
 */
export function chargeStatus(
  charge: { amount: number; status: ChargeStatus; dueDate: Date },
  paidAmount: number,
): ChargeStatus {
  // A cancelled charge never becomes debt again (ADR-0032).
  if (charge.status === ChargeStatus.CANCELLED) return ChargeStatus.CANCELLED;
  if (paidAmount >= charge.amount) return ChargeStatus.PAID;
  if (
    charge.status === ChargeStatus.OVERDUE &&
    charge.dueDate < new Date(todayInChile())
  )
    return ChargeStatus.OVERDUE;
  return paidAmount > 0 ? ChargeStatus.PARTIALLY_PAID : ChargeStatus.PENDING;
}
