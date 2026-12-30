import { INestApplication } from '@nestjs/common';
import { Workbook } from 'exceljs';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';

import { AnalyticsService } from '../src/analytics/analytics.service';
import { AuthService } from '../src/auth/auth.service';
import { todayInChile } from '../src/common/today-in-chile';
import { tenantContext } from '../src/core/tenant/tenant.context';
import { ExecutiveOverviewService } from '../src/integrations/executive/executive-overview.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createE2eApp } from './helpers/create-e2e-app';
import { seedE2eDatabase, type E2eSeedContext } from './helpers/seed-e2e-db';

// Synthetic data only. One definition of the money figures (ADR-0036).
describe('Accounting totals and rules (e2e)', () => {
  const tenantId = 'colegio-conquistadores';
  const canonicalYearId = randomUUID();
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let ctx: E2eSeedContext;
  let yearId: number;
  let activeYearId: number;
  let feeConceptId: number;
  let enrollments: Record<number, number>;

  const api = () => request(app.getHttpServer());
  const auth = () => ({ Authorization: `Bearer ${ctx.accessToken}` });
  const inTenant = <T>(run: () => Promise<T>) =>
    tenantContext.run({ tenantId, isSuperAdmin: false }, run);
  const charge = (studentId: number, data: object = {}) =>
    prisma.charge.create({
      data: {
        tenantId,
        studentId,
        enrollmentId: enrollments[studentId],
        conceptId: ctx.conceptId,
        amount: 1000,
        dueDate: new Date('2027-04-05T00:00:00.000Z'),
        ...data,
      },
    });
  /** Payment written directly, with its charge already updated. */
  const paid = async (
    studentId: number,
    amount: number,
    paymentDate: string,
    chargeId: number | null,
    source: 'MANUAL' | 'PORTAL' = 'MANUAL',
  ) => {
    const common = {
      tenantId,
      method: 'TRANSFER' as const,
      source,
      paymentDate: new Date(paymentDate),
    };
    const group = await prisma.paymentGroup.create({
      data: {
        ...common,
        totalAmount: amount,
        payments: {
          create: {
            ...common,
            amount,
            studentId,
            conceptId: ctx.conceptId,
            chargeId,
          },
        },
      },
    });
    if (chargeId) {
      const { amount: due, paidAmount } = await prisma.charge.findUniqueOrThrow(
        { where: { id: chargeId } },
      );
      await prisma.charge.update({
        where: { id: chargeId },
        data: {
          paidAmount: paidAmount + amount,
          status: paidAmount + amount >= due ? 'PAID' : 'PARTIALLY_PAID',
        },
      });
    }
    return group;
  };
  const batch = (allocations: object[], totalAmount = 400) =>
    api().post('/api/payments/batch').set(auth()).send({
      totalAmount,
      method: 'CASH',
      paymentDate: '2027-04-01',
      isBoletaPending: true,
      allocations,
    });
  const dashboard = async (academicYearId?: number) =>
    inTenant(() =>
      app.get(AnalyticsService).getFinancialDashboard(academicYearId),
    );
  const summary = async (query: object) =>
    (
      await api()
        .get('/api/reports/summary')
        .query(query)
        .set(auth())
        .expect(200)
    ).body.data as { totalCollected: number; totalTransactions: number };
  const clean = async () => {
    await prisma.payment.deleteMany({ where: { tenantId } });
    await prisma.paymentGroup.deleteMany({ where: { tenantId } });
    await prisma.charge.deleteMany({ where: { tenantId } });
    await prisma.student.updateMany({ data: { deletedAt: null } });
    await prisma.enrollment.updateMany({ data: { status: 'ACTIVE' } });
  };

  beforeAll(async () => {
    app = await createE2eApp();
    prisma = app.get(PrismaService);
    const authService = app.get(AuthService);
    ctx = await seedE2eDatabase(prisma, (email, password) =>
      authService.login(email, password),
    );
    await prisma.user.update({
      where: { email: 'e2e@baselogic.cl' },
      data: { tenantId },
    });
    await prisma.role.update({
      where: { name: 'E2E_ADMIN' },
      data: {
        permissions: {
          create: [
            { action: 'view:reports' },
            { action: 'view:payment-concepts' },
          ],
        },
      },
    });
    ctx.accessToken = (
      await authService.login('e2e@baselogic.cl', 'e2e-secret')
    ).access_token;
    activeYearId = (
      await prisma.course.findUniqueOrThrow({ where: { id: ctx.courseId } })
    ).academicYearId;
    await prisma.academicYear.deleteMany({
      where: { tenantId, label: '2027' },
    });
    yearId = (
      await prisma.academicYear.create({
        data: {
          tenantId,
          label: '2027',
          startDate: new Date('2027-03-01T00:00:00.000Z'),
          endDate: new Date('2027-12-15T00:00:00.000Z'),
          status: 'DRAFT',
          canonicalAcademicYearId: canonicalYearId,
        },
      })
    ).id;
    const course = await prisma.course.create({
      data: { tenantId, academicYearId: yearId, name: '1° Básico E2E' },
    });
    enrollments = {};
    for (const studentId of [ctx.studentId, ctx.student2Id])
      enrollments[studentId] = (
        await prisma.enrollment.create({
          data: {
            tenantId,
            studentId,
            courseId: course.id,
            academicYearId: yearId,
            financialSetup: 'CONFIGURED',
          },
        })
      ).id;
    feeConceptId = (
      await prisma.paymentConcept.create({
        data: { tenantId, name: 'Matrícula 2027', defaultAmount: 1000 },
      })
    ).id;
  }, 60_000);

  afterEach(clean);
  afterAll(async () => {
    await clean();
    await prisma.enrollment.deleteMany({ where: { academicYearId: yearId } });
    await prisma.course.deleteMany({ where: { academicYearId: yearId } });
    await prisma.academicYear.deleteMany({ where: { id: yearId } });
    await app.close();
  });

  it('shows the same year totals in Inicio, Conceptos and Dirección', async () => {
    // An enrollment fee without its mark, as the ones of 2026.
    const fee = await charge(ctx.studentId, {
      conceptId: feeConceptId,
      dueDate: new Date('2026-12-15T00:00:00.000Z'),
    });
    const april = await charge(ctx.studentId);
    const gone = await charge(ctx.student2Id);
    await charge(ctx.student2Id, { amount: 5000 });
    await charge(ctx.studentId, { amount: 9000, status: 'CANCELLED' });
    await paid(ctx.studentId, 1000, '2026-11-30T00:00:00.000Z', fee.id);
    // 22:30 on December 31 in Chile, already January in UTC.
    await paid(ctx.studentId, 300, '2027-01-01T01:30:00.000Z', april.id);
    await paid(ctx.student2Id, 400, '2027-01-01T00:00:00.000Z', gone.id);
    await paid(ctx.studentId, 70, '2026-12-20T00:00:00.000Z', null);
    // A deleted student keeps what was paid and owes nothing.
    await prisma.student.update({
      where: { id: ctx.student2Id },
      data: { deletedAt: new Date() },
    });

    const year = await dashboard(yearId);
    expect(year).toMatchObject({
      totalActiveStudents: 1,
      collectedRevenue: 1700,
      totalExpectedRevenue: 2400,
      matriculaBreakdown: {
        totalStudentsWithMatricula: 1,
        paidStudentsCount: 1,
        totalExpectedAmount: 1000,
        totalCollectedAmount: 1000,
      },
      mensualidadesBreakdown: {
        totalExpectedAmount: 1400,
        totalCollectedAmount: 700,
      },
      unassignedPayments: { count: 1, total: 70 },
    });
    // From the first payment to the end of the school year.
    expect(year.revenueByMonth).toHaveLength(16);
    expect(year.revenueByMonth.slice(0, 4)).toEqual([
      { month: 'Nov 26', total: 1000 },
      { month: 'Dic 26', total: 300 },
      { month: 'Ene 27', total: 400 },
      { month: 'Feb 27', total: 0 },
    ]);
    expect(year.revenueByMonth.at(-1)!.month).toBe('Feb 28');

    const concepts = (
      await api()
        .get('/api/payment-concepts')
        .query({ academicYearId: yearId })
        .set(auth())
        .expect(200)
    ).body.data as Array<{ totalBilled: number; totalCollected: number }>;
    const sum = (key: 'totalBilled' | 'totalCollected') =>
      concepts.reduce((total, concept) => total + concept[key], 0);
    expect(sum('totalBilled')).toBe(2400);
    expect(sum('totalCollected')).toBe(1700);

    const executive = await inTenant(() =>
      app
        .get(ExecutiveOverviewService)
        .dashboard({ localTenantId: tenantId } as never, canonicalYearId),
    );
    expect(executive).toMatchObject({
      kpis: { expectedRevenue: 2400, collectedRevenue: 1700 },
      matriculaBreakdown: { expected: 1000, collected: 1000 },
      mensualidadesBreakdown: { expected: 1400, collected: 700 },
    });
    expect(executive.revenueByMonth.slice(0, 3)).toEqual([
      { month: '2026-11', total: 1000, count: 1 },
      { month: '2026-12', total: 300, count: 1 },
      { month: '2027-01', total: 400, count: 1 },
    ]);
  });

  it('separates the money of the month from the chosen school year', async () => {
    const today = `${todayInChile()}T00:00:00.000Z`;
    const next = await charge(ctx.studentId);
    const enrollment = await prisma.enrollment.findFirstOrThrow({
      where: { studentId: ctx.studentId, academicYearId: activeYearId },
    });
    const current = await charge(ctx.studentId, {
      enrollmentId: enrollment.id,
    });
    await paid(ctx.studentId, 600, today, next.id);
    await paid(ctx.studentId, 250, today, current.id);
    await paid(ctx.studentId, 50, today, null);

    expect(await dashboard(yearId)).toMatchObject({
      currentMonthRevenue: 600,
      currentMonthTransactions: 1,
      currentMonthIncome: 900,
    });
    expect(await dashboard(activeYearId)).toMatchObject({
      currentMonthRevenue: 250,
      currentMonthIncome: 900,
    });
    const all = await dashboard();
    expect(all).toMatchObject({
      currentMonthRevenue: 900,
      collectedRevenue: 850,
    });
    expect(all.revenueByMonth).toHaveLength(12);
    expect(all.revenueByMonth.at(-1)!.total).toBe(900);
  });

  it('is overdue from the day after the due date in Chile', async () => {
    const today = new Date(`${todayInChile()}T00:00:00.000Z`);
    await charge(ctx.studentId, { dueDate: today });
    expect(await dashboard(yearId)).toMatchObject({
      totalOverdueDebt: 0,
      alumnosMorososCount: 0,
    });
    await charge(ctx.studentId, {
      dueDate: new Date(today.getTime() - 86_400_000),
    });
    expect(await dashboard(yearId)).toMatchObject({
      totalOverdueDebt: 1000,
      alumnosMorososCount: 1,
    });
  });

  it('filters reports and closes the month by the day in Chile', async () => {
    const { id } = await charge(ctx.studentId, { amount: 5000 });
    await paid(ctx.studentId, 300, '2027-01-01T01:30:00.000Z', id, 'PORTAL');
    await paid(ctx.studentId, 400, '2027-01-01T00:00:00.000Z', id);
    await paid(ctx.studentId, 50, '2026-12-31T00:00:00.000Z', null);
    const december = { startDate: '2026-12-01', endDate: '2026-12-31' };
    expect(await summary(december)).toMatchObject({ totalCollected: 350 });
    expect(
      await summary({ ...december, academicYearId: yearId }),
    ).toMatchObject({ totalCollected: 300 });
    expect(await summary({ startDate: '2027-01-01' })).toMatchObject({
      totalCollected: 400,
    });
    const groups = await api()
      .get('/api/payments/groups')
      .query({ dateFrom: '2027-01-01', dateTo: '2027-01-01' })
      .set(auth())
      .expect(200);
    expect(groups.body.meta.total).toBe(1);

    const file = await api()
      .get('/api/reports/monthly')
      .query({ ...december, academicYearId: yearId })
      .set(auth())
      .buffer(true)
      .parse((res, done) => {
        const parts: Buffer[] = [];
        res.on('data', (part: Buffer) => parts.push(part));
        res.on('end', () => done(null, Buffer.concat(parts)));
      })
      .expect(200);
    const workbook = new Workbook();
    await workbook.xlsx.load(file.body);
    const sheet = workbook.getWorksheet('Ingresos')!;
    const rows = sheet
      .getSheetValues()
      .slice(2)
      .map((row) => {
        const cells = row as unknown[];
        return [cells[1], cells[4], cells[6]];
      });
    // Every peso of the month, whatever its school year.
    expect(rows).toEqual([
      [new Date('2026-12-31T00:00:00.000Z'), 'Sin cuota', 50],
      [new Date('2026-12-31T00:00:00.000Z'), '2027', 300],
      [undefined, undefined, 350],
    ]);
  });

  it('always links a payment to a charge of the student', async () => {
    const own = await charge(ctx.studentId, { conceptId: feeConceptId });
    const line = { studentId: ctx.studentId, amount: 400 };
    const rejected = await batch([line]).expect(400);
    expect(JSON.stringify(rejected.body.message)).toContain('Elige la cuota');
    await batch([
      { ...line, studentId: ctx.student2Id, chargeId: own.id },
    ]).expect(404);
    expect(await prisma.payment.count()).toBe(0);

    // The concept is the one of the charge, whatever the screen sends.
    const res = await batch([
      { ...line, chargeId: own.id, conceptId: ctx.conceptId },
    ]).expect(201);
    expect(res.body.data.payments[0]).toMatchObject({
      chargeId: own.id,
      conceptId: feeConceptId,
    });

    const single = {
      ...line,
      method: 'CASH',
      paymentDate: '2027-04-01',
    };
    const post = (body: object) =>
      api().post('/api/payments').set(auth()).send(body);
    await post(single).expect(400);
    const april = await charge(ctx.studentId);
    await post({ ...single, chargeId: april.id }).expect(201);
    expect(
      await prisma.charge.findUniqueOrThrow({ where: { id: april.id } }),
    ).toMatchObject({ paidAmount: 400, status: 'PARTIALLY_PAID' });
  });

  it('keeps the method and the date that Webpay confirmed', async () => {
    const paidAt = '2027-01-01T01:30:00.000Z';
    const { id: chargeId } = await charge(ctx.studentId);
    const webpay = await paid(ctx.studentId, 300, paidAt, chargeId, 'PORTAL');
    const edit = (id: number, body: object) =>
      api().patch(`/api/payments/groups/${id}`).set(auth()).send(body);
    await edit(webpay.id, { method: 'CASH' }).expect(409);
    await edit(webpay.id, { paymentDate: '2027-01-02' }).expect(409);
    // The form sends every field: the same day and method are not a change.
    await edit(webpay.id, {
      method: 'TRANSFER',
      paymentDate: '2026-12-31',
      boletaNumber: 'E2E-1',
    }).expect(200);
    const kept = await prisma.payment.findFirstOrThrow({
      where: { paymentGroupId: webpay.id },
      include: { paymentGroup: true },
    });
    expect(kept.paymentDate.toISOString()).toBe(paidAt);
    expect(kept.paymentGroup).toMatchObject({
      boletaNumber: 'E2E-1',
      method: 'TRANSFER',
      paymentDate: new Date(paidAt),
    });

    const manual = await paid(ctx.studentId, 100, paidAt, chargeId);
    await edit(manual.id, {
      method: 'CASH',
      paymentDate: '2027-01-02',
    }).expect(200);
    expect(
      await prisma.payment.findFirstOrThrow({
        where: { paymentGroupId: manual.id },
      }),
    ).toMatchObject({
      method: 'CASH',
      paymentDate: new Date('2027-01-02T00:00:00.000Z'),
    });
  });

  it('asks why a payment is voided and keeps who did it', async () => {
    const { id: chargeId } = await charge(ctx.studentId);
    const group = await paid(
      ctx.studentId,
      300,
      '2027-04-01T00:00:00.000Z',
      chargeId,
    );
    const remove = (body: object) =>
      api().delete(`/api/payments/groups/${group.id}`).set(auth()).send(body);
    await remove({}).expect(400);
    await remove({ reason: '   no   ' }).expect(400);
    await remove({ reason: '  Se registró dos veces  ' }).expect(200);
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: 'e2e@baselogic.cl' },
    });
    expect(
      await prisma.paymentGroup.findUniqueOrThrow({ where: { id: group.id } }),
    ).toMatchObject({
      deletedAt: expect.any(Date),
      deletionReason: 'Se registró dos veces',
      deletedById: user.id,
      deletedByName: 'E2E Tester',
    });
    expect(
      await prisma.charge.findUniqueOrThrow({ where: { id: chargeId } }),
    ).toMatchObject({ paidAmount: 0, status: 'PENDING' });
  });

  it('asks why charges leave the plan and never unlinks a payment', async () => {
    const kept = await charge(ctx.studentId);
    const removed = await charge(ctx.studentId, { amount: 2000 });
    const group = await paid(
      ctx.studentId,
      300,
      '2027-04-01T00:00:00.000Z',
      kept.id,
    );
    const payment = await prisma.payment.findFirstOrThrow({
      where: { paymentGroupId: group.id },
    });
    const save = (body: object) =>
      api()
        .put(`/api/charges/plan/${ctx.studentId}`)
        .query({ academicYearId: yearId })
        .set(auth())
        .send({
          charges: [
            {
              id: kept.id,
              conceptId: ctx.conceptId,
              amount: 1000,
              dueDate: '2027-04-05',
            },
          ],
          ...body,
        });
    const missing = await save({}).expect(400);
    expect(missing.body.message).toContain('por qué quitas cuotas');
    await save({
      removalReason: 'Beca completa desde mayo',
      paymentAllocations: [{ paymentId: payment.id }],
    }).expect(400);
    expect(await prisma.charge.count({ where: { deletedAt: null } })).toBe(2);

    await save({ removalReason: 'Beca completa desde mayo' }).expect(200);
    expect(
      await prisma.charge.findUniqueOrThrow({ where: { id: removed.id } }),
    ).toMatchObject({
      deletedAt: expect.any(Date),
      deletionReason: 'Beca completa desde mayo',
      deletedByName: 'E2E Tester',
    });
    // Nothing leaves the plan: no reason needed.
    await save({}).expect(200);

    // A payment without a charge can still be linked, with its concept.
    const loose = await paid(
      ctx.studentId,
      200,
      '2027-04-02T00:00:00.000Z',
      null,
    );
    const { id: paymentId } = await prisma.payment.findFirstOrThrow({
      where: { paymentGroupId: loose.id },
    });
    await save({
      paymentAllocations: [{ paymentId, chargeIndex: 0 }],
    }).expect(200);
    expect(
      await prisma.charge.findUniqueOrThrow({ where: { id: kept.id } }),
    ).toMatchObject({ paidAmount: 500 });
  });
});
