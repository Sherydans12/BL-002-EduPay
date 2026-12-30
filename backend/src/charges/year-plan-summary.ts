import { Prisma } from '@prisma/client';

import { compareCourseNames } from '../common/courses/course-order';
import { isEnrollmentConcept } from './enrollment-concept';
import { PROMOTION_NAME, UNNAMED_DISCOUNT } from './charge-pricing';

export type PlanCoverage = {
  /** Students with an ACTIVE enrollment in the year. */
  students: number;
  /** Have monthly charges, the annual prepayment included. */
  withPlan: number;
  /** Paid the whole year with the promotion. */
  prepaid: number;
  /** Pay less than the normal amount for another reason. */
  discounted: number;
  /** Still without monthly charges. */
  pending: number;
};

export type DiscountUsage = {
  /** Null for the promotion. */
  discountId: number | null;
  name: string;
  isPromotion: boolean;
  students: number;
  amount: number;
};

export type YearPlanSummary = {
  coverage: PlanCoverage;
  courses: Array<
    PlanCoverage & {
      courseId: number;
      canonicalCourseId: string | null;
      name: string;
    }
  >;
  /** Enrollment fees and monthly charges: normal - discounts = billed. */
  amounts: { list: number; discount: number; billed: number };
  discounts: DiscountUsage[];
};

const emptyCoverage = (): PlanCoverage => ({
  students: 0,
  withPlan: 0,
  prepaid: 0,
  discounted: 0,
  pending: 0,
});

/** A charge other than the enrollment fee is a monthly charge. */
export function isMonthlyCharge(charge: {
  isEnrollmentFee: boolean;
  concept: { name: string };
}): boolean {
  return !charge.isEnrollmentFee && !isEnrollmentConcept(charge.concept.name);
}

/** What a charge would cost without its discount; the same as `chargePricing`. */
const LIST_AMOUNT = Prisma.sql`GREATEST(c.amount, CASE
  WHEN ap.id IS NULL THEN COALESCE(c."listAmount", c.amount)
  WHEN c."isEnrollmentFee" THEN ap."enrollmentFeeAmount"
  ELSE ap."monthlyAmount" END)`;

/**
 * Who already has monthly charges and which discounts the year grants. Setup,
 * Inicio, Conceptos and Dirección share it, so they always show the same.
 * Aggregates in SQL and takes an explicit `tenantId`, as ADR-0031 requires.
 */
export async function yearPlanSummary(
  client: Prisma.TransactionClient,
  tenantId: string,
  academicYearId: number,
): Promise<YearPlanSummary> {
  const [courses, concepts] = await Promise.all([
    client.course.findMany({
      where: { tenantId, academicYearId, deletedAt: null },
      select: { id: true, canonicalCourseId: true, name: true },
    }),
    client.paymentConcept.findMany({
      where: { tenantId },
      select: { id: true, name: true },
    }),
  ]);
  const enrollmentConceptIds = concepts
    .filter(({ name }) => isEnrollmentConcept(name))
    .map(({ id }) => id);

  const enrolled = Prisma.sql`
    FROM enrollments e
    JOIN students s ON s.id = e."studentId" AND s."tenantId" = e."tenantId" AND s."deletedAt" IS NULL
    LEFT JOIN charges c ON c."enrollmentId" = e.id AND c."tenantId" = e."tenantId"
      AND c."deletedAt" IS NULL AND c.status <> 'CANCELLED'
    LEFT JOIN annual_prepayments ap ON ap.id = c."prepaymentId" AND ap."tenantId" = c."tenantId"
    WHERE e."tenantId" = ${tenantId} AND e."academicYearId" = ${academicYearId} AND e.status = 'ACTIVE'`;

  const [coverageRows, amountRows] = await Promise.all([
    client.$queryRaw<
      Array<Omit<PlanCoverage, 'pending'> & { courseId: number }>
    >(Prisma.sql`
      SELECT t."courseId",
             COUNT(*)::int AS students,
             (COUNT(*) FILTER (WHERE t.with_plan))::int AS "withPlan",
             (COUNT(*) FILTER (WHERE t.prepaid))::int AS prepaid,
             (COUNT(*) FILTER (WHERE t.discounted))::int AS discounted
      FROM (
        SELECT e.id, e."courseId",
               COALESCE(BOOL_OR(NOT c."isEnrollmentFee" AND c."conceptId" <> ALL(${enrollmentConceptIds}::int[])), false) AS with_plan,
               COALESCE(BOOL_OR(ap.id IS NOT NULL), false) AS prepaid,
               COALESCE(BOOL_OR(ap.id IS NULL AND ${LIST_AMOUNT} > c.amount), false) AS discounted
        ${enrolled}
        GROUP BY e.id
      ) t
      GROUP BY t."courseId"`),
    // One row per reason, and one with the charges billed at the normal amount.
    client.$queryRaw<
      Array<{
        discountId: number | null;
        name: string | null;
        isPromotion: boolean;
        reduced: boolean;
        students: number;
        list: number;
        billed: number;
      }>
    >(Prisma.sql`
      SELECT t."discountId", d.name, t."isPromotion", t.reduced,
             COUNT(DISTINCT t.enrollment)::int AS students,
             SUM(t.list)::float8 AS list,
             SUM(t.billed)::float8 AS billed
      FROM (
        SELECT e.id AS enrollment,
               ${LIST_AMOUNT} AS list,
               c.amount AS billed,
               ${LIST_AMOUNT} > c.amount AS reduced,
               ap.id IS NOT NULL AND ${LIST_AMOUNT} > c.amount AS "isPromotion",
               CASE WHEN ap.id IS NULL AND ${LIST_AMOUNT} > c.amount THEN c."discountId" END AS "discountId"
        ${enrolled} AND c.id IS NOT NULL
      ) t
      LEFT JOIN discounts d ON d.id = t."discountId" AND d."tenantId" = ${tenantId}
      GROUP BY t."discountId", d.name, t."isPromotion", t.reduced`),
  ]);

  const coverage = emptyCoverage();
  const byCourse = new Map(
    courses.map((course) => [course.id, emptyCoverage()]),
  );
  for (const { courseId, ...row } of coverageRows)
    for (const group of [coverage, byCourse.get(courseId)]) {
      if (!group) continue;
      group.students += row.students;
      group.withPlan += row.withPlan;
      group.prepaid += row.prepaid;
      group.discounted += row.discounted;
      group.pending += row.students - row.withPlan;
    }

  const sum = (pick: (row: (typeof amountRows)[number]) => number) =>
    amountRows.reduce((total, row) => total + pick(row), 0);
  const list = sum((row) => row.list);
  const billed = sum((row) => row.billed);

  return {
    coverage,
    courses: courses
      .sort((a, b) => compareCourseNames(a.name, b.name))
      .map(({ id, canonicalCourseId, name }) => ({
        courseId: id,
        canonicalCourseId,
        name,
        ...byCourse.get(id)!,
      })),
    amounts: { list, discount: list - billed, billed },
    discounts: amountRows
      .filter(({ reduced }) => reduced)
      .map((row) => ({
        discountId: row.discountId,
        name: row.isPromotion ? PROMOTION_NAME : (row.name ?? UNNAMED_DISCOUNT),
        isPromotion: row.isPromotion,
        students: row.students,
        amount: row.list - row.billed,
      }))
      .sort((a, b) => b.amount - a.amount),
  };
}
