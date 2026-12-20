import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  decodeCursor,
  encodeCursor,
  filterFingerprint,
  isBoundedText,
  isCalendarDate,
} from './executive-cursor';
import { maskRut, normalizeRutForLookup } from './executive-privacy';
import {
  ExecutiveScopeService,
  type ExecutiveYear,
} from './executive-scope.service';
import {
  escapeLike,
  overdueCharge,
  parseSearchTokens,
  yearCharges,
} from './executive-sql';
import { EXECUTIVE_LOOKUP_MAX_RESULTS } from './executive.constants';
import type { ExecutivePrincipal } from './executive.types';

type GuardianRow = {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  rut: string | null;
  family_debt?: number;
};

type StudentRow = {
  guardian_id: number;
  canonical_student_id: string | null;
  name: string;
  canonical_course_id: string | null;
  course_name: string | null;
  overdue_debt: number;
};

const isNumberSort = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Apoderados, lookup por RUT y morosos: todo en SQL con morosidad canónica. */
@Injectable()
export class ExecutiveCollectionsService {
  private readonly logger = new Logger(ExecutiveCollectionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: ExecutiveScopeService,
  ) {}

  async guardians(
    principal: ExecutivePrincipal | undefined,
    query: {
      canonicalAcademicYearId: string;
      cursor?: string;
      limit: number;
      search?: string;
      onlyOverdue?: 'true';
      includeTotal?: 'true';
    },
  ) {
    const tenantId = this.scope.tenantOf(principal);
    const tokens = parseSearchTokens(query.search);
    const year = await this.scope.requireYear(
      tenantId,
      query.canonicalAcademicYearId,
    );
    const asOf = this.scope.asOf();
    const overdue = overdueCharge(asOf);
    const fingerprint = filterFingerprint({
      kind: 'guardians',
      year: query.canonicalAcademicYearId,
      tokens: tokens.map((token) => token.toLowerCase()),
      onlyOverdue: query.onlyOverdue === 'true',
    });
    const cursor = decodeCursor(query.cursor, fingerprint, isBoundedText);

    const searchFilter =
      tokens.length === 0
        ? Prisma.empty
        : Prisma.join(
            tokens.map((token) => {
              const pattern = `%${escapeLike(token)}%`;
              return Prisma.sql`AND (g.name ILIKE ${pattern} ESCAPE '\\' OR g.email ILIKE ${pattern} ESCAPE '\\' OR g.phone ILIKE ${pattern} ESCAPE '\\')`;
            }),
            ' ',
          );
    const families = Prisma.sql`
      SELECT g.id, g.name, g.email, g.phone, g.rut,
             COALESCE(SUM(c.amount - c."paidAmount") FILTER (WHERE ${overdue}), 0)::float8 AS family_debt
      FROM guardians g
      JOIN students s ON s."guardianId" = g.id AND s."tenantId" = g."tenantId" AND s."deletedAt" IS NULL
      JOIN enrollments e ON e."studentId" = s.id AND e."tenantId" = g."tenantId"
                        AND e."academicYearId" = ${year.id} AND e.status = 'ACTIVE'
      LEFT JOIN charges c ON c."enrollmentId" = e.id AND c."tenantId" = g."tenantId"
      WHERE g."tenantId" = ${tenantId} AND g."deletedAt" IS NULL
        ${searchFilter}
      GROUP BY g.id
      ${
        query.onlyOverdue === 'true'
          ? Prisma.sql`HAVING SUM(c.amount - c."paidAmount") FILTER (WHERE ${overdue}) > 0`
          : Prisma.empty
      }`;

    const [rows, total] = await Promise.all([
      this.prisma.$queryRaw<GuardianRow[]>(Prisma.sql`
        SELECT f.* FROM (${families}) f
        ${cursor ? Prisma.sql`WHERE (f.name, f.id) > (${cursor.sort}, ${cursor.id})` : Prisma.empty}
        ORDER BY f.name, f.id
        LIMIT ${query.limit + 1}`),
      query.includeTotal === 'true'
        ? this.prisma.$queryRaw<{ total: number }[]>(Prisma.sql`
            SELECT COUNT(*)::int AS total FROM (${families}) f`)
        : Promise.resolve(null),
    ]);

    const page = rows.slice(0, query.limit);
    const students = await this.studentsOf(
      tenantId,
      page.map((row) => row.id),
      year,
      asOf,
    );
    const last = page[page.length - 1];

    return {
      items: page.map((row) => this.guardianItem(row, students, true)),
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor(fingerprint, last.name, last.id)
          : null,
      ...(total ? { totalCount: total[0].total } : {}),
    };
  }

