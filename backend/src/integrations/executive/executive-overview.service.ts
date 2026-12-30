import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  yearPlanSummary,
  type PlanCoverage,
} from '../../charges/year-plan-summary';
import { PrismaService } from '../../prisma/prisma.service';
import {
  decodeCursor,
  encodeCursor,
  filterFingerprint,
  isBoundedText,
} from './executive-cursor';
import {
  BILLED_AMOUNT,
  overdueCharge,
  todayInChile,
  toCalendarDate,
  yearCharges,
  yearPayments,
  yearRevenueCharges,
} from './executive-sql';
import { ExecutiveScopeService } from './executive-scope.service';
import type { ExecutivePrincipal } from './executive.types';

const round2 = (value: number): number => Math.round(value * 100) / 100;
const rate = (collected: number, expected: number): number =>
  expected > 0 ? round2((collected / expected) * 100) : 0;

type Breakdown = {
  expected: number;
  collected: number;
  overdue: number;
  pending: number;
};

/** Alumnos con y sin mensualidades emitidas (ADR-0035). */
const monthlyPlan = (coverage: PlanCoverage) => ({
  studentsWithPlan: coverage.withPlan,
  studentsPending: coverage.pending,
  studentsPrepaid: coverage.prepaid,
  studentsWithDiscount: coverage.discounted,
});

/** Fecha civil de Chile (YYYY-MM-DD) de un instante; solo para isInstitutional. */
function chileDate(instant: Date): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Santiago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

