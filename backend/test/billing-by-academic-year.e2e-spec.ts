import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';

import { AuthService } from '../src/auth/auth.service';
import { PortalService } from '../src/portal/portal.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createE2eApp } from './helpers/create-e2e-app';
import { seedE2eDatabase, type E2eSeedContext } from './helpers/seed-e2e-db';

// Synthetic data only. The 2027 year, course and enrollment are inserted
// directly: in production they arrive from Académico (ADR-0025).
describe('Billing by academic year (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let ctx: E2eSeedContext;
  let year2027Id: number;
  let year2026Id: number;

  const api = () => request(app.getHttpServer());
  const auth = () => ({ Authorization: `Bearer ${ctx.accessToken}` });

  beforeAll(async () => {
    app = await createE2eApp();
    prisma = app.get(PrismaService);
    const authService = app.get(AuthService);
    ctx = await seedE2eDatabase(prisma, (email, password) =>
      authService.login(email, password),
    );
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: 'e2e@baselogic.cl' },
    });
    await prisma.user.update({
      where: { id: user.id },
      data: { tenantId: 'colegio-conquistadores' },
    });
    await prisma.role.update({
      where: { id: user.roleId! },
      data: {
        permissions: {
          create: [{ action: 'view:reports' }, { action: 'manage:courses' }],
        },
      },
    });
    ctx.accessToken = (
      await authService.login('e2e@baselogic.cl', 'e2e-secret')
    ).access_token;
    year2026Id = (
      await prisma.course.findUniqueOrThrow({ where: { id: ctx.courseId } })
    ).academicYearId;
    await prisma.academicYear.deleteMany({
      where: { tenantId: 'colegio-conquistadores', label: '2027' },
    });
    // Another school with a more recent ACTIVE year must never be picked:
    // the e2e session has no tenant context, so lookups are not auto-scoped.
    await prisma.tenant.upsert({
      where: { id: 'billing-e2e-other' },
      update: {},
      create: {
        id: 'billing-e2e-other',
        slug: 'billing-e2e-other',
        name: 'Otro colegio E2E',
      },
    });
    await prisma.academicYear.upsert({
      where: {
        tenantId_label: { tenantId: 'billing-e2e-other', label: '2030' },
      },
      update: { status: 'ACTIVE' },
      create: {
        tenantId: 'billing-e2e-other',
        label: '2030',
        startDate: new Date('2030-03-01T00:00:00.000Z'),
        endDate: new Date('2030-12-15T00:00:00.000Z'),
        status: 'ACTIVE',
      },
    });
    const year2027 = await prisma.academicYear.create({
      data: {
        tenantId: 'colegio-conquistadores',
        label: '2027',
        startDate: new Date('2027-03-01T00:00:00.000Z'),
        endDate: new Date('2027-12-15T00:00:00.000Z'),
        status: 'DRAFT',
      },
    });
    year2027Id = year2027.id;
    const course2027 = await prisma.course.create({
      data: {
        tenantId: 'colegio-conquistadores',
        name: 'Curso E2E',
        academicYearId: year2027.id,
      },
    });
    await prisma.enrollment.create({
      data: {
        tenantId: 'colegio-conquistadores',
        studentId: ctx.studentId,
        courseId: course2027.id,
        academicYearId: year2027.id,
      },
    });
  }, 60_000);

  afterAll(async () => {
    await prisma.charge.deleteMany({ where: { studentId: ctx.studentId } });
    await prisma.enrollment.deleteMany({
      where: { academicYearId: year2027Id },
    });
    await prisma.course.deleteMany({ where: { academicYearId: year2027Id } });
    await prisma.academicYear.deleteMany({ where: { id: year2027Id } });
    await app.close();
  });

  it('lists courses by school level across pages, whatever their creation order', async () => {
    const names = ['2°Basico', '1°Medio', '8°Basico', '1°Basico'];
    for (const name of names) {
      await prisma.course.create({
        data: {
          tenantId: 'colegio-conquistadores',
          name,
          academicYearId: year2027Id,
        },
      });
    }
    try {
      const page = async (number: number) => {
        const response = await api()
          .get(
            `/api/courses?academicYearId=${year2027Id}&limit=2&page=${number}`,
          )
          .set(auth())
          .expect(200);
        expect(response.body.meta.total).toBe(5);
        return (response.body.data as { name: string }[]).map(
          ({ name }) => name,
        );
      };
      expect([
        ...(await page(1)),
        ...(await page(2)),
        ...(await page(3)),
      ]).toEqual(['1°Basico', '2°Basico', '8°Basico', '1°Medio', 'Curso E2E']);
    } finally {
      await prisma.course.deleteMany({
        where: { academicYearId: year2027Id, name: { in: names } },
      });
    }
  });

  it('lists the academic years, most recent first', async () => {
    const response = await api()
      .get('/api/academic-years')
      .set(auth())
      .expect(200);
    const labels = response.body.data.map(
      (year: { label: string }) => year.label,
    );
    expect(labels).toContain('2027');
    expect(labels).toContain('2026');
    expect(labels.indexOf('2027')).toBeLessThan(labels.indexOf('2026'));
    expect(labels).not.toContain('2030');
    expect(
      response.body.data.filter(
        (year: { isInstitutional: boolean }) => year.isInstitutional,
      ),
    ).toEqual([expect.objectContaining({ label: '2026' })]);
  });

  it('synchronizes a canonical empty year without changing enrollments or obligations', async () => {
    const tenantId = 'colegio-conquistadores';
    const canonicalTenantId = randomUUID();
    const futureId = randomUUID();
    const actor = await prisma.user.findUniqueOrThrow({
      where: { email: 'e2e@baselogic.cl' },
    });
    await prisma.tenantCanonicalMapping.create({
      data: {
        tenantId,
        canonicalTenantId,
        assignedByUserId: actor.id,
        correlationId: 'annual-e2e',
        reason: 'synthetic test',
      },
    });
    const config = app.get(ConfigService);
    const settings = {
      ACADEMIC_FINANCIAL_PROJECTION_ENABLED: 'true',
      ACADEMIC_FINANCIAL_PROJECTION_WRITE_ENABLED: 'true',
      ACADEMIC_FINANCIAL_PROJECTION_BASE_URL: 'http://127.0.0.1:4102',
      ACADEMIC_FINANCIAL_PROJECTION_SNAPSHOT_CREDENTIALS: JSON.stringify([
        {
          keyId: 'annual-e2e',
          token: 'synthetic-annual-catalog-test-credential',
          canonicalTenantId,
        },
      ]),
    };
    for (const [key, value] of Object.entries(settings)) config.set(key, value);
    const upstream = jest.spyOn(globalThis, 'fetch');
    const reply = (sourceTenantId: string) =>
      Response.json({
        canonicalTenantId: sourceTenantId,
        items: [
          {
            id: futureId,
            label: '2028 E2E',
            status: 'DRAFT',
            startDate: '2028-03-01',
            endDate: '2028-12-15',
          },
        ],
      });
    const counts = () =>
      Promise.all([
        prisma.enrollment.count(),
        prisma.student.count(),
        prisma.course.count(),
        prisma.charge.count(),
        prisma.payment.count(),
      ]);
    const baseline = await counts();
    try {
      await api().post('/api/academic-years/sync').expect(401);
      upstream.mockResolvedValueOnce(reply(randomUUID()));
      await api().post('/api/academic-years/sync').set(auth()).expect(400);
      expect(
        await prisma.academicYear.count({
          where: { canonicalAcademicYearId: futureId },
        }),
      ).toBe(0);
      upstream
        .mockResolvedValueOnce(reply(canonicalTenantId))
        .mockResolvedValueOnce(reply(canonicalTenantId));
      await api().post('/api/academic-years/sync').set(auth()).expect(201);
      await api().post('/api/academic-years/sync').set(auth()).expect(201);
      expect(
        await prisma.academicYear.count({
          where: { canonicalAcademicYearId: futureId, tenantId },
        }),
      ).toBe(1);
      expect(await counts()).toEqual(baseline);
    } finally {
      upstream.mockRestore();
      for (const key of Object.keys(settings)) config.set(key, undefined);
      await prisma.tenantCanonicalMapping.deleteMany({ where: { tenantId } });
      await prisma.academicYear.deleteMany({
        where: { canonicalAcademicYearId: futureId },
      });
    }
  });

  it('keeps the 2026 and 2027 plans of the same student independent', async () => {
    // 2026 (ACTIVE year, default): its enrollment fee falls due in 2025.
    await api()
      .post(`/api/charges/setup/${ctx.studentId}`)
      .set(auth())
      .send({
        charges: [
          { conceptId: ctx.conceptId, amount: 100000, dueDate: '2025-12-15' },
          { conceptId: ctx.conceptId, amount: 75000, dueDate: '2026-03-05' },
        ],
      })
      .expect(201);
    // 2027: its enrollment fee falls due in 2026.
    await api()
      .post(`/api/charges/setup/${ctx.studentId}?academicYearId=${year2027Id}`)
      .set(auth())
      .send({
        charges: [
          { conceptId: ctx.conceptId, amount: 120000, dueDate: '2026-12-15' },
        ],
      })
      .expect(201);

    const plan2026 = await api()
      .get(`/api/charges/plan/${ctx.studentId}`)
      .set(auth())
      .expect(200);
    const plan2027 = await api()
      .get(`/api/charges/plan/${ctx.studentId}?academicYearId=${year2027Id}`)
      .set(auth())
      .expect(200);
    const roster2027 = await api()
      .get(`/api/students?academicYearId=${year2027Id}`)
      .set(auth())
      .expect(200);
    expect(roster2027.body.data).toEqual([
      expect.objectContaining({
        id: ctx.studentId,
        course: expect.objectContaining({ name: 'Curso E2E' }),
      }),
    ]);
    expect(
      plan2026.body.data.map((charge: { amount: number }) => charge.amount),
    ).toEqual([100000, 75000]);
    expect(
      plan2027.body.data.map((charge: { amount: number }) => charge.amount),
    ).toEqual([120000]);

    // Replacing the 2027 plan never deletes 2026 charges.
    await api()
      .put(`/api/charges/plan/${ctx.studentId}?academicYearId=${year2027Id}`)
      .set(auth())
      .send({
        removalReason: 'Plan corregido',
        charges: [
          { conceptId: ctx.conceptId, amount: 130000, dueDate: '2026-12-20' },
        ],
      })
      .expect(200);
    const liveCharges = await prisma.charge.findMany({
      where: { studentId: ctx.studentId, deletedAt: null },
      include: { enrollment: { include: { academicYear: true } } },
      orderBy: { dueDate: 'asc' },
    });
    expect(
      liveCharges.map((charge) => [
        charge.enrollment.academicYear.label,
        charge.amount,
      ]),
    ).toEqual([
      ['2026', 100000],
      ['2026', 75000],
      ['2027', 130000],
    ]);

    // The statement can be filtered by year; without a year it covers all.
    const statement2027 = await api()
      .get(
        `/api/charges/statement/${ctx.studentId}?academicYearId=${year2027Id}`,
      )
      .set(auth())
      .expect(200);
    expect(statement2027.body.data.summary.totalInvoiced).toBe(130000);
    const statementAll = await api()
      .get(`/api/charges/statement/${ctx.studentId}`)
      .set(auth())
      .expect(200);
    expect(statementAll.body.data.summary.totalInvoiced).toBe(305000);
    expect(statementAll.body.data.summary.totalPending).toBe(305000);
  });

  it('configures each year once and mirrors only the ACTIVE year into the student', async () => {
    await api()
      .post(`/api/charges/setup/${ctx.studentId}`)
      .set(auth())
      .send({
        charges: [
          { conceptId: ctx.conceptId, amount: 1000, dueDate: '2026-04-05' },
        ],
      })
      .expect(400);

    const enrollments = await prisma.enrollment.findMany({
      where: { studentId: ctx.studentId },
      include: { academicYear: true },
      orderBy: { academicYearId: 'asc' },
    });
    expect(
      enrollments.map((item) => [item.academicYear.label, item.financialSetup]),
    ).toEqual([
      ['2026', 'CONFIGURED'],
      ['2027', 'CONFIGURED'],
    ]);

    // A student without a 2027 enrollment cannot get a 2027 plan.
    await api()
      .post(`/api/charges/setup/${ctx.student2Id}?academicYearId=${year2027Id}`)
      .set(auth())
      .send({
        charges: [
          { conceptId: ctx.conceptId, amount: 1000, dueDate: '2026-12-15' },
        ],
      })
      .expect(404);
    const student2 = await prisma.student.findUniqueOrThrow({
      where: { id: ctx.student2Id },
      select: { financialSetup: true },
    });
    expect(student2.financialSetup).toBe('PENDING');
  });
  it('filters a mixed receipt by the year of the charge and the real payment date', async () => {
    const charges = await prisma.charge.findMany({
      where: { studentId: ctx.studentId, deletedAt: null },
      include: { enrollment: true },
    });
    const first = charges.find(
      (charge) => charge.enrollment.academicYearId === year2026Id,
    )!;
    const second = charges.find(
      (charge) => charge.enrollment.academicYearId === year2027Id,
    )!;
    const group = (
      await api()
        .post('/api/payments/batch')
        .set(auth())
        .send({
          method: 'CASH',
          paymentDate: '2026-11-27',
          totalAmount: 7000,
          isBoletaPending: true,
          allocations: [
            {
              studentId: ctx.studentId,
              chargeId: first.id,
              conceptId: first.conceptId,
              amount: 3000,
            },
            {
              studentId: ctx.studentId,
              chargeId: second.id,
              conceptId: second.conceptId,
              amount: 4000,
            },
          ],
        })
        .expect(201)
    ).body.data;
    try {
      const annual = await api()
        .get(
          `/api/payments/groups?academicYearId=${year2027Id}&dateFrom=2026-11-27&dateTo=2026-11-27`,
        )
        .set(auth())
        .expect(200);
      expect(annual.body.data[0]).toMatchObject({
        id: group.id,
        totalAmount: 7000,
        periodAmount: 4000,
      });
      expect(annual.body.data[0].payments).toHaveLength(2);
      const summary = await api()
        .get(
          `/api/reports/summary?academicYearId=${year2027Id}&startDate=2026-11-27&endDate=2026-11-27`,
        )
        .set(auth())
        .expect(200);
      expect(summary.body.data.totalCollected).toBe(4000);
      const otherDate = await api()
        .get(
          `/api/reports/summary?academicYearId=${year2027Id}&startDate=2027-01-01`,
        )
        .set(auth())
        .expect(200);
      expect(otherDate.body.data.totalCollected).toBe(0);
      const foreign = await prisma.academicYear.findFirstOrThrow({
        where: { tenantId: 'billing-e2e-other' },
      });
      await api()
        .get(`/api/payments/groups?academicYearId=${foreign.id}`)
        .set(auth())
        .expect(404);
      await api()
        .get(`/api/reports/matrix?academicYearId=${foreign.id}`)
        .set(auth())
        .expect(404);
      const matrix = await api()
        .get(`/api/reports/matrix?academicYearId=${year2027Id}`)
        .set(auth())
        .expect(200);
      expect(matrix.body.data.totalInvoiced).toBe(130000);
      expect(matrix.body.data.totalPaid).toBe(4000);
    } finally {
      await api()
        .delete(`/api/payments/groups/${group.id}`)
        .set(auth())
        .send({ reason: 'Registrado por error' })
        .expect(200);
    }
  });

  it('keeps a closed year readable and rejects plan changes', async () => {
    await prisma.academicYear.update({
      where: { id: year2027Id },
      data: { status: 'CLOSED' },
    });
    await prisma.enrollment.updateMany({
      where: { academicYearId: year2027Id },
      data: { status: 'INACTIVE' },
    });
    try {
      const course = await api()
        .get(`/api/courses?academicYearId=${year2027Id}`)
        .set(auth())
        .expect(200);
      expect(course.body.data).toEqual([
        expect.objectContaining({ expectedRevenue: 130000 }),
      ]);
      await api()
        .get(
          `/api/charges/statement/${ctx.studentId}?academicYearId=${year2027Id}`,
        )
        .set(auth())
        .expect(200);
      await api()
        .put(`/api/charges/plan/${ctx.studentId}?academicYearId=${year2027Id}`)
        .set(auth())
        .send({
          removalReason: 'Plan corregido',
          charges: [
            { conceptId: ctx.conceptId, amount: 120000, dueDate: '2026-12-20' },
          ],
        })
        .expect(409);
    } finally {
      await prisma.academicYear.update({
        where: { id: year2027Id },
        data: { status: 'DRAFT' },
      });
      await prisma.enrollment.updateMany({
        where: { academicYearId: year2027Id },
        data: { status: 'ACTIVE' },
      });
    }
  });

  it('previews and issues a single fee for a draft year without touching 2026', async () => {
    const email = 'e2e@baselogic.cl';
    await prisma.user.update({
      where: { email },
      data: { tenantId: 'colegio-conquistadores' },
    });
    const session = await app.get(AuthService).login(email, 'e2e-secret');
    const token = { Authorization: `Bearer ${session.access_token}` };
    const concept = await prisma.paymentConcept.create({
      data: {
        tenantId: 'colegio-conquistadores',
        name: 'Matrícula E2E',
        defaultAmount: 54000,
      },
    });
    const otherYear = await prisma.academicYear.findFirstOrThrow({
      where: { tenantId: 'billing-e2e-other' },
    });
    const input = {
      academicYearId: year2027Id,
      conceptId: concept.id,
      amount: 54000,
      dueDate: '2026-12-15',
    };
    const previewPath = '/api/charges/enrollment-fees/preview';
    const issuePath = '/api/charges/enrollment-fees/issue';
    const draftPath = '/api/charges/enrollment-fees/draft';
    await api().put(draftPath).send(input).expect(401);
    await api()
      .put(draftPath)
      .set(token)
      .send({ ...input, academicYearId: otherYear.id })
      .expect(404);
    const chargeCountBeforeDraft = await prisma.charge.count();
    await api().put(draftPath).set(token).send(input).expect(200);
    const savedDraft = await api()
      .get(`${draftPath}/${year2027Id}`)
      .set(token)
      .expect(200);
    expect(savedDraft.body.data.draft).toEqual({
      conceptId: input.conceptId,
      amount: input.amount,
      dueDate: input.dueDate,
    });
    expect(await prisma.charge.count()).toBe(chargeCountBeforeDraft);
    await api().post(previewPath).send(input).expect(401);
    await api()
      .post(previewPath)
      .set(token)
      .set('x-tenant-id', 'billing-e2e-other')
      .send({ ...input, academicYearId: otherYear.id })
      .expect(404);
    const prior = await prisma.charge.findMany({
      where: { studentId: ctx.studentId },
    });
    const preview = await api()
      .post(previewPath)
      .set(token)
      .send(input)
      .expect(201);
    expect(preview.body.data).toMatchObject({
      pendingCount: 1,
      issuedCount: 0,
      academicYearLabel: '2027',
    });
    await api()
      .post(issuePath)
      .set(token)
      .send({
        ...input,
        amount: 55000,
        fingerprint: preview.body.data.fingerprint,
      })
      .expect(409);
    const payload = { ...input, fingerprint: preview.body.data.fingerprint };
    const issued = await api()
      .post(issuePath)
      .set(token)
      .send(payload)
      .expect(201);
    expect(issued.body.data.issuedCount).toBe(1);
    const replay = await api()
      .post(issuePath)
      .set(token)
      .send(payload)
      .expect(201);
    expect(replay.body.data).toMatchObject({
      issuedCount: 0,
      existingCount: 1,
    });
    const fee = await prisma.charge.findFirstOrThrow({
      where: { conceptId: concept.id },
      include: { enrollment: { include: { academicYear: true } } },
    });
    expect(fee.enrollment.academicYear).toMatchObject({
      label: '2027',
      status: 'DRAFT',
    });
    expect(fee.dueDate.toISOString().slice(0, 10)).toBe('2026-12-15');
    expect(fee.isEnrollmentFee).toBe(true);
    await prisma.charge.update({
      where: { id: fee.id },
      data: { isEnrollmentFee: false },
    });
    try {
      const legacyFee = await api()
        .post(previewPath)
        .set(token)
        .send(input)
        .expect(201);
      expect(legacyFee.body.data).toMatchObject({
        pendingCount: 0,
        existingCount: 1,
      });
    } finally {
      await prisma.charge.update({
        where: { id: fee.id },
        data: { isEnrollmentFee: true },
      });
    }
    expect(
      await prisma.charge.findMany({
        where: { id: { in: prior.map(({ id }) => id) } },
      }),
    ).toEqual(expect.arrayContaining(prior));
    await prisma.user.update({ where: { email }, data: { isActive: false } });
    try {
      await api().post(previewPath).set(token).send(input).expect(401);
    } finally {
      await prisma.user.update({ where: { email }, data: { isActive: true } });
    }

    const canonicalTenantId = randomUUID();
    const otherCanonicalTenantId = randomUUID();
    const enrollmentId = randomUUID();
    const actor = await prisma.user.findUniqueOrThrow({ where: { email } });
    await prisma.tenantCanonicalMapping.createMany({
      data: [
        {
          tenantId: 'colegio-conquistadores',
          canonicalTenantId,
          assignedByUserId: actor.id,
          correlationId: 'qa',
          reason: 'qa',
        },
        {
          tenantId: 'billing-e2e-other',
          canonicalTenantId: otherCanonicalTenantId,
          assignedByUserId: actor.id,
          correlationId: 'qa',
          reason: 'qa',
        },
      ],
    });
    await prisma.enrollment.update({
      where: { id: fee.enrollmentId },
      data: { canonicalEnrollmentId: enrollmentId },
    });
    const config = app.get(ConfigService);
    config.set('ACADEMIC_FINANCIAL_PROJECTION_ENABLED', 'true');
    const producerToken = 'synthetic-settlement-credential-2027';
    config.set(
      'ACADEMIC_FINANCIAL_PROJECTION_INBOUND_CREDENTIALS',
      JSON.stringify([
        { keyId: 'qa-main', token: producerToken, canonicalTenantId },
        {
          keyId: 'qa-other',
          token: producerToken,
          canonicalTenantId: otherCanonicalTenantId,
        },
      ]),
    );
    const path =
      '/api/integrations/academic-financial-projection/enrollment-payment-status';
    const settlement = (keyId: string, bearer = producerToken) =>
      api()
        .post(path)
        .set({
          'X-EduPay-Service': 'ACADEMIC_PRODUCER',
          'X-EduPay-Service-Key-Id': keyId,
          Authorization: `Bearer ${bearer}`,
        })
        .send({ enrollmentIds: [enrollmentId] });
    try {
      await settlement('qa-main', 'bad').expect(401);
      const wrongTenant = await settlement('qa-other')
        .set('x-tenant-id', 'colegio-conquistadores')
        .expect(201);
      expect(wrongTenant.body.data.items).toEqual([]);
      const pending = await settlement('qa-main').expect(201);
      expect(pending.body.data.items).toEqual([{ enrollmentId, state: 'DUE' }]);
      const partial = await api()
        .post('/api/payments/batch')
        .set(token)
        .send({
          method: 'CASH',
          paymentDate: '2026-11-27',
          totalAmount: 9000,
          isBoletaPending: true,
          allocations: [
            {
              studentId: ctx.studentId,
              conceptId: fee.conceptId,
              chargeId: fee.id,
              amount: 9000,
            },
          ],
        })
        .expect(201);
      expect((await settlement('qa-main').expect(201)).body.data.items).toEqual(
        [{ enrollmentId, state: 'DUE' }],
      );
      const paid = await api()
        .post(`/api/payments/charges/${fee.id}/mark-paid`)
        .set(token)
        .send({ method: 'CASH', paymentDate: '2026-11-27' })
        .expect(201);
      const settled = await settlement('qa-main').expect(201);
      expect(settled.body.data.items).toEqual([
        { enrollmentId, state: 'PAID' },
      ]);
      await api()
        .delete(`/api/payments/groups/${paid.body.data.id}`)
        .set(token)
        .send({ reason: 'Registrado por error' })
        .expect(200);
      const revoked = await settlement('qa-main').expect(201);
      expect(revoked.body.data.items).toEqual([{ enrollmentId, state: 'DUE' }]);
      await api()
        .delete(`/api/payments/groups/${partial.body.data.id}`)
        .set(token)
        .send({ reason: 'Registrado por error' })
        .expect(200);
      const portal = app.get(PortalService);
      const portalInput = {
        buyOrder: `QA-${randomUUID()}`,
        amount: fee.amount,
        paymentMethod: 'WEBPAY' as const,
        chargeIds: [fee.id],
      };
      const webpay = await portal.syncPayment(
        portalInput,
        'colegio-conquistadores',
      );
      expect((await settlement('qa-main').expect(201)).body.data.items).toEqual(
        [{ enrollmentId, state: 'PAID' }],
      );
      const repeated = await portal.syncPayment(
        portalInput,
        'colegio-conquistadores',
      );
      expect(repeated).toMatchObject({
        alreadyProcessed: true,
        paymentGroupId: webpay.paymentGroupId,
      });
      await api()
        .delete(`/api/payments/groups/${webpay.paymentGroupId}`)
        .set(token)
        .send({ reason: 'Registrado por error' })
        .expect(200);
    } finally {
      config.set('ACADEMIC_FINANCIAL_PROJECTION_ENABLED', 'false');
      await prisma.tenantCanonicalMapping.deleteMany({
        where: {
          canonicalTenantId: {
            in: [canonicalTenantId, otherCanonicalTenantId],
          },
        },
      });
    }
  });
});
