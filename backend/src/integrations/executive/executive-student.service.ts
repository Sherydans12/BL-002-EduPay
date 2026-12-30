import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { chargePricing } from '../../charges/charge-pricing';
import { PrismaService } from '../../prisma/prisma.service';
import {
  decodeCursor,
  encodeCursor,
  filterFingerprint,
  isIsoTimestamp,
} from './executive-cursor';
import { maskRut } from './executive-privacy';
import { ExecutiveScopeService } from './executive-scope.service';
import { overdueCharge } from './executive-sql';
import type { ExecutivePrincipal } from './executive.types';

type LinkStatus = 'LINKED' | 'PENDING_INTAKE' | 'CONFLICT';

/** Bloque financiero de Alumno 360 consultado por canonicalStudentId. */
@Injectable()
export class ExecutiveStudentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: ExecutiveScopeService,
  ) {}

  async financialSummary(
    principal: ExecutivePrincipal | undefined,
    canonicalStudentId: string,
    query: {
      canonicalAcademicYearId: string;
      chargesLimit: number;
      paymentsCursor?: string;
      paymentsLimit: number;
    },
  ) {
    const tenantId = this.scope.tenantOf(principal);
    const year = await this.scope.requireYear(
      tenantId,
      query.canonicalAcademicYearId,
    );
    const base = {
      canonicalStudentId,
      canonicalAcademicYearId: query.canonicalAcademicYearId,
    };

    const student = await this.prisma.student.findFirst({
      where: { tenantId, canonicalStudentId, deletedAt: null },
      select: {
        id: true,
        guardian: {
          select: { id: true, name: true, email: true, phone: true, rut: true },
        },
      },
    });

    if (!student) {
      const status = await this.unlinkedStatus(tenantId, canonicalStudentId);
      if (!status) {
        throw new NotFoundException({
          code: 'EXECUTIVE_STUDENT_NOT_FOUND',
          message: 'El alumno no existe',
        });
      }
      return { ...base, linkStatus: status, financial: null };
    }

    const asOf = this.scope.asOf();
    const overdue = overdueCharge(asOf);
    const fingerprint = filterFingerprint({
      kind: 'student-payments',
      student: canonicalStudentId,
      year: query.canonicalAcademicYearId,
    });
    const cursor = decodeCursor(
      query.paymentsCursor,
      fingerprint,
      isIsoTimestamp,
    );

    const [enrollment] = await this.prisma.$queryRaw<
      { id: number; financial_setup: 'PENDING' | 'CONFIGURED' }[]
    >(Prisma.sql`
      SELECT e.id, e."financialSetup"::text AS financial_setup
      FROM enrollments e
      WHERE e."tenantId" = ${tenantId}
        AND e."studentId" = ${student.id}
        AND e."academicYearId" = ${year.id}`);

    const siblings = await this.prisma.$queryRaw<
      {
        canonical_student_id: string | null;
        name: string;
        canonical_course_id: string | null;
        course_name: string | null;
      }[]
    >(Prisma.sql`
      SELECT s2."canonicalStudentId" AS canonical_student_id,
             s2.name,
             co."canonicalCourseId" AS canonical_course_id,
             co.name AS course_name
      FROM students s2
      LEFT JOIN enrollments e2 ON e2."studentId" = s2.id AND e2."tenantId" = s2."tenantId"
                              AND e2."academicYearId" = ${year.id} AND e2.status = 'ACTIVE'
      LEFT JOIN courses co ON co.id = e2."courseId"
      WHERE s2."tenantId" = ${tenantId}
        AND s2."guardianId" = ${student.guardian.id}
        AND s2.id <> ${student.id}
        AND s2."deletedAt" IS NULL
      ORDER BY s2.name, s2.id
      LIMIT 20`);

    const enrollmentId = enrollment?.id ?? -1;
    const [[summary], charges, payments] = await Promise.all([
      this.prisma.$queryRaw<
        { invoiced: number; paid: number; overdue: number }[]
      >(Prisma.sql`
        SELECT
          COALESCE(SUM(c.amount) FILTER (WHERE c.status <> 'CANCELLED'), 0)::float8 AS invoiced,
          COALESCE(SUM(c."paidAmount") FILTER (WHERE c.status <> 'CANCELLED'), 0)::float8 AS paid,
          COALESCE(SUM(c.amount - c."paidAmount") FILTER (WHERE ${overdue}), 0)::float8 AS overdue
        FROM charges c
        WHERE c."tenantId" = ${tenantId}
          AND c."enrollmentId" = ${enrollmentId}
          AND c."deletedAt" IS NULL`),
      this.prisma.$queryRaw<
        {
          id: number;
          concept_name: string;
          is_fee: boolean;
          due_date: string;
          amount: number;
          paid_amount: number;
          status:
            | 'PENDING'
            | 'PARTIALLY_PAID'
            | 'PAID'
            | 'OVERDUE'
            | 'CANCELLED';
          is_overdue: boolean;
          list_amount: number | null;
          discount_id: number | null;
          discount_name: string | null;
          prepaid_monthly: number | null;
          prepaid_installments: number | null;
          prepaid_discount: number | null;
          prepaid_fee: number | null;
        }[]
      >(Prisma.sql`
        SELECT c.id,
               pc.name AS concept_name,
               c."isEnrollmentFee" AS is_fee,
               to_char(c."dueDate"::date, 'YYYY-MM-DD') AS due_date,
               c.amount,
               c."paidAmount" AS paid_amount,
               c.status::text AS status,
               ${overdue} AS is_overdue,
               c."listAmount" AS list_amount,
               c."discountId" AS discount_id,
               d.name AS discount_name,
               ap."monthlyAmount" AS prepaid_monthly,
               ap.installments AS prepaid_installments,
               ap."discountAmount" AS prepaid_discount,
               ap."enrollmentFeeAmount" AS prepaid_fee
        FROM charges c
        JOIN payment_concepts pc ON pc.id = c."conceptId"
        LEFT JOIN discounts d ON d.id = c."discountId" AND d."tenantId" = c."tenantId"
        LEFT JOIN annual_prepayments ap ON ap.id = c."prepaymentId" AND ap."tenantId" = c."tenantId"
        WHERE c."tenantId" = ${tenantId}
          AND c."enrollmentId" = ${enrollmentId}
          AND c."deletedAt" IS NULL
        ORDER BY c."dueDate", c.id
        LIMIT ${query.chargesLimit}`),
      this.prisma.$queryRaw<
        {
          id: number;
          payment_date: Date;
          amount: number;
          method: 'CASH' | 'DEBIT' | 'CREDIT' | 'CHECK' | 'TRANSFER' | 'WEBPAY';
          source: 'MANUAL' | 'PORTAL';
          concept_name: string | null;
          boleta_number: string | null;
          is_boleta_pending: boolean;
        }[]
      >(Prisma.sql`
        SELECT p.id,
               p."paymentDate" AS payment_date,
               p.amount,
               p.method::text AS method,
               p.source::text AS source,
               pc.name AS concept_name,
               COALESCE(p."boletaNumber", g."boletaNumber") AS boleta_number,
               COALESCE(g."isBoletaPending", false) AS is_boleta_pending
        FROM payments p
        JOIN charges c ON c.id = p."chargeId" AND c."tenantId" = p."tenantId"
        LEFT JOIN payment_groups g ON g.id = p."paymentGroupId"
        LEFT JOIN payment_concepts pc ON pc.id = COALESCE(p."conceptId", c."conceptId")
        WHERE p."tenantId" = ${tenantId}
          AND c."enrollmentId" = ${enrollmentId}
          AND p."deletedAt" IS NULL
          AND (p."paymentGroupId" IS NULL OR g."deletedAt" IS NULL)
          ${
            cursor
              ? Prisma.sql`AND (p."paymentDate", p.id) < (${cursor.sort}::timestamp, ${cursor.id})`
              : Prisma.empty
          }
        ORDER BY p."paymentDate" DESC, p.id DESC
        LIMIT ${query.paymentsLimit + 1}`),
    ]);

    const pagePayments = payments.slice(0, query.paymentsLimit);
    const lastPayment = pagePayments[pagePayments.length - 1];

    return {
      ...base,
      linkStatus: 'LINKED' as LinkStatus,
      financial: {
        financialSetup: enrollment?.financial_setup ?? null,
        guardian: {
          id: student.guardian.id,
          name: student.guardian.name,
          email: student.guardian.email,
          phone: student.guardian.phone,
          rutMasked: maskRut(student.guardian.rut),
        },
        siblings: siblings.map((sibling) => ({
          canonicalStudentId: sibling.canonical_student_id,
          name: sibling.name,
          canonicalCourseId: sibling.canonical_course_id,
          courseName: sibling.course_name,
        })),
        summary: {
          totalInvoiced: summary.invoiced,
          totalPaid: summary.paid,
          totalOverdue: summary.overdue,
          totalPending: Math.max(summary.invoiced - summary.paid, 0),
        },
        charges: charges.map((charge) => ({
          id: charge.id,
          conceptName: charge.concept_name,
          isEnrollmentFee: charge.is_fee,
          dueDate: charge.due_date,
          amount: charge.amount,
          paidAmount: charge.paid_amount,
          pendingAmount: Math.max(charge.amount - charge.paid_amount, 0),
          status: charge.status,
          isOverdueCanonical: charge.is_overdue,
          // Monto normal y descuento; null si paga lo normal (ADR-0035).
          pricing: chargePricing({
            amount: charge.amount,
            listAmount: charge.list_amount,
            isEnrollmentFee: charge.is_fee,
            discountId: charge.discount_id,
            discount:
              charge.discount_name === null
                ? null
                : { name: charge.discount_name },
            prepayment:
              charge.prepaid_monthly === null
                ? null
                : {
                    monthlyAmount: charge.prepaid_monthly,
                    installments: charge.prepaid_installments!,
                    discountAmount: charge.prepaid_discount!,
                    enrollmentFeeAmount: charge.prepaid_fee!,
                  },
          }),
        })),
        payments: {
          items: pagePayments.map((payment) => ({
            id: payment.id,
            paymentDate: payment.payment_date.toISOString(),
            amount: payment.amount,
            method: payment.method,
            source: payment.source,
            conceptName: payment.concept_name,
            boletaNumber: payment.boleta_number,
            isBoletaPending: payment.is_boleta_pending,
          })),
          nextCursor:
            payments.length > query.paymentsLimit && lastPayment
              ? encodeCursor(
                  fingerprint,
                  lastPayment.payment_date.toISOString(),
                  lastPayment.id,
                )
              : null,
        },
      },
    };
  }

  /** Estado de un alumno aún sin ficha local, según la sombra de proyección. */
  private async unlinkedStatus(
    tenantId: string,
    canonicalStudentId: string,
  ): Promise<Exclude<LinkStatus, 'LINKED'> | null> {
    const [row] = await this.prisma.$queryRaw<{ outcome: string }[]>(Prisma.sql`
      SELECT "writeOutcome" AS outcome
      FROM academic_financial_projections
      WHERE "tenantId" = ${tenantId}
        AND "academicStudentId" = ${canonicalStudentId}::uuid
        AND "writeOutcome" IN ('PENDING_INTAKE', 'CONFLICT')
      ORDER BY ("writeOutcome" = 'CONFLICT') DESC, "sourceUpdatedAt" DESC
      LIMIT 1`);
    if (row?.outcome === 'CONFLICT') return 'CONFLICT';
    if (row?.outcome === 'PENDING_INTAKE') return 'PENDING_INTAKE';
    return null;
  }
}
