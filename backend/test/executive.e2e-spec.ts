import { INestApplication, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';

import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { GlobalExceptionFilter } from '../src/common/filters/http-exception.filter';
import { TransformInterceptor } from '../src/common/interceptors/transform.interceptor';
import { LoggedValidationPipe } from '../src/common/pipes/logged-validation.pipe';
import { ExecutiveClock } from '../src/integrations/executive/executive-clock';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  CANONICAL,
  SYNTHETIC_RUTS,
  TENANT_A,
  purgeExecutiveFixtures,
  seedExecutiveFixtures,
  type ExecutiveFixture,
} from './helpers/executive-fixtures';
import {
  TEST_AUDIENCE,
  TEST_ISSUER,
  startIdentityFixture,
  type IdentityFixture,
} from './helpers/identity-jwks-fixture';

const BASE = '/api/integrations/executive/v1';
// 18-dic-2026 22:00 en Chile (UTC-3) = 19-dic 01:00Z: el día civil sigue siendo 18.
const DEC_18_2200_CL = new Date('2026-12-19T01:00:00Z');
// 19-dic-2026 00:05 en Chile = 19-dic 03:05Z.
const DEC_19_0005_CL = new Date('2026-12-19T03:05:00Z');

const ENV_KEYS = [
  'IDENTITY_JWKS_URI',
  'IDENTITY_ISSUER',
  'IDENTITY_EXECUTIVE_AUDIENCE',
  'IDENTITY_CLOCK_SKEW_SECONDS',
  'IDENTITY_JWKS_COOLDOWN_MS',
] as const;

type Json = Record<string, any>;

/** Recorre una respuesta y devuelve toda clave y valor de texto. */
function walk(value: unknown, keys: string[] = [], strings: string[] = []) {
  if (typeof value === 'string') strings.push(value);
  else if (Array.isArray(value))
    value.forEach((item) => walk(item, keys, strings));
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      keys.push(key);
      walk(item, keys, strings);
    }
  }
  return { keys, strings };
}

