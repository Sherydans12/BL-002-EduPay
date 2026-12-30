import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';

import { AuthService } from '../src/auth/auth.service';
import { BillingCronService } from '../src/billing-cron/billing-cron.service';
import { MailService } from '../src/mail/mail.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createE2eApp } from './helpers/create-e2e-app';
import { seedE2eDatabase, type E2eSeedContext } from './helpers/seed-e2e-db';

// Synthetic data only. Each case changes a charge while an earlier reminder is
// being sent, which is when the lists read at the start become stale.
describe('Overdue reminders during concurrent changes (e2e)', () => {
  const tenantId = 'colegio-conquistadores';
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let cron: BillingCronService;
  let mail: MailService;
  let ctx: E2eSeedContext;

  const post = (path: string, body: object = {}) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${ctx.accessToken}`)
      .send(body);
  const charge = async (
    dueDate: string,
    { studentId = ctx.studentId, amount = 1000 } = {},
  ) => {
    const enrollment = await prisma.enrollment.findFirstOrThrow({
      where: { studentId },
    });
    return prisma.charge.create({
      data: {
        tenantId,
        studentId,
        enrollmentId: enrollment.id,
        conceptId: ctx.conceptId,
        amount,
        dueDate: new Date(dueDate),
      },
    });
  };
  const read = (id: number) =>
    prisma.charge.findUniqueOrThrow({
      where: { id },
      select: { status: true, paidAmount: true },
    });
  const pay = (chargeId: number, amount: number) =>
    post('/api/payments/batch', {
      totalAmount: amount,
      method: 'CASH',
      paymentDate: '2026-06-01',
      allocations: [
        {
          studentId: ctx.studentId,
          conceptId: ctx.conceptId,
          chargeId,
          amount,
        },
      ],
    }).expect(201);

  beforeAll(async () => {
    app = await createE2eApp();
    prisma = app.get(PrismaService);
    cron = app.get(BillingCronService);
    mail = app.get(MailService);
    const authService = app.get(AuthService);
    ctx = await seedE2eDatabase(prisma, (email, password) =>
      authService.login(email, password),
    );
    await prisma.user.update({
      where: { email: 'e2e@baselogic.cl' },
      data: { tenantId },
    });
  });

  const clean = async () => {
    jest.restoreAllMocks();
    await prisma.payment.deleteMany();
    await prisma.paymentGroup.deleteMany();
    await prisma.charge.deleteMany();
  };
  beforeEach(clean);
  afterAll(async () => {
    await clean();
    await app.close();
  });

  describe('daily process', () => {
    it('marks unpaid charges as overdue and reminds their balance', async () => {
      const send = jest.spyOn(mail, 'sendReminder').mockResolvedValue();
      const overdue = await charge('2026-05-05');
      const future = await charge('2099-05-05');

      expect(await cron.checkOverdueCharges()).toEqual({ processed: 1 });

      expect((await read(overdue.id)).status).toBe('OVERDUE');
      expect((await read(future.id)).status).toBe('PENDING');
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ amount: 1000, dueDate: overdue.dueDate }),
      );
    });

    it('keeps a charge paid during the run as paid and sends no reminder', async () => {
      await charge('2026-05-05');
      const paid = await charge('2026-06-05');
      const send = jest
        .spyOn(mail, 'sendReminder')
        .mockImplementationOnce(async () => {
          await post(`/api/payments/charges/${paid.id}/mark-paid`).expect(201);
        })
        .mockResolvedValue();

      const result = await cron.checkOverdueCharges();

      expect(await read(paid.id)).toEqual({ status: 'PAID', paidAmount: 1000 });
      expect(send).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ processed: 1 });
    });

    it('waits for a payment that is still being saved and respects it', async () => {
      await charge('2026-05-05');
      const paid = await charge('2026-06-05');
      let payment: Promise<unknown> = Promise.resolve();
      const send = jest
        .spyOn(mail, 'sendReminder')
        .mockImplementationOnce(
          () =>
            new Promise<void>((written) => {
              payment = prisma.$transaction(async (tx) => {
                await tx.charge.update({
                  where: { id: paid.id },
                  data: { status: 'PAID', paidAmount: 1000 },
                });
                written();
                await new Promise((resolve) => setTimeout(resolve, 300));
              });
            }),
        )
        .mockResolvedValue();

      await cron.checkOverdueCharges();
      await payment;

      expect(await read(paid.id)).toEqual({ status: 'PAID', paidAmount: 1000 });
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('never reminds an outdated balance after a partial payment', async () => {
      await charge('2026-05-05');
      const partial = await charge('2026-06-05');
      const send = jest
        .spyOn(mail, 'sendReminder')
        .mockImplementationOnce(async () => {
          await pay(partial.id, 400);
        })
        .mockResolvedValue();

      await cron.checkOverdueCharges();

      expect(await read(partial.id)).toEqual({
        status: 'PARTIALLY_PAID',
        paidAmount: 400,
      });
      expect(send).toHaveBeenCalledTimes(1);

      // The next run reads the new balance.
      await cron.checkOverdueCharges();
      expect((await read(partial.id)).status).toBe('OVERDUE');
      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenLastCalledWith(
        expect.objectContaining({ amount: 600 }),
      );
    });

    it('does not remind again after a partial payment of an overdue charge', async () => {
      const send = jest.spyOn(mail, 'sendReminder').mockResolvedValue();
      const overdue = await charge('2026-05-05');
      await cron.checkOverdueCharges();
      expect(send).toHaveBeenCalledTimes(1);

      await pay(overdue.id, 400);
      expect(await read(overdue.id)).toEqual({
        status: 'OVERDUE',
        paidAmount: 400,
      });
      expect(await cron.checkOverdueCharges()).toEqual({ processed: 0 });
      expect(send).toHaveBeenCalledTimes(1);

      await pay(overdue.id, 600);
      expect(await read(overdue.id)).toEqual({
        status: 'PAID',
        paidAmount: 1000,
      });
    });

    it('keeps a charge cancelled during the run as cancelled', async () => {
      await charge('2026-05-05');
      const cancelled = await charge('2026-06-05');
      const send = jest
        .spyOn(mail, 'sendReminder')
        .mockImplementationOnce(async () => {
          await prisma.charge.update({
            where: { id: cancelled.id },
            data: { status: 'CANCELLED' },
          });
        })
        .mockResolvedValue();

      await cron.checkOverdueCharges();

      expect((await read(cancelled.id)).status).toBe('CANCELLED');
      expect(send).toHaveBeenCalledTimes(1);
    });
  });

  describe('reminders sent from Comunicaciones', () => {
    it('skips a student whose debt was paid while others were notified', async () => {
      await charge('2026-05-05', { amount: 2000 });
      const paid = await charge('2026-05-05', { studentId: ctx.student2Id });
      const send = jest
        .spyOn(mail, 'sendConsolidatedReminder')
        .mockImplementationOnce(async () => {
          await post(`/api/payments/charges/${paid.id}/mark-paid`).expect(201);
        })
        .mockResolvedValue();

      const res = await post('/api/v1/communications/reminders').expect(201);

      expect(send).toHaveBeenCalledTimes(1);
      expect(res.body.data).toMatchObject({
        processed: 2,
        sent: 1,
        failed: 0,
        skipped: 1,
      });
    });

    it('sends the balance left after a payment received during the run', async () => {
      await charge('2026-05-05', {
        studentId: ctx.student2Id,
        amount: 5000,
      });
      const paid = await charge('2026-05-05');
      await charge('2026-06-05', { amount: 700 });
      const send = jest
        .spyOn(mail, 'sendConsolidatedReminder')
        .mockImplementationOnce(async () => {
          await post(`/api/payments/charges/${paid.id}/mark-paid`).expect(201);
        })
        .mockResolvedValue();

      await post('/api/v1/communications/reminders').expect(201);

      expect(send).toHaveBeenCalledTimes(2);
      const reminder = send.mock.calls[1][0];
      expect(reminder.totalAmount).toBe(700);
      expect(reminder.charges.map(({ amount }) => amount)).toEqual([700]);
    });
  });
});
