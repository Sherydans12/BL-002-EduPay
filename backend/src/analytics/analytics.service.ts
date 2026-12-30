import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import {
  paymentAcademicYearWhere,
  requireAcademicYear,
} from '../academic-years/academic-years.service';
import { yearPlanSummary } from '../charges/year-plan-summary';
import {
  BILLED_AMOUNT,
  CURRENT_ENROLLMENT,
  currentOverdue,
  enrollmentFeeCharge,
  fillMonths,
  incomeByMonth,
  incomeOf,
  receivedPayments,
  revenueCharges,
  yearIncome,
} from '../common/billing/billing-sql';
import { addMonths } from '../common/billing/payment-day';
import { todayInChile } from '../common/today-in-chile';
import { tenantContext } from '../core/tenant/tenant.context';
import { PrismaService } from '../prisma/prisma.service';

const MONTH_LABELS = [
  'Ene',
  'Feb',
  'Mar',
  'Abr',
  'May',
  'Jun',
  'Jul',
  'Ago',
  'Sep',
  'Oct',
  'Nov',
  'Dic',
];

/** `2026-12` → `Dic 26`. */
const monthLabel = (month: string) =>
  `${MONTH_LABELS[Number(month.slice(5, 7)) - 1]} ${month.slice(2, 4)}`;

const percent = (part: number, total: number) =>
  total > 0 ? Math.round((part / total) * 100) : 100;

