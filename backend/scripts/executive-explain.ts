/**
 * Evidencia para decidir los índices diferidos de ADR-0031.
 *
 * Genera un colegio SINTÉTICO (~2.500 alumnos), ejecuta las consultas del
 * dashboard, de morosos y de resumen de matrícula con
 * `EXPLAIN (ANALYZE, BUFFERS)` y mide la latencia de cada endpoint.
 *
 * Solo corre contra una base local de pruebas: rechaza cualquier host que no
 * sea localhost/127.0.0.1/[::1]. Al terminar borra los datos que creó.
 *
 *   DATABASE_URL=postgresql://...@127.0.0.1:15432/edupay_test?schema=public \
 *     npx ts-node --project tsconfig.json scripts/executive-explain.ts [--plans]
 *
 * `--plans` imprime además el plan completo de cada consulta.
 */
import { Prisma } from '@prisma/client';
import { ExecutiveClock } from '../src/integrations/executive/executive-clock';
import { ExecutiveCollectionsService } from '../src/integrations/executive/executive-collections.service';
import { ExecutiveOverviewService } from '../src/integrations/executive/executive-overview.service';
import { ExecutiveScopeService } from '../src/integrations/executive/executive-scope.service';
import type { ExecutivePrincipal } from '../src/integrations/executive/executive.types';
import { PrismaService } from '../src/prisma/prisma.service';

const TENANT = 'bench-exec-tenant';
const STUDENTS = 2500;
const COURSES = 60;
const CANONICAL_YEAR = '00000000-0000-4000-8000-0000000000b1';
const REPETITIONS = 7;
/** 19-dic-2026 00:05 en Chile (UTC-3 en verano). */
const AS_OF = new Date('2026-12-19T03:05:00.000Z');

function assertLocalDatabase(): void {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error('DATABASE_URL no está configurada');
  const host = new URL(raw).hostname;
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(host)) {
    throw new Error(
      'Este script solo corre contra una base local de pruebas (host no local).',
    );
  }
}

class FixedClock extends ExecutiveClock {
  now(): Date {
    return AS_OF;
  }
}

