import { randomUUID } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../../src/prisma/prisma.service';

/**
 * Datos 100 % sintéticos del namespace ejecutivo: dos colegios activos con
 * mappings canónicos distintos, un colegio inactivo y uno sin mapping.
 */
export const TENANT_A = 'tenant-exec-a';
export const TENANT_B = 'tenant-exec-b';
export const TENANT_INACTIVE = 'tenant-exec-inactive';
export const TENANT_UNMAPPED = 'tenant-exec-unmapped';
export const ALL_TENANTS = [
  TENANT_A,
  TENANT_B,
  TENANT_INACTIVE,
  TENANT_UNMAPPED,
];

export const CANONICAL = {
  tenantA: randomUUID(),
  tenantB: randomUUID(),
  tenantInactive: randomUUID(),
  /** Sin fila en TenantCanonicalMapping. */
  tenantUnmapped: randomUUID(),
  yearA: randomUUID(),
  yearA2027: randomUUID(),
  yearB: randomUUID(),
  courseA1: randomUUID(),
  courseA2: randomUUID(),
  courseB1: randomUUID(),
  studentA1: randomUUID(),
  studentA2: randomUUID(),
  studentA3: randomUUID(),
  studentA4: randomUUID(),
  studentA5: randomUUID(),
  studentB1: randomUUID(),
  pendingIntakeStudent: randomUUID(),
  conflictStudent: randomUUID(),
};

/** RUT sintéticos: nunca deben aparecer sin enmascarar en ninguna respuesta. */
export const SYNTHETIC_RUTS = {
  guardian1: '11.111.111-1',
  guardian2: '12.345.678-5',
  /** Mismo RUT en el colegio B: el lookup no debe cruzar tenants. */
  guardianB: '11.111.111-1',
  student: '22.222.222-2',
};

export type ExecutiveFixture = {
  userId: string;
  localEmail: string;
  localPassword: string;
  guardianA1: number;
  guardianA2: number;
  guardianA3: number;
  guardianB: number;
  studentRows: Record<'a1' | 'a2' | 'a3' | 'a4' | 'a5' | 'a6' | 'b1', number>;
};

export async function purgeExecutiveFixtures(
  prisma: PrismaService,
): Promise<void> {
  const where = { tenantId: { in: ALL_TENANTS } };
  await prisma.payment.deleteMany({ where });
  await prisma.paymentGroup.deleteMany({ where });
  await prisma.charge.deleteMany({ where });
  await prisma.enrollment.deleteMany({ where });
  await prisma.student.deleteMany({ where });
  await prisma.guardian.deleteMany({ where });
  await prisma.course.deleteMany({ where });
  await prisma.paymentConcept.deleteMany({ where });
  await prisma.academicFinancialProjection.deleteMany({ where });
  await prisma.academicYear.deleteMany({ where });
  await prisma.tenantCanonicalMapping.deleteMany({ where });
  await prisma.user.deleteMany({
    where: { email: 'exec-fixture@example.test' },
  });
  await prisma.role.deleteMany({ where: { name: 'EXEC_FIXTURE_ROLE' } });
  await prisma.tenant.deleteMany({ where: { id: { in: ALL_TENANTS } } });
}

const day = (value: string): Date => new Date(value);

