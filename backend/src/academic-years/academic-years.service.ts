import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service';
import { tenantContext } from '../core/tenant/tenant.context';

type Client = Prisma.TransactionClient | PrismaService;

export const NO_ACTIVE_ACADEMIC_YEAR =
  'No hay un año académico activo para este colegio.';

/**
 * Academic years scope courses, enrollments and billing (ADR-0025). Académico
 * owns the years; BL keeps a local record. Plans default to the ACTIVE year.
 */
@Injectable()
export class AcademicYearsService {
  constructor(private readonly prisma: PrismaService) {}

  async list() {
    const tenantId = tenantContext.getStore()?.tenantId;
    if (!tenantId)
      throw new BadRequestException(
        'Selecciona un colegio para consultar sus años.',
      );
    const years = await this.prisma.academicYear.findMany({
      where: { tenantId },
      orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        label: true,
        startDate: true,
        endDate: true,
        status: true,
      },
    });
    const today = institutionalDate();
    const institution =
      years.find(
        ({ status, startDate }) => status === 'ACTIVE' && startDate <= today,
      ) ?? years.find(({ status }) => status === 'ACTIVE');
    return years.map((year) => ({
      ...year,
      isInstitutional: year.id === institution?.id,
    }));
  }

  async requireYear(id: number, client: Client = this.prisma) {
    return requireAcademicYear(client, id);
  }

  /**
   * The tenant's ACTIVE year; the most recent one when several are active.
   * Always pass the tenant of the record being changed: a request without a
   * tenant context (platform session) must never pick another school's year.
   */
  async activeYear(tenantId: string, client: Client = this.prisma) {
    const year = await this.institutionalYear(tenantId, client);
    if (!year) throw new ConflictException(NO_ACTIVE_ACADEMIC_YEAR);
    return year;
  }

  async institutionalYear(tenantId: string, client: Client = this.prisma) {
    const query = {
      orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
      select: { id: true, label: true },
    } satisfies Prisma.AcademicYearFindFirstArgs;
    return (
      (await client.academicYear.findFirst({
        ...query,
        where: {
          tenantId,
          status: 'ACTIVE',
          startDate: { lte: institutionalDate() },
        },
      })) ??
      (await client.academicYear.findFirst({
        ...query,
        where: { tenantId, status: 'ACTIVE' },
      }))
    );
  }

  /**
   * The student's enrollment for the requested year, or for the ACTIVE year
   * of the student's own tenant when none is requested.
   */
  async enrollmentFor(
    client: Client,
    studentId: number,
    academicYearId?: number,
  ) {
    const student = await client.student.findFirst({
      where: { id: studentId },
      select: { tenantId: true },
    });
    if (!student) {
      throw new NotFoundException(`Student #${studentId} not found`);
    }
    const year =
      academicYearId === undefined
        ? await this.activeYear(student.tenantId, client)
        : await this.requireYear(academicYearId, client);
    const yearId = year.id;
    const enrollment = await client.enrollment.findFirst({
      where: { studentId, academicYearId: yearId, tenantId: student.tenantId },
      select: {
        id: true,
        tenantId: true,
        academicYearId: true,
        courseId: true,
        financialSetup: true,
        status: true,
        academicYear: { select: { status: true } },
      },
    });
    if (!enrollment) {
      throw new NotFoundException(
        `El alumno #${studentId} no tiene matrícula en el año académico indicado.`,
      );
    }
    return enrollment;
  }

  async writableEnrollment(
    client: Client,
    studentId: number,
    academicYearId?: number,
  ) {
    const enrollment = await this.enrollmentFor(
      client,
      studentId,
      academicYearId,
    );
    if (
      enrollment.status !== 'ACTIVE' ||
      !['DRAFT', 'ACTIVE'].includes(enrollment.academicYear.status)
    ) {
      throw new ConflictException(
        'El plan solo se puede editar en matrículas activas de años abiertos o en preparación.',
      );
    }
    return enrollment;
  }
}

export async function requireAcademicYear(client: Client, id: number) {
  const tenantId = tenantContext.getStore()?.tenantId;
  if (!tenantId)
    throw new BadRequestException(
      'Selecciona un colegio para trabajar por año.',
    );
  const year = await client.academicYear.findFirst({ where: { id, tenantId } });
  if (!year)
    throw new NotFoundException(
      'El año académico no pertenece al colegio seleccionado.',
    );
  return year;
}

export function paymentAcademicYearWhere(
  year: { id: number; tenantId: string },
  courseId?: number,
): Prisma.PaymentWhereInput {
  return {
    tenantId: year.tenantId,
    charge: {
      is: {
        enrollment: {
          tenantId: year.tenantId,
          academicYearId: year.id,
          ...(courseId ? { courseId } : {}),
        },
      },
    },
  };
}

export function institutionalDate(): Date {
  const date = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Santiago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  return new Date(date);
}