type PlanRecord = {
  label: string;
  executionMs: number;
  planningMs: number;
  plan: string;
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function purge(prisma: PrismaService): Promise<void> {
  const where = { tenantId: TENANT };
  await prisma.payment.deleteMany({ where });
  await prisma.charge.deleteMany({ where });
  await prisma.enrollment.deleteMany({ where });
  await prisma.student.deleteMany({ where });
  await prisma.guardian.deleteMany({ where });
  await prisma.course.deleteMany({ where });
  await prisma.paymentConcept.deleteMany({ where });
  await prisma.academicYear.deleteMany({ where });
  await prisma.tenant.deleteMany({ where: { id: TENANT } });
}

async function seed(prisma: PrismaService): Promise<void> {
  await purge(prisma);
  await prisma.tenant.create({
    data: {
      id: TENANT,
      name: 'Colegio sintético de rendimiento',
      slug: TENANT,
      isActive: true,
    },
  });
  const year = await prisma.academicYear.create({
    data: {
      tenantId: TENANT,
      label: '2026',
      canonicalAcademicYearId: CANONICAL_YEAR,
      startDate: new Date('2026-03-02'),
      endDate: new Date('2026-12-31'),
      status: 'ACTIVE',
    },
  });
  await prisma.course.createMany({
    data: Array.from({ length: COURSES }, (_, i) => ({
      tenantId: TENANT,
      academicYearId: year.id,
      name: `Curso sintético ${String(i + 1).padStart(2, '0')}`,
      canonicalCourseId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    })),
  });
  const courses = await prisma.course.findMany({
    where: { tenantId: TENANT },
    orderBy: { id: 'asc' },
    select: { id: true },
  });

  const guardianCount = Math.ceil(STUDENTS * 0.7);
  await prisma.guardian.createMany({
    data: Array.from({ length: guardianCount }, (_, i) => ({
      tenantId: TENANT,
      name: `Apoderado sintético ${String(i + 1).padStart(5, '0')}`,
      rut: `${10000000 + i}-K`,
      email: `apoderado${i + 1}@example.test`,
    })),
  });
  const guardians = await prisma.guardian.findMany({
    where: { tenantId: TENANT },
    orderBy: { id: 'asc' },
    select: { id: true },
  });

  await prisma.student.createMany({
    data: Array.from({ length: STUDENTS }, (_, i) => ({
      tenantId: TENANT,
      guardianId: guardians[i % guardians.length].id,
      courseId: courses[i % courses.length].id,
      name: `Alumno sintético ${String(i + 1).padStart(5, '0')}`,
      rut: `${20000000 + i}-1`,
      canonicalStudentId: `00000000-0000-4000-9000-${String(i + 1).padStart(12, '0')}`,
    })),
  });
  const students = await prisma.student.findMany({
    where: { tenantId: TENANT },
    orderBy: { id: 'asc' },
    select: { id: true, courseId: true },
  });
  await prisma.enrollment.createMany({
    data: students.map((s) => ({
      tenantId: TENANT,
      studentId: s.id,
      courseId: s.courseId as number,
      academicYearId: year.id,
      financialSetup: 'CONFIGURED' as const,
      status: 'ACTIVE' as const,
    })),
  });
  const enrollments = await prisma.enrollment.findMany({
    where: { tenantId: TENANT },
    select: { id: true, studentId: true },
  });
  const enrollmentOf = new Map(enrollments.map((e) => [e.studentId, e.id]));

  const matricula = await prisma.paymentConcept.create({
    data: { tenantId: TENANT, name: 'Matrícula 2026', defaultAmount: 100000 },
  });
  const mensualidad = await prisma.paymentConcept.create({
    data: { tenantId: TENANT, name: 'Mensualidad 2026', defaultAmount: 50000 },
  });

  // Matrícula + 10 mensualidades (mar–dic). ~20 % de las familias atrasadas.
  const charges: Prisma.ChargeCreateManyInput[] = [];
  students.forEach((s, idx) => {
    const behind = idx % 5 === 0;
    for (let m = 0; m <= 10; m += 1) {
      const isFee = m === 0;
      const due = new Date(
        Date.UTC(2026, 2 + (isFee ? -1 : m - 1), isFee ? 1 : 10),
      );
      const amount = isFee ? 100000 : 50000;
      const settled = due < AS_OF && !(behind && m >= 6);
      const partial = behind && m === 6 ? Math.floor(amount / 2) : 0;
      charges.push({
        tenantId: TENANT,
        studentId: s.id,
        enrollmentId: enrollmentOf.get(s.id) as number,
        conceptId: isFee ? matricula.id : mensualidad.id,
        amount,
        paidAmount: settled ? amount : partial,
        dueDate: due,
        status: settled ? 'PAID' : partial > 0 ? 'PARTIALLY_PAID' : 'PENDING',
        isEnrollmentFee: isFee,
      });
    }
  });
  for (let i = 0; i < charges.length; i += 2000) {
    await prisma.charge.createMany({ data: charges.slice(i, i + 2000) });
  }

  const stored = await prisma.charge.findMany({
    where: { tenantId: TENANT, paidAmount: { gt: 0 } },
    select: {
      id: true,
      studentId: true,
      conceptId: true,
      paidAmount: true,
      dueDate: true,
    },
  });
  for (let i = 0; i < stored.length; i += 2000) {
    await prisma.payment.createMany({
      data: stored.slice(i, i + 2000).map((c) => ({
        tenantId: TENANT,
        chargeId: c.id,
        studentId: c.studentId,
        conceptId: c.conceptId,
        amount: c.paidAmount,
        method: 'TRANSFER' as const,
        source: 'MANUAL' as const,
        paymentDate: c.dueDate,
      })),
    });
  }
  console.log(
    `Datos sintéticos: ${STUDENTS} alumnos, ${guardianCount} apoderados, ${COURSES} cursos, ${charges.length} cargos, ${stored.length} pagos.`,
  );
}

async function main(): Promise<void> {
  assertLocalDatabase();
  const showPlans = process.argv.includes('--plans');
  const prisma = new PrismaService();
  const plans: PlanRecord[] = [];
  let current = 'sin etiqueta';
  let capture = false;
  let counter = 0;

  const original = prisma.$queryRaw.bind(prisma);
  const unsafe = prisma.$queryRawUnsafe.bind(prisma);
  (prisma as unknown as { $queryRaw: unknown }).$queryRaw = async (
    query: Prisma.Sql,
    ...rest: unknown[]
  ) => {
    if (capture && typeof query?.text === 'string') {
      counter += 1;
      const ordinal = counter;
      const rows = await unsafe<{ 'QUERY PLAN': string }[]>(
        `EXPLAIN (ANALYZE, BUFFERS) ${query.text}`,
        ...query.values,
      );
      const text = rows.map((r) => r['QUERY PLAN']).join('\n');
      const exec = /Execution Time: ([\d.]+) ms/.exec(text);
      const plan = /Planning Time: ([\d.]+) ms/.exec(text);
      plans.push({
        label: `${current} #${ordinal}`,
        executionMs: exec ? Number(exec[1]) : NaN,
        planningMs: plan ? Number(plan[1]) : NaN,
        plan: text,
      });
    }
    return (original as (q: unknown, ...r: unknown[]) => unknown)(
      query,
      ...rest,
    );
  };

  try {
    await seed(prisma);
    await prisma.$executeRawUnsafe('ANALYZE');

    const clock = new FixedClock();
    const scope = new ExecutiveScopeService(prisma, clock);
    const overview = new ExecutiveOverviewService(prisma, scope);
    const collections = new ExecutiveCollectionsService(prisma, scope);
    const principal: ExecutivePrincipal = {
      sub: 'bench-actor',
      sid: 'bench-session',
      jti: 'bench-jti',
      membershipId: '00000000-0000-4000-8000-00000000aaaa',
      canonicalTenantId: '00000000-0000-4000-8000-00000000bbbb',
      localTenantId: TENANT,
      roles: ['DIRECTIVO'],
    };

    const endpoints: [string, () => Promise<unknown>][] = [
      ['dashboard', () => overview.dashboard(principal, CANONICAL_YEAR)],
      [
        'delinquents (sortBy=overdueAmount, limit=50, includeTotal)',
        () =>
          collections.delinquents(principal, {
            canonicalAcademicYearId: CANONICAL_YEAR,
            sortBy: 'overdueAmount',
            limit: 50,
            includeTotal: 'true',
          }),
      ],
      [
        'delinquents (sortBy=oldestDueDate, limit=100)',
        () =>
          collections.delinquents(principal, {
            canonicalAcademicYearId: CANONICAL_YEAR,
            sortBy: 'oldestDueDate',
            limit: 100,
          }),
      ],
      [
        'enrollment-summary',
        () =>
          overview.enrollmentSummary(principal, {
            canonicalAcademicYearId: CANONICAL_YEAR,
            limit: 50,
          } as never),
      ],
    ];

    const report: string[] = [];
    for (const [label, run] of endpoints) {
      // Latencia de extremo a extremo del servicio (sin HTTP ni JWT), en caliente.
      await run();
      const times: number[] = [];
      for (let i = 0; i < REPETITIONS; i += 1) {
        const t0 = process.hrtime.bigint();
        await run();
        times.push(Number(process.hrtime.bigint() - t0) / 1e6);
      }
      // Planes: una pasada con captura.
      current = label;
      counter = 0;
      capture = true;
      await run();
      capture = false;
      report.push(
        `${label}: mediana ${median(times).toFixed(1)} ms (mín ${Math.min(...times).toFixed(1)}, máx ${Math.max(...times).toFixed(1)}) en ${REPETITIONS} ejecuciones`,
      );
    }

    console.log('\n== Latencia del servicio (sin HTTP) ==');
    report.forEach((line) => console.log(line));
    console.log('\n== EXPLAIN (ANALYZE, BUFFERS) por consulta ==');
    for (const p of plans) {
      console.log(
        `${p.label}: ejecución ${p.executionMs.toFixed(2)} ms, planificación ${p.planningMs.toFixed(2)} ms`,
      );
      if (showPlans) console.log(`${p.plan}\n`);
    }
    const seq = plans.filter((p) =>
      /Seq Scan on (charges|payments)\b/i.test(p.plan),
    );
    console.log(
      `\nConsultas con Seq Scan sobre Charge/Payment: ${seq.length} de ${plans.length}`,
    );
  } finally {
    await purge(prisma);
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
