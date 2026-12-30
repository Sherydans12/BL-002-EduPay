import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';

import { AuthService } from '../src/auth/auth.service';
import { MailService } from '../src/mail/mail.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createE2eApp } from './helpers/create-e2e-app';
import {
  createE2eCharge,
  seedE2eDatabase,
  type E2eSeedContext,
} from './helpers/seed-e2e-db';

const PDF = Buffer.from('%PDF-1.4\n% synthetic\n%%EOF');
const pdfOptions = { filename: 'boleta.pdf', contentType: 'application/pdf' };

type SentEmail = {
  to: string;
  attachments?: Array<{ filename: string; content: Buffer }>;
};
/** What this file replaces so that nothing leaves the process. */
type MailInternals = {
  resend: { emails: { send: (email: SentEmail) => Promise<unknown> } };
  config: { get: (key: string) => unknown };
};

// Synthetic data only. The delivery provider is replaced; everything before it,
// including the stored PDF, is real.
describe('Receipt delivery and pending receipts (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let ctx: E2eSeedContext;
  let chargeId: number;
  let send: jest.SpyInstance<Promise<unknown>, [SentEmail]>;

  const auth = (req: request.Test) =>
    req.set('Authorization', `Bearer ${ctx.accessToken}`);
  /** Same fields as `buildPaymentBatchFormData` in the frontend. */
  const pay = (fields: Record<string, string>) => {
    const req = auth(request(app.getHttpServer()).post('/api/payments/batch'))
      .field('totalAmount', '1000')
      .field('method', 'CASH')
      .field('paymentDate', '2026-06-01')
      .field(
        'allocations',
        JSON.stringify([{ studentId: ctx.studentId, chargeId, amount: 1000 }]),
      );
    for (const [key, value] of Object.entries(fields))
      void req.field(key, value);
    return req;
  };
  const groups = async (isBoletaPending: string) => {
    const res = await auth(
      request(app.getHttpServer()).get('/api/payments/groups'),
    )
      .query({ isBoletaPending })
      .expect(200);
    return (res.body.data as Array<{ id: number }>).map(({ id }) => id);
  };
  const sent = async (count: number) => {
    for (let i = 0; i < 50 && send.mock.calls.length < count; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(send).toHaveBeenCalledTimes(count);
    return send.mock.calls.map(([email]) => email);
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
      data: { tenantId: 'colegio-conquistadores' },
    });
  });

  beforeEach(async () => {
    chargeId = await createE2eCharge(
      prisma,
      ctx.studentId,
      ctx.conceptId,
      1000,
    );
    const mail = app.get(MailService) as unknown as MailInternals;
    const get = mail.config.get.bind(mail.config);
    jest
      .spyOn(mail.config, 'get')
      .mockImplementation((key) =>
        key === 'ENABLE_EMAILS'
          ? true
          : key === 'RESEND_API_KEY'
            ? 'synthetic'
            : get(key),
      );
    send = jest
      .spyOn(mail.resend.emails, 'send')
      .mockResolvedValue({ data: { id: 'synthetic' }, error: null });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await prisma.payment.deleteMany();
    await prisma.paymentGroup.deleteMany();
  });
  afterAll(() => app.close());

  it('emails the PDF attached when the payment is registered', async () => {
    const res = await pay({ boletaNumber: 'BOL-1' })
      .attach('boleta', PDF, pdfOptions)
      .expect(201);

    const [email] = await sent(1);
    expect(email.attachments).toHaveLength(1);
    expect(email.attachments?.[0].filename).toBe('boleta-BOL-1.pdf');
    expect(email.attachments?.[0].content.equals(PDF)).toBe(true);
    expect(await groups('true')).toEqual([]);
    expect(await groups('false')).toEqual([res.body.data.id]);
  });

  it('emails it too when the client states that it is not pending', async () => {
    await pay({ boletaNumber: 'BOL-2', isBoletaPending: 'false' })
      .attach('boleta', PDF, pdfOptions)
      .expect(201);
    await sent(1);
  });

  it('leaves a payment without receipt pending, and emails it once attached', async () => {
    const res = await pay({ isBoletaPending: 'true' }).expect(201);
    const id = res.body.data.id as number;

    expect(await groups('true')).toEqual([id]);
    expect(await groups('false')).toEqual([]);
    expect(send).not.toHaveBeenCalled();

    await auth(
      request(app.getHttpServer()).patch(
        `/api/payments/groups/${id}/attach-boleta`,
      ),
    )
      .attach('boleta', PDF, pdfOptions)
      .expect(200);

    const [email] = await sent(1);
    expect(email.attachments?.[0].content.equals(PDF)).toBe(true);
    expect(await groups('true')).toEqual([]);
  });

  it('keeps an issued receipt as issued when the payment is edited', async () => {
    const res = await pay({ boletaNumber: 'BOL-3' })
      .attach('boleta', PDF, pdfOptions)
      .expect(201);
    const id = res.body.data.id as number;

    await auth(request(app.getHttpServer()).patch(`/api/payments/groups/${id}`))
      .field('notes', 'Nota sintética')
      .field('boletaNumber', 'BOL-3')
      .field('isBoletaPending', 'false')
      .expect(200);

    expect(await groups('true')).toEqual([]);
  });
});