/** academic-years, dashboard y enrollment-summary (100 % SQL agregado). */
@Injectable()
export class ExecutiveOverviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: ExecutiveScopeService,
  ) {}

  async academicYears(principal: ExecutivePrincipal | undefined) {
    const tenantId = this.scope.tenantOf(principal);
    const years = await this.prisma.academicYear.findMany({
      where: { tenantId },
      orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
      take: 100,
      select: {
        id: true,
        canonicalAcademicYearId: true,
        label: true,
        startDate: true,
        endDate: true,
        status: true,
      },
    });
    const today = chileDate(this.scope.asOf());
    const institution =
      years.find(
        ({ status, startDate }) =>
          status === 'ACTIVE' && toCalendarDate(startDate) <= today,
      ) ?? years.find(({ status }) => status === 'ACTIVE');

    return {
      items: years.map((year) => ({
        id: year.id,
        canonicalAcademicYearId: year.canonicalAcademicYearId,
        label: year.label,
        startDate: toCalendarDate(year.startDate),
        endDate: toCalendarDate(year.endDate),
        status: year.status,
        isInstitutional: year.id === institution?.id,
      })),
    };
  }

  async dashboard(
    principal: ExecutivePrincipal | undefined,
    canonicalAcademicYearId: string,
  ) {
    const tenantId = this.scope.tenantOf(principal);
    const year = await this.scope.requireYear(
      tenantId,
      canonicalAcademicYearId,
    );
    const asOf = this.scope.asOf();
    const charges = yearCharges(tenantId, year.id);
    const payments = yearPayments(tenantId, year.id);
    const revenue = yearRevenueCharges(tenantId, year.id);
    // La deuda sigue siendo solo de matrículas ACTIVE.
    const overdue = Prisma.sql`(e.status = 'ACTIVE' AND ${overdueCharge(asOf)})`;
    const today = todayInChile(asOf);
    const startDate = toCalendarDate(year.startDate);

    const [
      [calendar],
      [people],
      [kpi],
      breakdownRows,
      [matricula],
      byMonth,
      [paid],
      projection,
      courses,
      plan,
    ] = await Promise.all([
      this.prisma.$queryRaw<{ as_of: string }[]>(Prisma.sql`
        SELECT to_char(${today}, 'YYYY-MM-DD') AS as_of`),
      this.prisma.$queryRaw<{ students: number; courses: number }[]>(Prisma.sql`
        SELECT
          (SELECT COUNT(*) FROM enrollments e
             JOIN students s ON s.id = e."studentId" AND s."tenantId" = e."tenantId" AND s."deletedAt" IS NULL
            WHERE e."tenantId" = ${tenantId} AND e."academicYearId" = ${year.id} AND e.status = 'ACTIVE')::int AS students,
          (SELECT COUNT(*) FROM courses co
            WHERE co."tenantId" = ${tenantId} AND co."academicYearId" = ${year.id} AND co."deletedAt" IS NULL)::int AS courses`),
      this.prisma.$queryRaw<
        {
          expected: number;
          collected: number;
          overdue_debt: number;
          overdue_students: number;
        }[]
      >(Prisma.sql`
        SELECT
          COALESCE(SUM(${BILLED_AMOUNT}) FILTER (WHERE c.status <> 'CANCELLED'), 0)::float8 AS expected,
          COALESCE(SUM(c."paidAmount") FILTER (WHERE c.status <> 'CANCELLED'), 0)::float8 AS collected,
          COALESCE(SUM(c.amount - c."paidAmount") FILTER (WHERE ${overdue}), 0)::float8 AS overdue_debt,
          (COUNT(DISTINCT e."studentId") FILTER (WHERE ${overdue}))::int AS overdue_students
        ${revenue}`),
      this.prisma.$queryRaw<(Breakdown & { is_fee: boolean })[]>(Prisma.sql`
        SELECT
          c."isEnrollmentFee" AS is_fee,
          COALESCE(SUM(${BILLED_AMOUNT}), 0)::float8 AS expected,
          COALESCE(SUM(c."paidAmount"), 0)::float8 AS collected,
          COALESCE(SUM(c.amount - c."paidAmount") FILTER (WHERE ${overdue}), 0)::float8 AS overdue,
          COALESCE(SUM(GREATEST(${BILLED_AMOUNT} - c."paidAmount", 0)) FILTER (WHERE NOT ${overdue}), 0)::float8 AS pending
        ${revenue}
          AND c.status <> 'CANCELLED'
        GROUP BY c."isEnrollmentFee"`),
      this.prisma.$queryRaw<{ issued: number; paid: number }[]>(Prisma.sql`
        SELECT
          COUNT(*)::int AS issued,
          (COUNT(*) FILTER (WHERE (t.expected > 0 OR t.covered) AND t.collected >= t.expected))::int AS paid
        FROM (
          SELECT e."studentId", SUM(c.amount) AS expected, SUM(c."paidAmount") AS collected,
                 BOOL_OR(c."prepaymentId" IS NOT NULL) AS covered
          ${charges}
            AND c."isEnrollmentFee"
            AND c.status <> 'CANCELLED'
          GROUP BY e."studentId"
        ) t`),
      this.prisma.$queryRaw<
        { month: string; total: number; count: number }[]
      >(Prisma.sql`
        WITH months AS (
          SELECT generate_series(
            date_trunc('month', ${startDate}::date),
            date_trunc('month', ${startDate}::date) + interval '11 months',
            interval '1 month'
          )::date AS month_start
        ),
        paid AS (
          SELECT date_trunc('month', p."paymentDate")::date AS month_start,
                 SUM(p.amount) AS total, COUNT(p.id) AS count
          ${payments}
          GROUP BY 1
        )
        SELECT to_char(m.month_start, 'YYYY-MM') AS month,
               COALESCE(paid.total, 0)::float8 AS total,
               COALESCE(paid.count, 0)::int AS count
        FROM months m LEFT JOIN paid ON paid.month_start = m.month_start
        ORDER BY m.month_start`),
      this.prisma.$queryRaw<
        { this_month: number; previous_month: number }[]
      >(Prisma.sql`
        SELECT
          COALESCE(SUM(p.amount) FILTER (
            WHERE p."paymentDate"::date >= date_trunc('month', ${today})::date
              AND p."paymentDate"::date < (date_trunc('month', ${today}) + interval '1 month')::date
          ), 0)::float8 AS this_month,
          COALESCE(SUM(p.amount) FILTER (
            WHERE p."paymentDate"::date >= (date_trunc('month', ${today}) - interval '1 month')::date
              AND p."paymentDate"::date < date_trunc('month', ${today})::date
          ), 0)::float8 AS previous_month
        ${payments}`),
      this.prisma.$queryRaw<
        { outcome: string | null; total: number }[]
      >(Prisma.sql`
        SELECT "writeOutcome" AS outcome, COUNT(*)::int AS total
        FROM academic_financial_projections
        WHERE "tenantId" = ${tenantId}
          AND "academicYearId" = ${canonicalAcademicYearId}::uuid
          AND operation <> 'TOMBSTONE'
          AND "enrollmentStatus" = 'ACTIVE'
          AND "writeOutcome" IS NOT NULL
        GROUP BY "writeOutcome"`),
      this.prisma.$queryRaw<
        {
          canonical_course_id: string | null;
          name: string;
          students: number;
          expected: number;
          collected: number;
          overdue_debt: number;
          overdue_students: number;
        }[]
      >(Prisma.sql`
        SELECT co."canonicalCourseId" AS canonical_course_id,
               co.name,
               COALESCE(en.students, 0)::int AS students,
               COALESCE(ch.expected, 0)::float8 AS expected,
               COALESCE(ch.collected, 0)::float8 AS collected,
               COALESCE(ch.overdue_debt, 0)::float8 AS overdue_debt,
               COALESCE(ch.overdue_students, 0)::int AS overdue_students
        FROM courses co
        LEFT JOIN (
          SELECT e."courseId", COUNT(*) AS students
          FROM enrollments e
          JOIN students s ON s.id = e."studentId" AND s."tenantId" = e."tenantId" AND s."deletedAt" IS NULL
          WHERE e."tenantId" = ${tenantId} AND e."academicYearId" = ${year.id} AND e.status = 'ACTIVE'
          GROUP BY e."courseId"
        ) en ON en."courseId" = co.id
        LEFT JOIN (
          SELECT e."courseId",
                 SUM(${BILLED_AMOUNT}) FILTER (WHERE c.status <> 'CANCELLED') AS expected,
                 SUM(c."paidAmount") FILTER (WHERE c.status <> 'CANCELLED') AS collected,
                 SUM(c.amount - c."paidAmount") FILTER (WHERE ${overdue}) AS overdue_debt,
                 COUNT(DISTINCT e."studentId") FILTER (WHERE ${overdue}) AS overdue_students
          ${revenue}
          GROUP BY e."courseId"
        ) ch ON ch."courseId" = co.id
        WHERE co."tenantId" = ${tenantId}
          AND co."academicYearId" = ${year.id}
          AND co."deletedAt" IS NULL
        ORDER BY co.name, co.id`),
      yearPlanSummary(this.prisma, tenantId, year.id),
    ]);

    const fee = breakdownRows.find((row) => row.is_fee);
    const monthly = breakdownRows.find((row) => !row.is_fee);
    const outcome = (name: string) =>
      projection.find((row) => row.outcome === name)?.total ?? 0;
    const breakdown = (row: Breakdown | undefined): Breakdown => ({
      expected: row?.expected ?? 0,
      collected: row?.collected ?? 0,
      overdue: row?.overdue ?? 0,
      pending: row?.pending ?? 0,
    });

    return {
      canonicalAcademicYearId,
      label: year.label,
      asOfDate: calendar.as_of,
      kpis: {
        activeStudents: people.students,
        activeCourses: people.courses,
        expectedRevenue: kpi.expected,
        collectedRevenue: kpi.collected,
        collectedThisMonth: paid.this_month,
        collectedPreviousMonth: paid.previous_month,
        overdueDebt: kpi.overdue_debt,
        overdueStudentsCount: kpi.overdue_students,
        collectionRate: rate(kpi.collected, kpi.expected),
      },
      projectionIntake: {
        applied: outcome('APPLIED'),
        pendingIntake: outcome('PENDING_INTAKE'),
        conflict: outcome('CONFLICT'),
        skipped: outcome('SKIPPED'),
      },
      matriculaBreakdown: {
        ...breakdown(fee),
        studentsIssued: matricula?.issued ?? 0,
        studentsPaid: matricula?.paid ?? 0,
      },
      mensualidadesBreakdown: breakdown(monthly),
      monthlyPlan: monthlyPlan(plan.coverage),
      /** Matrícula y mensualidades: normal - descuentos = emitido. */
      discounts: {
        listAmount: plan.amounts.list,
        discountAmount: plan.amounts.discount,
        billedAmount: plan.amounts.billed,
        items: plan.discounts.map(
          ({ name, isPromotion, students, amount }) => ({
            name,
            isPromotion,
            students,
            amount,
          }),
        ),
      },
      revenueByMonth: byMonth,
      courses: courses.map((course) => ({
        canonicalCourseId: course.canonical_course_id,
        courseName: course.name,
        activeStudents: course.students,
        expectedRevenue: course.expected,
        collectedRevenue: course.collected,
        overdueDebt: course.overdue_debt,
        overdueStudentsCount: course.overdue_students,
        collectionRate: rate(course.collected, course.expected),
      })),
    };
  }

  async enrollmentSummary(
    principal: ExecutivePrincipal | undefined,
    query: { canonicalAcademicYearId: string; cursor?: string; limit: number },
  ) {
    const tenantId = this.scope.tenantOf(principal);
    const year = await this.scope.requireYear(
      tenantId,
      query.canonicalAcademicYearId,
    );
    const asOf = this.scope.asOf();
    const overdue = overdueCharge(asOf);
    const fingerprint = filterFingerprint({
      kind: 'enrollment-summary',
      year: query.canonicalAcademicYearId,
    });
    const cursor = decodeCursor(query.cursor, fingerprint, isBoundedText);

    // Una fila por matrícula ACTIVE con su estado de matrícula (cargo isEnrollmentFee).
    const perEnrollment = Prisma.sql`
      SELECT e.id, e."courseId", e."financialSetup",
        COUNT(c.id) FILTER (WHERE c."isEnrollmentFee" AND c."deletedAt" IS NULL AND c.status <> 'CANCELLED') AS fee_count,
        COALESCE(SUM(c.amount) FILTER (WHERE c."isEnrollmentFee" AND c."deletedAt" IS NULL AND c.status <> 'CANCELLED'), 0) AS fee_amount,
        COALESCE(SUM(c."paidAmount") FILTER (WHERE c."isEnrollmentFee" AND c."deletedAt" IS NULL AND c.status <> 'CANCELLED'), 0) AS fee_paid,
        COALESCE(BOOL_OR(c."prepaymentId" IS NOT NULL) FILTER (WHERE c."isEnrollmentFee" AND c."deletedAt" IS NULL AND c.status <> 'CANCELLED'), false) AS fee_covered,
        COALESCE(BOOL_OR(${overdue}) FILTER (WHERE c."isEnrollmentFee"), false) AS fee_overdue
      FROM enrollments e
      JOIN students s ON s.id = e."studentId" AND s."tenantId" = e."tenantId" AND s."deletedAt" IS NULL
      LEFT JOIN charges c ON c."enrollmentId" = e.id AND c."tenantId" = e."tenantId"
      WHERE e."tenantId" = ${tenantId} AND e."academicYearId" = ${year.id} AND e.status = 'ACTIVE'
      GROUP BY e.id, e."courseId", e."financialSetup"`;

    const counters = Prisma.sql`
      COUNT(*)::int AS active,
      (COUNT(*) FILTER (WHERE x."financialSetup" = 'CONFIGURED'))::int AS configured,
      (COUNT(*) FILTER (WHERE x."financialSetup" = 'PENDING'))::int AS setup_pending,
      (COUNT(*) FILTER (WHERE x.fee_count > 0))::int AS issued,
      (COUNT(*) FILTER (WHERE x.fee_count > 0 AND (x.fee_amount > 0 OR x.fee_covered) AND x.fee_paid >= x.fee_amount))::int AS paid,
      (COUNT(*) FILTER (WHERE x.fee_overdue))::int AS overdue`;

    type Counters = {
      active: number;
      configured: number;
      setup_pending: number;
      issued: number;
      paid: number;
      overdue: number;
    };

    const [[totals], [projectionTotals], rows, plan] = await Promise.all([
      this.prisma.$queryRaw<Counters[]>(Prisma.sql`
        SELECT ${counters} FROM (${perEnrollment}) x`),
      this.prisma.$queryRaw<
        { pending_intake: number; conflict: number }[]
      >(Prisma.sql`
        SELECT
          (COUNT(*) FILTER (WHERE "writeOutcome" = 'PENDING_INTAKE'))::int AS pending_intake,
          (COUNT(*) FILTER (WHERE "writeOutcome" = 'CONFLICT'))::int AS conflict
        FROM academic_financial_projections
        WHERE "tenantId" = ${tenantId}
          AND "academicYearId" = ${query.canonicalAcademicYearId}::uuid
          AND operation <> 'TOMBSTONE'
          AND "enrollmentStatus" = 'ACTIVE'`),
      this.prisma.$queryRaw<
        (Counters & {
          id: number;
          sort_name: string;
          canonical_course_id: string | null;
          name: string;
          pending_intake: number;
          conflict: number;
        })[]
      >(Prisma.sql`
        SELECT co.id, co.name AS sort_name, co."canonicalCourseId" AS canonical_course_id, co.name,
               COALESCE(agg.active, 0)::int AS active,
               COALESCE(agg.configured, 0)::int AS configured,
               COALESCE(agg.setup_pending, 0)::int AS setup_pending,
               COALESCE(agg.issued, 0)::int AS issued,
               COALESCE(agg.paid, 0)::int AS paid,
               COALESCE(agg.overdue, 0)::int AS overdue,
               COALESCE(proj.pending_intake, 0)::int AS pending_intake,
               COALESCE(proj.conflict, 0)::int AS conflict
        FROM courses co
        LEFT JOIN (
          SELECT x."courseId", ${counters}
          FROM (${perEnrollment}) x
          GROUP BY x."courseId"
        ) agg ON agg."courseId" = co.id
        LEFT JOIN (
          SELECT "academicCourseId",
                 (COUNT(*) FILTER (WHERE "writeOutcome" = 'PENDING_INTAKE'))::int AS pending_intake,
                 (COUNT(*) FILTER (WHERE "writeOutcome" = 'CONFLICT'))::int AS conflict
          FROM academic_financial_projections
          WHERE "tenantId" = ${tenantId}
            AND "academicYearId" = ${query.canonicalAcademicYearId}::uuid
            AND operation <> 'TOMBSTONE'
            AND "enrollmentStatus" = 'ACTIVE'
          GROUP BY "academicCourseId"
        ) proj ON proj."academicCourseId" = co."canonicalCourseId"
        WHERE co."tenantId" = ${tenantId}
          AND co."academicYearId" = ${year.id}
          AND co."deletedAt" IS NULL
          ${cursor ? Prisma.sql`AND (co.name, co.id) > (${cursor.sort}, ${cursor.id})` : Prisma.empty}
        ORDER BY co.name, co.id
        LIMIT ${query.limit + 1}`),
      yearPlanSummary(this.prisma, tenantId, year.id),
    ]);
    const plans = new Map(plan.courses.map((row) => [row.courseId, row]));

    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    const item = (
      row: Counters & { pending_intake: number; conflict: number },
    ) => ({
      activeEnrollments: row.active,
      financialSetupConfigured: row.configured,
      financialSetupPending: row.setup_pending,
      enrollmentFeeIssued: row.issued,
      enrollmentFeePaid: row.paid,
      // Emitidas aún no pagadas por completo (incluye las vencidas).
      enrollmentFeePending: Math.max(row.issued - row.paid, 0),
      enrollmentFeeOverdue: row.overdue,
      pendingIntakeCount: row.pending_intake,
      conflictCount: row.conflict,
    });

    return {
      canonicalAcademicYearId: query.canonicalAcademicYearId,
      totals: {
        ...item({ ...totals, ...projectionTotals }),
        monthlyPlan: monthlyPlan(plan.coverage),
      },
      items: page.map((row) => ({
        canonicalCourseId: row.canonical_course_id,
        courseName: row.name,
        ...item(row),
        monthlyPlan: monthlyPlan(plans.get(row.id)!),
      })),
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor(fingerprint, last.sort_name, last.id)
          : null,
    };
  }
}
