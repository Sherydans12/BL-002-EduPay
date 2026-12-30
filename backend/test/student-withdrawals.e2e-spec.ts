import { INestApplication } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import request from 'supertest';
import { App } from 'supertest/types';

import { tenantContext } from '../src/core/tenant/tenant.context';
import { AuthService } from '../src/auth/auth.service';
import { AnalyticsService } from '../src/analytics/analytics.service';
import { PaymentConceptsService } from '../src/payment-concepts/payment-concepts.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { ReportsService } from '../src/reports/reports.service';
import { createE2eApp } from './helpers/create-e2e-app';
import { seedE2eDatabase, type E2eSeedContext } from './helpers/seed-e2e-db';

// Synthetic data only.
describe('Student withdrawals (e2e)', () => {
  const tenantId = 'colegio-conquistadores';
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let ctx: E2eSeedContext;
  let userId: string;
  let enrollmentId: number;
  let conceptId: number;

  const auth = () => ({ Authorization: `Bearer ${ctx.accessToken}` });
  const path = () => `/api/charges/withdrawals/${ctx.studentId}`;
  const get = () => request(app.getHttpServer()).get(path()).set(auth());
  const post = (body: object) =>
    request(app.getHttpServer()).post(path()).set(auth()).send(body);
  const charge = (data: object = {}) =>
    prisma.charge.create({
      data: {
        tenantId,
        studentId: ctx.studentId,
        enrollmentId,
        conceptId,
        amount: 1000,
        dueDate: new Date('2026-06-05T00:00:00.000Z'),
        status: 'OVERDUE',
        ...data,
      },
    });
  const pay = async (chargeId: number, amount: number) => {
    const base = {
      tenantId,
      method: 'CASH' as const,
      paymentDate: new Date('2026-06-01T00:00:00.000Z'),
    };
    const group = await prisma.paymentGroup.create({
      data: { ...base, totalAmount: amount },
    });
    return prisma.payment.create({
      data: {
        ...base,
        amount,
        studentId: ctx.studentId,
        conceptId,
        chargeId,
        paymentGroupId: group.id,
      },
    });
  };
  const form = (chargeIds: number[], expectedAmount: number) => ({
    withdrawalDate: '2026-05-31',
    reason: 'Cambio de colegio',
    chargeIds,
    expectedAmount,
  });

  beforeAll(async () => {
    app = await createE2eApp();
    prisma = app.get(PrismaService);
    const authService = app.get(AuthService);
    ctx = await seedE2eDatabase(prisma, (email, password) =>
      authService.login(email, password),
    );
    userId = (
      await prisma.user.update({
        where: { email: 'e2e@baselogic.cl' },
        data: { tenantId },
      })
    ).id;
    const enrollment = await prisma.enrollment.findFirstOrThrow({
      where: { studentId: ctx.studentId },
    });
    enrollmentId = enrollment.id;
    await prisma.enrollment.update({
      where: { id: enrollmentId },
      data: { financialSetup: 'CONFIGURED' },
    });
    conceptId = (
      await prisma.paymentConcept.create({
        data: { tenantId, name: 'Mensualidad retiro E2E', defaultAmount: 1000 },
      })
    ).id;
  });

  const clean = async () => {
    await prisma.studentWithdrawal.deleteMany({
      where: { studentId: ctx.studentId },
    });
    await prisma.payment.deleteMany({ where: { conceptId } });
    await prisma.charge.deleteMany({ where: { studentId: ctx.studentId } });
  };
  beforeEach(clean);
  afterAll(async () => {
    await clean();
    await app.close();
  });

  it('cancels only the selected charges, keeps payments and records who and why', async () => {
    const paid = await charge({ paidAmount: 1000, status: 'PAID' });
    const payment = await pay(paid.id, 1000);
    const partial = await charge({ paidAmount: 400, status: 'PARTIALLY_PAID' });
    await pay(partial.id, 400);
    const unpaid = await charge();
    const kept = await charge();

    const before = await get().expect(200);
    expect(before.body.data.paidAmount).toBe(1400);
    expect(before.body.data.charges).toHaveLength(3);

    const result = await post(form([partial.id, unpaid.id], 1600)).expect(201);
    expect(result.body.data).toMatchObject({ cancelledAmount: 1600, count: 2 });

    const byId = async (id: number) =>
      prisma.charge.findUniqueOrThrow({ where: { id } });
    expect(await byId(unpaid.id)).toMatchObject({
      status: 'CANCELLED',
      amount: 1000,
      notes: 'Retiro del alumno el 31-05-2026. Cambio de colegio',
    });
    expect(await byId(partial.id)).toMatchObject({
      status: 'PAID',
      amount: 400,
      paidAmount: 400,
    });
    expect(await byId(kept.id)).toMatchObject({ status: 'OVERDUE' });
    expect(
      await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } }),
    ).toEqual(payment);

    const after = await get().expect(200);
    expect(after.body.data.paidAmount).toBe(1400);
    expect(after.body.data.charges.map(({ id }: { id: number }) => id)).toEqual(
      [kept.id],
    );
    expect(after.body.data.withdrawals).toEqual([
      expect.objectContaining({
        withdrawalDate: '2026-05-31',
        reason: 'Cambio de colegio',
        cancelledAmount: 1600,
        createdByName: 'E2E Tester',
      }),
    ]);
  });

  it('changes nothing when the balance is not the one confirmed', async () => {
    const unpaid = await charge();
    await post(form([unpaid.id], 999)).expect(409);
    await post(form([unpaid.id, 2_000_000_000], 1000)).expect(409);
    expect(
      await prisma.charge.findUniqueOrThrow({ where: { id: unpaid.id } }),
    ).toMatchObject({ status: 'OVERDUE' });
    await post(form([unpaid.id], 1000)).expect(201);
    await post(form([unpaid.id], 1000)).expect(409);
    expect(await prisma.studentWithdrawal.count()).toBe(1);
  });

  it('rejects a future date, a missing reason and a partly paid enrollment fee', async () => {
    const fee = await charge({
      isEnrollmentFee: true,
      paidAmount: 400,
      status: 'PARTIALLY_PAID',
    });
    await post({ ...form([], 0), withdrawalDate: '2999-01-01' }).expect(400);
    await post({ ...form([], 0), reason: '    ' }).expect(400);
    await post(form([fee.id], 600)).expect(400);
  });

  it('never revives a cancelled charge from the plan editor or a batch payment', async () => {
    const cancelled = await charge({ status: 'CANCELLED' });
    const active = await charge();
    const plan = (charges: object[]) =>
      request(app.getHttpServer())
        .put(`/api/charges/plan/${ctx.studentId}`)
        .set(auth())
        .send({ charges, removalReason: 'Plan corregido' });
    const row = (id: number) => ({
      id,
      conceptId,
      amount: 1000,
      dueDate: '2026-06-05',
    });
    await plan([row(cancelled.id), row(active.id)]).expect(200);
    await plan([row(active.id)]).expect(200);
    await request(app.getHttpServer())
      .post('/api/payments/batch')
      .set(auth())
      .send({
        totalAmount: 1000,
        method: 'CASH',
        paymentDate: '2026-06-01',
        isBoletaPending: true,
        allocations: [
          {
            studentId: ctx.studentId,
            conceptId,
            chargeId: cancelled.id,
            amount: 1000,
          },
        ],
      })
      .expect(400);
    expect(
      await prisma.charge.findUniqueOrThrow({ where: { id: cancelled.id } }),
    ).toMatchObject({ status: 'CANCELLED', deletedAt: null, paidAmount: 0 });
  });

  it('drops a closed enrollment from its course and keeps the money received', async () => {
    const { courseId, academicYearId } =
      await prisma.enrollment.findUniqueOrThrow({
        where: { id: enrollmentId },
      });
    const paid = await charge({ paidAmount: 1000, status: 'PAID' });
    await pay(paid.id, 1000);
    await charge({ status: 'CANCELLED' });

    const read = async (query: string) => {
      const api = request(app.getHttpServer());
      const detail = await api
        .get(`/api/courses/${courseId}${query}`)
        .set(auth())
        .expect(200);
      const list = await request(app.getHttpServer())
        .get(`/api/courses${query}`)
        .set(auth())
        .expect(200);
      const file = await request(app.getHttpServer())
        .get(`/api/courses/export${query}`)
        .set(auth())
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .expect(200);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(file.body);
      const row = workbook.worksheets[0]
        .getRows(1, workbook.worksheets[0].rowCount)!
        .find((item) => item.getCell(1).value === courseId);
      return {
        exported: row?.getCell(4).value as number,
        students: detail.body.data.students.map(({ id }: { id: number }) => id),
        course: list.body.data.find(
          ({ id }: { id: number }) => id === courseId,
        ),
      };
    };
    const queries = ['', `?academicYearId=${academicYearId}`];
    const active = [await read(queries[0]), await read(queries[1])];
    try {
      await prisma.enrollment.update({
        where: { id: enrollmentId },
        data: { status: 'INACTIVE' },
      });
      for (const [index, query] of queries.entries()) {
        const before = active[index];
        const after = await read(query);
        expect(before.students).toContain(ctx.studentId);
        expect(after.students).not.toContain(ctx.studentId);
        expect(after.exported).toBe(before.exported - 1);
        expect(after.course).toEqual({
          ...before.course,
          activeStudents: before.course.activeStudents - 1,
        });
        expect(after.course).toMatchObject({
          collectedRevenue: 1000,
          expectedRevenue: 1000,
          overdueDebt: 0,
        });
      }
    } finally {
      await prisma.enrollment.update({
        where: { id: enrollmentId },
        data: { status: 'ACTIVE' },
      });
    }
  });

  it('tells withdrawn students apart from active ones in the student list', async () => {
    const { academicYearId } = await prisma.enrollment.findUniqueOrThrow({
      where: { id: enrollmentId },
    });
    const list = async (query: string) => {
      const response = await request(app.getHttpServer())
        .get(`/api/students?limit=100${query}`)
        .set(auth())
        .expect(200);
      return (
        response.body.data as { id: number; enrollmentStatus?: string }[]
      ).find(({ id }) => id === ctx.studentId)?.enrollmentStatus;
    };
    await request(app.getHttpServer())
      .get('/api/students?enrollmentStatus=OTRO')
      .set(auth())
      .expect(400);
    try {
      for (const [own, other] of [
        ['ACTIVE', 'INACTIVE'],
        ['INACTIVE', 'ACTIVE'],
      ] as const) {
        await prisma.enrollment.update({
          where: { id: enrollmentId },
          data: { status: own },
        });
        for (const year of ['', `&academicYearId=${academicYearId}`]) {
          expect(await list(year)).toBe(own);
          expect(await list(`${year}&enrollmentStatus=${own}`)).toBe(own);
          expect(
            await list(`${year}&enrollmentStatus=${other}`),
          ).toBeUndefined();
        }
      }
      const file = await request(app.getHttpServer())
        .get('/api/students/export')
        .set(auth())
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .expect(200);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(file.body);
      const sheet = workbook.worksheets[0];
      const row = sheet
        .getRows(1, sheet.rowCount)!
        .find((item) => item.getCell(1).value === ctx.studentId);
      expect(row?.getCell(5).value).toBe('Retirado');
    } finally {
      await prisma.enrollment.update({
        where: { id: enrollmentId },
        data: { status: 'ACTIVE' },
      });
    }
  });

  it('leaves cancelled charges out of totals with and without a year', async () => {
    const { academicYearId } = await prisma.enrollment.findUniqueOrThrow({
      where: { id: enrollmentId },
    });
    const reports = app.get(ReportsService);
    const analytics = app.get(AnalyticsService);
    const concepts = app.get(PaymentConceptsService);
    const read = (yearId?: number) =>
      tenantContext.run({ tenantId } as never, () => totals(yearId));
    const totals = async (yearId?: number) => {
      const matrix = await reports.getSchoolFeeMatrix(
        2026,
        undefined,
        undefined,
        undefined,
        yearId,
      );
      const home = await analytics.getFinancialDashboard(yearId);
      return {
        invoiced: matrix.totalInvoiced,
        pending: matrix.totalPending,
        late: matrix.totalMorosos,
        expected: home.totalExpectedRevenue,
        overdue: home.totalOverdueDebt,
        lateStudents: home.alumnosMorososCount,
        courses: home.topCourses,
        concepts: await concepts.findAll(),
      };
    };
    const before = [await read(), await read(academicYearId)];
    await charge({ amount: 5000, status: 'CANCELLED' });
    expect([await read(), await read(academicYearId)]).toEqual(before);
  });

  it('requires a session, the payments permission and the student’s own school', async () => {
    await request(app.getHttpServer()).get(path()).expect(401);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const role = await prisma.role.create({
      data: { name: 'E2E_SIN_PAGOS', description: 'Sin permisos' },
    });
    await prisma.user.update({
      where: { id: userId },
      data: { roleId: role.id },
    });
    await get().expect(403);
    await post(form([], 0)).expect(403);
    await prisma.tenant.upsert({
      where: { id: 'retiros-otro' },
      update: {},
      create: { id: 'retiros-otro', slug: 'retiros-otro', name: 'Otro' },
    });
    await prisma.user.update({
      where: { id: userId },
      data: { roleId: user.roleId, tenantId: 'retiros-otro' },
    });
    await get().expect(404);
    await post(form([], 0)).expect(404);
    await prisma.user.update({ where: { id: userId }, data: { tenantId } });
    await prisma.role.delete({ where: { id: role.id } });
  });
});
