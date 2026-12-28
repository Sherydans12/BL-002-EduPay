import { Prisma } from '@prisma/client';

/**
 * Locks the charges until the transaction ends (ADR-0033). Every path that
 * pays or voids a payment calls it before reading `paidAmount`, so a manual
 * payment and a Webpay confirmation of the same charge run one after the
 * other. Ordered by id to avoid deadlocks between payments that share charges.
 */
export async function lockCharges(
  tx: Prisma.TransactionClient,
  chargeIds: Array<number | null | undefined>,
): Promise<void> {
  const ids = [...new Set(chargeIds.filter((id): id is number => !!id))];
  if (ids.length === 0) return;
  await tx.$queryRaw`
    SELECT "id" FROM "charges"
    WHERE "id" IN (${Prisma.join(ids)})
    ORDER BY "id"
    FOR UPDATE`;
}
