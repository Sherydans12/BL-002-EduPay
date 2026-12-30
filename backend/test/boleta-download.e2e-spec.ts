import { INestApplication } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import request from 'supertest';
import { App } from 'supertest/types';
import {
  ensureActiveAcademicYear,
  ensureEnrollment,
} from '../prisma/academic-year-seed';
import { AuthService } from '../src/auth/auth.service';
import { tenantContext } from '../src/core/tenant/tenant.context';
import { PrismaService } from '../src/prisma/prisma.service';
import { createE2eApp } from './helpers/create-e2e-app';
import { createE2eCharge, resetE2eDatabase } from './helpers/seed-e2e-db';

const TENANT_A = 'colegio-conquistadores';
const TENANT_B = 'colegio-alterno-e2e';
const SYNTHETIC_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
);

function parseBinary(
  res: request.Response,
  callback: (err: Error | null, body: any) => void,
): void {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer | string) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  });
  res.on('end', () => callback(null, Buffer.concat(chunks)));
  res.on('error', (err: Error) => callback(err, Buffer.alloc(0)));
}

describe('Descarga protegida de boletas (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let tempUploadDir: string;
  let previousUploadDir: string | undefined;

  let tokenTenantA: string;
  let tokenTenantB: string;
  let tokenTenantANoPermission: string;

  let studentAId: number;
  let conceptAId: number;
  let groupWithPdfId: number;
  let paymentWithPdfId: number;
  let uploadedFilename: string;
  let groupWithoutPdfId: number;
  let paymentWithoutPdfId: number;
  let groupWithTraversalId: number;
  let paymentWithTraversalId: number;
  let groupWithExternalUrlId: number;
  let paymentWithExternalUrlId: number;

  const chargeOfA = () =>
    tenantContext.run({ tenantId: TENANT_A, isSuperAdmin: false }, () =>
      createE2eCharge(prisma, studentAId, conceptAId, 50000),
    );

  beforeAll(async () => {
    previousUploadDir = process.env.UPLOAD_DIR;
    tempUploadDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'edupay-boleta-e2e-'),
    );
    process.env.UPLOAD_DIR = tempUploadDir;

    app = await createE2eApp();
    prisma = app.get(PrismaService);
    const authService = app.get(AuthService);

    await tenantContext.run(
      { tenantId: null, isSuperAdmin: true },
      async () => {
        await resetE2eDatabase(prisma);

        await prisma.tenant.upsert({
          where: { id: TENANT_A },
          update: { isActive: true },
          create: {
            id: TENANT_A,
            name: 'Colegio Sintético A',
            slug: TENANT_A,
            isActive: true,
          },
        });
        await prisma.tenant.upsert({
          where: { id: TENANT_B },
          update: { isActive: true },
          create: {
            id: TENANT_B,
            name: 'Colegio Sintético B',
            slug: TENANT_B,
            isActive: true,
          },
        });

        const perms = await Promise.all(
          [
            'create:payment',
            'view:payments',
            'manage:payments',
            'view:students',
          ].map((action) => prisma.permission.create({ data: { action } })),
        );
        const viewStudentsOnly = perms.find(
          (p) => p.action === 'view:students',
        )!;

        const accountantRole = await prisma.role.create({
          data: {
            name: 'CONTADORA_E2E',
            description: 'Rol contadora e2e',
            permissions: { connect: perms.map((p) => ({ id: p.id })) },
          },
        });
        const limitedRole = await prisma.role.create({
          data: {
            name: 'SIN_PAGOS_E2E',
            description: 'Rol sin permiso de pagos',
            permissions: { connect: [{ id: viewStudentsOnly.id }] },
          },
        });

        const passwordHash = await bcrypt.hash('e2e-secret', 10);
        await prisma.user.create({
          data: {
            email: 'contadora-a@example.com',
            name: 'Contadora Colegio A',
            password: passwordHash,
            roleId: accountantRole.id,
            tenantId: TENANT_A,
            isActive: true,
          },
        });
        await prisma.user.create({
          data: {
            email: 'contadora-b@example.com',
            name: 'Contadora Colegio B',
            password: passwordHash,
            roleId: accountantRole.id,
            tenantId: TENANT_B,
            isActive: true,
          },
        });
        await prisma.user.create({
          data: {
            email: 'sin-permiso-a@example.com',
            name: 'Usuario Sin Permiso Pagos',
            password: passwordHash,
            roleId: limitedRole.id,
            tenantId: TENANT_A,
            isActive: true,
          },
        });

        const activeYearA = await ensureActiveAcademicYear(prisma, TENANT_A);
        const courseA = await prisma.course.create({
          data: {
            tenantId: TENANT_A,
            name: '1° Básico Sintético',
            academicYearId: activeYearA.id,
          },
        });
        const guardianA = await prisma.guardian.create({
          data: {
            tenantId: TENANT_A,
            rut: '12.345.678-5',
            name: 'Apoderado Sintético A',
            email: 'apoderado.a@example.com',
          },
        });
        const studentA = await prisma.student.create({
          data: {
            tenantId: TENANT_A,
            rut: '21.111.111-1',
            name: 'Alumno Sintético A',
            courseId: courseA.id,
            guardianId: guardianA.id,
          },
        });
        await ensureEnrollment(prisma, studentA, activeYearA.id);
        const conceptA = await prisma.paymentConcept.create({
          data: {
            tenantId: TENANT_A,
            name: 'Mensualidad Sintética',
            defaultAmount: 50000,
            isActive: true,
          },
        });

        studentAId = studentA.id;
        conceptAId = conceptA.id;
      },
    );

    tokenTenantA = (
      await authService.login('contadora-a@example.com', 'e2e-secret')
    ).access_token;
    tokenTenantB = (
      await authService.login('contadora-b@example.com', 'e2e-secret')
    ).access_token;
    tokenTenantANoPermission = (
      await authService.login('sin-permiso-a@example.com', 'e2e-secret')
    ).access_token;

    // 1. Registrar pago real vía multipart con PDF sintético en Colegio A
    const uploadRes = await request(app.getHttpServer())
      .post('/api/payments/batch')
      .set('Authorization', `Bearer ${tokenTenantA}`)
      .field('totalAmount', '50000')
      .field('method', 'TRANSFER')
      .field('paymentDate', '2026-07-10')
      .field('boletaNumber', 'BOL-E2E-100')
      .field(
        'allocations',
        JSON.stringify([
          {
            studentId: studentAId,
            chargeId: await chargeOfA(),
            amount: 50000,
          },
        ]),
      )
      .attach('boleta', SYNTHETIC_PDF, {
        filename: 'boleta-prueba.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);

    groupWithPdfId = uploadRes.body.data.id;
    paymentWithPdfId = uploadRes.body.data.payments[0].id;
    const storedUrl: string = uploadRes.body.data.boletaFileUrl;
    expect(storedUrl).toMatch(/^\/uploads\/.+\.pdf$/);
    uploadedFilename = path.basename(storedUrl);

    // 2. Pago sin boleta en Colegio A
    const noBoletaRes = await request(app.getHttpServer())
      .post('/api/payments/batch')
      .set('Authorization', `Bearer ${tokenTenantA}`)
      .field('totalAmount', '50000')
      .field('method', 'CASH')
      .field('paymentDate', '2026-07-11')
      .field(
        'allocations',
        JSON.stringify([
          {
            studentId: studentAId,
            chargeId: await chargeOfA(),
            amount: 50000,
          },
        ]),
      )
      .expect(201);

    groupWithoutPdfId = noBoletaRes.body.data.id;
    paymentWithoutPdfId = noBoletaRes.body.data.payments[0].id;

    // 3. Pago con path traversal persistido en BD (simula fila manipulada)
    await tenantContext.run(
      { tenantId: TENANT_A, isSuperAdmin: false },
      async () => {
        const traversalGroup = await prisma.paymentGroup.create({
          data: {
            tenantId: TENANT_A,
            totalAmount: 10000,
            method: 'CASH',
            paymentDate: new Date('2026-07-12'),
            boletaFileUrl: '/uploads/../../package.json',
            boletaNumber: 'BOL-TRAV',
          },
        });
        const traversalPayment = await prisma.payment.create({
          data: {
            tenantId: TENANT_A,
            amount: 10000,
            method: 'CASH',
            paymentDate: new Date('2026-07-12'),
            studentId: studentAId,
            chargeId: await chargeOfA(),
            paymentGroupId: traversalGroup.id,
          },
        });
        groupWithTraversalId = traversalGroup.id;
        paymentWithTraversalId = traversalPayment.id;

        const externalGroup = await prisma.paymentGroup.create({
          data: {
            tenantId: TENANT_A,
            totalAmount: 10000,
            method: 'TRANSFER',
            paymentDate: new Date('2026-07-13'),
            boletaFileUrl: 'https://archivos.ejemplo.cl/boletas/BOL-EXT-1.pdf',
            boletaNumber: 'BOL-EXT-1',
          },
        });
        const externalPayment = await prisma.payment.create({
          data: {
            tenantId: TENANT_A,
            amount: 10000,
            method: 'TRANSFER',
            paymentDate: new Date('2026-07-13'),
            studentId: studentAId,
            chargeId: await chargeOfA(),
            paymentGroupId: externalGroup.id,
          },
        });
        groupWithExternalUrlId = externalGroup.id;
        paymentWithExternalUrlId = externalPayment.id;
      },
    );
  }, 60_000);

  afterAll(async () => {
    await app.close();
    if (previousUploadDir === undefined) {
      delete process.env.UPLOAD_DIR;
    } else {
      process.env.UPLOAD_DIR = previousUploadDir;
    }
    await fs.rm(tempUploadDir, { recursive: true, force: true });
  });

  it('un usuario del colegio dueño descarga la boleta por pago con cabeceras seguras', async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/payments/${paymentWithPdfId}/boleta`)
      .set('Authorization', `Bearer ${tokenTenantA}`)
      .buffer(true)
      .parse(parseBinary)
      .expect(200);

    expect(res.headers['content-type']).toMatch(/^application\/pdf\b/);
    expect(res.headers['content-disposition']).toBe(
      'inline; filename="boleta-BOL-E2E-100.pdf"',
    );
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.isBuffer(res.body)).toBe(true);
    expect((res.body as Buffer).equals(SYNTHETIC_PDF)).toBe(true);
  });

  it('un usuario del colegio dueño descarga la boleta por transacción (group)', async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/payments/groups/${groupWithPdfId}/boleta`)
      .set('Authorization', `Bearer ${tokenTenantA}`)
      .buffer(true)
      .parse(parseBinary)
      .expect(200);

    expect(res.headers['content-type']).toMatch(/^application\/pdf\b/);
    expect(res.headers['content-disposition']).toBe(
      'inline; filename="boleta-BOL-E2E-100.pdf"',
    );
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect((res.body as Buffer).equals(SYNTHETIC_PDF)).toBe(true);
  });

  it('un usuario de otro colegio recibe 404 (no 403), incluso enviando x-tenant-id ajeno', async () => {
    await request(app.getHttpServer())
      .get(`/api/payments/${paymentWithPdfId}/boleta`)
      .set('Authorization', `Bearer ${tokenTenantB}`)
      .expect(404);

    await request(app.getHttpServer())
      .get(`/api/payments/${paymentWithPdfId}/boleta`)
      .set('Authorization', `Bearer ${tokenTenantB}`)
      .set('x-tenant-id', TENANT_A)
      .expect(404);

    await request(app.getHttpServer())
      .get(`/api/payments/groups/${groupWithPdfId}/boleta`)
      .set('Authorization', `Bearer ${tokenTenantB}`)
      .set('x-tenant-id', TENANT_A)
      .expect(404);
  });

  it('sin token responde 401', async () => {
    await request(app.getHttpServer())
      .get(`/api/payments/${paymentWithPdfId}/boleta`)
      .expect(401);

    await request(app.getHttpServer())
      .get(`/api/payments/groups/${groupWithPdfId}/boleta`)
      .expect(401);
  });

  it('un usuario del mismo colegio sin permiso view:payments recibe 403', async () => {
    await request(app.getHttpServer())
      .get(`/api/payments/${paymentWithPdfId}/boleta`)
      .set('Authorization', `Bearer ${tokenTenantANoPermission}`)
      .expect(403);
  });

  it('un pago sin boleta responde 404', async () => {
    await request(app.getHttpServer())
      .get(`/api/payments/${paymentWithoutPdfId}/boleta`)
      .set('Authorization', `Bearer ${tokenTenantA}`)
      .expect(404);

    await request(app.getHttpServer())
      .get(`/api/payments/groups/${groupWithoutPdfId}/boleta`)
      .set('Authorization', `Bearer ${tokenTenantA}`)
      .expect(404);
  });

  it('un pago con URL externa http(s) responde 404 en la descarga local (sin proxy)', async () => {
    await request(app.getHttpServer())
      .get(`/api/payments/${paymentWithExternalUrlId}/boleta`)
      .set('Authorization', `Bearer ${tokenTenantA}`)
      .expect(404);

    await request(app.getHttpServer())
      .get(`/api/payments/groups/${groupWithExternalUrlId}/boleta`)
      .set('Authorization', `Bearer ${tokenTenantA}`)
      .expect(404);
  });

  it('rechaza path traversal tanto en descarga como al adjuntar boleta', async () => {
    await request(app.getHttpServer())
      .get(`/api/payments/${paymentWithTraversalId}/boleta`)
      .set('Authorization', `Bearer ${tokenTenantA}`)
      .expect(400);

    await request(app.getHttpServer())
      .get(`/api/payments/groups/${groupWithTraversalId}/boleta`)
      .set('Authorization', `Bearer ${tokenTenantA}`)
      .expect(400);

    await request(app.getHttpServer())
      .patch(`/api/v1/payments/groups/${groupWithoutPdfId}/attach-boleta`)
      .set('Authorization', `Bearer ${tokenTenantA}`)
      .send({ boletaFileUrl: '/uploads/../../package.json.pdf' })
      .expect(400);
  });

  it('GET /api/uploads/<archivo> ya no sirve archivos estáticos', async () => {
    await request(app.getHttpServer())
      .get(`/api/uploads/${uploadedFilename}`)
      .expect(404);

    await request(app.getHttpServer())
      .get(`/api/uploads/${uploadedFilename}`)
      .set('Authorization', `Bearer ${tokenTenantA}`)
      .expect(404);
  });
});
