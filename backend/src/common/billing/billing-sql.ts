import { Prisma } from '@prisma/client';

import { isEnrollmentConcept } from '../../charges/enrollment-concept';
import { addMonths, monthRange } from './payment-day';

/**
 * One definition of the money figures (ADR-0036). Inicio, Reportes, Conceptos
 * and Dirección read them from here, so they always agree. Aliases: charges = c,
 * enrollments = e, students = s, payments = p. Every value is a parameter.
 */

/**
 * Fecha civil de "hoy" en Chile para el instante inyectado (ADR-0031 §2).
 * Equivale a `(now() AT TIME ZONE 'America/Santiago')::date`, con el instante
 * del reloj inyectable en lugar de now() para que las pruebas lo controlen.
 */
export function todayInChile(asOf: Date): Prisma.Sql {
  return Prisma.sql`((${asOf.toISOString()}::timestamptz) AT TIME ZONE 'America/Santiago')::date`;
}

/**
 * Predicado ÚNICO de morosidad canónica sobre `charges c`. "dueDate" es
 * `timestamp without time zone` (medianoche del día civil): NUNCA se le aplica
 * AT TIME ZONE; solo se castea a date.
 */
export function overdueCharge(asOf: Date): Prisma.Sql {
  return Prisma.sql`(
    c."deletedAt" IS NULL
    AND c.status NOT IN ('CANCELLED', 'PAID')
    AND c."dueDate"::date < ${todayInChile(asOf)}
    AND (c.amount - c."paidAmount") > 0
  )`;
}

/** `null` only for a super admin without a chosen school. */
export type TenantScope = string | null;

const inTenant = (alias: 'c' | 'p', tenantId: TenantScope) =>
  tenantId === null
    ? Prisma.sql`TRUE`
    : alias === 'c'
      ? Prisma.sql`c."tenantId" = ${tenantId}`
      : Prisma.sql`p."tenantId" = ${tenantId}`;

const inYear = (academicYearId?: number) =>
  academicYearId === undefined
    ? Prisma.sql`TRUE`
    : Prisma.sql`e."academicYearId" = ${academicYearId}`;

/** The enrollment is current: withdrawn and deleted students owe nothing. */
export const CURRENT_ENROLLMENT = Prisma.sql`(e.status = 'ACTIVE' AND s."deletedAt" IS NULL)`;

/**
 * Money of one school year, or of all of them (ADR-0031, ADR-0032): charges of
 * current students plus what withdrawn ones already paid. Use it with
 * `BILLED_AMOUNT`, so their unpaid balance does not count. Ends in WHERE.
 */
export function revenueCharges(
  tenantId: TenantScope,
  academicYearId?: number,
): Prisma.Sql {
  return Prisma.sql`
    FROM charges c
    JOIN enrollments e ON e.id = c."enrollmentId" AND e."tenantId" = c."tenantId"
    JOIN students s ON s.id = e."studentId" AND s."tenantId" = e."tenantId"
    WHERE ${inTenant('c', tenantId)}
      AND ${inYear(academicYearId)}
      AND (${CURRENT_ENROLLMENT} OR c."paidAmount" > 0)
      AND c.status <> 'CANCELLED'
      AND c."deletedAt" IS NULL`;
}

/** Billed amount of a charge; for a withdrawn student, only what was paid. */
export const BILLED_AMOUNT = Prisma.sql`(CASE WHEN ${CURRENT_ENROLLMENT} THEN c.amount ELSE c."paidAmount" END)`;

/** Overdue charge of a current student. */
export function currentOverdue(asOf: Date): Prisma.Sql {
  return Prisma.sql`(${CURRENT_ENROLLMENT} AND ${overdueCharge(asOf)})`;
}

/** Same rule as `paymentDay`: 00:00 UTC is a registered day, the rest an instant. */
export const PAYMENT_DAY = Prisma.sql`(CASE
  WHEN p."paymentDate"::time = '00:00' THEN p."paymentDate"::date
  ELSE (p."paymentDate" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Santiago')::date END)`;

/**
 * Money received. For one year, the payments of its charges, whatever their
 * date; without a year, every payment, also those without a charge.
 */
export function receivedPayments(
  tenantId: TenantScope,
  academicYearId?: number,
): Prisma.Sql {
  return Prisma.sql`
    FROM payments p
    LEFT JOIN charges c ON c.id = p."chargeId" AND c."tenantId" = p."tenantId"
    LEFT JOIN enrollments e ON e.id = c."enrollmentId" AND e."tenantId" = c."tenantId"
    LEFT JOIN payment_groups g ON g.id = p."paymentGroupId"
    WHERE ${inTenant('p', tenantId)}
      AND ${inYear(academicYearId)}
      AND p."deletedAt" IS NULL
      AND (p."paymentGroupId" IS NULL OR g."deletedAt" IS NULL)`;
}

export type MonthlyIncome = { month: string; total: number; count: number };

/** Payments grouped by the month they were received; months without any, omitted. */
export function incomeByMonth(
  client: Prisma.TransactionClient,
  tenantId: TenantScope,
  academicYearId?: number,
): Promise<MonthlyIncome[]> {
  return client.$queryRaw<MonthlyIncome[]>(Prisma.sql`
    SELECT to_char(${PAYMENT_DAY}, 'YYYY-MM') AS month,
           SUM(p.amount)::float8 AS total,
           COUNT(p.id)::int AS count
    ${receivedPayments(tenantId, academicYearId)}
    GROUP BY 1
    ORDER BY 1`);
}

export const incomeOf = (
  income: MonthlyIncome[],
  month: string,
): MonthlyIncome =>
  income.find((item) => item.month === month) ?? { month, total: 0, count: 0 };

/** Every month from the first to the last one, with zeros. */
export function fillMonths(
  income: MonthlyIncome[],
  from: string,
  to: string,
): MonthlyIncome[] {
  return monthRange(from, to).map((month) => incomeOf(income, month));
}

/**
 * Months of a school year: its twelve months, and also those before or after
 * them in which the year received money.
 */
export function yearIncome(
  income: MonthlyIncome[],
  startMonth: string,
): MonthlyIncome[] {
  const end = addMonths(startMonth, 11);
  const first = income[0]?.month ?? startMonth;
  const last = income.at(-1)?.month ?? end;
  return fillMonths(
    income,
    first < startMonth ? first : startMonth,
    last > end ? last : end,
  );
}

/**
 * Enrollment fees, by their mark or by their concept: the ones of 2026 do not
 * have the mark.
 */
export async function enrollmentFeeCharge(
  client: Prisma.TransactionClient,
  tenantId: TenantScope,
): Promise<Prisma.Sql> {
  const concepts = await client.paymentConcept.findMany({
    where: tenantId === null ? {} : { tenantId },
    select: { id: true, name: true },
  });
  const ids = concepts
    .filter(({ name }) => isEnrollmentConcept(name))
    .map(({ id }) => id);
  return Prisma.sql`(c."isEnrollmentFee" OR c."conceptId" = ANY(${ids}::int[]))`;
}
