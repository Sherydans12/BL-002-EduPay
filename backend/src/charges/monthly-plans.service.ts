import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ChargeStatus, Prisma } from '@prisma/client';

import { AcademicYearsService } from '../academic-years/academic-years.service';
import { tenantContext } from '../core/tenant/tenant.context';
import { PrismaService } from '../prisma/prisma.service';
import {
  activeDiscountIds,
  chargePricing,
  chargeTerms,
  pricingSelect,
} from './charge-pricing';
import { IssueMonthlyPlansDto } from './dto/issue-monthly-plans.dto';
import { isEnrollmentConcept } from './enrollment-concept';
import { isMonthlyCharge, yearPlanSummary } from './year-plan-summary';

const CHANGED =
  'El curso o sus cobros cambiaron. Actualiza la lista antes de confirmar.';

const planCharge = {
  ...pricingSelect,
  prepaymentId: true,
  paidAmount: true,
  dueDate: true,
  concept: { select: { name: true } },
} satisfies Prisma.ChargeSelect;

type PlanCharge = Prisma.ChargeGetPayload<{ select: typeof planCharge }>;

const activeCharges = {
  deletedAt: null,
  status: { not: ChargeStatus.CANCELLED },
} satisfies Prisma.ChargeWhereInput;

/** Most frequent value; the latest one wins a tie. */
function mostFrequent(values: number[]): number | null {
  const counts = new Map<number, number>();
  let best: number | null = null;
  for (const value of values) {
    const count = (counts.get(value) ?? 0) + 1;
    counts.set(value, count);
    if (best === null || count >= counts.get(best)!) best = value;
  }
  return best;
}

/** Monthly charges of a student, summarized for the course list. */
function planOf(charges: PlanCharge[]) {
  const monthly = charges.filter(isMonthlyCharge);
  if (monthly.length === 0) return null;
  const amounts = monthly.map(({ amount }) => amount);
  const pricing = monthly.map(chargePricing).find((item) => item !== null);
  return {
    installments: monthly.length,
    minAmount: Math.min(...amounts),
    maxAmount: Math.max(...amounts),
    totalAmount: amounts.reduce((total, amount) => total + amount, 0),
    paidAmount: monthly.reduce(
      (total, { paidAmount }) => total + paidAmount,
      0,
    ),
    discountName: pricing?.name ?? null,
    discountPercent: pricing?.percent ?? null,
    isPromotion: monthly.some(({ prepaymentId }) => prepaymentId !== null),
  };
}

/**
 * Monthly charges by course (ADR-0035): the operator sees the whole course,
 * marks who pays a different amount and issues the plan in one step.
 */
