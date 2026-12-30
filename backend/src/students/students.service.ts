import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateStudentDto } from './dto/create-student.dto';
import { UpdateStudentDto } from './dto/update-student.dto';
import { ReviewStudentNameDto } from './dto/review-student-name.dto';
import { validateNameTokenPreservation } from './student-name-validation.util';
import { EnrollmentStatus, Prisma, StudentStatus } from '@prisma/client';
import { buildWorkbook } from '../common/excel/excel.helper';
import { buildStudentSearchWhere } from '../common/search/flexible-search';
import { isMonthlyCharge } from '../charges/year-plan-summary';
import { AcademicYearsService } from '../academic-years/academic-years.service';
import { AcademicAuthorityService } from '../academic-authority/academic-authority.service';

const STUDENT_STATUS_LABELS: Record<StudentStatus, string> = {
  ACTIVE: 'Activo',
  INACTIVE: 'Inactivo',
  GRADUATED: 'Egresado',
};

/**
 * Withdrawn when no enrollment in scope is active: the ones of the requested
 * year, or all of them. `Student.status` does not follow the enrollment.
 */
const enrollmentStatusOf = (
  enrollments: { status: EnrollmentStatus }[],
): EnrollmentStatus | undefined =>
  enrollments.length === 0
    ? undefined
    : enrollments.some(({ status }) => status === EnrollmentStatus.ACTIVE)
      ? EnrollmentStatus.ACTIVE
      : EnrollmentStatus.INACTIVE;

const RELATED_RECORD_NOT_FOUND =
  'Registro relacionado no encontrado o pertenece a otro colegio';
const COURSE_OUTSIDE_ACTIVE_YEAR =
  'El curso no pertenece al año académico activo';