export async function seedExecutiveFixtures(
  prisma: PrismaService,
): Promise<ExecutiveFixture> {
  await purgeExecutiveFixtures(prisma);

  for (const [id, isActive] of [
    [TENANT_A, true],
    [TENANT_B, true],
    [TENANT_INACTIVE, false],
    [TENANT_UNMAPPED, true],
  ] as const) {
    await prisma.tenant.create({
      data: { id, name: `Colegio sintético ${id}`, slug: id, isActive },
    });
  }

  const permission = await prisma.permission.upsert({
    where: { action: 'view:students' },
    create: { action: 'view:students' },
    update: {},
  });
  const role = await prisma.role.create({
    data: {
      name: 'EXEC_FIXTURE_ROLE',
      description: 'Rol sintético',
      permissions: { connect: [{ id: permission.id }] },
    },
  });
  const localPassword = 'synthetic-local-password';
  const user = await prisma.user.create({
    data: {
      email: 'exec-fixture@example.test',
      name: 'Usuaria local sintética',
      password: await bcrypt.hash(localPassword, 4),
      roleId: role.id,
      isActive: true,
      tenantId: TENANT_A,
    },
  });

  for (const [tenantId, canonicalTenantId] of [
    [TENANT_A, CANONICAL.tenantA],
    [TENANT_B, CANONICAL.tenantB],
    [TENANT_INACTIVE, CANONICAL.tenantInactive],
  ] as const) {
    await prisma.tenantCanonicalMapping.create({
      data: {
        tenantId,
        canonicalTenantId,
        assignedByUserId: user.id,
        correlationId: `exec-fixture-${tenantId}`,
        reason: 'Fixture sintético de pruebas',
      },
    });
  }

  const year = (
    tenantId: string,
    label: string,
    canonicalAcademicYearId: string,
    startDate: string,
    endDate: string,
    status: 'ACTIVE' | 'DRAFT' = 'ACTIVE',
  ) =>
    prisma.academicYear.create({
      data: {
        tenantId,
        label,
        canonicalAcademicYearId,
        startDate: day(startDate),
        endDate: day(endDate),
        status,
      },
    });
  const yearA = await year(
    TENANT_A,
    '2026',
    CANONICAL.yearA,
    '2026-03-02',
    '2026-12-31',
  );
  await year(
    TENANT_A,
    '2027',
    CANONICAL.yearA2027,
    '2027-03-01',
    '2027-12-31',
    'DRAFT',
  );
  const yearB = await year(
    TENANT_B,
    '2026',
    CANONICAL.yearB,
    '2026-03-02',
    '2026-12-31',
  );

  const course = (
    tenantId: string,
    academicYearId: number,
    name: string,
    canonicalCourseId: string,
  ) =>
    prisma.course.create({
      data: { tenantId, academicYearId, name, canonicalCourseId },
    });
  const courseA1 = await course(
    TENANT_A,
    yearA.id,
    '1° Básico A',
    CANONICAL.courseA1,
  );
  const courseA2 = await course(
    TENANT_A,
    yearA.id,
    '2° Básico A',
    CANONICAL.courseA2,
  );
  const courseB1 = await course(
    TENANT_B,
    yearB.id,
    '1° Básico B',
    CANONICAL.courseB1,
  );

  const guardian = (
    tenantId: string,
    name: string,
    rut: string | null,
    email: string | null,
  ) =>
    prisma.guardian.create({
      data: { tenantId, name, rut, email, phone: '+56 9 0000 0000' },
    });
  const guardianA1 = await guardian(
    TENANT_A,
    'Ana Pérez Soto',
    SYNTHETIC_RUTS.guardian1,
    'ana@example.test',
  );
  const guardianA2 = await guardian(
    TENANT_A,
    'Bruno Rojas Díaz',
    SYNTHETIC_RUTS.guardian2,
    'bruno@example.test',
  );
  const guardianA3 = await guardian(TENANT_A, 'Carla Soto Vera', null, null);
  const guardianB = await guardian(
    TENANT_B,
    'Diego Pérez Mora',
    SYNTHETIC_RUTS.guardianB,
    'diego@example.test',
  );

  const student = (
    tenantId: string,
    guardianId: number,
    courseId: number,
    name: string,
    rut: string,
    canonicalStudentId: string | null,
    deletedAt: Date | null = null,
  ) =>
    prisma.student.create({
      data: {
        tenantId,
        guardianId,
        courseId,
        name,
        rut,
        canonicalStudentId,
        deletedAt,
      },
    });
  const s1 = await student(
    TENANT_A,
    guardianA1.id,
    courseA1.id,
    'Alumno Uno',
    '20.000.001-1',
    CANONICAL.studentA1,
  );
  const s2 = await student(
    TENANT_A,
    guardianA1.id,
    courseA1.id,
    'Alumno Dos',
    '20.000.002-2',
    CANONICAL.studentA2,
  );
  const s3 = await student(
    TENANT_A,
    guardianA2.id,
    courseA2.id,
    'Alumno Tres',
    '20.000.003-3',
    CANONICAL.studentA3,
  );
  const s4 = await student(
    TENANT_A,
    guardianA3.id,
    courseA2.id,
    'Alumno Cuatro',
    '20.000.004-4',
    CANONICAL.studentA4,
  );
  const s5 = await student(
    TENANT_A,
    guardianA2.id,
    courseA2.id,
    'Alumno Cinco',
    '20.000.005-5',
    CANONICAL.studentA5,
  );
  const s6 = await student(
    TENANT_A,
    guardianA2.id,
    courseA2.id,
    'Alumno Eliminado',
    '20.000.006-6',
    null,
    new Date(),
  );
  const sb1 = await student(
    TENANT_B,
    guardianB.id,
    courseB1.id,
    'Alumno Ajeno',
    SYNTHETIC_RUTS.student,
    CANONICAL.studentB1,
  );

  const enrollment = (
    tenantId: string,
    studentId: number,
    courseId: number,
    academicYearId: number,
    financialSetup: 'PENDING' | 'CONFIGURED',
    status: 'ACTIVE' | 'INACTIVE' = 'ACTIVE',
  ) =>
    prisma.enrollment.create({
      data: {
        tenantId,
        studentId,
        courseId,
        academicYearId,
        financialSetup,
        status,
      },
    });
  const e1 = await enrollment(
    TENANT_A,
    s1.id,
    courseA1.id,
    yearA.id,
    'CONFIGURED',
  );
  const e2 = await enrollment(
    TENANT_A,
    s2.id,
    courseA1.id,
    yearA.id,
    'CONFIGURED',
  );
  const e3 = await enrollment(
    TENANT_A,
    s3.id,
    courseA2.id,
    yearA.id,
    'CONFIGURED',
  );
  const e4 = await enrollment(
    TENANT_A,
    s4.id,
    courseA2.id,
    yearA.id,
    'PENDING',
  );
  const e5 = await enrollment(
    TENANT_A,
    s5.id,
    courseA2.id,
    yearA.id,
    'CONFIGURED',
    'INACTIVE',
  );
  const e6 = await enrollment(
    TENANT_A,
    s6.id,
    courseA2.id,
    yearA.id,
    'CONFIGURED',
  );
  const eb1 = await enrollment(
    TENANT_B,
    sb1.id,
    courseB1.id,
    yearB.id,
    'CONFIGURED',
  );

  const concept = (tenantId: string, name: string) =>
    prisma.paymentConcept.create({
      data: { tenantId, name, defaultAmount: 50000 },
    });
  const matricula = await concept(TENANT_A, 'Matrícula 2026');
  const mensualidad = await concept(TENANT_A, 'Mensualidad 2026');
  const mensualidadB = await concept(TENANT_B, 'Mensualidad 2026');

  type ChargeSeed = {
    tenantId?: string;
    studentId: number;
    enrollmentId: number;
    conceptId: number;
    amount: number;
    paidAmount: number;
    dueDate: string;
    status: 'PENDING' | 'PARTIALLY_PAID' | 'PAID' | 'OVERDUE' | 'CANCELLED';
    isEnrollmentFee?: boolean;
    deletedAt?: Date | null;
  };
  const charge = (seed: ChargeSeed) =>
    prisma.charge.create({
      data: {
        tenantId: seed.tenantId ?? TENANT_A,
        studentId: seed.studentId,
        enrollmentId: seed.enrollmentId,
        conceptId: seed.conceptId,
        amount: seed.amount,
        paidAmount: seed.paidAmount,
        dueDate: day(seed.dueDate),
        status: seed.status,
        isEnrollmentFee: seed.isEnrollmentFee ?? false,
        deletedAt: seed.deletedAt ?? null,
      },
    });

  // Alumno Uno: matrícula pagada, cuota parcial vencida y cuota que vence el 18-dic.
  const s1Fee = await charge({
    studentId: s1.id,
    enrollmentId: e1.id,
    conceptId: matricula.id,
    amount: 100000,
    paidAmount: 100000,
    dueDate: '2026-03-01',
    status: 'PAID',
    isEnrollmentFee: true,
  });
  const s1Nov = await charge({
    studentId: s1.id,
    enrollmentId: e1.id,
    conceptId: mensualidad.id,
    amount: 50000,
    paidAmount: 20000,
    dueDate: '2026-11-10',
    status: 'PARTIALLY_PAID',
  });
  await charge({
    studentId: s1.id,
    enrollmentId: e1.id,
    conceptId: mensualidad.id,
    amount: 50000,
    paidAmount: 0,
    dueDate: '2026-12-18',
    status: 'PENDING',
  });
  // Alumno Dos: matrícula emitida sin pagar y cuota cancelada (no cuenta).
  await charge({
    studentId: s2.id,
    enrollmentId: e2.id,
    conceptId: matricula.id,
    amount: 100000,
    paidAmount: 0,
    dueDate: '2026-12-01',
    status: 'PENDING',
    isEnrollmentFee: true,
  });
  await charge({
    studentId: s2.id,
    enrollmentId: e2.id,
    conceptId: mensualidad.id,
    amount: 40000,
    paidAmount: 0,
    dueDate: '2026-10-01',
    status: 'CANCELLED',
  });
  // Alumno Tres: una vencida y una marcada OVERDUE pero con vencimiento futuro.
  await charge({
    studentId: s3.id,
    enrollmentId: e3.id,
    conceptId: mensualidad.id,
    amount: 60000,
    paidAmount: 0,
    dueDate: '2026-12-17',
    status: 'PENDING',
  });
  await charge({
    studentId: s3.id,
    enrollmentId: e3.id,
    conceptId: mensualidad.id,
    amount: 50000,
    paidAmount: 0,
    dueDate: '2027-01-10',
    status: 'OVERDUE',
  });
  // Alumno Cuatro: al día.
  const s4Paid = await charge({
    studentId: s4.id,
    enrollmentId: e4.id,
    conceptId: mensualidad.id,
    amount: 50000,
    paidAmount: 50000,
    dueDate: '2026-10-10',
    status: 'PAID',
  });
  // Excluidos: matrícula INACTIVE, alumno eliminado y cargo eliminado.
  await charge({
    studentId: s5.id,
    enrollmentId: e5.id,
    conceptId: mensualidad.id,
    amount: 70000,
    paidAmount: 0,
    dueDate: '2026-09-01',
    status: 'PENDING',
  });
  await charge({
    studentId: s6.id,
    enrollmentId: e6.id,
    conceptId: mensualidad.id,
    amount: 80000,
    paidAmount: 0,
    dueDate: '2026-09-01',
    status: 'PENDING',
  });
  await charge({
    studentId: s3.id,
    enrollmentId: e3.id,
    conceptId: mensualidad.id,
    amount: 90000,
    paidAmount: 0,
    dueDate: '2026-09-01',
    status: 'PENDING',
    deletedAt: new Date(),
  });
  // Colegio B: morosidad propia que jamás debe verse desde A.
  await charge({
    tenantId: TENANT_B,
    studentId: sb1.id,
    enrollmentId: eb1.id,
    conceptId: mensualidadB.id,
    amount: 999000,
    paidAmount: 0,
    dueDate: '2026-05-05',
    status: 'PENDING',
  });

  const payment = (
    chargeId: number,
    studentId: number,
    conceptId: number,
    amount: number,
    paymentDate: string,
    extra: Partial<{
      deletedAt: Date;
      boletaNumber: string;
      boletaFileUrl: string;
      payerRut: string;
    }> = {},
  ) =>
    prisma.payment.create({
      data: {
        tenantId: TENANT_A,
        chargeId,
        studentId,
        conceptId,
        amount,
        method: 'TRANSFER',
        source: 'MANUAL',
        paymentDate: day(paymentDate),
        ...extra,
      },
    });
  await payment(s1Fee.id, s1.id, matricula.id, 100000, '2026-03-01', {
    boletaNumber: 'B-100',
    boletaFileUrl: '/uploads/boleta-sintetica.pdf',
    payerRut: SYNTHETIC_RUTS.guardian1,
  });
  await payment(s1Nov.id, s1.id, mensualidad.id, 20000, '2026-11-12');
  await payment(s4Paid.id, s4.id, mensualidad.id, 50000, '2026-12-05');
  await payment(s4Paid.id, s4.id, mensualidad.id, 99999, '2026-12-06', {
    deletedAt: new Date(),
  });

  const projection = (
    academicStudentId: string,
    academicCourseId: string,
    writeOutcome: string,
  ) =>
    prisma.academicFinancialProjection.create({
      data: {
        tenantId: TENANT_A,
        canonicalTenantId: CANONICAL.tenantA,
        academicYearId: CANONICAL.yearA,
        academicStudentId,
        academicCourseId,
        academicEnrollmentId: randomUUID(),
        enrollmentStatus: 'ACTIVE',
        effectiveFrom: day('2026-03-02'),
        version: BigInt(1),
        sourceUpdatedAt: day('2026-12-01'),
        operation: 'UPSERT',
        writeOutcome,
      },
    });
  await projection(CANONICAL.studentA1, CANONICAL.courseA1, 'APPLIED');
  await projection(CANONICAL.studentA2, CANONICAL.courseA1, 'APPLIED');
  await projection(CANONICAL.studentA3, CANONICAL.courseA2, 'APPLIED');
  await projection(
    CANONICAL.pendingIntakeStudent,
    CANONICAL.courseA1,
    'PENDING_INTAKE',
  );
  await projection(CANONICAL.conflictStudent, CANONICAL.courseA2, 'CONFLICT');
  await projection(randomUUID(), CANONICAL.courseA2, 'SKIPPED');

  return {
    userId: user.id,
    localEmail: 'exec-fixture@example.test',
    localPassword,
    guardianA1: guardianA1.id,
    guardianA2: guardianA2.id,
    guardianA3: guardianA3.id,
    guardianB: guardianB.id,
    studentRows: {
      a1: s1.id,
      a2: s2.id,
      a3: s3.id,
      a4: s4.id,
      a5: s5.id,
      a6: s6.id,
      b1: sb1.id,
    },
  };
}
