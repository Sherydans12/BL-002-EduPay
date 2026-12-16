import { BadGatewayException, INestApplication } from '@nestjs/common';
import {
  CommunicationType,
  DeliveryStatus,
  EnrollmentStatus,
} from '@prisma/client';
import request from 'supertest';
import { App } from 'supertest/types';
import { AuthService } from '../src/auth/auth.service';
import { MailService } from '../src/mail/mail.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createE2eApp } from './helpers/create-e2e-app';
import { seedE2eDatabase } from './helpers/seed-e2e-db';

describe('Academic year communications (e2e)', () => {
  const tenantId = 'colegio-conquistadores';
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let token: string;
  let roleId: string;
  let yearId: number;
  let otherYearId: number;
  let send: jest.SpyInstance;
  const api = () => request(app.getHttpServer());
  const route = (id: number) =>
    `/api/v1/communications/custom/academic-year/${id}`;
  const auth = () => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    app = await createE2eApp();
    prisma = app.get(PrismaService);
    const authService = app.get(AuthService);
    const ctx = await seedE2eDatabase(prisma, (email, password) =>
      authService.login(email, password),
    );
    const user = await prisma.user.update({
      where: { email: 'e2e@baselogic.cl' },
      data: { tenantId },
    });
    roleId = user.roleId!;
    token = (await authService.login(user.email, 'e2e-secret')).access_token;
    send = jest
      .spyOn(app.get(MailService), 'sendAcademicYearMessageBatch')
      .mockResolvedValue(['provider-id-synthetic']);

    const year = await prisma.academicYear.upsert({
      where: { tenantId_label: { tenantId, label: '2027' } },
      update: {},
      create: {
        tenantId,
        label: '2027',
        status: 'DRAFT',
        startDate: new Date('2027-03-01'),
        endDate: new Date('2027-12-31'),
      },
    });
    yearId = year.id;
    const course = await prisma.course.create({
      data: { tenantId, name: 'Curso 2027 E2E', academicYearId: year.id },
    });
    const additional = [
      {
        name: 'Buzón compartido',
        email: ' APODERADO.E2E@EXAMPLE.COM ',
        rut: '44444444-4',
      },
      { name: 'Sin correo', email: null, rut: '55555555-5' },
      {
        name: 'Matrícula inactiva',
        email: 'inactivo@example.com',
        rut: '66666666-6',
      },
    ];
    const studentIds = [ctx.studentId, ctx.student2Id];
    for (const row of additional) {
      const guardian = await prisma.guardian.create({
        data: { tenantId, name: row.name, email: row.email },
      });
      const student = await prisma.student.create({
        data: {
          tenantId,
          name: row.name,
          rut: row.rut,
          guardianId: guardian.id,
          courseId: course.id,
        },
      });
      studentIds.push(student.id);
    }
    await prisma.enrollment.createMany({
      data: studentIds.map((studentId, index) => ({
        tenantId,
        studentId,
        courseId: course.id,
        academicYearId: year.id,
        status:
          index === 4 ? EnrollmentStatus.INACTIVE : EnrollmentStatus.ACTIVE,
      })),
    });
    const otherTenantId = 'academic-year-mail-other';
    await prisma.tenant.upsert({
      where: { id: otherTenantId },
      create: {
        id: otherTenantId,
        slug: otherTenantId,
        name: 'Otro colegio sintético',
      },
      update: {},
    });
    otherYearId = (
      await prisma.academicYear.upsert({
        where: { tenantId_label: { tenantId: otherTenantId, label: '2027' } },
        update: {},
        create: {
          tenantId: otherTenantId,
          label: '2027',
          startDate: new Date('2027-03-01'),
          endDate: new Date('2027-12-31'),
        },
      })
    ).id;
  }, 30_000);

  afterAll(async () => {
    send?.mockRestore();
    await app?.close();
  });

  it('sends one private copy per address for the selected year and records retries once', async () => {
    const {
      body: { data: preview },
    } = await api().get(route(yearId)).set(auth()).expect(200);
    expect(preview).toMatchObject({
      label: '2027',
      totalGuardians: 3,
      deliverable: 1,
      withoutEmail: 1,
      sharedEmail: 1,
    });
    expect(JSON.stringify(preview)).not.toContain('@');
    const dto = {
      subject: 'Recordatorio E2E',
      message: `Prueba sintética ${Date.now()}`,
      audienceVersion: preview.version,
      offset: 0,
    };
    await api()
      .post(route(yearId))
      .set(auth())
      .send({ ...dto, audienceVersion: 'a'.repeat(64) })
      .expect(409);
    expect(send).not.toHaveBeenCalled();
    const first = await api()
      .post(route(yearId))
      .set(auth())
      .send(dto)
      .expect(201);
    const second = await api()
      .post(route(yearId))
      .set(auth())
      .send(dto)
      .expect(201);
    expect(first.body.data).toMatchObject({
      sent: 1,
      previouslySent: 0,
      nextOffset: 1,
    });
    expect(second.body.data).toMatchObject({
      sent: 0,
      previouslySent: 1,
      nextOffset: 1,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        recipients: ['apoderado.e2e@example.com'],
      }),
    );
    expect(
      await prisma.sentCommunication.findFirst({
        where: {
          tenantId,
          resendEmailId: 'provider-id-synthetic',
          subject: dto.subject,
        },
      }),
    ).toMatchObject({
      recipientEmail: 'apoderado.e2e@example.com',
      status: 'SENT',
    });
  });

  it('rejects unauthenticated, cross-tenant and revoked access', async () => {
    await api().get(route(yearId)).expect(401);
    await api().get(route(otherYearId)).set(auth()).expect(404);
    await api()
      .get(route(otherYearId))
      .set(auth())
      .set('x-tenant-id', 'academic-year-mail-other')
      .expect(404);
    await prisma.role.update({
      where: { id: roleId },
      data: { permissions: { disconnect: { action: 'manage:payments' } } },
    });
    try {
      await api().get(route(yearId)).set(auth()).expect(403);
      await api().post(route(yearId)).set(auth()).send({}).expect(403);
      await api()
        .post(`${route(yearId)}/progress`)
        .set(auth())
        .send({})
        .expect(403);
      await api()
        .post('/api/v1/communications/delivery/sync')
        .set(auth())
        .expect(403);
    } finally {
      await prisma.role.update({
        where: { id: roleId },
        data: { permissions: { connect: { action: 'manage:payments' } } },
      });
    }
  });

  it('records a quota rejection and resumes without duplicating accepted emails', async () => {
    const {
      body: { data: preview },
    } = await api().get(route(yearId)).set(auth()).expect(200);
    const draft = {
      subject: `Recordatorio con cuota agotada ${Date.now()}`,
      message: 'Prueba sintética de reanudación del lote',
      audienceVersion: preview.version,
    };
    const quotaError = new BadGatewayException({
      code: 'ACADEMIC_YEAR_MAIL_QUOTA',
    });
    const sendBatch = (reportBlocked = true) =>
      api()
        .post(route(yearId))
        .set(auth())
        .send({ ...draft, offset: 0, reportBlocked });
    const progress = () =>
      api()
        .post(`${route(yearId)}/progress`)
        .set(auth())
        .send(draft);
    send.mockRejectedValueOnce(quotaError).mockRejectedValueOnce(quotaError);
    const blocked = await sendBatch().expect(201);
    expect(blocked.body.data).toMatchObject({
      blocked: { code: 'ACADEMIC_YEAR_MAIL_QUOTA', count: 1 },
      nextOffset: 0,
    });
    await sendBatch(false).expect(502);
    expect((await progress().expect(201)).body.data).toEqual({
      confirmed: 0,
      total: 1,
    });
    const failureWhere = {
      tenantId,
      subject: draft.subject,
      status: DeliveryStatus.FAILED,
    };
    expect(await prisma.sentCommunication.count({ where: failureWhere })).toBe(
      1,
    );

    const resumed = await sendBatch().expect(201);
    expect(resumed.body.data).toMatchObject({ sent: 1, nextOffset: 1 });
    expect((await progress().expect(201)).body.data).toEqual({
      confirmed: 1,
      total: 1,
    });
    expect(await prisma.sentCommunication.count({ where: failureWhere })).toBe(
      1,
    );
    expect((await sendBatch().expect(201)).body.data).toMatchObject({
      sent: 0,
      previouslySent: 1,
    });
    await api()
      .post(`${route(otherYearId)}/progress`)
      .set(auth())
      .send(draft)
      .expect(404);
  });

  it('only updates delivery records belonging to the authenticated school', async () => {
    const data = {
      recipientEmail: 'sync@example.com',
      type: CommunicationType.ACCOUNT_STATEMENT,
      subject: 'Sincronización E2E',
      status: DeliveryStatus.SENT,
      resendEmailId: 'provider-sync-synthetic',
    };
    const local = await prisma.sentCommunication.create({
      data: { ...data, tenantId },
    });
    const foreign = await prisma.sentCommunication.create({
      data: { ...data, tenantId: 'academic-year-mail-other' },
    });
    const lookup = jest
      .spyOn(app.get(MailService), 'getRecentDeliveryStatuses')
      .mockResolvedValueOnce({
        checked: 1,
        byStatus: { DELIVERED: [data.resendEmailId] },
      });
    try {
      const result = await api()
        .post('/api/v1/communications/delivery/sync')
        .set(auth())
        .expect(201);
      expect(result.body.data).toEqual({ checked: 1, updated: 1 });
      expect(
        await prisma.sentCommunication.findUnique({ where: { id: local.id } }),
      ).toMatchObject({ status: DeliveryStatus.DELIVERED });
      expect(
        await prisma.sentCommunication.findUnique({
          where: { id: foreign.id },
        }),
      ).toMatchObject({ status: DeliveryStatus.SENT });
    } finally {
      lookup.mockRestore();
    }
  });
});