@Injectable()
export class StudentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly academicYears: AcademicYearsService,
    private readonly academicAuthority: AcademicAuthorityService,
  ) {}

  /**
   * Student.courseId mirrors the ACTIVE year's enrollment: the course must
   * belong to that year.
   */
  private async activeYearForCourse(
    courseId: number | undefined,
    studentTenantId?: string,
  ) {
    const course =
      courseId !== undefined
        ? await this.prisma.course.findFirst({
            where: { id: courseId, deletedAt: null },
            select: { academicYearId: true, tenantId: true },
          })
        : null;
    const tenantId = course?.tenantId ?? studentTenantId;
    if (!tenantId) throw new NotFoundException(RELATED_RECORD_NOT_FOUND);
    const activeYear = await this.academicYears.activeYear(tenantId);
    if (course && course.academicYearId !== activeYear.id) {
      throw new BadRequestException(COURSE_OUTSIDE_ACTIVE_YEAR);
    }
    return activeYear;
  }

  private async assertStudentRelationsExist(
    courseId?: number,
    guardianId?: number,
  ): Promise<void> {
    const [course, guardian] = await Promise.all([
      courseId
        ? this.prisma.course.findFirst({
            where: { id: courseId, deletedAt: null },
            select: { id: true },
          })
        : Promise.resolve({ id: null }),
      guardianId
        ? this.prisma.guardian.findFirst({
            where: { id: guardianId, deletedAt: null },
            select: { id: true },
          })
        : Promise.resolve({ id: null }),
    ]);

    if (!course || !guardian) {
      throw new NotFoundException(RELATED_RECORD_NOT_FOUND);
    }
  }

  async create(dto: CreateStudentDto) {
    await this.academicAuthority.assertManagedLocally('students');
    await this.assertStudentRelationsExist(dto.courseId, dto.guardianId);
    const activeYear = await this.activeYearForCourse(dto.courseId);
    const name = this.legacyName(dto.firstName, dto.lastName);

    try {
      const student = await this.prisma.$transaction(async (tx) => {
        const created = await tx.student.create({
          data: {
            rut: dto.rut,
            firstName: dto.firstName,
            lastName: dto.lastName,
            courseId: dto.courseId,
            guardianId: dto.guardianId,
            status: dto.status,
            name,
          },
          include: { course: true, guardian: true },
        });
        // The financial plan is configured on this enrollment.
        await tx.enrollment.create({
          data: {
            tenantId: created.tenantId,
            studentId: created.id,
            courseId: created.courseId,
            academicYearId: activeYear.id,
            status:
              created.status === StudentStatus.ACTIVE ? 'ACTIVE' : 'INACTIVE',
          },
        });
        return created;
      });
      return { ...student, integrationReady: true };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          `Student with RUT ${dto.rut} already exists`,
        );
      }
      throw error;
    }
  }

  async findAll(
    courseId?: number,
    page = 1,
    limit = 50,
    search?: string,
    status?: StudentStatus,
    guardianId?: number,
    academicYearId?: number,
    enrollmentStatus?: EnrollmentStatus,
  ) {
    const skip = (page - 1) * limit;
    const year =
      academicYearId === undefined
        ? undefined
        : await this.academicYears.requireYear(academicYearId);
    const yearEnrollment = year
      ? {
          academicYearId: year.id,
          tenantId: year.tenantId,
          ...(courseId ? { courseId } : {}),
        }
      : undefined;
    const where: Prisma.StudentWhereInput = {
      deletedAt: null,
      ...(year ? { tenantId: year.tenantId } : {}),
      ...(yearEnrollment
        ? {
            enrollments: {
              some: {
                ...yearEnrollment,
                ...(enrollmentStatus ? { status: enrollmentStatus } : {}),
              },
            },
          }
        : {
            ...(courseId ? { courseId } : {}),
            ...(enrollmentStatus === EnrollmentStatus.ACTIVE
              ? { enrollments: { some: { status: EnrollmentStatus.ACTIVE } } }
              : enrollmentStatus === EnrollmentStatus.INACTIVE
                ? {
                    enrollments: {
                      some: {},
                      none: { status: EnrollmentStatus.ACTIVE },
                    },
                  }
                : {}),
          }),
      ...(guardianId ? { guardianId } : {}),
      ...(status ? { status } : {}),
      ...(buildStudentSearchWhere(search) ?? {}),
    };

    const pageQuery = {
      where,
      orderBy: { name: 'asc' as const },
      skip,
      take: limit,
    };
    const related = {
      course: true,
      guardian: true,
      charges: {
        where: {
          status: 'OVERDUE' as const,
          deletedAt: null,
          ...(academicYearId !== undefined
            ? { enrollment: { academicYearId } }
            : {}),
        },
        select: { amount: true, paidAmount: true },
      },
    } as const;
    const enrollmentRelations = {
      course: true,
      charges: {
        where: { deletedAt: null, status: { not: 'CANCELLED' as const } },
        select: {
          isEnrollmentFee: true,
          prepaymentId: true,
          concept: { select: { name: true } },
        },
      },
    } as const;
    type YearAwareStudent = Prisma.StudentGetPayload<{
      include: typeof related;
    }> & {
      enrollments?: Prisma.EnrollmentGetPayload<{
        include: typeof enrollmentRelations;
      }>[];
    };
    const [students, total]: [YearAwareStudent[], number] = await Promise.all([
      yearEnrollment
        ? this.prisma.student.findMany({
            ...pageQuery,
            include: {
              ...related,
              enrollments: {
                where: yearEnrollment,
                include: enrollmentRelations,
              },
            },
          })
        : this.prisma.student
            .findMany({
              ...pageQuery,
              include: {
                ...related,
                enrollments: { select: { status: true } },
              },
            })
            .then((rows) =>
              rows.map(({ enrollments, ...student }) => ({
                ...student,
                enrollmentStatus: enrollmentStatusOf(enrollments ?? []),
              })),
            ),
      this.prisma.student.count({ where }),
    ]);

    const dataWithDebt = students.map(
      ({ charges, enrollments, ...student }) => {
        const enrollment = enrollments?.[0];
        const billing = enrollment?.charges.reduce(
          (summary, charge) => {
            if (isMonthlyCharge(charge)) summary.monthlyCount++;
            else summary.enrollmentFeeCount++;
            summary.prepaid ||= charge.prepaymentId !== null;
            return summary;
          },
          { enrollmentFeeCount: 0, monthlyCount: 0, prepaid: false },
        );
        const overdueDebt = charges.reduce(
          (sum, charge) => sum + Math.max(0, charge.amount - charge.paidAmount),
          0,
        );
        return {
          ...student,
          ...(enrollment
            ? {
                courseId: enrollment.courseId,
                course: enrollment.course,
                financialSetup: enrollment.financialSetup,
                enrollmentStatus: enrollment.status,
                yearBilling: billing,
              }
            : {}),
          overdueDebt,
          integrationReady: this.isIntegrationReady(student),
        };
      },
    );

    return {
      data: dataWithDebt,
      meta: {
        total,
        page,
        limit,
        lastPage: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: number) {
    // `course` es el del año vigente; la ficha muestra el del año que se mira.
    const enrollments = {
      select: {
        academicYearId: true,
        status: true,
        course: { select: { name: true } },
      },
    };
    const student = await this.prisma.student.findFirst({
      where: { id, deletedAt: null },
      include: {
        course: true,
        enrollments,
        guardian: {
          include: {
            students: {
              where: { deletedAt: null },
              include: { course: true, enrollments },
              orderBy: { name: 'asc' },
            },
          },
        },
        payments: {
          where: {
            deletedAt: null,
            paymentGroup: { is: { deletedAt: null } },
          },
          orderBy: { paymentDate: 'desc' },
        },
      },
    });
    if (!student) throw new NotFoundException(`Student #${id} not found`);
    return {
      ...student,
      integrationReady: this.isIntegrationReady(student),
    };
  }

  async update(id: number, dto: UpdateStudentDto) {
    await this.academicAuthority.assertStudentUpdateAllowed(dto);
    const current = await this.findOne(id);
    await this.assertStudentRelationsExist(dto.courseId, dto.guardianId);
    const activeYear =
      dto.courseId !== undefined || dto.status !== undefined
        ? await this.activeYearForCourse(dto.courseId, current.tenantId)
        : null;
    const { name: requestedLegacyName, firstName, lastName, ...updates } = dto;
    const nextFirstName = firstName ?? current.firstName;
    const nextLastName = lastName ?? current.lastName;
    const derivedLegacyName =
      nextFirstName && nextLastName
        ? this.legacyName(nextFirstName, nextLastName)
        : requestedLegacyName?.trim();

    try {
      const student = await this.prisma.student.update({
        where: { id },
        data: {
          ...updates,
          ...(firstName !== undefined ? { firstName } : {}),
          ...(lastName !== undefined ? { lastName } : {}),
          ...(derivedLegacyName ? { name: derivedLegacyName } : {}),
        },
        include: { course: true, guardian: true },
      });
      if (activeYear) {
        await this.prisma.enrollment.updateMany({
          where: { studentId: id, academicYearId: activeYear.id },
          data: {
            ...(dto.courseId !== undefined ? { courseId: dto.courseId } : {}),
            ...(dto.status !== undefined
              ? {
                  status:
                    dto.status === StudentStatus.ACTIVE ? 'ACTIVE' : 'INACTIVE',
                }
              : {}),
          },
        });
      }
      return {
        ...student,
        integrationReady: this.isIntegrationReady(student),
      };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          `Student with RUT ${dto.rut} already exists`,
        );
      }
      throw error;
    }
  }

  async remove(id: number) {
    await this.academicAuthority.assertManagedLocally('students');
    await this.findOne(id);
    return this.prisma.$transaction(async (tx) => {
      await tx.enrollment.updateMany({
        where: { studentId: id, status: 'ACTIVE' },
        data: { status: 'INACTIVE' },
      });
      return tx.student.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
    });
  }

  async exportToXlsx(
    courseId?: number,
    academicYearId?: number,
  ): Promise<Buffer> {
    const year =
      academicYearId === undefined
        ? undefined
        : await this.academicYears.requireYear(academicYearId);
    const enrollmentWhere = year
      ? {
          tenantId: year.tenantId,
          academicYearId: year.id,
          ...(courseId ? { courseId } : {}),
        }
      : undefined;
    const where: Prisma.StudentWhereInput = {
      deletedAt: null,
      ...(year
        ? { tenantId: year.tenantId, enrollments: { some: enrollmentWhere } }
        : courseId
          ? { courseId }
          : {}),
    };

    const query = { where, orderBy: { name: 'asc' as const } };
    const data = enrollmentWhere
      ? (
          await this.prisma.student.findMany({
            ...query,
            include: {
              course: true,
              guardian: true,
              enrollments: {
                where: enrollmentWhere,
                select: { status: true, course: { select: { name: true } } },
              },
            },
          })
        ).map(({ enrollments, ...student }) => ({
          ...student,
          courseName: enrollments[0]?.course.name,
          enrollmentStatus: enrollmentStatusOf(enrollments),
        }))
      : (
          await this.prisma.student.findMany({
            ...query,
            include: {
              course: true,
              guardian: true,
              enrollments: { select: { status: true } },
            },
          })
        ).map(({ enrollments, ...student }) => ({
          ...student,
          courseName: student.course.name,
          enrollmentStatus: enrollmentStatusOf(enrollments),
        }));

    const rows = data.map((s) => ({
      id: s.id,
      rut: s.rut,
      nombre: s.name,
      curso: s.courseName ?? '—',
      estado:
        s.status === StudentStatus.ACTIVE &&
        s.enrollmentStatus === EnrollmentStatus.INACTIVE
          ? 'Retirado'
          : STUDENT_STATUS_LABELS[s.status],
      apoderado: s.guardian?.name ?? 'Sin Apoderado',
    }));

    return buildWorkbook(
      'Alumnos',
      [
        { header: 'ID', key: 'id', width: 8 },
        { header: 'RUT', key: 'rut', width: 16 },
        { header: 'Nombre', key: 'nombre', width: 35 },
        { header: 'Curso', key: 'curso', width: 22 },
        { header: 'Estado', key: 'estado', width: 14 },
        { header: 'Apoderado', key: 'apoderado', width: 35 },
      ],
      rows,
    );
  }

  async getNameReviewQueue(tenantId?: string) {
    const where: Prisma.StudentWhereInput = {
      deletedAt: null,
      status: StudentStatus.ACTIVE,
      ...(tenantId ? { tenantId } : {}),
      OR: [
        { firstName: null },
        { firstName: '' },
        { lastName: null },
        { lastName: '' },
      ],
    };

    const students = await this.prisma.student.findMany({
      where,
      orderBy: [{ courseId: 'asc' }, { name: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        integrationId: true,
        name: true,
        firstName: true,
        lastName: true,
        status: true,
        courseId: true,
        course: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    const items = students.map((s) => ({
      id: s.id,
      integrationId: s.integrationId,
      name: s.name,
      firstName: s.firstName ?? '',
      lastName: s.lastName ?? '',
      status: s.status,
      course: s.course,
      reason: 'STUDENT_STRUCTURED_NAME_MISSING',
      tokenCount: s.name.split(/\s+/).filter(Boolean).length,
    }));

    return {
      data: items,
      meta: {
        pendingCount: items.length,
      },
    };
  }

  async reviewStudentName(
    id: number,
    dto: ReviewStudentNameDto,
    actor?: { id?: number; email?: string; role?: string },
  ) {
    await this.academicAuthority.assertManagedLocally('students');
    const student = await this.prisma.student.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        integrationId: true,
        name: true,
        firstName: true,
        lastName: true,
        status: true,
        courseId: true,
        course: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    if (!student) {
      throw new NotFoundException(`Student #${id} not found`);
    }

    const validation = validateNameTokenPreservation(
      student.name,
      dto.firstName,
      dto.lastName,
    );

    if (!validation.valid) {
      throw new BadRequestException(
        validation.reason ||
          'Los nombres y apellidos deben conservar exactamente las palabras del nombre original.',
      );
    }

    const cleanFirstName = dto.firstName.trim().replace(/\s+/g, ' ');
    const cleanLastName = dto.lastName.trim().replace(/\s+/g, ' ');

    const previousClassification =
      !student.firstName?.trim() || !student.lastName?.trim()
        ? 'STUDENT_STRUCTURED_NAME_MISSING'
        : 'STRUCTURED';

    const updated = await this.prisma.student.update({
      where: { id },
      data: {
        firstName: cleanFirstName,
        lastName: cleanLastName,
      },
      select: {
        id: true,
        integrationId: true,
        name: true,
        firstName: true,
        lastName: true,
        status: true,
        courseId: true,
        course: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    this.logger.log(
      `[STUDENT_NAME_REVIEW_AUDIT] studentId=${student.id} integrationId=${student.integrationId} actorId=${actor?.id ?? 'system'} actorRole=${actor?.role ?? 'admin'} previousClassification=${previousClassification} newClassification=STRUCTURED timestamp=${new Date().toISOString()}`,
    );

    return {
      data: {
        ...updated,
        integrationReady: true,
      },
    };
  }

  private readonly logger = new Logger('StudentNameReview');

  private legacyName(firstName: string, lastName: string): string {
    return `${firstName.trim()} ${lastName.trim()}`;
  }

  private isIntegrationReady(student: {
    firstName: string | null;
    lastName: string | null;
  }): boolean {
    return Boolean(student.firstName?.trim() && student.lastName?.trim());
  }
}
