import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import request from 'supertest';
import { App } from 'supertest/types';

import { AuthService } from '../src/auth/auth.service';
import { todayInChile } from '../src/common/today-in-chile';
import { tenantContext } from '../src/core/tenant/tenant.context';
import { ExecutiveOverviewService } from '../src/integrations/executive/executive-overview.service';
import { ExecutiveStudentService } from '../src/integrations/executive/executive-student.service';
import { PortalService } from '../src/portal/portal.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createE2eApp } from './helpers/create-e2e-app';
import { seedE2eDatabase, type E2eSeedContext } from './helpers/seed-e2e-db';

// Synthetic data only.
describe('Monthly plans by course and discounts (e2e)', () => {
  const tenantId = 'colegio-conquistadores';
  const otherTenantId = 'monthly-plans-e2e-other';
  const NORMAL = 240_000;
  const REDUCED = 204_000;
  const plans = '/api/charges/monthly-plans';
  const canonicalYearId = randomUUID();
  const canonicalStudentId = randomUUID();

  let app: INestApplication<App>;
  let prisma: PrismaService;
  let ctx: E2eSeedContext;
  let yearId: number;
  let courseId: number;
  let feeConceptId: number;
  let siblingDiscountId: number;
  let enrollments: Record<number, number>;

  const api = () => request(app.getHttpServer());
  const auth = (token = ctx.accessToken) => ({
    Authorization: `Bearer ${token}`,
  });
  const inTenant = <T>(run: () => Promise<T>) =>
    tenantContext.run({ tenantId, isSuperAdmin: false }, run);
  const issue = (
    students: Array<{
      enrollmentId: number;
      amount: number;
      discountId?: number | null;
    }>,
    fields: object = {},
    token?: string,
  ) =>
    api()
      .post(plans)
      .set(auth(token))
      .send({
        academicYearId: yearId,
        courseId,
        conceptId: ctx.conceptId,
        listAmount: NORMAL,
        firstMonth: 3,
        installments: 10,
        dueDay: 5,
        students,
        ...fields,
      });
  const normal = (studentId: number) => ({
    enrollmentId: enrollments[studentId],
    amount: NORMAL,
  });
  const reduced = (studentId: number) => ({
    enrollmentId: enrollments[studentId],
    amount: REDUCED,
    discountId: siblingDiscountId,
  });
  const chargesOf = (studentId: number) =>
    prisma.charge.findMany({
      where: {
        studentId,
        deletedAt: null,
        enrollmentId: enrollments[studentId],
      },
      orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
    });
  const issueFee = (studentId: number) =>
    prisma.charge.create({
      data: {
        tenantId,
        studentId,
        enrollmentId: enrollments[studentId],
        conceptId: feeConceptId,
        isEnrollmentFee: true,
        amount: NORMAL,
        dueDate: new Date('2026-12-15T00:00:00.000Z'),
      },
    });
  const course = async () =>
    (await api().get(`${plans}/${yearId}/courses/${courseId}`).set(auth())).body
      .data;
  const savePlan = (studentId: number, charges: object[]) =>
    api()
      .put(`/api/charges/plan/${studentId}`)
      .query({ academicYearId: yearId })
      .set(auth())
      .send({ charges, removalReason: 'Plan corregido' });
  const rowOf = (charge: Awaited<ReturnType<typeof chargesOf>>[number]) => ({
    id: charge.id,
    conceptId: charge.conceptId,
    amount: charge.amount,
    listAmount: charge.listAmount,
    discountId: charge.discountId,
    dueDate: charge.dueDate.toISOString().slice(0, 10),
  });
  const clean = async () => {
    await prisma.payment.deleteMany();
    await prisma.charge.deleteMany();
    await prisma.annualPrepayment.deleteMany();
    await prisma.paymentGroup.deleteMany();
    await prisma.discount.deleteMany();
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
            { action: 'view:payment-concepts' },
            { action: 'manage:payment-concepts' },
          ],
        },
      },
    });
    ctx.accessToken = (
      await authService.login('e2e@baselogic.cl', 'e2e-secret')
    ).access_token;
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
    courseId = (
      await prisma.course.create({
        data: { tenantId, academicYearId: yearId, name: '1° Básico E2E' },
      })
    ).id;
    await prisma.student.update({
      where: { id: ctx.studentId },
      data: { canonicalStudentId },
    });
    enrollments = {};
    for (const studentId of [ctx.studentId, ctx.student2Id])
      enrollments[studentId] = (
        await prisma.enrollment.create({
          data: { tenantId, studentId, courseId, academicYearId: yearId },
        })
      ).id;
    feeConceptId = (
      await prisma.paymentConcept.create({
        data: { tenantId, name: 'Matrícula E2E', defaultAmount: NORMAL },
      })
    ).id;
  }, 60_000);

  beforeEach(async () => {
    const res = await api()
      .post('/api/discounts')
      .set(auth())
      .send({ name: '  Segundo   hijo ', percent: 15 })
      .expect(201);
    expect(res.body.data).toMatchObject({
      name: 'Segundo hijo',
      percent: 15,
      isActive: true,
    });
    siblingDiscountId = res.body.data.id;
  });
  afterEach(async () => {
    delete process.env.ANNUAL_PREPAYMENT_OFFERS;
    await clean();
    await prisma.enrollment.updateMany({
      where: { academicYearId: yearId },
      data: { financialSetup: 'PENDING', status: 'ACTIVE' },
    });
  });
  afterAll(async () => {
    await clean();
    await prisma.enrollment.deleteMany({ where: { academicYearId: yearId } });
    await prisma.course.deleteMany({ where: { academicYearId: yearId } });
    await prisma.academicYear.deleteMany({ where: { id: yearId } });
    await app.close();
  });

  it('issues the course with its exceptions and keeps the normal amount', async () => {
    const res = await issue([
      normal(ctx.studentId),
      reduced(ctx.student2Id),
    ]).expect(201);
    expect(res.body.data).toEqual({
      studentCount: 2,
      chargeCount: 20,
      totalAmount: 10 * (NORMAL + REDUCED),
    });
    const full = await chargesOf(ctx.studentId);
    const less = await chargesOf(ctx.student2Id);
    expect(
      full.map(({ dueDate }) => dueDate.toISOString().slice(0, 10)),
    ).toEqual(
      Array.from(
        { length: 10 },
        (_, index) => `2027-${String(index + 3).padStart(2, '0')}-05`,
      ),
    );
    expect(full[0]).toMatchObject({
      amount: NORMAL,
      listAmount: NORMAL,
      discountId: null,
      paidAmount: 0,
      status: 'PENDING',
      isEnrollmentFee: false,
    });
    expect(less[9]).toMatchObject({
      amount: REDUCED,
      listAmount: NORMAL,
      discountId: siblingDiscountId,
    });
    expect(
      await prisma.enrollment.count({
        where: { academicYearId: yearId, financialSetup: 'CONFIGURED' },
      }),
    ).toBe(2);
  });

  it('issues after the enrollment fee and never twice', async () => {
    await issueFee(ctx.studentId);
    await issue([normal(ctx.studentId)]).expect(201);
    expect(await chargesOf(ctx.studentId)).toHaveLength(11);
    const res = await issue([
      normal(ctx.student2Id),
      normal(ctx.studentId),
    ]).expect(409);
    expect(res.body.message).toContain('ya tiene mensualidades');
    // All or nothing: the other student stays out too.
    expect(await chargesOf(ctx.student2Id)).toHaveLength(0);

    const [first, second] = await Promise.all([
      issue([normal(ctx.student2Id)]).then(({ status }) => status),
      issue([normal(ctx.student2Id)]).then(({ status }) => status),
    ]);
    expect([first, second].sort()).toEqual([201, 409]);
    expect(await chargesOf(ctx.student2Id)).toHaveLength(10);
  });

  it('rejects amounts without a reason and what does not belong to the course', async () => {
    const cases: Array<[object[], object, number, string]> = [
      [
        [{ enrollmentId: enrollments[ctx.studentId], amount: REDUCED }],
        {},
        400,
        'Elige el descuento',
      ],
      [
        [{ enrollmentId: enrollments[ctx.studentId], amount: NORMAL + 1 }],
        {},
        400,
        'no puede ser menor',
      ],
      [
        [{ ...reduced(ctx.studentId), discountId: 999_999 }],
        {},
        400,
        'Elige el descuento',
      ],
      [
        [normal(ctx.studentId)],
        { conceptId: feeConceptId },
        400,
        'mensualidad',
      ],
      [[normal(ctx.studentId)], { firstMonth: 6 }, 400, 'supera diciembre'],
      [[normal(ctx.studentId)], { courseId: ctx.courseId }, 409, 'cambiaron'],
      [[normal(ctx.studentId), normal(ctx.studentId)], {}, 400, 'students'],
    ];
    for (const [students, fields, status, message] of cases) {
      const res = await issue(students as never, fields);
      expect({ message, status: res.status }).toEqual({ message, status });
      expect(JSON.stringify(res.body.message)).toContain(message);
    }
    await prisma.enrollment.update({
      where: { id: enrollments[ctx.studentId] },
      data: { status: 'INACTIVE' },
    });
    await issue([normal(ctx.studentId)]).expect(409);
    await prisma.academicYear.update({
      where: { id: yearId },
      data: { status: 'CLOSED' },
    });
    await issue([normal(ctx.student2Id)]).expect(409);
    await prisma.academicYear.update({
      where: { id: yearId },
      data: { status: 'DRAFT' },
    });
    expect(
      await prisma.charge.count({
        where: { enrollment: { academicYearId: yearId } },
      }),
    ).toBe(0);
  });

  it('settles a full scholarship at $0 without blocking its edition', async () => {
    await issue([{ ...reduced(ctx.studentId), amount: 0 }]).expect(201);
    const charges = await chargesOf(ctx.studentId);
    expect(charges[0]).toMatchObject({
      amount: 0,
      listAmount: NORMAL,
      status: 'PAID',
    });
    // Back to a paid plan: nine months at $0 leave, one is billed again.
    await savePlan(ctx.studentId, [
      { ...rowOf(charges[0]), amount: REDUCED },
    ]).expect(200);
    expect(await chargesOf(ctx.studentId)).toEqual([
      expect.objectContaining({ amount: REDUCED, status: 'PENDING' }),
    ]);
  });

  it('shows siblings, last year and progress to the operator', async () => {
    const previous = await prisma.enrollment.findFirstOrThrow({
      where: { studentId: ctx.student2Id, academicYearId: { not: yearId } },
    });
    const other = await prisma.enrollment.findFirstOrThrow({
      where: { studentId: ctx.studentId, academicYearId: { not: yearId } },
    });
    const reason = await prisma.paymentConcept.create({
      data: { tenantId, name: 'Descuento Funcionario E2E', defaultAmount: 1 },
    });
    const last = (
      enrollment: { id: number; studentId: number },
      amount: number,
      month: number,
      conceptId: number,
    ) => ({
      tenantId,
      studentId: enrollment.studentId,
      enrollmentId: enrollment.id,
      conceptId,
      amount,
      dueDate: new Date(Date.UTC(2026, month, 5)),
    });
    await prisma.charge.createMany({
      data: [
        ...[2, 3, 4].map((month) => last(other, 220_000, month, ctx.conceptId)),
        ...[2, 3].map((month) => last(previous, 187_000, month, reason.id)),
      ],
    });
    await issue([reduced(ctx.studentId)]).expect(201);

    const { students } = await course();
    const [first, second] = students;
    expect(first).toMatchObject({
      studentId: ctx.studentId,
      hasGuardian: true,
      previous: { amount: 220_000, percent: 0 },
      plan: {
        installments: 10,
        minAmount: REDUCED,
        maxAmount: REDUCED,
        totalAmount: 10 * REDUCED,
        discountName: 'Segundo hijo',
        discountPercent: 15,
        isPromotion: false,
      },
    });
    expect(second).toMatchObject({
      plan: null,
      previous: {
        amount: 187_000,
        normalAmount: 220_000,
        percent: 15,
        reason: 'Descuento Funcionario E2E',
      },
      siblings: [
        { studentId: ctx.studentId, plan: { discountName: 'Segundo hijo' } },
      ],
    });

    const overview = await api().get(`${plans}/${yearId}`).set(auth());
    expect(overview.body.data).toMatchObject({
      coverage: {
        students: 2,
        withPlan: 1,
        prepaid: 0,
        discounted: 1,
        pending: 1,
      },
      courses: [{ courseId, students: 2, pending: 1 }],
      amounts: {
        list: 10 * NORMAL,
        discount: 360_000,
        billed: 10 * REDUCED,
      },
      discounts: [
        { discountId: siblingDiscountId, name: 'Segundo hijo', students: 1 },
      ],
    });
  });

  it('edits the amount and the discount of a single month', async () => {
    await issue([normal(ctx.studentId)]).expect(201);
    const rows = (await chargesOf(ctx.studentId)).map(rowOf);
    const april = {
      ...rows[1],
      amount: 180_000,
      listAmount: NORMAL,
      discountId: siblingDiscountId,
    };
    await savePlan(ctx.studentId, [rows[0], april, ...rows.slice(2)]).expect(
      200,
    );
    const after = await chargesOf(ctx.studentId);
    expect(after.map(({ amount }) => amount)).toEqual([
      NORMAL,
      180_000,
      ...Array<number>(8).fill(NORMAL),
    ]);
    expect(after[1]).toMatchObject({ discountId: siblingDiscountId });

    await savePlan(ctx.studentId, [
      { ...april, discountId: null },
      ...rows.filter(({ id }) => id !== april.id),
    ]).expect(400);

    // A screen without these fields keeps them while the amount is the same.
    const legacy = {
      id: april.id,
      conceptId: april.conceptId,
      amount: april.amount,
      dueDate: april.dueDate,
    };
    await savePlan(ctx.studentId, [
      legacy,
      ...rows.filter(({ id }) => id !== april.id),
    ]).expect(200);
    expect((await chargesOf(ctx.studentId))[1]).toMatchObject({
      listAmount: NORMAL,
      discountId: siblingDiscountId,
    });

    // Switching the discount off does not break the plans that use it.
    await api()
      .put(`/api/discounts/${siblingDiscountId}`)
      .set(auth())
      .send({ isActive: false })
      .expect(200);
    await savePlan(ctx.studentId, [
      { ...april, amount: 170_000 },
      ...rows.filter(({ id }) => id !== april.id),
    ]).expect(200);
    await savePlan(ctx.studentId, [
      { ...rows[0], amount: 170_000, discountId: siblingDiscountId },
      ...rows.slice(1),
    ]).expect(400);
  });

  it('gives the same discount to the sheet, the Portal and Dirección', async () => {
    await issueFee(ctx.studentId);
    await issue([reduced(ctx.studentId)]).expect(201);
    const pricing = {
      listAmount: NORMAL,
      discountAmount: 36_000,
      percent: 15,
      name: 'Segundo hijo',
      isPromotion: false,
    };

    const sheet = await api()
      .get(`/api/charges/statement/${ctx.studentId}`)
      .query({ academicYearId: yearId })
      .set(auth())
      .expect(200);
    expect(sheet.body.data.charges[0].pricing).toBeNull();
    expect(sheet.body.data.charges[1].pricing).toEqual(pricing);

    const detail = await api()
      .get(`/api/students/${ctx.studentId}`)
      .set(auth())
      .expect(200);
    const course = await prisma.course.findUniqueOrThrow({
      where: { id: courseId },
    });
    expect(detail.body.data.enrollments).toContainEqual({
      academicYearId: yearId,
      status: 'ACTIVE',
      course: { name: course.name },
    });

    const portal = await inTenant(() =>
      app.get(PortalService).getGuardianStatement('11.111.111-1'),
    );
    const student = portal.students.find(({ id }) => id === ctx.studentId)!;
    const shown = student.installments.filter(
      ({ academicYear }) => academicYear?.label === '2027',
    );
    expect(shown[0]).not.toHaveProperty('pricing');
    expect(shown[1]).toMatchObject({ amount: REDUCED, pricing });

    const principal = { localTenantId: tenantId } as never;
    const executive = await inTenant(() =>
      app
        .get(ExecutiveStudentService)
        .financialSummary(principal, canonicalStudentId, {
          canonicalAcademicYearId: canonicalYearId,
          chargesLimit: 50,
          paymentsLimit: 20,
        }),
    );
    expect(executive.financial!.charges[0].pricing).toBeNull();
    expect(executive.financial!.charges[1].pricing).toEqual(pricing);

    const overview = app.get(ExecutiveOverviewService);
    const dashboard = await inTenant(() =>
      overview.dashboard(principal, canonicalYearId),
    );
    expect(dashboard).toMatchObject({
      monthlyPlan: {
        studentsWithPlan: 1,
        studentsPending: 1,
        studentsPrepaid: 0,
        studentsWithDiscount: 1,
      },
      discounts: {
        listAmount: 11 * NORMAL,
        discountAmount: 360_000,
        billedAmount: NORMAL + 10 * REDUCED,
        items: [
          {
            name: 'Segundo hijo',
            isPromotion: false,
            students: 1,
            amount: 360_000,
          },
        ],
      },
    });
    expect(dashboard.kpis.expectedRevenue).toBe(
      dashboard.discounts.billedAmount,
    );
    const summary = await inTenant(() =>
      overview.enrollmentSummary(principal, {
        canonicalAcademicYearId: canonicalYearId,
        limit: 50,
      }),
    );
    expect(summary.totals.monthlyPlan).toMatchObject({ studentsPending: 1 });
    expect(summary.items[0].monthlyPlan).toMatchObject({ studentsWithPlan: 1 });
  });

  describe('with the annual prepayment', () => {
    const TOTAL = 2_232_000;
    const register = (studentId: number) =>
      api()
        .post('/api/payments/annual-prepayment')
        .set(auth())
        .field('academicYearId', String(yearId))
        .field('studentIds', JSON.stringify([studentId]))
        .field('expectedAmount', String(TOTAL))
        .field('regularFeeConfirmed', 'true')
        .field('method', 'TRANSFER')
        .field('paymentDate', todayInChile());

    beforeEach(async () => {
      process.env.ANNUAL_PREPAYMENT_OFFERS = JSON.stringify({
        [tenantId]: {
          year: '2027',
          deadline: '2999-12-31',
          concept: 'Mensualidad E2E',
        },
      });
      await issueFee(ctx.studentId);
      await issue([normal(ctx.studentId)]).expect(201);
    });

    it('replaces the unpaid months and brings them back when voided', async () => {
      const issued = (await chargesOf(ctx.studentId)).filter(
        ({ isEnrollmentFee }) => !isEnrollmentFee,
      );
      const preview = await api()
        .get(`/api/payments/annual-prepayment/${yearId}`)
        .query({ studentIds: String(ctx.studentId) })
        .set(auth())
        .expect(200);
      expect(preview.body.data.students[0]).toMatchObject({
        reason: null,
        replacedInstallments: 10,
        replacedDiscount: null,
        quote: { totalAmount: TOTAL },
      });

      const paid = await register(ctx.studentId).expect(201);
      const during = await chargesOf(ctx.studentId);
      expect(during).toHaveLength(11);
      expect(during.every(({ status }) => status === 'PAID')).toBe(true);
      expect(during.reduce((sum, { paidAmount }) => sum + paidAmount, 0)).toBe(
        TOTAL,
      );
      const sheet = await api()
        .get(`/api/charges/statement/${ctx.studentId}`)
        .query({ academicYearId: yearId })
        .set(auth());
      expect(sheet.body.data.charges[1].pricing).toEqual({
        listAmount: NORMAL,
        discountAmount: 16_800,
        percent: 7,
        name: 'Promoción Año completo por adelantado',
        isPromotion: true,
      });
      const overview = await api().get(`${plans}/${yearId}`).set(auth());
      expect(overview.body.data).toMatchObject({
        coverage: { withPlan: 1, prepaid: 1, discounted: 0 },
        discounts: [{ isPromotion: true, students: 1, amount: 408_000 }],
      });

      await api()
        .delete(`/api/payments/groups/${paid.body.data.id}`)
        .set(auth())
        .send({ reason: 'Registrado por error' })
        .expect(200);
      const after = await chargesOf(ctx.studentId);
      expect(after.filter(({ isEnrollmentFee }) => !isEnrollmentFee)).toEqual(
        issued.map(({ id }) =>
          expect.objectContaining({
            id,
            amount: NORMAL,
            paidAmount: 0,
            prepaymentId: null,
            status: 'PENDING',
          }),
        ),
      );
    });

    it('tells which discount the replaced months had', async () => {
      await issue([reduced(ctx.student2Id)]).expect(201);
      const sibling = await api()
        .get(`/api/payments/annual-prepayment/${yearId}`)
        .query({ studentIds: String(ctx.student2Id) })
        .set(auth())
        .expect(200);
      expect(sibling.body.data.students[0].replacedDiscount).toEqual({
        name: 'Segundo hijo',
        percent: 15,
      });
    });

    it('stops when one of the months is already paid', async () => {
      const [, march] = await chargesOf(ctx.studentId);
      await prisma.charge.update({
        where: { id: march.id },
        data: { paidAmount: 1_000, status: 'PARTIALLY_PAID' },
      });
      const res = await register(ctx.studentId).expect(409);
      expect(res.body.message).toContain('Ya pagó cuotas 2027');
      expect(await chargesOf(ctx.studentId)).toHaveLength(11);
    });
  });

  it('totals the concepts of one year', async () => {
    await issue([normal(ctx.studentId)]).expect(201);
    const total = async (query: object) => {
      const res = await api()
        .get('/api/payment-concepts')
        .query(query)
        .set(auth())
        .expect(200);
      return res.body.data.find(
        ({ id }: { id: number }) => id === ctx.conceptId,
      ).totalBilled as number;
    };
    const active = await prisma.academicYear.findFirstOrThrow({
      where: { tenantId, label: { not: '2027' } },
    });
    expect(await total({})).toBe(10 * NORMAL);
    expect(await total({ academicYearId: yearId })).toBe(10 * NORMAL);
    expect(await total({ academicYearId: active.id })).toBe(0);
  });

  it('rejects repeated or invalid discounts', async () => {
    const create = (body: object) =>
      api().post('/api/discounts').set(auth()).send(body);
    await create({ name: 'segundo hijo' }).expect(409);
    await create({ name: 'Beca', percent: 101 }).expect(400);
    await create({ name: 'Beca', percent: 10.555 }).expect(400);
    const free = await create({ name: 'Beca' }).expect(201);
    expect(free.body.data.percent).toBeNull();
    await api()
      .put(`/api/discounts/${free.body.data.id}`)
      .set(auth())
      .send({ name: 'Segundo Hijo' })
      .expect(409);
  });

  it('denies without permission and across schools', async () => {
    const authService = app.get(AuthService);
    await prisma.tenant.upsert({
      where: { id: otherTenantId },
      update: {},
      create: {
        id: otherTenantId,
        slug: otherTenantId,
        name: 'Otro colegio E2E',
      },
    });
    const admin = await prisma.role.findFirstOrThrow({
      where: { name: 'E2E_ADMIN' },
    });
    const viewer = await prisma.role.create({
      data: { name: 'E2E_MONTHLY_VIEWER' },
    });
    const password = await bcrypt.hash('e2e-secret', 10);
    await prisma.user.createMany({
      data: [
        {
          email: 'other.monthly@example.test',
          name: 'Other school',
          password,
          roleId: admin.id,
          tenantId: otherTenantId,
        },
        {
          email: 'viewer.monthly@example.test',
          name: 'Viewer',
          password,
          roleId: viewer.id,
          tenantId,
        },
      ],
    });
    try {
      const token = async (email: string) =>
        (await authService.login(email, 'e2e-secret')).access_token;
      const other = await token('other.monthly@example.test');
      const denied = await token('viewer.monthly@example.test');

      await api().get(`${plans}/${yearId}`).expect(401);
      await api().get(`${plans}/${yearId}`).set(auth(denied)).expect(403);
      await issue([normal(ctx.studentId)], {}, denied).expect(403);
      await api().get('/api/discounts').set(auth(denied)).expect(403);

      await api().get(`${plans}/${yearId}`).set(auth(other)).expect(404);
      await api()
        .get(`${plans}/${yearId}/courses/${courseId}`)
        .set(auth(other))
        .expect(404);
      await issue([normal(ctx.studentId)], {}, other).expect(404);
      const list = await api().get('/api/discounts').set(auth(other));
      expect(list.body.data).toEqual([]);
      await api()
        .put(`/api/discounts/${siblingDiscountId}`)
        .set(auth(other))
        .send({ name: 'Ajeno' })
        .expect(404);

      // Another school's discount never explains an amount here.
      const foreign = await prisma.discount.create({
        data: { tenantId: otherTenantId, name: 'Ajeno', percent: 15 },
      });
      await issue([
        { ...reduced(ctx.studentId), discountId: foreign.id },
      ]).expect(400);
      expect(await chargesOf(ctx.studentId)).toHaveLength(0);
    } finally {
      await prisma.user.deleteMany({
        where: { email: { endsWith: '.monthly@example.test' } },
      });
      await prisma.role.delete({ where: { id: viewer.id } });
      await prisma.discount.deleteMany({ where: { tenantId: otherTenantId } });
      await prisma.tenant.delete({ where: { id: otherTenantId } });
    }
  });
});