@Injectable()
export class MonthlyPlansService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly academicYears: AcademicYearsService,
  ) {}

  /** Progress by course and discounts granted in the year. */
  async overview(academicYearId: number) {
    const tenantId = this.tenantId();
    await this.academicYears.requireYear(academicYearId);
    return yearPlanSummary(this.prisma, tenantId, academicYearId);
  }

  /** The course with what helps to spot who pays a different amount. */
  async course(academicYearId: number, courseId: number) {
    const tenantId = this.tenantId();
    const year = await this.academicYears.requireYear(academicYearId);
    const course = await this.prisma.course.findFirst({
      where: { id: courseId, tenantId, academicYearId, deletedAt: null },
      select: { id: true, name: true },
    });
    if (!course) throw new NotFoundException('Curso no encontrado.');

    const roster = await this.prisma.enrollment.findMany({
      where: {
        tenantId,
        academicYearId,
        courseId,
        status: 'ACTIVE',
        student: { deletedAt: null },
      },
      orderBy: [{ student: { name: 'asc' } }, { id: 'asc' }],
      select: {
        id: true,
        studentId: true,
        student: {
          select: {
            name: true,
            guardianId: true,
            guardian: {
              select: { name: true, tenantId: true, deletedAt: true },
            },
          },
        },
        charges: { where: activeCharges, select: planCharge },
      },
    });

    const [family, previous] = await Promise.all([
      this.prisma.enrollment.findMany({
        where: {
          tenantId,
          academicYearId,
          status: 'ACTIVE',
          student: {
            deletedAt: null,
            guardianId: { in: roster.map(({ student }) => student.guardianId) },
          },
        },
        orderBy: { id: 'asc' },
        select: {
          studentId: true,
          student: { select: { name: true, guardianId: true } },
          course: { select: { name: true } },
          charges: { where: activeCharges, select: planCharge },
        },
      }),
      this.previousYear(tenantId, year.startDate, roster),
    ]);

    return {
      course,
      students: roster.map(({ id, studentId, student, charges }) => ({
        enrollmentId: id,
        studentId,
        name: student.name,
        guardianName: student.guardian.name,
        hasGuardian:
          student.guardian.tenantId === tenantId &&
          student.guardian.deletedAt === null,
        plan: planOf(charges),
        siblings: family
          .filter(
            (item) =>
              item.studentId !== studentId &&
              item.student.guardianId === student.guardianId,
          )
          .map((item) => ({
            studentId: item.studentId,
            name: item.student.name,
            courseName: item.course.name,
            plan: planOf(item.charges),
          })),
        previous: previous.get(studentId) ?? null,
      })),
    };
  }

  async issue(dto: IssueMonthlyPlansDto) {
    const tenantId = this.tenantId();
    if (dto.firstMonth + dto.installments - 1 > 12)
      throw new BadRequestException(
        'El calendario elegido supera diciembre del año seleccionado.',
      );
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const year = await this.academicYears.requireYear(
            dto.academicYearId,
            tx,
          );
          if (!['DRAFT', 'ACTIVE'].includes(year.status))
            throw new ConflictException(
              'Este año está cerrado: sus planes son solo de consulta.',
            );
          const concept = await tx.paymentConcept.findFirst({
            where: {
              id: dto.conceptId,
              tenantId,
              isActive: true,
              deletedAt: null,
            },
            select: { name: true },
          });
          if (!concept || isEnrollmentConcept(concept.name))
            throw new BadRequestException(
              'Selecciona un concepto de mensualidad activo.',
            );

          const enrollments = await tx.enrollment.findMany({
            where: {
              id: { in: dto.students.map(({ enrollmentId }) => enrollmentId) },
              tenantId,
              academicYearId: year.id,
              courseId: dto.courseId,
              status: 'ACTIVE',
              student: {
                deletedAt: null,
                guardian: { tenantId, deletedAt: null },
              },
            },
            select: {
              id: true,
              studentId: true,
              student: { select: { name: true } },
              charges: {
                where: activeCharges,
                select: {
                  isEnrollmentFee: true,
                  concept: { select: { name: true } },
                },
              },
            },
          });
          if (enrollments.length !== dto.students.length)
            throw new ConflictException(CHANGED);
          const configured = enrollments.find(({ charges }) =>
            charges.some(isMonthlyCharge),
          );
          if (configured)
            throw new ConflictException(
              `${configured.student.name} ya tiene mensualidades. ${CHANGED}`,
            );

          const discounts = await activeDiscountIds(tx, tenantId);
          const byId = new Map(enrollments.map((row) => [row.id, row]));
          const dueDates = Array.from(
            { length: dto.installments },
            (_, index) =>
              new Date(
                Date.UTC(
                  year.startDate.getUTCFullYear(),
                  dto.firstMonth - 1 + index,
                  dto.dueDay,
                ),
              ),
          );
          const data = dto.students.flatMap(
            ({ enrollmentId, amount, discountId }) => {
              const terms = chargeTerms(
                { amount, listAmount: dto.listAmount, discountId },
                false,
                discounts,
              );
              return dueDates.map((dueDate) => ({
                tenantId,
                studentId: byId.get(enrollmentId)!.studentId,
                enrollmentId,
                conceptId: dto.conceptId,
                amount,
                ...terms,
                dueDate,
                // A full scholarship leaves nothing to pay.
                status: amount === 0 ? ChargeStatus.PAID : ChargeStatus.PENDING,
              }));
            },
          );
          await tx.charge.createMany({ data });
          await tx.enrollment.updateMany({
            where: { tenantId, id: { in: enrollments.map(({ id }) => id) } },
            data: { financialSetup: 'CONFIGURED' },
          });
          const active = await this.academicYears.institutionalYear(
            tenantId,
            tx,
          );
          if (active?.id === year.id)
            await tx.student.updateMany({
              where: {
                tenantId,
                id: { in: enrollments.map(({ studentId }) => studentId) },
              },
              data: { financialSetup: 'CONFIGURED' },
            });
          return {
            studentCount: enrollments.length,
            chargeCount: data.length,
            totalAmount: data.reduce((total, { amount }) => total + amount, 0),
          };
        },
        { isolationLevel: 'Serializable', timeout: 30_000 },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2034'
      )
        throw new ConflictException(CHANGED);
      throw error;
    }
  }

  /**
   * What each student paid per month in their last year before this one, next
   * to the amount most students paid. Charges issued before ADR-0035 do not
   * say who had a reduced fee: this is the only trace.
   */
  private async previousYear(
    tenantId: string,
    startDate: Date,
    roster: Array<{ studentId: number }>,
  ) {
    const enrollments = await this.prisma.enrollment.findMany({
      where: {
        tenantId,
        studentId: { in: roster.map(({ studentId }) => studentId) },
        academicYear: { startDate: { lt: startDate } },
      },
      orderBy: { academicYear: { startDate: 'desc' } },
      select: {
        studentId: true,
        academicYear: { select: { id: true, label: true } },
        charges: {
          where: { ...activeCharges, amount: { gt: 0 } },
          orderBy: { dueDate: 'asc' },
          select: planCharge,
        },
      },
    });
    const yearIds = [
      ...new Set(enrollments.map(({ academicYear }) => academicYear.id)),
    ];
    const normal = new Map(
      await Promise.all(
        yearIds.map(async (id) => {
          const [top] = await this.prisma.charge.groupBy({
            by: ['amount'],
            where: {
              tenantId,
              ...activeCharges,
              isEnrollmentFee: false,
              prepaymentId: null,
              enrollment: { tenantId, academicYearId: id },
            },
            _count: { id: true },
            orderBy: [{ _count: { id: 'desc' } }, { amount: 'desc' }],
            take: 1,
          });
          return [id, top?.amount ?? null] as const;
        }),
      ),
    );

    const result = new Map<
      number,
      {
        yearLabel: string;
        amount: number;
        normalAmount: number;
        percent: number;
        reason: string;
      }
    >();
    for (const { studentId, academicYear, charges } of enrollments) {
      if (result.has(studentId)) continue;
      const monthly = charges.filter(isMonthlyCharge);
      const amount = mostFrequent(monthly.map((charge) => charge.amount));
      if (amount === null) continue;
      const sample = monthly.findLast((charge) => charge.amount === amount)!;
      const pricing = chargePricing(sample);
      const normalAmount =
        pricing?.listAmount ?? normal.get(academicYear.id) ?? amount;
      result.set(studentId, {
        yearLabel: academicYear.label,
        amount,
        normalAmount,
        percent:
          amount < normalAmount
            ? Math.round((1 - amount / normalAmount) * 10_000) / 100
            : 0,
        reason: pricing?.name ?? sample.concept.name,
      });
    }
    return result;
  }

  private tenantId(): string {
    const tenantId = tenantContext.getStore()?.tenantId;
    if (!tenantId)
      throw new ForbiddenException(
        'Selecciona un colegio para configurar sus mensualidades.',
      );
    return tenantId;
  }
}