describe('Namespace ejecutivo de solo lectura (ADR-0031, e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let identity: IdentityFixture;
  let fixture: ExecutiveFixture;
  let clockNow = DEC_19_0005_CL;
  const savedEnv: Record<string, string | undefined> = {};

  const tokenFor = (
    roles: string[] = ['DIRECTIVO'],
    tenant: string = CANONICAL.tenantA,
    extra: Record<string, unknown> = {},
  ) => identity.mint({ tenant_id: tenant, roles, ...extra } as never);

  const get = (
    path: string,
    token?: string,
    headers: Record<string, string> = {},
  ) => {
    const call = request(app.getHttpServer()).get(`${BASE}${path}`);
    if (token) call.set('Authorization', `Bearer ${token}`);
    for (const [name, value] of Object.entries(headers)) call.set(name, value);
    return call;
  };

  beforeAll(async () => {
    identity = await startIdentityFixture();
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    process.env.IDENTITY_JWKS_URI = identity.jwksUri;
    process.env.IDENTITY_ISSUER = TEST_ISSUER;
    process.env.IDENTITY_EXECUTIVE_AUDIENCE = TEST_AUDIENCE;
    process.env.IDENTITY_CLOCK_SKEW_SECONDS = '5';
    process.env.IDENTITY_JWKS_COOLDOWN_MS = '0';

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ExecutiveClock)
      .useValue({ now: () => clockNow })
      .compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new LoggedValidationPipe());
    app.useGlobalFilters(new GlobalExceptionFilter());
    app.useGlobalInterceptors(new TransformInterceptor(app.get(Reflector)));
    await app.init();

    prisma = app.get(PrismaService);
    fixture = await seedExecutiveFixtures(prisma);
  }, 120_000);

  afterAll(async () => {
    await purgeExecutiveFixtures(prisma);
    await app.close();
    await identity.close();
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  beforeEach(() => {
    clockNow = DEC_19_0005_CL;
  });

  describe('autenticación y roles', () => {
    it.each([
      ['DIRECTIVO', ['DIRECTIVO']],
      ['TENANT_ADMIN', ['TENANT_ADMIN']],
      ['varios roles con uno autorizado', ['STAFF', 'DIRECTIVO']],
    ])('permite %s', async (_label, roles) => {
      const response = await get(
        '/academic-years',
        await tokenFor(roles),
      ).expect(200);
      expect(response.body.items).toHaveLength(2);
    });

    it.each(['STAFF', 'TEACHER', 'STUDENT', 'GUARDIAN', 'SYSTEM_ADMIN'])(
      'rechaza el rol %s con 403',
      async (role) => {
        await get('/academic-years', await tokenFor([role])).expect(403);
      },
    );

    it('acepta tokens firmados con ES256 y EdDSA', async () => {
      for (const key of [identity.keys.es, identity.keys.ed]) {
        const token = await identity.mint(
          { tenant_id: CANONICAL.tenantA },
          { key },
        );
        await get('/academic-years', token).expect(200);
      }
    });

    it('responde 401 sin token o con un Authorization malformado', async () => {
      await get('/academic-years').expect(401);
      await get('/academic-years', 'no-es-un-jwt').expect(401);
      await request(app.getHttpServer())
        .get(`${BASE}/academic-years`)
        .set('Authorization', 'Basic abc')
        .expect(401);
    });

    it('rechaza aud incorrecto, iss incorrecto, expirado y nbf futuro', async () => {
      const now = Math.floor(Date.now() / 1000);
      const bad: Record<string, Record<string, unknown>> = {
        aud: { aud: 'edupay-academico-api' },
        iss: { iss: 'https://otro-emisor.invalid' },
        expirado: { iat: now - 400, nbf: now - 400, exp: now - 100 },
        'nbf futuro': { nbf: now + 120 },
        'vida mayor a 600 s': { iat: now, nbf: now, exp: now + 601 },
        'exp <= iat': { iat: now, nbf: now - 1, exp: now },
      };
      for (const [label, claims] of Object.entries(bad)) {
        const token = await identity.mint({
          tenant_id: CANONICAL.tenantA,
          ...claims,
        });
        const response = await get('/academic-years', token);
        expect({ label, status: response.status }).toEqual({
          label,
          status: 401,
        });
      }
    });

    it('rechaza alg none, HS256 y firmas de otra clave', async () => {
      const claims = { tenant_id: CANONICAL.tenantA };
      await get('/academic-years', identity.unsigned(claims)).expect(401);
      await get('/academic-years', await identity.hmac(claims)).expect(401);
      const stranger = await identity.mint(claims, {
        key: identity.keys.stranger,
      });
      await get('/academic-years', stranger).expect(401);
    });

    it('rechaza claims obligatorios ausentes o inválidos', async () => {
      const cases: Record<string, Record<string, unknown>> = {
        'sin tenant_id': { tenant_id: undefined },
        'tenant_id no UUID': { tenant_id: 'colegio-de-prueba' },
        'sin membership_id': { membership_id: undefined },
        'membership_id no UUID': { membership_id: 'abc' },
        'roles duplicados': { roles: ['DIRECTIVO', 'DIRECTIVO'] },
        'roles vacío': { roles: [] },
        'sin roles': { roles: undefined },
        'sin jti': { jti: undefined },
        'sin sid': { sid: undefined },
        'sin sub': { sub: undefined },
        'sin nbf': { nbf: undefined },
      };
      for (const [label, claims] of Object.entries(cases)) {
        const token = await identity.mint({
          tenant_id: CANONICAL.tenantA,
          ...claims,
        } as never);
        const response = await get('/academic-years', token);
        expect({ label, status: response.status }).toEqual({
          label,
          status: 401,
        });
      }
    });

    it('rechaza con 403 un tenant sin mapping o con tenant inactivo', async () => {
      await get(
        '/academic-years',
        await tokenFor(['DIRECTIVO'], CANONICAL.tenantUnmapped),
      ).expect(403);
      await get(
        '/academic-years',
        await tokenFor(['DIRECTIVO'], CANONICAL.tenantInactive),
      ).expect(403);
    });

    it('rechaza con 403 un x-tenant-id contradictorio, sin importar el nombre', async () => {
      const token = await tokenFor();
      await get('/academic-years', token, {
        'x-tenant-id': 'tenant-exec-b',
      }).expect(403);
      await get('/academic-years', token, {
        'X-TENANT-ID': 'tenant-exec-b',
      }).expect(403);
      await get('/academic-years', token, { 'x-tenant-id': '   ' }).expect(403);
    });

    it('un x-tenant-id coincidente no cambia nada y nunca otorga acceso', async () => {
      await get('/academic-years', await tokenFor(), {
        'x-tenant-id': ` ${TENANT_A} `,
      }).expect(200);
      await get('/academic-years', undefined, {
        'x-tenant-id': TENANT_A,
      }).expect(401);
    });

    it('rechaza el JWT local de BL-002 en el namespace ejecutivo', async () => {
      const { access_token } = await app
        .get(AuthService)
        .login(fixture.localEmail, fixture.localPassword);
      await get('/academic-years', access_token).expect(401);
    });

    it('rechaza el JWT de Identity en los endpoints administrativos', async () => {
      const token = await tokenFor(['TENANT_ADMIN']);
      for (const path of [
        '/api/students',
        '/api/payments',
        '/api/guardians',
        '/api/reports/summary',
      ]) {
        await request(app.getHttpServer())
          .get(path)
          .set('Authorization', `Bearer ${token}`)
          .set('x-tenant-id', TENANT_A)
          .expect(401);
      }
    });

    it('mantiene operativo el login administrativo local (sin regresión)', async () => {
      const { access_token } = await app
        .get(AuthService)
        .login(fixture.localEmail, fixture.localPassword);
      await request(app.getHttpServer())
        .get('/api/students')
        .set('Authorization', `Bearer ${access_token}`)
        .expect(200);
    });

    it('no expone mutaciones: todo salvo el lookup responde 404', async () => {
      const token = await tokenFor();
      const paths = [
        '/academic-years',
        '/dashboard',
        '/guardians',
        '/guardians/1',
        '/delinquents',
        '/enrollment-summary',
        `/students/by-canonical/${CANONICAL.studentA1}/financial-summary`,
      ];
      for (const path of paths) {
        for (const method of ['post', 'put', 'patch', 'delete'] as const) {
          const response = await request(app.getHttpServer())
            [method](`${BASE}${path}`)
            .set('Authorization', `Bearer ${token}`)
            .send({});
          expect({ method, path, status: response.status }).toEqual({
            method,
            path,
            status: 404,
          });
        }
      }
      for (const method of ['put', 'patch', 'delete'] as const) {
        await request(app.getHttpServer())
          [method](`${BASE}/guardians/lookup`)
          .set('Authorization', `Bearer ${token}`)
          .send({})
          .expect(404);
      }
    });
  });

  describe('morosidad canónica y zona horaria', () => {
    const delinquents = async (query = '') => {
      const response = await get(
        `/delinquents?canonicalAcademicYearId=${CANONICAL.yearA}${query}`,
        await tokenFor(),
      ).expect(200);
      return response.body as Json;
    };
    const dashboard = async () =>
      (
        await get(
          `/dashboard?canonicalAcademicYearId=${CANONICAL.yearA}`,
          await tokenFor(),
        ).expect(200)
      ).body as Json;

    it('borde 1: vencimiento 18-dic consultado el 18-dic 22:00 (Chile) NO es moroso', async () => {
      clockNow = DEC_18_2200_CL;
      const body = await delinquents();
      const uno = body.items.find(
        (item: Json) => item.canonicalStudentId === CANONICAL.studentA1,
      );
      // Solo la cuota de noviembre: la del 18-dic aún no vence.
      expect(uno).toMatchObject({
        overdueAmount: 30000,
        overdueChargesCount: 1,
        oldestDueDate: '2026-11-10',
      });
      expect((await dashboard()).asOfDate).toBe('2026-12-18');
    });

    it('borde 2: el mismo cargo consultado el 19-dic 00:05 (Chile) SÍ es moroso', async () => {
      clockNow = DEC_19_0005_CL;
      const body = await delinquents();
      const uno = body.items.find(
        (item: Json) => item.canonicalStudentId === CANONICAL.studentA1,
      );
      expect(uno).toMatchObject({
        overdueAmount: 80000,
        overdueChargesCount: 2,
      });
      expect((await dashboard()).asOfDate).toBe('2026-12-19');
    });

    it('cuenta pendientes vencidos y excluye cancelados, pagados, eliminados e inactivos', async () => {
      const body = await delinquents();
      expect(
        body.items.map((item: Json) => [item.studentName, item.overdueAmount]),
      ).toEqual([
        ['Alumno Dos', 100000],
        ['Alumno Uno', 80000],
        ['Alumno Tres', 60000], // la OVERDUE de 2027 NO cuenta; la eliminada tampoco
      ]);
    });

    it.each([
      ['18-dic 22:00 CL', DEC_18_2200_CL, 190000],
      ['19-dic 00:05 CL', DEC_19_0005_CL, 240000],
    ])(
      'dashboard coincide con delinquents (%s)',
      async (_label, instant, expectedDebt) => {
        clockNow = instant;
        const [dash, list] = await Promise.all([
          dashboard(),
          delinquents('&includeTotal=true'),
        ]);
        const sum = list.items.reduce(
          (total: number, item: Json) => total + item.overdueAmount,
          0,
        );
        expect(dash.kpis.overdueDebt).toBe(sum);
        expect(dash.kpis.overdueDebt).toBe(expectedDebt);
        expect(dash.kpis.overdueStudentsCount).toBe(list.totalCount);
        expect(dash.kpis.overdueStudentsCount).toBe(list.items.length);
        const byCourse = dash.courses.reduce(
          (total: number, course: Json) => total + course.overdueDebt,
          0,
        );
        expect(byCourse).toBe(expectedDebt);
      },
    );

    it('ordena por antigüedad y pagina con cursor opaco', async () => {
      const first = await delinquents('&sortBy=oldestDueDate&limit=2');
      expect(first.items.map((item: Json) => item.oldestDueDate)).toEqual([
        '2026-11-10',
        '2026-12-01',
      ]);
      expect(first.nextCursor).toEqual(expect.any(String));
      const second = await delinquents(
        `&sortBy=oldestDueDate&limit=2&cursor=${first.nextCursor}`,
      );
      expect(second.items.map((item: Json) => item.oldestDueDate)).toEqual([
        '2026-12-17',
      ]);
      expect(second.nextCursor).toBeNull();
    });

    it('pagina por monto descendente sin repetir ni omitir filas', async () => {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page: Json = await delinquents(
          `&limit=1${cursor ? `&cursor=${cursor}` : ''}`,
        );
        seen.push(...page.items.map((item: Json) => item.studentName));
        cursor = page.nextCursor;
      } while (cursor);
      expect(seen).toEqual(['Alumno Dos', 'Alumno Uno', 'Alumno Tres']);
    });

    it('filtra por curso canónico y rechaza cursores ajenos al filtro', async () => {
      const body = await delinquents(
        `&canonicalCourseId=${CANONICAL.courseA2}`,
      );
      expect(body.items.map((item: Json) => item.studentName)).toEqual([
        'Alumno Tres',
      ]);
      const first = await delinquents('&limit=1');
      await get(
        `/delinquents?canonicalAcademicYearId=${CANONICAL.yearA}&sortBy=oldestDueDate&cursor=${first.nextCursor}`,
        await tokenFor(),
      ).expect(400);
      await get(
        `/delinquents?canonicalAcademicYearId=${CANONICAL.yearA}&cursor=%25%25%25`,
        await tokenFor(),
      ).expect(400);
    });
  });

  describe('dashboard, matrícula y cuentas', () => {
    it('agrega KPIs, desgloses, cursos y recaudación mensual en SQL', async () => {
      const { body } = await get(
        `/dashboard?canonicalAcademicYearId=${CANONICAL.yearA}`,
        await tokenFor(),
      ).expect(200);
      expect(body).toMatchObject({
        canonicalAcademicYearId: CANONICAL.yearA,
        label: '2026',
        asOfDate: '2026-12-19',
        kpis: {
          activeStudents: 4,
          activeCourses: 2,
          expectedRevenue: 460000,
          collectedRevenue: 170000,
          collectedThisMonth: 50000,
          collectedPreviousMonth: 20000,
          overdueDebt: 240000,
          overdueStudentsCount: 3,
          collectionRate: 36.96,
        },
        projectionIntake: {
          applied: 3,
          pendingIntake: 1,
          conflict: 1,
          skipped: 1,
        },
        matriculaBreakdown: {
          expected: 200000,
          collected: 100000,
          overdue: 100000,
          pending: 0,
          studentsIssued: 2,
          studentsPaid: 1,
        },
        mensualidadesBreakdown: {
          expected: 260000,
          collected: 70000,
          overdue: 140000,
          pending: 50000,
        },
      });
      expect(body.revenueByMonth).toHaveLength(12);
      expect(body.revenueByMonth[0]).toEqual({
        month: '2026-03',
        total: 100000,
        count: 1,
      });
      expect(
        body.revenueByMonth.find((m: Json) => m.month === '2026-11'),
      ).toMatchObject({ total: 20000 });
      expect(
        body.revenueByMonth.find((m: Json) => m.month === '2026-12'),
      ).toMatchObject({ total: 50000 });
      expect(body.courses).toEqual([
        expect.objectContaining({
          canonicalCourseId: CANONICAL.courseA1,
          courseName: '1° Básico A',
          activeStudents: 2,
          expectedRevenue: 300000,
          collectedRevenue: 120000,
          overdueDebt: 180000,
          overdueStudentsCount: 2,
          collectionRate: 40,
        }),
        expect.objectContaining({
          canonicalCourseId: CANONICAL.courseA2,
          courseName: '2° Básico A',
          activeStudents: 2,
          expectedRevenue: 160000,
          collectedRevenue: 50000,
          overdueDebt: 60000,
          overdueStudentsCount: 1,
          collectionRate: 31.25,
        }),
      ]);
    });

    it('conserva lo pagado por un alumno dado de baja, sin sumar su saldo ni contarlo', async () => {
      const read = async () =>
        (
          await get(
            `/dashboard?canonicalAcademicYearId=${CANONICAL.yearA}`,
            await tokenFor(),
          ).expect(200)
        ).body as Json;
      const before = await read();
      const enrollment = await prisma.enrollment.findFirstOrThrow({
        where: { tenantId: TENANT_A, status: 'INACTIVE' },
      });
      const concept = await prisma.paymentConcept.findFirstOrThrow({
        where: { tenantId: TENANT_A, name: 'Mensualidad 2026' },
      });
      const base = {
        tenantId: TENANT_A,
        studentId: enrollment.studentId,
        conceptId: concept.id,
      };
      const seed = (amount: number, paidAmount: number) =>
        prisma.charge.create({
          data: {
            ...base,
            enrollmentId: enrollment.id,
            amount,
            paidAmount,
            dueDate: new Date('2026-06-05T00:00:00.000Z'),
            status: paidAmount === amount ? 'PAID' : 'OVERDUE',
          },
        });
      const charges = [
        await seed(40000, 40000),
        await seed(30000, 10000),
        await seed(25000, 0),
      ];
      const payments = await Promise.all(
        [charges[0], charges[1]].map(({ id, paidAmount }) =>
          prisma.payment.create({
            data: {
              ...base,
              chargeId: id,
              amount: paidAmount,
              method: 'CASH',
              paymentDate: new Date('2026-06-05T00:00:00.000Z'),
            },
          }),
        ),
      );
      try {
        const after = await read();
        const june = (body: Json) =>
          body.revenueByMonth.find((m: Json) => m.month === '2026-06').total;
        const course = (body: Json) =>
          body.courses.find(
            (item: Json) => item.canonicalCourseId === CANONICAL.courseA2,
          );
        expect(june(after) - june(before)).toBe(50000);
        for (const [now, prior] of [
          [after.kpis, before.kpis],
          [course(after), course(before)],
        ]) {
          expect(now.collectedRevenue - prior.collectedRevenue).toBe(50000);
          expect(now.expectedRevenue - prior.expectedRevenue).toBe(50000);
          expect(now.activeStudents).toBe(prior.activeStudents);
          expect(now.overdueDebt).toBe(prior.overdueDebt);
          expect(now.overdueStudentsCount).toBe(prior.overdueStudentsCount);
        }
        expect(after.mensualidadesBreakdown).toEqual({
          ...before.mensualidadesBreakdown,
          expected: before.mensualidadesBreakdown.expected + 50000,
          collected: before.mensualidadesBreakdown.collected + 50000,
        });
      } finally {
        await prisma.payment.deleteMany({
          where: { id: { in: payments.map(({ id }) => id) } },
        });
        await prisma.charge.deleteMany({
          where: { id: { in: charges.map(({ id }) => id) } },
        });
      }
    });

    it('exige año canónico válido y responde 404 si no existe en el colegio', async () => {
      const token = await tokenFor();
      await get('/dashboard', token).expect(400);
      await get('/dashboard?canonicalAcademicYearId=no-uuid', token).expect(
        400,
      );
      await get(
        `/dashboard?canonicalAcademicYearId=${CANONICAL.yearB}`,
        token,
      ).expect(404);
    });

    it('lista años con su identificador canónico e indica el institucional', async () => {
      const { body } = await get('/academic-years', await tokenFor()).expect(
        200,
      );
      expect(body.items).toEqual([
        expect.objectContaining({
          canonicalAcademicYearId: CANONICAL.yearA2027,
          label: '2027',
          status: 'DRAFT',
          isInstitutional: false,
        }),
        expect.objectContaining({
          canonicalAcademicYearId: CANONICAL.yearA,
          label: '2026',
          startDate: '2026-03-02',
          endDate: '2026-12-31',
          status: 'ACTIVE',
          isInstitutional: true,
        }),
      ]);
    });

    it('resume el avance de matrícula por curso con totales del año', async () => {
      const token = await tokenFor();
      const year = `canonicalAcademicYearId=${CANONICAL.yearA}`;
      const { body } = await get(`/enrollment-summary?${year}`, token).expect(
        200,
      );
      expect(body.totals).toEqual({
        activeEnrollments: 4,
        financialSetupConfigured: 3,
        financialSetupPending: 1,
        enrollmentFeeIssued: 2,
        enrollmentFeePaid: 1,
        enrollmentFeePending: 1,
        enrollmentFeeOverdue: 1,
        pendingIntakeCount: 1,
        conflictCount: 1,
        monthlyPlan: {
          studentsWithPlan: 3,
          studentsPending: 1,
          studentsPrepaid: 0,
          studentsWithDiscount: 0,
        },
      });
      expect(body.items).toEqual([
        expect.objectContaining({
          canonicalCourseId: CANONICAL.courseA1,
          activeEnrollments: 2,
          enrollmentFeeIssued: 2,
          enrollmentFeePaid: 1,
          enrollmentFeeOverdue: 1,
          pendingIntakeCount: 1,
          conflictCount: 0,
        }),
        expect.objectContaining({
          canonicalCourseId: CANONICAL.courseA2,
          activeEnrollments: 2,
          financialSetupPending: 1,
          enrollmentFeeIssued: 0,
          pendingIntakeCount: 0,
          conflictCount: 1,
        }),
      ]);
      const page = await get(
        `/enrollment-summary?${year}&limit=1`,
        token,
      ).expect(200);
      expect(page.body.items).toHaveLength(1);
      expect(page.body.nextCursor).toEqual(expect.any(String));
      const next = await get(
        `/enrollment-summary?${year}&limit=1&cursor=${page.body.nextCursor}`,
        token,
      ).expect(200);
      expect(next.body.items[0].canonicalCourseId).toBe(CANONICAL.courseA2);
      expect(next.body.nextCursor).toBeNull();
    });

    it('entrega el resumen financiero de un alumno por su id canónico', async () => {
      const token = await tokenFor();
      const path = `/students/by-canonical/${CANONICAL.studentA1}/financial-summary`;
      const year = `canonicalAcademicYearId=${CANONICAL.yearA}`;
      const { body } = await get(
        `${path}?${year}&paymentsLimit=1`,
        token,
      ).expect(200);
      expect(body).toMatchObject({
        linkStatus: 'LINKED',
        canonicalStudentId: CANONICAL.studentA1,
      });
      expect(body.financial.financialSetup).toBe('CONFIGURED');
      expect(body.financial.guardian).toMatchObject({
        name: 'Ana Pérez Soto',
        rutMasked: '**.***.111-1',
      });
      expect(body.financial.siblings).toEqual([
        {
          canonicalStudentId: CANONICAL.studentA2,
          name: 'Alumno Dos',
          canonicalCourseId: CANONICAL.courseA1,
          courseName: '1° Básico A',
        },
      ]);
      expect(body.financial.summary).toEqual({
        totalInvoiced: 200000,
        totalPaid: 120000,
        totalOverdue: 80000,
        totalPending: 80000,
      });
      expect(
        body.financial.charges.map((c: Json) => [
          c.dueDate,
          c.pendingAmount,
          c.isOverdueCanonical,
        ]),
      ).toEqual([
        ['2026-03-01', 0, false],
        ['2026-11-10', 30000, true],
        ['2026-12-18', 50000, true],
      ]);
      expect(body.financial.payments.items).toHaveLength(1);
      expect(body.financial.payments.items[0]).toMatchObject({
        amount: 20000,
        boletaNumber: null,
        isBoletaPending: false,
      });
      const more = await get(
        `${path}?${year}&paymentsLimit=1&paymentsCursor=${body.financial.payments.nextCursor}`,
        token,
      ).expect(200);
      expect(more.body.financial.payments.items[0]).toMatchObject({
        amount: 100000,
        boletaNumber: 'B-100',
      });
      expect(more.body.financial.payments.nextCursor).toBeNull();
    });

    it('informa alumnos pendientes de incorporación o en conflicto, y 404 si no existen', async () => {
      const token = await tokenFor();
      const query = `canonicalAcademicYearId=${CANONICAL.yearA}`;
      const summary = (id: string) =>
        `/students/by-canonical/${id}/financial-summary?${query}`;
      const pending = await get(
        summary(CANONICAL.pendingIntakeStudent),
        token,
      ).expect(200);
      expect(pending.body).toMatchObject({
        linkStatus: 'PENDING_INTAKE',
        financial: null,
      });
      const conflict = await get(
        summary(CANONICAL.conflictStudent),
        token,
      ).expect(200);
      expect(conflict.body).toMatchObject({
        linkStatus: 'CONFLICT',
        financial: null,
      });
      await get(summary('00000000-0000-4000-8000-000000000000'), token).expect(
        404,
      );
      await get(summary('no-uuid'), token).expect(400);
    });
  });

  describe('apoderados y lookup', () => {
    const list = async (query = '') =>
      (
        await get(
          `/guardians?canonicalAcademicYearId=${CANONICAL.yearA}${query}`,
          await tokenFor(),
        ).expect(200)
      ).body as Json;

    it('lista apoderados con deuda familiar del año, RUT enmascarado y alumnos', async () => {
      const body = await list('&includeTotal=true');
      expect(body.totalCount).toBe(3);
      expect(
        body.items.map((g: Json) => [g.name, g.familyOverdueDebt, g.rutMasked]),
      ).toEqual([
        ['Ana Pérez Soto', 180000, '**.***.111-1'],
        ['Bruno Rojas Díaz', 60000, '**.***.678-5'],
        ['Carla Soto Vera', 0, null],
      ]);
      // Alumnos ordenados por nombre: Dos, Uno.
      expect(body.items[0].students).toEqual([
        expect.objectContaining({
          canonicalStudentId: CANONICAL.studentA2,
          name: 'Alumno Dos',
          overdueDebt: 100000,
        }),
        expect.objectContaining({
          canonicalStudentId: CANONICAL.studentA1,
          name: 'Alumno Uno',
          courseName: '1° Básico A',
          overdueDebt: 80000,
        }),
      ]);
    });

    it('filtra solo morosos, busca por tokens y pagina', async () => {
      const onlyOverdue = await list('&onlyOverdue=true&includeTotal=true');
      expect(onlyOverdue.totalCount).toBe(2);
      expect(onlyOverdue.items.map((g: Json) => g.name)).toEqual([
        'Ana Pérez Soto',
        'Bruno Rojas Díaz',
      ]);
      const search = await list(`&search=${encodeURIComponent('soto  ana')}`);
      expect(search.items.map((g: Json) => g.name)).toEqual(['Ana Pérez Soto']);
      const first = await list('&limit=2');
      expect(first.items).toHaveLength(2);
      const second = await list(`&limit=2&cursor=${first.nextCursor}`);
      expect(second.items.map((g: Json) => g.name)).toEqual([
        'Carla Soto Vera',
      ]);
      expect(second.nextCursor).toBeNull();
    });

    it('trata % y _ de la búsqueda como texto literal', async () => {
      expect((await list('&search=%25')).items).toEqual([]);
      expect((await list('&search=A_a')).items).toEqual([]);
    });

    it('rechaza búsquedas con más de 6 tokens y parámetros fuera de rango', async () => {
      const token = await tokenFor();
      const base = `/guardians?canonicalAcademicYearId=${CANONICAL.yearA}`;
      await get(
        `${base}&search=${encodeURIComponent('a b c d e f g')}`,
        token,
      ).expect(400);
      await get(
        `${base}&search=${encodeURIComponent('a b c d e f')}`,
        token,
      ).expect(200);
      await get(`${base}&limit=101`, token).expect(400);
      await get(`${base}&limit=0`, token).expect(400);
      await get(`${base}&unknown=1`, token).expect(400);
      await get(`${base}&search=`, token).expect(400);
    });

    it('entrega el detalle del apoderado y 404 si pertenece a otro colegio', async () => {
      const token = await tokenFor();
      const year = `canonicalAcademicYearId=${CANONICAL.yearA}`;
      const { body } = await get(
        `/guardians/${fixture.guardianA1}?${year}`,
        token,
      ).expect(200);
      expect(body).toMatchObject({
        id: fixture.guardianA1,
        familyOverdueDebt: 180000,
        rutMasked: '**.***.111-1',
      });
      await get(`/guardians/${fixture.guardianB}?${year}`, token).expect(404);
      await get(`/guardians/9999999?${year}`, token).expect(404);
      await get(`/guardians/abc?${year}`, token).expect(400);
    });

    const lookup = (
      body: Json,
      token: string,
      extra: Record<string, string> = {},
    ) => {
      const call = request(app.getHttpServer())
        .post(`${BASE}/guardians/lookup`)
        .set('Authorization', `Bearer ${token}`);
      for (const [name, value] of Object.entries(extra)) call.set(name, value);
      return call.send(body);
    };

    it('lookup exacto: enmascara el RUT, no cachea y no cruza colegios', async () => {
      const token = await tokenFor();
      const response = await lookup(
        { rut: '11111111-1', canonicalAcademicYearId: CANONICAL.yearA },
        token,
      ).expect(200);
      expect(response.headers['cache-control']).toBe('private, no-store');
      expect(response.body.items).toHaveLength(1);
      expect(response.body.items[0]).toMatchObject({
        id: fixture.guardianA1,
        rutMasked: '**.***.111-1',
        familyOverdueDebt: 180000,
      });
      expect(response.body.items[0].students[0]).not.toHaveProperty(
        'overdueDebt',
      );
      const text = JSON.stringify(response.body);
      for (const rut of ['11.111.111-1', '11111111-1', '111111111']) {
        expect(text).not.toContain(rut);
      }
      // El mismo RUT existe en el colegio B: solo se ve el del colegio A.
      const tenantB = await lookup(
        { rut: '11.111.111-1' },
        await tokenFor(['DIRECTIVO'], CANONICAL.tenantB),
      ).expect(200);
      expect(tenantB.body.items.map((g: Json) => g.id)).toEqual([
        fixture.guardianB,
      ]);
      expect(tenantB.body.items[0].familyOverdueDebt).toBeNull();
      const none = await lookup({ rut: '99.999.999-9' }, token).expect(200);
      expect(none.body.items).toEqual([]);
    });

    it('lookup: el RUT no aparece en ningún log y el registro es mínimo', async () => {
      const sink: string[] = [];
      const methods = ['log', 'warn', 'error', 'debug', 'verbose'] as const;
      const spies = methods.map((method) =>
        jest
          .spyOn(Logger.prototype, method)
          .mockImplementation((...args: unknown[]) => {
            sink.push(JSON.stringify(args));
          }),
      );
      const stdout = jest
        .spyOn(process.stdout, 'write')
        .mockImplementation((chunk: unknown) => {
          sink.push(String(chunk));
          return true;
        });
      const stderr = jest
        .spyOn(process.stderr, 'write')
        .mockImplementation((chunk: unknown) => {
          sink.push(String(chunk));
          return true;
        });
      try {
        const token = await tokenFor();
        await lookup({ rut: '11.111.111-1' }, token, {
          'x-correlation-id': 'req-sintetico-1',
        }).expect(200);
        await lookup({ rut: '12.345.678-5' }, token).expect(200);
        await lookup({ rut: '1' }, token).expect(400);
        await lookup(
          { rut: '11.111.111-1', canonicalAcademicYearId: CANONICAL.yearB },
          token,
        ).expect(404);
      } finally {
        spies.forEach((spy) => spy.mockRestore());
        stdout.mockRestore();
        stderr.mockRestore();
      }
      const logged = sink.join('\n');
      for (const secret of [
        '11.111.111-1',
        '11111111-1',
        '111111111',
        '12.345.678-5',
        '12345678-5',
        '123456785',
        'Ana Pérez',
        'ana@example.test',
      ]) {
        expect(logged).not.toContain(secret);
      }
      const line = sink.find((entry) =>
        entry.includes('EXECUTIVE_GUARDIAN_LOOKUP'),
      );
      const entry = JSON.parse(line!)[0];
      expect(Object.keys(entry).sort()).toEqual([
        'actorSub',
        'event',
        'requestId',
        'resultCount',
      ]);
      expect(entry).toMatchObject({
        requestId: 'req-sintetico-1',
        resultCount: 1,
      });
      expect(entry.actorSub).toMatch(/^user-/);
    });

    it('lookup: valida el cuerpo y aplica un límite dedicado por actor', async () => {
      const actor = await identity.mint({
        tenant_id: CANONICAL.tenantA,
        sub: 'actor-limite-sintetico',
      });
      await lookup({}, actor).expect(400);
      await lookup({ rut: '1' }, actor).expect(400);
      await lookup({ rut: 'x'.repeat(21) }, actor).expect(400);
      await lookup({ rut: '11.111.111-1', extra: true }, actor).expect(400);
      let limited = 0;
      for (let i = 0; i < 32; i += 1) {
        const status = (await lookup({ rut: '99.999.999-9' }, actor)).status;
        if (status === 429) limited += 1;
      }
      expect(limited).toBeGreaterThan(0);
      // Otro actor del mismo colegio no se ve afectado.
      await lookup({ rut: '99.999.999-9' }, await tokenFor()).expect(200);
    });
  });

  describe('aislamiento entre colegios y privacidad', () => {
    it('un token del colegio A jamás lee datos del colegio B', async () => {
      const token = await tokenFor();
      const foreign = [
        `/students/by-canonical/${CANONICAL.studentB1}/financial-summary?canonicalAcademicYearId=${CANONICAL.yearA}`,
        `/students/by-canonical/${CANONICAL.studentA1}/financial-summary?canonicalAcademicYearId=${CANONICAL.yearB}`,
        `/dashboard?canonicalAcademicYearId=${CANONICAL.yearB}`,
        `/delinquents?canonicalAcademicYearId=${CANONICAL.yearB}`,
        `/guardians?canonicalAcademicYearId=${CANONICAL.yearB}`,
        `/enrollment-summary?canonicalAcademicYearId=${CANONICAL.yearB}`,
      ];
      for (const path of foreign) await get(path, token).expect(404);
      const years = await get('/academic-years', token).expect(200);
      expect(JSON.stringify(years.body)).not.toContain(CANONICAL.yearB);
      const asB = await get(
        `/delinquents?canonicalAcademicYearId=${CANONICAL.yearB}`,
        await tokenFor(['DIRECTIVO'], CANONICAL.tenantB),
      ).expect(200);
      expect(asB.body.items.map((i: Json) => i.overdueAmount)).toEqual([
        999000,
      ]);
    });

    it('un cursor emitido para otra consulta se rechaza', async () => {
      const cursor = Buffer.from(
        JSON.stringify({ v: 1, f: 'ajeno', s: 'A', i: 1 }),
      ).toString('base64url');
      await get(
        `/guardians?canonicalAcademicYearId=${CANONICAL.yearA}&cursor=${cursor}`,
        await tokenFor(),
      ).expect(400);
    });

    it('ninguna respuesta contiene RUT en claro, payerRut ni boletaFileUrl', async () => {
      const token = await tokenFor();
      const year = `canonicalAcademicYearId=${CANONICAL.yearA}`;
      const responses = await Promise.all([
        get('/academic-years', token),
        get(`/dashboard?${year}`, token),
        get(
          `/students/by-canonical/${CANONICAL.studentA1}/financial-summary?${year}&paymentsLimit=50`,
          token,
        ),
        get(`/guardians?${year}`, token),
        get(`/guardians/${fixture.guardianA1}?${year}`, token),
        get(`/delinquents?${year}`, token),
        get(`/enrollment-summary?${year}`, token),
      ]);
      for (const response of responses) {
        expect(response.status).toBe(200);
        const { keys, strings } = walk(response.body);
        for (const forbidden of ['rut', 'payerRut', 'boletaFileUrl']) {
          expect(keys).not.toContain(forbidden);
        }
        const text = JSON.stringify(response.body) + strings.join(' ');
        for (const rut of Object.values(SYNTHETIC_RUTS)) {
          expect(text).not.toContain(rut);
          expect(text).not.toContain(rut.replace(/[.-]/g, ''));
        }
        expect(text).not.toContain('boleta-sintetica.pdf');
      }
    });
  });
});