@Injectable()
export class AnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Two different questions (ADR-0036): what the school year billed and
   * collected, whatever the date, and what money came in each month.
   */
  async getFinancialDashboard(academicYearId?: number) {
    const year =
      academicYearId === undefined
        ? undefined
        : await requireAcademicYear(this.prisma, academicYearId);
    const scope = tenantContext.getStore();
    const tenantId = year?.tenantId ?? scope?.tenantId ?? null;
    if (tenantId === null && !scope?.isSuperAdmin)
      throw new BadRequestException('Selecciona un colegio.');

    const month = todayInChile().slice(0, 7);
    const revenue = revenueCharges(tenantId, year?.id);
    const overdue = currentOverdue(new Date());
    const isFee = await enrollmentFeeCharge(this.prisma, tenantId);

    const [
      totalActiveStudents,
      totalCourses,
      totalsByKind,
      [debtors],
      [fees],
      income,
      totalIncome,
      [unassigned],
      courses,
      recentPayments,
      plan,
    ] = await Promise.all([
      this.prisma.student.count({
        where: {
          deletedAt: null,
          ...(year
            ? {
                tenantId: year.tenantId,
                enrollments: {
                  some: {
                    tenantId: year.tenantId,
                    academicYearId: year.id,
                    status: 'ACTIVE',
                  },
                },
              }
            : {
                status: 'ACTIVE',
                enrollments: { some: { status: 'ACTIVE' } },
              }),
        },
      }),
      this.prisma.course.count({
        where: {
          deletedAt: null,
          ...(year ? { tenantId: year.tenantId, academicYearId: year.id } : {}),
        },
      }),
      this.prisma.$queryRaw<
        Array<{
          isFee: boolean;
          expected: number;
          collected: number;
          overdue: number;
        }>
      >(Prisma.sql`
        SELECT ${isFee} AS "isFee",
               SUM(${BILLED_AMOUNT})::float8 AS expected,
               SUM(c."paidAmount")::float8 AS collected,
               COALESCE(SUM(c.amount - c."paidAmount") FILTER (WHERE ${overdue}), 0)::float8 AS overdue
        ${revenue}
        GROUP BY 1`),
      this.prisma.$queryRaw<Array<{ students: number }>>(Prisma.sql`
        SELECT COUNT(DISTINCT e."studentId")::int AS students
        ${revenue} AND ${overdue}`),
      this.prisma.$queryRaw<Array<{ issued: number; paid: number }>>(Prisma.sql`
        SELECT COUNT(*)::int AS issued,
               (COUNT(*) FILTER (WHERE t.collected >= t.expected AND (t.expected > 0 OR t.covered)))::int AS paid
        FROM (
          SELECT e.id,
                 SUM(c.amount) AS expected,
                 SUM(c."paidAmount") AS collected,
                 BOOL_OR(c."prepaymentId" IS NOT NULL) AS covered
          ${revenue} AND ${CURRENT_ENROLLMENT} AND ${isFee}
          GROUP BY e.id
        ) t`),
      incomeByMonth(this.prisma, tenantId, year?.id),
      incomeByMonth(this.prisma, tenantId),
      this.prisma.$queryRaw<Array<{ count: number; total: number }>>(Prisma.sql`
        SELECT COUNT(p.id)::int AS count, COALESCE(SUM(p.amount), 0)::float8 AS total
        ${receivedPayments(tenantId)} AND p."chargeId" IS NULL`),
      this.prisma.$queryRaw<
        Array<{
          courseId: number;
          courseName: string;
          yearLabel: string;
          totalStudents: number;
          expectedRevenue: number;
          collectedRevenue: number;
          overdueDebt: number;
        }>
      >(Prisma.sql`
        SELECT co.id AS "courseId", co.name AS "courseName", ay.label AS "yearLabel",
               (SELECT COUNT(*) FROM enrollments en
                 JOIN students st ON st.id = en."studentId" AND st."deletedAt" IS NULL
                WHERE en."courseId" = co.id AND en.status = 'ACTIVE')::int AS "totalStudents",
               t.expected AS "expectedRevenue",
               t.collected AS "collectedRevenue",
               t.overdue AS "overdueDebt"
        FROM (
          SELECT e."courseId",
                 SUM(${BILLED_AMOUNT})::float8 AS expected,
                 SUM(c."paidAmount")::float8 AS collected,
                 COALESCE(SUM(c.amount - c."paidAmount") FILTER (WHERE ${overdue}), 0)::float8 AS overdue
          ${revenue}
          GROUP BY e."courseId"
        ) t
        JOIN courses co ON co.id = t."courseId" AND co."deletedAt" IS NULL
        JOIN academic_years ay ON ay.id = co."academicYearId"
        ORDER BY t.collected DESC, co.id
        LIMIT 5`),
      this.prisma.payment.findMany({
        where: {
          ...(year ? paymentAcademicYearWhere(year) : {}),
          deletedAt: null,
          OR: [
            { paymentGroupId: null },
            { paymentGroup: { is: { deletedAt: null } } },
          ],
        },
        orderBy: [{ paymentDate: 'desc' }, { id: 'desc' }],
        take: 6,
        select: {
          id: true,
          amount: true,
          paymentDate: true,
          method: true,
          student: {
            select: { name: true, course: { select: { name: true } } },
          },
          payerName: true,
          charge: {
            select: {
              enrollment: { select: { course: { select: { name: true } } } },
            },
          },
        },
      }),
      // Without a year there is no single plan to complete.
      year ? yearPlanSummary(this.prisma, year.tenantId, year.id) : null,
    ]);

    const none = { expected: 0, collected: 0, overdue: 0 };
    const fee = totalsByKind.find((row) => row.isFee) ?? none;
    const monthly = totalsByKind.find((row) => !row.isFee) ?? none;
    const totalExpectedRevenue = fee.expected + monthly.expected;
    const collectedRevenue = fee.collected + monthly.collected;

    const current = incomeOf(income, month);
    const previous = incomeOf(income, addMonths(month, -1));
    const months = year
      ? yearIncome(income, year.startDate.toISOString().slice(0, 7))
      : fillMonths(income, addMonths(month, -11), month);

    return {
      totalActiveStudents,
      totalCourses,
      /** Payments received this month for the chosen year. */
      currentMonthRevenue: current.total,
      currentMonthTransactions: current.count,
      prevMonthRevenue: previous.total,
      monthOverMonthGrowth:
        previous.total > 0
          ? Math.round(
              ((current.total - previous.total) / previous.total) * 100,
            )
          : current.total > 0
            ? 100
            : 0,
      /** Everything received this month, whatever the school year. */
      currentMonthIncome: incomeOf(totalIncome, month).total,
      /** Kept for the previous FRONT; it showed the calendar year. */
      yearToDateRevenue: income
        .filter((item) => item.month.startsWith(month.slice(0, 4)))
        .reduce((sum, item) => sum + item.total, 0),
      /** Collected on the charges of the year, whatever the payment date. */
      collectedRevenue,
      totalExpectedRevenue,
      totalOverdueDebt: fee.overdue + monthly.overdue,
      collectionRate: percent(collectedRevenue, totalExpectedRevenue),
      alumnosAlDiaCount: Math.max(0, totalActiveStudents - debtors.students),
      alumnosMorososCount: debtors.students,
      revenueByMonth: months.map(({ month: key, total }) => ({
        month: monthLabel(key),
        total,
      })),
      /** Payments without a charge: they belong to no school year. */
      unassignedPayments: unassigned,
      topCourses: courses.map(({ yearLabel, courseName, ...course }) => ({
        ...course,
        courseName: year ? courseName : `${courseName} · ${yearLabel}`,
        collectionRate: percent(
          course.collectedRevenue,
          course.expectedRevenue,
        ),
      })),
      recentPayments: recentPayments.map((p) => ({
        id: p.id,
        amount: p.amount,
        paymentDate: p.paymentDate.toISOString(),
        method: p.method,
        studentName: p.student.name,
        courseName:
          p.charge?.enrollment.course.name ?? p.student.course?.name ?? '—',
        payerName: p.payerName ?? 'Apoderado',
      })),
      matriculaBreakdown: {
        totalStudentsWithMatricula: fees.issued,
        paidStudentsCount: fees.paid,
        pendingStudentsCount: fees.issued - fees.paid,
        totalExpectedAmount: fee.expected,
        totalCollectedAmount: fee.collected,
        healthRate: percent(fees.paid, fees.issued),
      },
      mensualidadesBreakdown: {
        totalExpectedAmount: monthly.expected,
        totalCollectedAmount: monthly.collected,
        totalOverdueAmount: monthly.overdue,
        healthRate: percent(monthly.collected, monthly.expected),
      },
      monthlyPlan: plan && {
        coverage: plan.coverage,
        amounts: plan.amounts,
        discounts: plan.discounts,
      },
    };
  }
}
