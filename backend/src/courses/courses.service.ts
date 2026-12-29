import { Injectable, NotFoundException } from '@nestjs/common';
import { compareCourseNames } from '../common/courses/course-order';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCourseDto } from './dto/create-course.dto';
import { UpdateCourseDto } from './dto/update-course.dto';
import { buildWorkbook } from '../common/excel/excel.helper';
import { EnrollmentStatus, Prisma, StudentStatus } from '@prisma/client';
import { buildCourseSearchWhere } from '../common/search/flexible-search';
import { AcademicYearsService } from '../academic-years/academic-years.service';
import { tenantContext } from '../core/tenant/tenant.context';
import { AcademicAuthorityService } from '../academic-authority/academic-authority.service';

/** Course.tenantId database default, used when no tenant context exists. */
const DEFAULT_TENANT_ID = 'colegio-conquistadores';

/**
 * `Student.courseId` keeps pointing at the course after a withdrawal, so
 * listing by it must drop the students whose enrollment there is INACTIVE.
 */
const notWithdrawnFrom = (courseId: number): Prisma.StudentWhereInput => ({
  enrollments: { none: { courseId, status: EnrollmentStatus.INACTIVE } },
});

type SortableCourse = { id: number; name: string; academicYearId: number };

const byYearAndLevel = (a: SortableCourse, b: SortableCourse) =>
  a.academicYearId - b.academicYearId ||
  compareCourseNames(a.name, b.name) ||
  a.id - b.id;