  async guardian(
    principal: ExecutivePrincipal | undefined,
    id: number,
    canonicalAcademicYearId: string,
  ) {
    const tenantId = this.scope.tenantOf(principal);
    const year = await this.scope.requireYear(
      tenantId,
      canonicalAcademicYearId,
    );
    const [row] =
      id >= 1 && id <= 2_147_483_647
        ? await this.prisma.$queryRaw<GuardianRow[]>(Prisma.sql`
            SELECT g.id, g.name, g.email, g.phone, g.rut
            FROM guardians g
            WHERE g."tenantId" = ${tenantId} AND g.id = ${id} AND g."deletedAt" IS NULL`)
        : [];
    if (!row) {
      throw new NotFoundException({
        code: 'EXECUTIVE_GUARDIAN_NOT_FOUND',
        message: 'El apoderado no existe',
      });
    }
    const students = await this.studentsOf(
      tenantId,
      [row.id],
      year,
      this.scope.asOf(),
    );
    return this.guardianItem(row, students, true);
  }

  /**
   * Búsqueda exacta por RUT sin efectos secundarios. El RUT solo vive en
   * memoria durante la consulta: no se registra ni se devuelve sin enmascarar.
   */
  async lookup(
    principal: ExecutivePrincipal | undefined,
    requestId: string | undefined,
    body: { rut: string; canonicalAcademicYearId?: string },
  ) {
    const tenantId = this.scope.tenantOf(principal);
    const normalized = normalizeRutForLookup(body.rut);
    if (normalized.length < 2 || normalized.length > 12) {
      throw new BadRequestException({
        code: 'EXECUTIVE_INVALID_LOOKUP',
        message: 'La búsqueda por RUT no es válida.',
      });
    }
    const year = body.canonicalAcademicYearId
      ? await this.scope.requireYear(tenantId, body.canonicalAcademicYearId)
      : null;

    const rows = await this.prisma.$queryRaw<GuardianRow[]>(Prisma.sql`
      SELECT g.id, g.name, g.email, g.phone, g.rut
      FROM guardians g
      WHERE g."tenantId" = ${tenantId}
        AND g."deletedAt" IS NULL
        AND g.rut_normalized = ${normalized}
      ORDER BY g.id
      LIMIT ${EXECUTIVE_LOOKUP_MAX_RESULTS}`);
    const students = await this.studentsOf(
      tenantId,
      rows.map((row) => row.id),
      year,
      this.scope.asOf(),
    );

    // Registro estructurado mínimo: jamás el RUT, su normalización ni nombres.
    this.logger.log({
      event: 'EXECUTIVE_GUARDIAN_LOOKUP',
      requestId,
      actorSub: principal?.sub,
      resultCount: rows.length,
    });

    return {
      items: rows.map((row) => {
        const item = this.guardianItem(row, students, year !== null);
        return {
          ...item,
          familyOverdueDebt: year ? item.familyOverdueDebt : null,
          students: item.students.map((student) => {
            const rest: Partial<typeof student> = { ...student };
            delete rest.overdueDebt;
            return rest;
          }),
        };
      }),
    };
  }

