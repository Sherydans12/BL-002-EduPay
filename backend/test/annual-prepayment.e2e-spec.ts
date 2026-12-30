import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import request from 'supertest';
import { App } from 'supertest/types';

import { AnalyticsService } from '../src/analytics/analytics.service';
import { AuthService } from '../src/auth/auth.service';
import { todayInChile } from '../src/common/today-in-chile';
import { tenantContext } from '../src/core/tenant/tenant.context';
import { AcademicFinancialProjectionService } from '../src/integrations/academic-financial-projection/academic-financial-projection.service';
import { ExecutiveOverviewService } from '../src/integrations/executive/executive-overview.service';
import { PortalService } from '../src/portal/portal.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { ReportsService } from '../src/reports/reports.service';
import { createE2eApp } from './helpers/create-e2e-app';
import { seedE2eDatabase, type E2eSeedContext } from './helpers/seed-e2e-db';

// Synthetic data only.
describe('Annual prepayment (e2e)', () => {
  const tenantId = 'colegio-conquistadores';
  const otherTenantId = 'annual-prepayment-e2e-other';
  const FEE = 240_000;
  const TOTAL = 2_232_000;
  const CREDITED_TOTAL = 1_992_000;
  const PDF = Buffer.from('%PDF-1.4 synthetic');
  const url = '/api/payments/annual-prepayment';
  const canonicalYearId = randomUUID();

  let app: INestApplication<App>;
  let prisma: PrismaService;
  let ctx: E2eSeedContext;
  let yearId: number;
  let courseId: number;
  let feeConceptId: number;
  let enrollments: Record<number, number>;

  const api = () => request(app.getHttpServer());
  const bearer = (token = ctx.accessToken) => ({
    Authorization: `Bearer ${token}`,
  });
  const inTenant = <T>(run: () => Promise<T>) =>
    tenantContext.run({ tenantId, isSuperAdmin: false }, run);
  const setOffer = (offer: object | null, tenant = tenantId) => {
    if (offer)
      process.env.ANNUAL_PREPAYMENT_OFFERS = JSON.stringify({
        [tenant]: {
          year: '2027',
          deadline: '2999-12-31',
          concept: 'Mensualidad E2E',
          ...offer,
        },
      });
    else delete process.env.ANNUAL_PREPAYMENT_OFFERS;
  };
  const issueFee = (studentId: number, data: object = {}) =>
    prisma.charge.create({
      data: {
        tenantId,
        studentId,
        enrollmentId: enrollments[studentId],
        conceptId: feeConceptId,
        isEnrollmentFee: true,
        amount: FEE,
        dueDate: new Date('2026-12-15T00:00:00.000Z'),
        status: 'OVERDUE',
        ...data,
      },
    });
  const feeOf = (id: number) =>
    prisma.charge.findUniqueOrThrow({ where: { id } });
  const payFee = (studentId: number, chargeId: number, amount = FEE) =>
    api()
      .post('/api/payments/batch')
      .set(bearer())
      .send({
        method: 'CASH',
        paymentDate: todayInChile(),
        totalAmount: amount,
        isBoletaPending: true,
        allocations: [{ studentId, chargeId, conceptId: feeConceptId, amount }],
      });
  const apply = (
    studentIds: number[],
    expectedAmount: number,
    fields: Record<string, string> = {},
    token?: string,
  ) => {
    const req = api().post(url).set(bearer(token));
    const all: Record<string, string> = {
      academicYearId: String(yearId),
      studentIds: JSON.stringify(studentIds),
      expectedAmount: String(expectedAmount),
      regularFeeConfirmed: 'true',
      method: 'TRANSFER',
      paymentDate: todayInChile(),
      ...fields,
    };
    for (const [name, value] of Object.entries(all)) req.field(name, value);
    return req;
  };
  const preview = (studentIds: number[], token?: string, percents?: number[]) =>
    api()
      .get(`${url}/${yearId}`)
      .query({
        studentIds: studentIds.join(','),
        ...(percents && { discountPercents: percents.join(',') }),
      })
      .set(bearer(token));
  const removeGroup = (id: number) =>
    api()
      .delete(`/api/payments/groups/${id}`)
      .set(bearer())
      .send({ reason: 'Registrado por error' });
  const nothingRegistered = async (groups = 0) => {
    expect(await prisma.paymentGroup.count()).toBe(groups);
    expect(await prisma.annualPrepayment.count()).toBe(0);
    expect(
      await prisma.charge.count({ where: { isEnrollmentFee: false } }),
    ).toBe(0);
  };
  /** Holds the fee while both requests start, so they always overlap. */
  const overlapping = async (
    chargeId: number,
    start: () => Array<PromiseLike<number>>,
  ) => {
    let settled!: Promise<number[]>;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "charges" WHERE "id" = ${chargeId} FOR UPDATE`;
      settled = Promise.all(start());
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    return settled;
  };
  const clean = async () => {
    await prisma.studentWithdrawal.deleteMany();
    await prisma.payment.deleteMany();
    await prisma.charge.deleteMany();
    await prisma.annualPrepayment.deleteMany();
    await prisma.paymentGroup.deleteMany();
  };

  beforeAll(async () => {
    app = await createE2eApp();
    prisma = app.get(PrismaService);
    const auth = app.get(AuthService);
    ctx = await seedE2eDatabase(prisma, (email, password) =>
      auth.login(email, password),
    );
    await prisma.user.update({
      where: { email: 'e2e@baselogic.cl' },
      data: { tenantId },
    });
    ctx.accessToken = (
      await auth.login('e2e@baselogic.cl', 'e2e-secret')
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
        data: { tenantId, academicYearId: yearId, name: 'Curso 2027 E2E' },
      })
    ).id;
    enrollments = {};
    for (const studentId of [ctx.studentId, ctx.student2Id]) {
      enrollments[studentId] = (
        await prisma.enrollment.create({
          data: {
            tenantId,
            studentId,
            courseId,
            academicYearId: yearId,
            financialSetup: 'CONFIGURED',
            canonicalEnrollmentId: randomUUID(),
          },
        })
      ).id;
    }
    feeConceptId = (
      await prisma.paymentConcept.create({
        data: { tenantId, name: 'Matrícula E2E', defaultAmount: FEE },
      })
    ).id;
  }, 60_000);

  beforeEach(() => setOffer({}));
  afterEach(clean);
  afterAll(async () => {
    setOffer(null);
    await clean();
    await prisma.enrollment.deleteMany({ where: { academicYearId: yearId } });
    await prisma.course.deleteMany({ where: { academicYearId: yearId } });
    await prisma.academicYear.deleteMany({ where: { id: yearId } });
    await app.close();
  });

  it('is off without an offer, for another school, or for another year', async () => {
    const fee = await issueFee(ctx.studentId);
    for (const configure of [
      () => setOffer(null),
      () => setOffer({}, 'otro-colegio'),
      () => setOffer({ year: '2028' }),
      () => setOffer({ deadline: 'pronto' }),
    ]) {
      configure();
      const res = await preview([ctx.studentId]).expect(200);
      expect(res.body.data).toEqual({ offer: null, students: [] });
      await apply([ctx.studentId], TOTAL).expect(409);
    }
    await nothingRegistered();
    expect(await feeOf(fee.id)).toMatchObject({
      amount: FEE,
      status: 'OVERDUE',
    });
  });

  it('records exactly the money received and covers the enrollment fee', async () => {
    const fee = await issueFee(ctx.studentId);
    const shown = await preview([ctx.studentId]).expect(200);
    expect(shown.body.data).toMatchObject({
      offer: { year: '2027', expired: false, monthlyAmount: 240_000 },
      students: [
        {
          studentId: ctx.studentId,
          reason: null,
          quote: {
            normalAnnualAmount: 2_400_000,
            discountAmount: 168_000,
            installmentAmount: 223_200,
            enrollmentFeeCredited: 0,
            totalAmount: TOTAL,
          },
        },
      ],
    });

    const res = await apply([ctx.studentId], TOTAL).expect(201);
    expect(res.body.data).toMatchObject({
      totalAmount: TOTAL,
      isBoletaPending: true,
      method: 'TRANSFER',
    });
    expect(res.body.data.payments).toHaveLength(10);

    const charges = await prisma.charge.findMany({
      where: { enrollmentId: enrollments[ctx.studentId] },
      orderBy: { dueDate: 'asc' },
    });
    const installments = charges.filter(({ id }) => id !== fee.id);
    expect(installments).toHaveLength(10);
    expect(
      installments.every(
        ({ amount, paidAmount, status, conceptId, isEnrollmentFee }) =>
          amount === 223_200 &&
          paidAmount === 223_200 &&
          status === 'PAID' &&
          conceptId === ctx.conceptId &&
          !isEnrollmentFee,
      ),
    ).toBe(true);
    expect(
      installments.map(({ dueDate }) => dueDate.toISOString().slice(0, 10)),
    ).toEqual(
      ['03', '04', '05', '06', '07', '08', '09', '10', '11', '12'].map(
        (month) => `2027-${month}-05`,
      ),
    );
    const sum = await prisma.payment.aggregate({ _sum: { amount: true } });
    expect(sum._sum.amount).toBe(TOTAL);
    // No fictitious payment for the enrollment fee.
    expect(await prisma.payment.count({ where: { chargeId: fee.id } })).toBe(0);

    const actor = await prisma.user.findUniqueOrThrow({
      where: { email: 'e2e@baselogic.cl' },
    });
    const record = await prisma.annualPrepayment.findFirstOrThrow();
    expect(record).toMatchObject({
      studentId: ctx.studentId,
      paymentGroupId: res.body.data.id,
      monthlyAmount: 240_000,
      installments: 10,
      discountAmount: 168_000,
      enrollmentFeeAmount: FEE,
      enrollmentFeeCredited: 0,
      paidAmount: TOTAL,
      createdById: actor.id,
      createdByName: 'E2E Tester',
      revokedAt: null,
    });
    expect(await feeOf(fee.id)).toMatchObject({
      amount: 0,
      paidAmount: 0,
      status: 'PAID',
      prepaymentId: record.id,
    });
  });

  it('credits an enrollment fee that was already paid and keeps its payment', async () => {
    const fee = await issueFee(ctx.studentId);
    const original = await payFee(ctx.studentId, fee.id).expect(201);
    await apply([ctx.studentId], TOTAL).expect(409);
    const promo = await apply([ctx.studentId], CREDITED_TOTAL).expect(201);
    expect(await feeOf(fee.id)).toMatchObject({
      amount: FEE,
      paidAmount: FEE,
      status: 'PAID',
    });
    const sum = await prisma.payment.aggregate({ _sum: { amount: true } });
    expect(sum._sum.amount).toBe(TOTAL);

    // The credited payment cannot disappear while the promotion depends on it.
    const blocked = await removeGroup(original.body.data.id).expect(409);
    expect(blocked.body.message).toContain('Anula primero');
    await removeGroup(promo.body.data.id).expect(200);
    expect(await feeOf(fee.id)).toMatchObject({
      amount: FEE,
      paidAmount: FEE,
      status: 'PAID',
      prepaymentId: null,
    });
    await removeGroup(original.body.data.id).expect(200);
    expect(await feeOf(fee.id)).toMatchObject({
      paidAmount: 0,
      status: 'PENDING',
    });
  });

  it('registers siblings in one payment with one receipt', async () => {
    const first = await issueFee(ctx.studentId);
    const second = await issueFee(ctx.student2Id);
    await payFee(ctx.student2Id, second.id).expect(201);
    const res = await apply(
      [ctx.studentId, ctx.student2Id],
      TOTAL + CREDITED_TOTAL,
      { boletaNumber: 'BOL-PROMO-1' },
    )
      .attach('boleta', PDF, {
        filename: 'boleta.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);
    expect(res.body.data).toMatchObject({
      totalAmount: TOTAL + CREDITED_TOTAL,
      boletaNumber: 'BOL-PROMO-1',
      isBoletaPending: false,
    });
    expect(res.body.data.boletaFileUrl).toMatch(/^\/uploads\/.+\.pdf$/);
    expect(res.body.data.payments).toHaveLength(20);
    expect(await prisma.annualPrepayment.count()).toBe(2);
    expect((await feeOf(first.id)).amount).toBe(0);
    expect((await feeOf(second.id)).amount).toBe(FEE);
  });

  it('applies 15% to the second child and records exactly $4.272.000', async () => {
    const first = await issueFee(ctx.studentId);
    const second = await issueFee(ctx.student2Id);
    // Not in enrollment order: each percentage follows its student.
    const ids = [ctx.student2Id, ctx.studentId];
    const shown = await preview(ids, undefined, [15, 7]).expect(200);
    expect(shown.body.data.offer).toMatchObject({
      discountPercent: 7,
      minDiscountPercent: 1,
      maxDiscountPercent: 50,
    });
    const quotes = Object.fromEntries(
      shown.body.data.students.map(
        (item: { studentId: number; hasSibling: boolean; quote: object }) => [
          item.studentId,
          item,
        ],
      ),
    );
    expect(quotes[ctx.studentId]).toMatchObject({
      hasSibling: true,
      quote: { discountPercent: 7, totalAmount: TOTAL },
    });
    expect(quotes[ctx.student2Id]).toMatchObject({
      hasSibling: true,
      quote: {
        discountPercent: 15,
        discountAmount: 360_000,
        installmentAmount: 204_000,
        totalAmount: 2_040_000,
      },
    });

    // The total of another discount never registers.
    await apply(ids, 4_272_000).expect(409);
    await apply(ids, 4_464_000, { discountPercents: '[15,7]' }).expect(409);
    await nothingRegistered();

    const res = await apply(ids, 4_272_000, {
      discountPercents: '[15,7]',
    }).expect(201);
    expect(res.body.data.totalAmount).toBe(4_272_000);
    const sum = await prisma.payment.aggregate({ _sum: { amount: true } });
    expect(sum._sum.amount).toBe(4_272_000);
    const records = await prisma.annualPrepayment.findMany({
      orderBy: { discountAmount: 'asc' },
    });
    expect(records).toMatchObject([
      {
        studentId: ctx.studentId,
        discountAmount: 168_000,
        paidAmount: TOTAL,
      },
      {
        studentId: ctx.student2Id,
        discountAmount: 360_000,
        paidAmount: 2_040_000,
        createdByName: 'E2E Tester',
      },
    ]);
    expect(
      await prisma.charge.count({
        where: { prepaymentId: records[1].id, amount: 204_000, status: 'PAID' },
      }),
    ).toBe(10);

    await removeGroup(res.body.data.id).expect(200);
    for (const { id } of [first, second])
      expect(await feeOf(id)).toMatchObject({ amount: FEE, paidAmount: 0 });
  });

  it('gives a sibling discount to one child paid on its own', async () => {
    const fee = await issueFee(ctx.student2Id);
    await payFee(ctx.student2Id, fee.id).expect(201);
    await apply([ctx.student2Id], 2_160_000 - FEE, {
      discountPercents: '[10]',
    }).expect(201);
    const sum = await prisma.payment.aggregate({ _sum: { amount: true } });
    expect(sum._sum.amount).toBe(2_160_000);
  });

  it('registers a sibling discount agreed in pesos', async () => {
    await issueFee(ctx.studentId);
    await issueFee(ctx.student2Id);
    const ids = [ctx.studentId, ctx.student2Id];
    const discountAmounts = '[168000,350000]';
    const shown = await api()
      .get(`${url}/${yearId}`)
      .query({
        studentIds: ids.join(','),
        discountAmounts: '168000,350000',
      })
      .set(bearer())
      .expect(200);
    expect(
      shown.body.data.students.find(
        ({ studentId }: { studentId: number }) => studentId === ctx.student2Id,
      ).quote,
    ).toMatchObject({
      discountPercent: 14.58,
      discountAmount: 350_000,
      installmentAmount: 205_000,
      totalAmount: 2_050_000,
    });

    // An outdated total, an uneven split or both kinds of discount: nothing.
    await apply(ids, TOTAL * 2, { discountAmounts }).expect(409);
    for (const invalid of ['[168000,350005]', '[168000,1200010]', '[168000]'])
      await apply(ids, TOTAL + 2_050_000, { discountAmounts: invalid }).expect(
        400,
      );
    await apply(ids, TOTAL + 2_050_000, {
      discountAmounts,
      discountPercents: '[7,15]',
    }).expect(400);
    await nothingRegistered();

    await apply(ids, TOTAL + 2_050_000, { discountAmounts }).expect(201);
    const sum = await prisma.payment.aggregate({ _sum: { amount: true } });
    expect(sum._sum.amount).toBe(TOTAL + 2_050_000);
    expect(
      await prisma.annualPrepayment.findFirst({
        where: { studentId: ctx.student2Id },
      }),
    ).toMatchObject({ discountAmount: 350_000, paidAmount: 2_050_000 });
  });

  it('rejects a sibling discount outside the limits or without a sibling', async () => {
    await issueFee(ctx.studentId);
    for (const discountPercents of [
      '[0]',
      '[50.01]',
      '[12.345]',
      '[-15]',
      '["x"]',
      '[15,7]',
      '[]',
      'quince',
    ])
      await apply([ctx.studentId], 2_040_000, { discountPercents }).expect(400);
    await preview([ctx.studentId], undefined, [80]).expect(400);

    const sibling = { where: { id: enrollments[ctx.student2Id] } };
    await prisma.enrollment.update({
      ...sibling,
      data: { status: 'INACTIVE' },
    });
    try {
      const shown = await preview([ctx.studentId], undefined, [15]).expect(200);
      expect(shown.body.data.students[0]).toMatchObject({
        hasSibling: false,
        quote: null,
      });
      const res = await apply([ctx.studentId], 2_040_000, {
        discountPercents: '[15]',
      }).expect(409);
      // Ten pesos more, still shown as 7%, is still another discount.
      await apply([ctx.studentId], TOTAL - 10, {
        discountAmounts: '[168010]',
      }).expect(409);
      expect(res.body.message).toContain('otro hijo');
      await nothingRegistered();
      // The promotion itself does not need a sibling.
      await apply([ctx.studentId], TOTAL, { discountPercents: '[7]' }).expect(
        201,
      );
    } finally {
      await prisma.enrollment.update({
        ...sibling,
        data: { status: 'ACTIVE' },
      });
    }
  });

  it('completes a pending receipt later', async () => {
    await issueFee(ctx.studentId);
    const res = await apply([ctx.studentId], TOTAL).expect(201);
    const attached = await api()
      .patch(`/api/payments/groups/${res.body.data.id}/attach-boleta`)
      .set(bearer())
      .attach('boleta', PDF, {
        filename: 'boleta.pdf',
        contentType: 'application/pdf',
      })
      .expect(200);
    expect(attached.body.data.isBoletaPending).toBe(false);
  });

  it('never accepts an amount, a missing confirmation or a bad date', async () => {
    await issueFee(ctx.studentId);
    await apply([ctx.studentId], 1_000_000).expect(409);
    await apply([ctx.studentId], TOTAL, {
      regularFeeConfirmed: 'false',
    }).expect(400);
    await apply([ctx.studentId], TOTAL, { method: 'WEBPAY' }).expect(400);
    await apply([ctx.studentId], TOTAL, { paymentDate: '2999-01-01' }).expect(
      400,
    );
    await apply([], TOTAL).expect(400);
    await apply([ctx.studentId, ctx.studentId], TOTAL).expect(400);
    await nothingRegistered();
  });

  it('closes after the deadline', async () => {
    await issueFee(ctx.studentId);
    setOffer({ deadline: '2020-01-31' });
    const shown = await preview([ctx.studentId]).expect(200);
    expect(shown.body.data.offer.expired).toBe(true);
    const res = await apply([ctx.studentId], TOTAL).expect(409);
    expect(res.body.message).toContain('31-01-2020');
    // The payment date decides, so a payment received in time still enters.
    await apply([ctx.studentId], TOTAL, { paymentDate: '2020-01-31' }).expect(
      201,
    );
  });

  it.each<[string, () => Promise<unknown>, string]>([
    ['no fee', () => Promise.resolve(), 'No tiene cargo de matrícula'],
    [
      'a reduced fee',
      () => issueFee(ctx.studentId, { amount: 120_000 }),
      'exige la normal',
    ],
    [
      'a partial payment',
      () =>
        issueFee(ctx.studentId, {
          paidAmount: 40_000,
          status: 'PARTIALLY_PAID',
        }),
      'abono',
    ],
    [
      'a paid monthly charge',
      async () => {
        await issueFee(ctx.studentId);
        await issueFee(ctx.studentId, {
          isEnrollmentFee: false,
          conceptId: ctx.conceptId,
          paidAmount: FEE,
          status: 'PAID',
        });
      },
      'Ya pagó cuotas 2027',
    ],
    [
      'charges of another concept',
      async () => {
        await issueFee(ctx.studentId);
        await issueFee(ctx.studentId, { isEnrollmentFee: false });
      },
      'de otro concepto',
    ],
    [
      'two fees',
      async () => {
        await issueFee(ctx.studentId);
        await issueFee(ctx.studentId);
      },
      'más de un cargo',
    ],
  ])(
    'stops with %s, and the sibling is not charged',
    async (_name, arrange, reason) => {
      await arrange();
      const sibling = await issueFee(ctx.student2Id);
      const shown = await preview([ctx.studentId]).expect(200);
      expect(shown.body.data.students[0]).toMatchObject({ quote: null });
      expect(shown.body.data.students[0].reason).toContain(reason);
      const res = await apply(
        [ctx.student2Id, ctx.studentId],
        TOTAL * 2,
      ).expect(409);
      expect(res.body.message).toContain(reason);
      expect(await prisma.paymentGroup.count()).toBe(0);
      expect(await prisma.annualPrepayment.count()).toBe(0);
      expect(await feeOf(sibling.id)).toMatchObject({
        amount: FEE,
        status: 'OVERDUE',
      });
    },
  );

  it('stops when the monthly concept is missing', async () => {
    await issueFee(ctx.studentId);
    setOffer({ concept: 'No existe' });
    const res = await apply([ctx.studentId], TOTAL).expect(409);
    expect(res.body.message).toContain('No existe');
    await nothingRegistered();
  });

  it('rejects students of different guardians', async () => {
    await issueFee(ctx.studentId);
    await issueFee(ctx.student2Id);
    const original = await prisma.student.findUniqueOrThrow({
      where: { id: ctx.student2Id },
    });
    const guardian = await prisma.guardian.create({
      data: { tenantId, name: 'Otro apoderado sintético' },
    });
    await prisma.student.update({
      where: { id: ctx.student2Id },
      data: { guardianId: guardian.id },
    });
    try {
      await apply([ctx.studentId, ctx.student2Id], TOTAL * 2).expect(400);
      await nothingRegistered();
    } finally {
      await prisma.student.update({
        where: { id: ctx.student2Id },
        data: { guardianId: original.guardianId },
      });
      await prisma.guardian.delete({ where: { id: guardian.id } });
    }
  });

  it('registers it once when two operators confirm at the same time', async () => {
    const fee = await issueFee(ctx.studentId);
    const run = () =>
      apply([ctx.studentId], TOTAL).then(({ status }) => status);
    expect((await overlapping(fee.id, () => [run(), run()])).sort()).toEqual([
      201, 409,
    ]);
    expect(await prisma.annualPrepayment.count()).toBe(1);
    expect(await prisma.payment.count()).toBe(10);
  });

  it('never keeps both the promotion and a Webpay payment of the fee', async () => {
    const fee = await issueFee(ctx.studentId);
    const webpay = () =>
      inTenant(() =>
        app.get(PortalService).syncPayment(
          {
            buyOrder: 'OC-PROMO-1',
            amount: FEE,
            paymentMethod: 'WEBPAY',
            chargeIds: [fee.id],
          },
          tenantId,
        ),
      ).then(
        () => 201,
        () => 409,
      );
    const results = await overlapping(fee.id, () => [
      apply([ctx.studentId], TOTAL).then(({ status }) => status),
      webpay(),
    ]);
    // Whoever loses sees the new state: the fee is settled, or the total moved.
    expect(results.sort()).toEqual([201, 409]);
    expect(await prisma.paymentGroup.count()).toBe(1);
  });

  it('cannot charge a covered fee again from the desk or Webpay', async () => {
    const fee = await issueFee(ctx.studentId);
    await apply([ctx.studentId], TOTAL).expect(201);
    await payFee(ctx.studentId, fee.id).expect(409);
    await api()
      .post(`/api/payments/charges/${fee.id}/mark-paid`)
      .set(bearer())
      .send({ method: 'CASH' })
      .expect(400);
    await expect(
      inTenant(() =>
        app.get(PortalService).syncPayment(
          {
            buyOrder: 'OC-PROMO-2',
            amount: FEE,
            paymentMethod: 'WEBPAY',
            chargeIds: [fee.id],
          },
          tenantId,
        ),
      ),
    ).rejects.toMatchObject({ status: 409 });
    await apply([ctx.studentId], TOTAL).expect(409);
    expect(await prisma.paymentGroup.count()).toBe(1);
  });

  it('voiding the payment undoes everything and it can be applied again', async () => {
    const fee = await issueFee(ctx.studentId);
    const res = await apply([ctx.studentId], TOTAL).expect(201);
    await removeGroup(res.body.data.id).expect(200);
    expect(await feeOf(fee.id)).toMatchObject({
      amount: FEE,
      paidAmount: 0,
      status: 'PENDING',
      prepaymentId: null,
    });
    expect(
      await prisma.charge.count({
        where: { isEnrollmentFee: false, deletedAt: null },
      }),
    ).toBe(0);
    expect(await prisma.payment.count({ where: { deletedAt: null } })).toBe(0);
    const statement = await api()
      .get(`/api/charges/statement/${ctx.studentId}?academicYearId=${yearId}`)
      .set(bearer())
      .expect(200);
    expect(statement.body.data.prepayments).toMatchObject([
      {
        paidAmount: TOTAL,
        discountAmount: 168_000,
        createdByName: 'E2E Tester',
        revokedByName: 'E2E Tester',
      },
    ]);
    const record = await prisma.annualPrepayment.findFirstOrThrow();
    expect(record.revokedAt).toBeInstanceOf(Date);
    expect(record.revokedByName).toBe('E2E Tester');
    await apply([ctx.studentId], TOTAL).expect(201);
  });

  it('the plan editor leaves the promotion untouched', async () => {
    const fee = await issueFee(ctx.studentId);
    await apply([ctx.studentId], TOTAL).expect(201);
    const before = await prisma.charge.findMany({ orderBy: { id: 'asc' } });
    const edit = (body: object) =>
      api()
        .put(`/api/charges/plan/${ctx.studentId}?academicYearId=${yearId}`)
        .set(bearer())
        .send({ removalReason: 'Plan corregido', ...body });
    const workshop = await prisma.paymentConcept.create({
      data: { tenantId, name: 'Taller E2E', defaultAmount: 5000 },
    });
    const extra = {
      conceptId: workshop.id,
      amount: 5000,
      dueDate: '2027-06-20',
    };
    await edit({ charges: [{ ...extra, conceptId: feeConceptId }] }).expect(
      400,
    );
    await edit({ charges: [{ ...extra, conceptId: ctx.conceptId }] }).expect(
      400,
    );
    const payment = await prisma.payment.findFirstOrThrow();
    await edit({
      charges: [extra],
      paymentAllocations: [{ paymentId: payment.id, chargeIndex: 0 }],
    }).expect(400);
    // Even sent on purpose, a covered charge is skipped.
    await edit({ charges: [{ ...extra, id: fee.id }, extra] }).expect(200);
    const after = await prisma.charge.findMany({
      where: { id: { in: before.map(({ id }) => id) } },
      orderBy: { id: 'asc' },
    });
    expect(after).toEqual(before);
  });

  it('a withdrawal offers nothing to cancel and keeps the payment', async () => {
    await issueFee(ctx.studentId);
    await apply([ctx.studentId], TOTAL).expect(201);
    const res = await api()
      .get(`/api/charges/withdrawals/${ctx.studentId}`)
      .set(bearer())
      .expect(200);
    const ids = JSON.stringify(res.body.data);
    for (const { id } of await prisma.charge.findMany({
      where: { enrollmentId: enrollments[ctx.studentId] },
    }))
      expect(ids).not.toContain(`"id":${id},`);
    expect(await prisma.payment.count({ where: { deletedAt: null } })).toBe(10);
  });

  it('Pagos, Dirección and the Portal show the fee as settled with real money only', async () => {
    await issueFee(ctx.studentId);
    await issueFee(ctx.student2Id);
    await apply([ctx.studentId], TOTAL).expect(201);

    const dashboard = await inTenant(() =>
      app.get(AnalyticsService).getFinancialDashboard(yearId),
    );
    expect(dashboard.matriculaBreakdown).toMatchObject({
      totalStudentsWithMatricula: 2,
      paidStudentsCount: 1,
      pendingStudentsCount: 1,
      totalExpectedAmount: FEE,
      totalCollectedAmount: 0,
    });

    const executive = app.get(ExecutiveOverviewService);
    const principal = { localTenantId: tenantId } as never;
    const overview = await executive.dashboard(principal, canonicalYearId);
    expect(overview.matriculaBreakdown).toMatchObject({
      studentsIssued: 2,
      studentsPaid: 1,
    });
    const summary = await executive.enrollmentSummary(principal, {
      canonicalAcademicYearId: canonicalYearId,
      limit: 10,
    });
    expect(summary.totals).toMatchObject({
      enrollmentFeeIssued: 2,
      enrollmentFeePaid: 1,
      enrollmentFeePending: 1,
      enrollmentFeeOverdue: 1,
    });

    const statement = await inTenant(() =>
      app.get(PortalService).getGuardianStatement('11.111.111-1'),
    );
    const covered = statement.students
      .find(({ id }) => id === ctx.studentId)!
      .installments.filter((line) => 'isEnrollmentFee' in line);
    expect(covered).toMatchObject([
      { amount: 0, outstandingAmount: 0, status: 'PAGADO', payments: [] },
    ]);

    const matrix = await inTenant(() =>
      app
        .get(ReportsService)
        .getSchoolFeeMatrix(
          2027,
          undefined,
          undefined,
          undefined,
          yearId,
          ctx.studentId,
        ),
    );
    const [row] = matrix.courses.flatMap(({ students }) => students);
    expect(row).toMatchObject({
      generalStatus: 'AL_DIA',
      matricula: { status: 'PAID', amount: 0, paidAmount: 0 },
      marzo: { status: 'PAID', paidAmount: 223_200 },
    });
  });

  it('Académico receives the covered fee as PAID', async () => {
    await issueFee(ctx.studentId);
    await issueFee(ctx.student2Id);
    await apply([ctx.studentId], TOTAL).expect(201);
    const canonicalTenantId = randomUUID();
    const actor = await prisma.user.findUniqueOrThrow({
      where: { email: 'e2e@baselogic.cl' },
    });
    await prisma.tenantCanonicalMapping.deleteMany({ where: { tenantId } });
    await prisma.tenantCanonicalMapping.create({
      data: {
        tenantId,
        canonicalTenantId,
        assignedByUserId: actor.id,
        correlationId: 'qa',
        reason: 'qa',
      },
    });
    try {
      const rows = await prisma.enrollment.findMany({
        where: { academicYearId: yearId },
        select: { studentId: true, canonicalEnrollmentId: true },
      });
      const idOf = (studentId: number) =>
        rows.find((row) => row.studentId === studentId)!.canonicalEnrollmentId!;
      const result = await app
        .get(AcademicFinancialProjectionService)
        .enrollmentPaymentStatus(
          { enrollmentIds: rows.map((row) => row.canonicalEnrollmentId) },
          canonicalTenantId,
        );
      expect(result.items).toEqual(
        expect.arrayContaining([
          { enrollmentId: idOf(ctx.studentId), state: 'PAID' },
          { enrollmentId: idOf(ctx.student2Id), state: 'DUE' },
        ]),
      );
    } finally {
      await prisma.tenantCanonicalMapping.deleteMany({ where: { tenantId } });
    }
  });

  it('requires manage:payments', async () => {
    const fee = await issueFee(ctx.studentId);
    const permissions = await prisma.permission.findMany({
      where: { action: { in: ['view:payments', 'create:payment'] } },
    });
    const role = await prisma.role.create({
      data: {
        name: 'E2E_CASHIER',
        permissions: { connect: permissions.map(({ id }) => ({ id })) },
      },
    });
    await prisma.user.create({
      data: {
        email: 'cashier@example.test',
        name: 'Caja sintética',
        password: await bcrypt.hash('cashier-secret', 4),
        roleId: role.id,
        isActive: true,
        tenantId,
      },
    });
    const { access_token } = await app
      .get(AuthService)
      .login('cashier@example.test', 'cashier-secret');
    await preview([ctx.studentId], access_token).expect(403);
    await apply([ctx.studentId], TOTAL, {}, access_token).expect(403);
    await api().post(url).expect(401);
    expect(await feeOf(fee.id)).toMatchObject({ amount: FEE });
    await nothingRegistered();
  });

  it("never reads or charges another school's student", async () => {
    const other = { tenantId: otherTenantId };
    await prisma.tenant.create({
      data: { id: otherTenantId, slug: otherTenantId, name: 'Otro colegio' },
    });
    const year = await prisma.academicYear.create({
      data: {
        ...other,
        label: '2027',
        startDate: new Date('2027-03-01T00:00:00.000Z'),
        endDate: new Date('2027-12-15T00:00:00.000Z'),
      },
    });
    const course = await prisma.course.create({
      data: { ...other, academicYearId: year.id, name: 'Curso ajeno' },
    });
    const guardian = await prisma.guardian.create({
      data: { ...other, name: 'Apoderado ajeno' },
    });
    const student = await prisma.student.create({
      data: {
        ...other,
        rut: '55.555.555-5',
        name: 'Alumno ajeno',
        courseId: course.id,
        guardianId: guardian.id,
      },
    });
    const enrollment = await prisma.enrollment.create({
      data: {
        ...other,
        studentId: student.id,
        courseId: course.id,
        academicYearId: year.id,
        financialSetup: 'CONFIGURED',
      },
    });
    const concept = await prisma.paymentConcept.create({
      data: { ...other, name: 'Matrícula ajena', defaultAmount: FEE },
    });
    const foreign = await prisma.charge.create({
      data: {
        ...other,
        studentId: student.id,
        enrollmentId: enrollment.id,
        conceptId: concept.id,
        isEnrollmentFee: true,
        amount: FEE,
        dueDate: new Date('2026-12-15T00:00:00.000Z'),
      },
    });
    try {
      const shown = await preview([student.id]).expect(200);
      expect(shown.body.data.students).toEqual([]);
      await apply([student.id], TOTAL).expect(404);
      await apply([student.id], TOTAL, {
        academicYearId: String(year.id),
      }).expect(409);
      expect(await feeOf(foreign.id)).toMatchObject({
        amount: FEE,
        prepaymentId: null,
      });
      expect(await prisma.annualPrepayment.count()).toBe(0);
    } finally {
      await prisma.charge.deleteMany({ where: other });
      await prisma.enrollment.deleteMany({ where: other });
      await prisma.student.deleteMany({ where: other });
      await prisma.guardian.deleteMany({ where: other });
      await prisma.course.deleteMany({ where: other });
      await prisma.paymentConcept.deleteMany({ where: other });
      await prisma.academicYear.deleteMany({ where: other });
      await prisma.tenant.deleteMany({ where: { id: otherTenantId } });
    }
  });
});