@Injectable()
export class CoursesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly academicYears: AcademicYearsService,
    private readonly academicAuthority: AcademicAuthorityService,
  ) {}

  /** New courses belong to the ACTIVE academic year (ADR-0025). */
  async create(dto: CreateCourseDto) {
    await this.academicAuthority.assertManagedLocally('courses');
    const tenantId = tenantContext.getStore()?.tenantId ?? DEFAULT_TENANT_ID;
    const activeYear = await this.academicYears.activeYear(tenantId);
    return this.prisma.course.create({
      data: { ...dto, academicYearId: activeYear.id },
    });
  }

  async findAll(
    page = 1,
    limit = 50,
    search?: string,
    academicYearId?: number,
  ) {
    const year =
      academicYearId === undefined
        ? undefined
        : await this.academicYears.requireYear(academicYearId);
    const skip = (page - 1) * limit;
    const where: Prisma.CourseWhereInput = {
      deletedAt: null,
      ...(year ? { academicYearId: year.id, tenantId: year.tenantId } : {}),
      ...(buildCourseSearchWhere(search) ?? {}),
    };

    // El nivel se deduce del nombre, así que la página se elige aquí.
    const ordered = (
      await this.prisma.course.findMany({
        where,
        select: { id: true, name: true, academicYearId: true },
      })
    ).sort(byYearAndLevel);
    const total = ordered.length;
    const pageIds = ordered.slice(skip, skip + limit).map(({ id }) => id);
    const position = new Map(pageIds.map((id, index) => [id, index]));
    const pageQuery = { where: { ...where, id: { in: pageIds } } };
    const courses = (
      await (year
        ? this.prisma.course
            .findMany({
              ...pageQuery,
              include: {
                enrollments: {
                  where: {
                    tenantId: year.tenantId,
                    academicYearId: year.id,
                    student: { deletedAt: null },
                  },
                  select: {
                    status: true,
                    charges: {
                      where: { deletedAt: null, status: { not: 'CANCELLED' } },
                    },
                  },
                },
              },
            })
            .then((rows) =>
              rows.map(({ enrollments, ...course }) => ({
                ...course,
                // A withdrawn student leaves the head count, not the money.
                activeStudents: enrollments.filter(
                  ({ status }) => status === EnrollmentStatus.ACTIVE,
                ).length,
                roster: enrollments,
              })),
            )
        : this.prisma.course
            .findMany({
              ...pageQuery,
              include: {
                students: {
                  where: { status: 'ACTIVE', deletedAt: null },
                  include: {
                    enrollments: {
                      where: { status: EnrollmentStatus.INACTIVE },
                      select: { courseId: true },
                    },
                    charges: {
                      where: { deletedAt: null, status: { not: 'CANCELLED' } },
                    },
                  },
                },
              },
            })
            .then((rows) =>
              rows.map(({ students, ...course }) => ({
                ...course,
                activeStudents: students.filter(
                  ({ enrollments }) =>
                    !enrollments.some(({ courseId }) => courseId === course.id),
                ).length,
                roster: students,
              })),
            ))
    ).sort((a, b) => position.get(a.id)! - position.get(b.id)!);

    const data = courses.map(({ roster, ...course }) => {
      let expectedRevenue = 0;
      let collectedRevenue = 0;
      let overdueDebt = 0;

      for (const student of roster) {
        for (const charge of student.charges) {
          expectedRevenue += charge.amount;
          collectedRevenue += charge.paidAmount;
          if (
            charge.status === 'OVERDUE' ||
            (charge.dueDate &&
              new Date(charge.dueDate) < new Date() &&
              charge.paidAmount < charge.amount)
          ) {
            overdueDebt += Math.max(0, charge.amount - charge.paidAmount);
          }
        }
      }

      const collectionRate =
        expectedRevenue > 0
          ? Math.round((collectedRevenue / expectedRevenue) * 100)
          : 100;

      return {
        ...course,
        expectedRevenue,
        collectedRevenue,
        overdueDebt,
        collectionRate,
      };
    });

    return {
      data,
      meta: {
        total,
        page,
        limit,
        lastPage: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: number, academicYearId?: number) {
    const year =
      academicYearId === undefined
        ? undefined
        : await this.academicYears.requireYear(academicYearId);
    const studentRelations = {
      guardian: {
        include: {
          students: {
            where: { deletedAt: null },
            select: { id: true, name: true, courseId: true },
          },
        },
      },
    } as const;
    const charges = {
      where: { deletedAt: null, status: { not: 'CANCELLED' as const } },
      select: {
        id: true,
        amount: true,
        paidAmount: true,
        dueDate: true,
        status: true,
      },
    } as const;
    const course = year
      ? await this.prisma.course.findFirst({
          where: {
            id,
            deletedAt: null,
            academicYearId: year.id,
            tenantId: year.tenantId,
          },
          include: {
            enrollments: {
              where: {
                tenantId: year.tenantId,
                academicYearId: year.id,
                status: EnrollmentStatus.ACTIVE,
                student: { deletedAt: null },
              },
              orderBy: { student: { name: 'asc' } },
              select: {
                student: { include: studentRelations },
                financialSetup: true,
                charges,
              },
            },
          },
        })
      : await this.prisma.course.findFirst({
          where: { id, deletedAt: null },
          include: {
            students: {
              where: { deletedAt: null, ...notWithdrawnFrom(id) },
              orderBy: { name: 'asc' },
              include: {
                ...studentRelations,
                charges,
              },
            },
          },
        });
    if (!course) throw new NotFoundException(`Course #${id} not found`);
    if (!('enrollments' in course)) return course;
    const { enrollments, ...record } = course;
    return {
      ...record,
      students: enrollments.map(({ student, financialSetup, charges }) => ({
        ...student,
        courseId: id,
        financialSetup,
        charges,
      })),
    };
  }

  async update(id: number, dto: UpdateCourseDto) {
    await this.academicAuthority.assertManagedLocally('courses');
    await this.findOne(id);
    return this.prisma.course.update({ where: { id }, data: dto });
  }

  async remove(id: number) {
    await this.academicAuthority.assertManagedLocally('courses');
    await this.findOne(id);
    return this.prisma.course.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  }

  async exportToXlsx(academicYearId?: number): Promise<Buffer> {
    const year =
      academicYearId === undefined
        ? undefined
        : await this.academicYears.requireYear(academicYearId);
    const courses = await this.prisma.course.findMany({
      where: {
        deletedAt: null,
        ...(year ? { academicYearId: year.id, tenantId: year.tenantId } : {}),
      },
      include: {
        enrollments: year
          ? {
              where: {
                tenantId: year.tenantId,
                academicYearId: year.id,
                status: EnrollmentStatus.ACTIVE,
                student: { deletedAt: null },
              },
              select: { id: true },
            }
          : false,
        students: {
          where: { deletedAt: null, status: StudentStatus.ACTIVE },
          select: {
            enrollments: {
              where: { status: EnrollmentStatus.INACTIVE },
              select: { courseId: true },
            },
          },
        },
      },
    });

    const rows = courses.sort(byYearAndLevel).map((c) => ({
      id: c.id,
      nombre: c.name,
      nivel: '—',
      matriculaActual: year
        ? c.enrollments.length
        : c.students.filter(
            ({ enrollments }) =>
              !enrollments.some(({ courseId }) => courseId === c.id),
          ).length,
    }));

    return buildWorkbook(
      'Cursos',
      [
        { header: 'ID', key: 'id', width: 8 },
        { header: 'Nombre del Curso', key: 'nombre', width: 30 },
        { header: 'Nivel', key: 'nivel', width: 16 },
        { header: 'Matrícula Actual', key: 'matriculaActual', width: 18 },
      ],
      rows,
    );
  }
}
