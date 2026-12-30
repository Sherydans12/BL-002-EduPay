import { ConflictException } from '@nestjs/common';
import { ChargeStatus, Prisma } from '@prisma/client';

import { lockCharges } from '../charges/charge-lock';

/**
 * Locks what voiding a payment touches: its charges and, when it paid an
 * annual prepayment, the enrollment fee that the promotion covered.
 */
export async function lockGroupCharges(
  tx: Prisma.TransactionClient,
  groupId: number,
  chargeIds: Array<number | null>,
): Promise<void> {
  const linked = await tx.charge.findMany({
    where: { prepayment: { is: { paymentGroupId: groupId } } },
    select: { id: true },
  });
  await lockCharges(tx, [...chargeIds, ...linked.map(({ id }) => id)]);
}

/**
 * Undoes the promotions paid by a voided group (ADR-0034): removes the ten
 * charges, restores the ones they replaced and makes a covered enrollment fee
 * payable again.
 */
export async function revokePrepayments(
  tx: Prisma.TransactionClient,
  groupId: number,
  chargeIds: Array<number | null>,
  actor: { id: string; name: string },
  revokedAt: Date,
): Promise<void> {
  const credited = await tx.charge.findFirst({
    where: {
      id: { in: chargeIds.filter((id): id is number => id !== null) },
      prepayment: { is: { paymentGroupId: { not: groupId } } },
    },
    select: { id: true },
  });
  if (credited) {
    throw new ConflictException(
      'Esta matrícula se descontó en la promoción Año completo por adelantado. Anula primero el pago de la promoción.',
    );
  }

  const prepayments = await tx.annualPrepayment.findMany({
    where: { paymentGroupId: groupId, revokedAt: null },
    select: {
      id: true,
      enrollmentFeeAmount: true,
      enrollmentFeeCredited: true,
    },
  });
  for (const prepayment of prepayments) {
    // Unpaid monthly charges the promotion had replaced (ADR-0035).
    const replaced = await tx.charge.findMany({
      where: {
        prepaymentId: prepayment.id,
        isEnrollmentFee: false,
        deletedAt: { not: null },
      },
      select: { id: true },
    });
    await tx.charge.updateMany({
      where: {
        prepaymentId: prepayment.id,
        isEnrollmentFee: false,
        deletedAt: null,
      },
      data: { deletedAt: revokedAt },
    });
    await tx.charge.updateMany({
      where: { id: { in: replaced.map(({ id }) => id) } },
      data: { deletedAt: null, prepaymentId: null },
    });
    await tx.charge.updateMany({
      where: { prepaymentId: prepayment.id, isEnrollmentFee: true },
      data: {
        prepaymentId: null,
        ...(prepayment.enrollmentFeeCredited
          ? {}
          : {
              amount: prepayment.enrollmentFeeAmount,
              paidAmount: 0,
              status: ChargeStatus.PENDING,
            }),
      },
    });
    await tx.annualPrepayment.update({
      where: { id: prepayment.id },
      data: { revokedAt, revokedById: actor.id, revokedByName: actor.name },
    });
  }
}
