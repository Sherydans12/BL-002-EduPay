import { INestApplication } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import request from 'supertest';
import { App } from 'supertest/types';

import { AuthService } from '../src/auth/auth.service';
import { tenantContext } from '../src/core/tenant/tenant.context';
import { PortalService } from '../src/portal/portal.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createE2eApp } from './helpers/create-e2e-app';
import { seedE2eDatabase, type E2eSeedContext } from './helpers/seed-e2e-db';

// Synthetic data only.
describe('Enrollment fee payments (e2e)', () => {
  const tenantId = 'colegio-conquistadores';
  const otherTenantId = 'enrollment-fee-e2e-other';
  const FEE = 240000;
  const PDF = Buffer.from('%PDF-1.4 synthetic');

  let app: INestApplication<App>;
  let prisma: PrismaService;
  let ctx: E2eSeedContext;
  let conceptId: number;
  let yearId: number;
  let enrollments: Record<number, number>;

  type Line = { studentId: number; chargeId?: number; amount: number };
  const charge = (studentId: number, data: object = {}) =>
    prisma.charge.create({
      data: {
        tenantId,
        studentId,
        enrollmentId: enrollments[studentId],
        conceptId,
        isEnrollmentFee: true,
        amount: FEE,
        dueDate: new Date('2026-12-15T00:00:00.000Z'),
        status: 'OVERDUE',
        ...data,
      },
    });
  const pay = (
    lines: Line[],
    fields: Record<string, string> = { isBoletaPending: 'true' },
    token = ctx.accessToken,
  ) => {
    const req = request(app.getHttpServer())
      .post('/api/payments/batch')
      .set('Authorization', `Bearer ${token}`)
      .field(
        'totalAmount',
        String(lines.reduce((sum, { amount }) => sum + amount, 0)),
      )
      .field('method', 'TRANSFER')
      .field('paymentDate', '2026-12-28')
      .field(
        'allocations',
        JSON.stringify(lines.map((line) => ({ ...line, conceptId }))),
      );
    for (const [name, value] of Object.entries(fields)) req.field(name, value);
    return req;
  };
  const paymentsOf = (chargeId: number) =>
    prisma.payment.findMany({ where: { chargeId, deletedAt: null } });
  const portalSync = (chargeId: number, buyOrder: string) =>
    tenantContext.run({ tenantId, isSuperAdmin: false }, () =>
      app.get(PortalService).syncPayment(
        {
          buyOrder,
          amount: FEE,
          paymentMethod: 'WEBPAY',
          chargeIds: [chargeId],
        },
        tenantId,
      ),
    );

  /**
   * Holds the charge while both requests start, so they always overlap: each
   * one has read the charge or is waiting for it when the lock is released.
   */
  const overlapping = async <T>(
    chargeId: number,
    start: () => Array<PromiseLike<T>>,
  ) => {
    let settled!: Promise<PromiseSettledResult<T>[]>;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "charges" WHERE "id" = ${chargeId} FOR UPDATE`;
      settled = Promise.allSettled(start());
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    return settled;
  };
  const deskPayment = (line: Line) =>
    pay([line]).then(({ status }) => {
      if (status !== 201) throw new Error(String(status));
    });
  const expectSinglePayment = async (
    chargeId: number,
    results: PromiseSettledResult<unknown>[],
  ) => {
    expect(results.map(({ status }) => status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(await paymentsOf(chargeId)).toHaveLength(1);
    expect(
      await prisma.charge.findUniqueOrThrow({ where: { id: chargeId } }),
    ).toMatchObject({ status: 'PAID', paidAmount: FEE });
  };

  const purgeOtherTenant = async () => {
    const where = { tenantId: otherTenantId };
    await prisma.charge.deleteMany({ where });
    await prisma.enrollment.deleteMany({ where });
    await prisma.student.deleteMany({ where });
    await prisma.guardian.deleteMany({ where });
    await prisma.course.deleteMany({ where });
    await prisma.paymentConcept.deleteMany({ where });
    await prisma.academicYear.deleteMany({ where });
    await prisma.tenant.deleteMany({ where: { id: otherTenantId } });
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
    const year = await prisma.academicYear.create({
      data: {
        tenantId,
        label: '2027',
        startDate: new Date('2027-03-01T00:00:00.000Z'),
        endDate: new Date('2027-12-15T00:00:00.000Z'),
        status: 'DRAFT',
      },
    });
    yearId = year.id;
    const course = await prisma.course.create({
      data: { tenantId, academicYearId: yearId, name: 'Curso 2027 E2E' },
    });
    enrollments = {};
    for (const studentId of [ctx.studentId, ctx.student2Id]) {
      const { id } = await prisma.enrollment.create({
        data: {
          tenantId,
          studentId,
          courseId: course.id,
          academicYearId: yearId,
          financialSetup: 'CONFIGURED',
        },
      });
      enrollments[studentId] = id;
    }
    conceptId = (
      await prisma.paymentConcept.create({
        data: { tenantId, name: 'Matrícula E2E', defaultAmount: FEE },
      })
    ).id;
  }, 60_000);

  afterEach(async () => {
    await prisma.payment.deleteMany();
    await prisma.paymentGroup.deleteMany();
    await prisma.charge.deleteMany();
  });

  afterAll(async () => {
    await purgeOtherTenant();
    await prisma.enrollment.deleteMany({ where: { academicYearId: yearId } });
    await prisma.course.deleteMany({ where: { academicYearId: yearId } });
    await prisma.academicYear.deleteMany({ where: { id: yearId } });
    await app.close();
  });

  it('settles the fee and stores the receipt in the same payment', async () => {
    const fee = await charge(ctx.studentId);
    const res = await pay(
      [{ studentId: ctx.studentId, chargeId: fee.id, amount: FEE }],
      { boletaNumber: 'BOL-2027-1' },
    )
      .attach('boleta', PDF, {
        filename: 'boleta.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);
    expect(res.body.data).toMatchObject({
      totalAmount: FEE,
      boletaNumber: 'BOL-2027-1',
      isBoletaPending: false,
    });
    expect(res.body.data.boletaFileUrl).toMatch(/^\/uploads\/.+\.pdf$/);
    expect(
      await prisma.charge.findUniqueOrThrow({ where: { id: fee.id } }),
    ).toMatchObject({ status: 'PAID', paidAmount: FEE, amount: FEE });
  });

  it('charges siblings together and completes a pending receipt later', async () => {
    const first = await charge(ctx.studentId);
    const second = await charge(ctx.student2Id);
    const res = await pay([
      { studentId: ctx.studentId, chargeId: first.id, amount: FEE },
      { studentId: ctx.student2Id, chargeId: second.id, amount: FEE },
    ]).expect(201);
    expect(res.body.data).toMatchObject({
      totalAmount: FEE * 2,
      isBoletaPending: true,
    });
    const attached = await request(app.getHttpServer())
      .patch(`/api/payments/groups/${res.body.data.id}/attach-boleta`)
      .set('Authorization', `Bearer ${ctx.accessToken}`)
      .attach('boleta', PDF, {
        filename: 'boleta.pdf',
        contentType: 'application/pdf',
      })
      .expect(200);
    expect(attached.body.data.isBoletaPending).toBe(false);
  });

  it('rejects a paid fee, and nothing of a mixed payment remains', async () => {
    const paid = await charge(ctx.studentId);
    const open = await charge(ctx.student2Id);
    const line = { studentId: ctx.studentId, chargeId: paid.id, amount: FEE };
    await pay([line]).expect(201);

    const again = await pay([line]).expect(409);
    expect(again.body.message).toContain('ya está pagada');
    // The open sibling goes first: its payment must be rolled back.
    await pay([
      { studentId: ctx.student2Id, chargeId: open.id, amount: FEE },
      line,
    ]).expect(409);

    expect(await prisma.paymentGroup.count()).toBe(1);
    expect(await paymentsOf(open.id)).toHaveLength(0);
    expect(
      await prisma.charge.findUniqueOrThrow({ where: { id: open.id } }),
    ).toMatchObject({ status: 'OVERDUE', paidAmount: 0 });
  });

  it('rejects the same fee twice in one payment', async () => {
    const fee = await charge(ctx.studentId);
    const line = { studentId: ctx.studentId, chargeId: fee.id, amount: FEE };
    await pay([line, line]).expect(409);
    expect(await prisma.paymentGroup.count()).toBe(0);
  });

  it('rejects more than the fee balance, but keeps credit on installments', async () => {
    const fee = await charge(ctx.studentId, {
      paidAmount: 40000,
      status: 'PARTIALLY_PAID',
    });
    await pay([
      { studentId: ctx.studentId, chargeId: fee.id, amount: FEE },
    ]).expect(409);
    await pay([
      { studentId: ctx.studentId, chargeId: fee.id, amount: FEE - 40000 },
    ]).expect(201);

    const installment = await charge(ctx.student2Id, {
      isEnrollmentFee: false,
      amount: 1000,
    });
    await pay([
      { studentId: ctx.student2Id, chargeId: installment.id, amount: 1500 },
    ]).expect(201);
  });

  it('records one payment when two operators charge the same fee at once', async () => {
    const fee = await charge(ctx.studentId);
    const line = { studentId: ctx.studentId, chargeId: fee.id, amount: FEE };
    const results = await overlapping(fee.id, () => [
      deskPayment(line),
      deskPayment(line),
    ]);
    await expectSinglePayment(fee.id, results);
    expect(results.find(({ status }) => status === 'rejected')).toMatchObject({
      reason: { message: '409' },
    });
  });

  it('records one payment when the desk and Webpay settle the same fee at once', async () => {
    const fee = await charge(ctx.studentId);
    const line = { studentId: ctx.studentId, chargeId: fee.id, amount: FEE };
    const results = await overlapping<unknown>(fee.id, () => [
      deskPayment(line),
      portalSync(fee.id, 'OC-SYNTHETIC-1'),
    ]);
    await expectSinglePayment(fee.id, results);
  });

  it('records one payment when mark-paid runs twice at once', async () => {
    const fee = await charge(ctx.studentId);
    const markPaid = () =>
      request(app.getHttpServer())
        .post(`/api/payments/charges/${fee.id}/mark-paid`)
        .set('Authorization', `Bearer ${ctx.accessToken}`)
        .send({ method: 'CASH' })
        .then(({ status }) => {
          if (status !== 201) throw new Error(String(status));
        });
    const results = await overlapping(fee.id, () => [markPaid(), markPaid()]);
    await expectSinglePayment(fee.id, results);
  });

  it('can be charged again after the payment is voided', async () => {
    const fee = await charge(ctx.studentId);
    const line = { studentId: ctx.studentId, chargeId: fee.id, amount: FEE };
    const first = await pay([line]).expect(201);
    await request(app.getHttpServer())
      .delete(`/api/payments/groups/${first.body.data.id}`)
      .set('Authorization', `Bearer ${ctx.accessToken}`)
      .send({ reason: 'Registrado por error' })
      .expect(200);
    await pay([line]).expect(201);
    expect(await paymentsOf(fee.id)).toHaveLength(1);
  });

  it('requires create:payment', async () => {
    const fee = await charge(ctx.studentId);
    const permission = await prisma.permission.findUniqueOrThrow({
      where: { action: 'view:payments' },
    });
    const role = await prisma.role.create({
      data: {
        name: 'E2E_VIEWER',
        permissions: { connect: [{ id: permission.id }] },
      },
    });
    await prisma.user.create({
      data: {
        email: 'viewer@example.test',
        name: 'Lectura sintética',
        password: await bcrypt.hash('viewer-secret', 4),
        roleId: role.id,
        isActive: true,
        tenantId,
      },
    });
    const { access_token } = await app
      .get(AuthService)
      .login('viewer@example.test', 'viewer-secret');
    await pay(
      [{ studentId: ctx.studentId, chargeId: fee.id, amount: FEE }],
      {},
      access_token,
    ).expect(403);
    expect(await paymentsOf(fee.id)).toHaveLength(0);
  });

  it("never pays another school's fee", async () => {
    await purgeOtherTenant();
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
        rut: '44.444.444-4',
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

    for (const studentId of [student.id, ctx.studentId]) {
      await pay([{ studentId, chargeId: foreign.id, amount: FEE }]).expect(404);
    }
    expect(await prisma.paymentGroup.count()).toBe(0);
    expect(
      await prisma.charge.findUniqueOrThrow({ where: { id: foreign.id } }),
    ).toMatchObject({ status: 'PENDING', paidAmount: 0 });
  });
});