  async delinquents(
    principal: ExecutivePrincipal | undefined,
    query: {
      canonicalAcademicYearId: string;
      canonicalCourseId?: string;
      sortBy: 'overdueAmount' | 'oldestDueDate';
      sortOrder?: 'asc' | 'desc';
      cursor?: string;
      limit: number;
      includeTotal?: 'true';
    },
  ) {
    const tenantId = this.scope.tenantOf(principal);
    const year = await this.scope.requireYear(
      tenantId,
      query.canonicalAcademicYearId,
    );
    const asOf = this.scope.asOf();
    const overdue = overdueCharge(asOf);
    const byAmount = query.sortBy === 'overdueAmount';
    const sortOrder = query.sortOrder ?? (byAmount ? 'desc' : 'asc');
    const fingerprint = filterFingerprint({
      kind: 'delinquents',
      year: query.canonicalAcademicYearId,
      course: query.canonicalCourseId,
      sortBy: query.sortBy,
      sortOrder,
    });
    const cursor = decodeCursor(
      query.cursor,
      fingerprint,
      (value): value is string | number =>
        byAmount ? isNumberSort(value) : isCalendarDate(value),
    );

    const grouped = Prisma.sql`
      SELECT e."studentId" AS student_id,
             e."courseId" AS course_id,
             (SUM(c.amount - c."paidAmount") FILTER (WHERE ${overdue}))::float8 AS overdue_amount,
             (COUNT(*) FILTER (WHERE ${overdue}))::int AS overdue_charges,
             MIN(c."dueDate"::date) FILTER (WHERE ${overdue}) AS oldest_due_date
      ${yearCharges(tenantId, year.id)}
      ${
        query.canonicalCourseId
          ? Prisma.sql`AND e."courseId" IN (
              SELECT co.id FROM courses co
              WHERE co."tenantId" = ${tenantId}
                AND co."canonicalCourseId" = ${query.canonicalCourseId}::uuid)`
          : Prisma.empty
      }
      GROUP BY e."studentId", e."courseId"
      HAVING SUM(c.amount - c."paidAmount") FILTER (WHERE ${overdue}) > 0`;

    // Misma dirección para el valor y el desempate, para comparar la tupla.
    const direction = sortOrder === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
    const comparison = sortOrder === 'asc' ? Prisma.sql`>` : Prisma.sql`<`;
    const sortColumn = byAmount
      ? Prisma.sql`d.overdue_amount`
      : Prisma.sql`d.oldest_due_date`;
    const cursorValue = cursor
      ? byAmount
        ? Prisma.sql`${cursor.sort}::float8`
        : Prisma.sql`${cursor.sort}::date`
      : Prisma.empty;

    const [rows, total] = await Promise.all([
      this.prisma.$queryRaw<
        {
          student_id: number;
          canonical_student_id: string | null;
          student_name: string;
          canonical_course_id: string | null;
          course_name: string;
          guardian_id: number;
          guardian_name: string;
          overdue_amount: number;
          overdue_charges: number;
          oldest_due_date: string;
        }[]
      >(Prisma.sql`
        SELECT d.student_id,
               s."canonicalStudentId" AS canonical_student_id,
               s.name AS student_name,
               co."canonicalCourseId" AS canonical_course_id,
               co.name AS course_name,
               g.id AS guardian_id,
               g.name AS guardian_name,
               d.overdue_amount,
               d.overdue_charges,
               to_char(d.oldest_due_date, 'YYYY-MM-DD') AS oldest_due_date
        FROM (${grouped}) d
        JOIN students s ON s.id = d.student_id AND s."tenantId" = ${tenantId}
        JOIN courses co ON co.id = d.course_id AND co."tenantId" = ${tenantId}
        JOIN guardians g ON g.id = s."guardianId" AND g."tenantId" = ${tenantId}
        ${
          cursor
            ? Prisma.sql`WHERE (${sortColumn}, d.student_id) ${comparison} (${cursorValue}, ${cursor.id})`
            : Prisma.empty
        }
        ORDER BY ${sortColumn} ${direction}, d.student_id ${direction}
        LIMIT ${query.limit + 1}`),
      query.includeTotal === 'true'
        ? this.prisma.$queryRaw<{ total: number }[]>(Prisma.sql`
            SELECT COUNT(*)::int AS total FROM (${grouped}) d`)
        : Promise.resolve(null),
    ]);

    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((row) => ({
        canonicalStudentId: row.canonical_student_id,
        studentName: row.student_name,
        canonicalCourseId: row.canonical_course_id,
        courseName: row.course_name,
        guardianId: row.guardian_id,
        guardianName: row.guardian_name,
        overdueAmount: row.overdue_amount,
        overdueChargesCount: row.overdue_charges,
        oldestDueDate: row.oldest_due_date,
      })),
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor(
              fingerprint,
              byAmount ? last.overdue_amount : last.oldest_due_date,
              last.student_id,
            )
          : null,
      ...(total ? { totalCount: total[0].total } : {}),
    };
  }

  private async studentsOf(
    tenantId: string,
    guardianIds: number[],
    year: ExecutiveYear | null,
    asOf: Date,
  ): Promise<StudentRow[]> {
    if (guardianIds.length === 0) return [];
    const overdue = overdueCharge(asOf);
    return this.prisma.$queryRaw<StudentRow[]>(Prisma.sql`
      SELECT s."guardianId" AS guardian_id,
             s."canonicalStudentId" AS canonical_student_id,
             s.name,
             co."canonicalCourseId" AS canonical_course_id,
             co.name AS course_name,
             COALESCE(SUM(c.amount - c."paidAmount") FILTER (WHERE ${overdue}), 0)::float8 AS overdue_debt
      FROM students s
      LEFT JOIN enrollments e ON e."studentId" = s.id AND e."tenantId" = s."tenantId"
                             AND e.status = 'ACTIVE'
                             ${year ? Prisma.sql`AND e."academicYearId" = ${year.id}` : Prisma.sql`AND FALSE`}
      LEFT JOIN courses co ON co.id = e."courseId"
      LEFT JOIN charges c ON c."enrollmentId" = e.id AND c."tenantId" = s."tenantId"
      WHERE s."tenantId" = ${tenantId}
        AND s."deletedAt" IS NULL
        AND s."guardianId" IN (${Prisma.join(guardianIds)})
      GROUP BY s.id, co.id
      ORDER BY s.name, s.id`);
  }

  private guardianItem(
    row: GuardianRow,
    students: StudentRow[],
    withDebt: boolean,
  ) {
    const own = students.filter((student) => student.guardian_id === row.id);
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      phone: row.phone,
      rutMasked: maskRut(row.rut),
      familyOverdueDebt: withDebt
        ? own.reduce((sum, student) => sum + student.overdue_debt, 0)
        : 0,
      students: own.map((student) => ({
        canonicalStudentId: student.canonical_student_id,
        name: student.name,
        canonicalCourseId: student.canonical_course_id,
        courseName: student.course_name,
        overdueDebt: student.overdue_debt,
      })),
    };
  }
}
