import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Test, TestingModule } from '@nestjs/testing';
import { PaymentMethod, PaymentSource } from '@prisma/client';
import { PaymentsService } from './payments.service';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { tenantContext } from '../core/tenant/tenant.context';

describe('PaymentsService', () => {
  let service: PaymentsService;

  const mailService = {
    sendPaymentConfirmation: jest.fn().mockResolvedValue(undefined),
    sendBoletaNotification: jest.fn().mockResolvedValue(undefined),
  };

  const mockStudent = {
    id: 1,
    name: 'Ana Pérez',
    rut: '11.111.111-1',
    courseId: 1,
    guardianId: 1,
    course: { id: 1, name: '1° Básico' },
    guardian: {
      id: 1,
      name: 'María Pérez',
      email: 'maria@example.com',
      rut: '22.222.222-2',
      phone: null,
    },
  };

  const prisma = {
    tenant: { findMany: jest.fn() },
    student: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
    },
    paymentConcept: { findFirst: jest.fn() },
    charge: { findFirst: jest.fn(), update: jest.fn() },
    payment: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      create: jest.fn(),
      findUnique: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
    },
    paymentGroup: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
    },
    $transaction: jest.fn(),
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    prisma.$transaction.mockImplementation(
      async (fn: (tx: typeof prisma) => unknown) => fn(prisma),
    );
    prisma.tenant.findMany.mockResolvedValue([{ id: 'colegio-test' }]);
    prisma.student.findFirst.mockResolvedValue({ id: 1 });
    prisma.paymentConcept.findFirst.mockResolvedValue({ id: 1 });
    prisma.charge.findFirst.mockResolvedValue({
      id: 1,
      conceptId: 1,
      amount: 75000,
      paidAmount: 0,
      status: 'PENDING',
      isEnrollmentFee: false,
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentsService,
        { provide: PrismaService, useValue: prisma },
        { provide: MailService, useValue: mailService },
      ],
    }).compile();

    service = module.get(PaymentsService);
  });

  describe('createBatch', () => {
    const batchDto = {
      totalAmount: 150000,
      method: PaymentMethod.CASH,
      paymentDate: '2026-06-01',
      allocations: [
        { studentId: 1, conceptId: 1, chargeId: 1, amount: 75000 },
        { studentId: 2, conceptId: 1, chargeId: 2, amount: 75000 },
      ],
    };

    it('crea PaymentGroup y un Payment por cada allocation', async () => {
      prisma.paymentGroup.create.mockResolvedValue({ id: 10 });
      prisma.payment.create.mockResolvedValue({ id: 1 });
      prisma.paymentGroup.findUniqueOrThrow.mockResolvedValue({
        id: 10,
        totalAmount: 150000,
        method: PaymentMethod.CASH,
        paymentDate: new Date('2026-06-01'),
        payments: [
          {
            id: 1,
            amount: 75000,
            student: mockStudent,
            concept: { id: 1, name: 'Mensualidad' },
          },
          {
            id: 2,
            amount: 75000,
            student: { ...mockStudent, id: 2, name: 'Luis Pérez' },
            concept: { id: 1, name: 'Mensualidad' },
          },
        ],
      });

      const result = await service.createBatch(batchDto, '/uploads/boleta.pdf');

      expect(prisma.student.findFirst).toHaveBeenCalledWith({
        where: { id: 1, deletedAt: null },
        select: { id: true },
      });
      expect(prisma.paymentConcept.findFirst).toHaveBeenCalledWith({
        where: { id: 1, deletedAt: null },
        select: { id: true },
      });
      expect(prisma.paymentGroup.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          totalAmount: 150000,
          method: PaymentMethod.CASH,
          source: PaymentSource.MANUAL,
          boletaFileUrl: '/uploads/boleta.pdf',
        }),
      });
      expect(prisma.payment.create).toHaveBeenCalledTimes(2);
      expect(result.id).toBe(10);
    });

    it('envía boleta por correo cuando se crea un pago manual con boleta inmediata', async () => {
      prisma.student.findFirst.mockResolvedValue(mockStudent);
      prisma.paymentGroup.create.mockResolvedValue({ id: 10 });
      prisma.payment.create.mockResolvedValue({ id: 1 });
      prisma.paymentGroup.findUniqueOrThrow.mockResolvedValue({
        id: 10,
        totalAmount: 150000,
        method: PaymentMethod.CASH,
        paymentDate: new Date('2026-06-01'),
        boletaFileUrl: '/uploads/boleta.pdf',
        boletaNumber: 'BOL-001',
        payments: [
          {
            id: 1,
            studentId: 1,
            student: mockStudent,
            concept: { id: 1, name: 'Mensualidad' },
          },
        ],
      });

      await service.createBatch(
        {
          ...batchDto,
          boletaNumber: 'BOL-001',
          isBoletaPending: false,
        },
        '/uploads/boleta.pdf',
      );

      expect(mailService.sendBoletaNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'maria@example.com',
          studentId: 1,
          paymentGroupId: 10,
          boletaNumber: 'BOL-001',
          boletaFileUrl: '/uploads/boleta.pdf',
        }),
      );
    });

    it('lanza NotFoundException si falta algún alumno', async () => {
      prisma.student.findFirst.mockImplementation(({ where }) =>
        where.id === 2 ? Promise.resolve(null) : Promise.resolve({ id: 1 }),
      );

      await expect(service.createBatch(batchDto)).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.createBatch(batchDto)).rejects.toThrow(
        'Registro relacionado no encontrado o pertenece a otro colegio',
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('attachBoleta', () => {
    it('resuelve la boleta pendiente del tenant y notifica al apoderado', async () => {
      const pendingGroup = {
        id: 30,
        tenantId: 'colegio-test',
        isBoletaPending: true,
        boletaNumber: 'BOL-030',
        boletaFileUrl: null,
        payments: [
          {
            id: 1,
            studentId: 1,
            student: mockStudent,
            concept: { id: 1, name: 'Mensualidad' },
          },
        ],
      };
      const updatedGroup = {
        ...pendingGroup,
        isBoletaPending: false,
        boletaFileUrl: '/uploads/boleta-30.pdf',
      };
      prisma.paymentGroup.findFirst.mockResolvedValue(pendingGroup);
      prisma.paymentGroup.update.mockResolvedValue(updatedGroup);

      const result = await tenantContext.run(
        { tenantId: 'colegio-test', isSuperAdmin: false },
        () => service.attachBoleta(30, {}, '/uploads/boleta-30.pdf'),
      );

      expect(prisma.paymentGroup.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 30,
            tenantId: 'colegio-test',
            deletedAt: null,
          },
        }),
      );
      expect(prisma.paymentGroup.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 30, tenantId: 'colegio-test' },
          data: {
            boletaFileUrl: '/uploads/boleta-30.pdf',
            isBoletaPending: false,
          },
        }),
      );
      expect(mailService.sendBoletaNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'maria@example.com',
          paymentGroupId: 30,
          boletaFileUrl: '/uploads/boleta-30.pdf',
        }),
      );
      expect(result).toEqual(updatedGroup);
    });

    it('rechaza una transacción cuya boleta ya fue resuelta', async () => {
      prisma.paymentGroup.findFirst.mockResolvedValue({
        id: 31,
        tenantId: 'colegio-test',
        isBoletaPending: false,
        payments: [],
      });

      await expect(
        tenantContext.run(
          { tenantId: 'colegio-test', isSuperAdmin: false },
          () =>
            service.attachBoleta(31, {
              boletaFileUrl: 'https://files.example.com/boleta.pdf',
            }),
        ),
      ).rejects.toThrow('La transacción ya tiene su boleta resuelta');
    });
  });

  describe('create', () => {
    it('crea grupo y pago individual y envía correo si hay email válido', async () => {
      const paymentDate = new Date('2026-06-01');
      prisma.paymentGroup.create.mockResolvedValue({ id: 5 });
      prisma.payment.create.mockResolvedValue({
        id: 99,
        amount: 75000,
        method: PaymentMethod.CASH,
        source: PaymentSource.MANUAL,
        paymentDate,
        student: mockStudent,
        concept: null,
      });

      const result = await service.create(
        {
          amount: 75000,
          method: PaymentMethod.CASH,
          paymentDate: '2026-06-01',
          studentId: 1,
          chargeId: 1,
        },
        '/uploads/comprobante.pdf',
      );

      expect(result.id).toBe(99);
      expect(prisma.paymentGroup.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ source: PaymentSource.MANUAL }),
      });
      expect(prisma.payment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ source: PaymentSource.MANUAL }),
        }),
      );
      expect(mailService.sendPaymentConfirmation).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'maria@example.com',
          studentName: 'Ana Pérez',
          amount: 75000,
        }),
      );
    });

    it('no envía correo si el apoderado no tiene email válido', async () => {
      prisma.paymentGroup.create.mockResolvedValue({ id: 5 });
      prisma.payment.create.mockResolvedValue({
        id: 100,
        amount: 50000,
        method: PaymentMethod.TRANSFER,
        source: PaymentSource.MANUAL,
        paymentDate: new Date('2026-06-01'),
        student: {
          ...mockStudent,
          guardian: { ...mockStudent.guardian, email: 'no-es-email' },
        },
        concept: null,
      });

      await service.create({
        amount: 50000,
        method: PaymentMethod.TRANSFER,
        paymentDate: '2026-06-01',
        studentId: 1,
        chargeId: 1,
      });

      expect(mailService.sendPaymentConfirmation).not.toHaveBeenCalled();
    });

    it('no envía correo cuando sendEmailNotification es false', async () => {
      prisma.paymentGroup.create.mockResolvedValue({ id: 5 });
      prisma.payment.create.mockResolvedValue({
        id: 101,
        amount: 50000,
        method: PaymentMethod.TRANSFER,
        source: PaymentSource.MANUAL,
        paymentDate: new Date('2026-06-01'),
        student: mockStudent,
        concept: null,
      });

      await service.create({
        amount: 50000,
        method: PaymentMethod.TRANSFER,
        paymentDate: '2026-06-01',
        studentId: 1,
        chargeId: 1,
        sendEmailNotification: false,
      });

      expect(mailService.sendPaymentConfirmation).not.toHaveBeenCalled();
    });

    it('confirma el pago aunque Resend falle y registra el error', async () => {
      const loggerError = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      prisma.paymentGroup.create.mockResolvedValue({ id: 5 });
      prisma.payment.create.mockResolvedValue({
        id: 102,
        amount: 50000,
        method: PaymentMethod.TRANSFER,
        source: PaymentSource.MANUAL,
        paymentDate: new Date('2026-06-01'),
        student: mockStudent,
        concept: null,
      });
      mailService.sendPaymentConfirmation.mockRejectedValueOnce(
        new Error('Resend no disponible'),
      );

      await expect(
        service.create({
          amount: 50000,
          method: PaymentMethod.TRANSFER,
          paymentDate: '2026-06-01',
          studentId: 1,
          chargeId: 1,
        }),
      ).resolves.toMatchObject({ id: 102 });
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(loggerError).toHaveBeenCalledWith(
        expect.stringContaining('pago manual #102'),
        expect.any(String),
      );
      loggerError.mockRestore();
    });
  });

  describe('migrateLegacyPayments', () => {
    it('agrupa pagos huérfanos en PaymentGroup 1:1', async () => {
      const orphan = {
        id: 7,
        amount: 30000,
        method: PaymentMethod.CASH,
        source: PaymentSource.MANUAL,
        paymentDate: new Date('2026-05-01'),
        boletaFileUrl: null,
        boletaNumber: null,
        notes: null,
      };
      prisma.payment.findMany.mockResolvedValue([orphan]);
      prisma.paymentGroup.create.mockResolvedValue({ id: 20 });
      prisma.payment.update.mockResolvedValue({});

      await service.migrateLegacyPayments();

      expect(prisma.tenant.findMany).toHaveBeenCalledWith({
        where: { isActive: true },
      });
      expect(prisma.paymentGroup.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          totalAmount: 30000,
          source: PaymentSource.MANUAL,
        }),
      });
      expect(prisma.payment.update).toHaveBeenCalledWith({
        where: { id: 7 },
        data: { paymentGroupId: 20 },
      });
    });
  });

  describe('descarga autenticada de boletas', () => {
    let tempUploadDir: string;
    let serviceWithConfig: PaymentsService;

    beforeAll(async () => {
      tempUploadDir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'edupay-payments-svc-'),
      );
      await fs.writeFile(
        path.join(tempUploadDir, 'boleta-demo.pdf'),
        '%PDF-1.4\nboleta-demo\n%%EOF\n',
      );
    });

    afterAll(async () => {
      await fs.rm(tempUploadDir, { recursive: true, force: true });
    });

    beforeEach(async () => {
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          PaymentsService,
          { provide: PrismaService, useValue: prisma },
          { provide: MailService, useValue: mailService },
          {
            provide: ConfigService,
            useValue: {
              get: (key: string) =>
                key === 'UPLOAD_DIR' ? tempUploadDir : undefined,
            },
          },
        ],
      }).compile();
      serviceWithConfig = module.get(PaymentsService);
    });

    it('resuelve la boleta para un usuario del colegio dueño del pago', async () => {
      prisma.payment.findFirst.mockResolvedValue({
        id: 12,
        tenantId: 'colegio-a',
        boletaFileUrl: null,
        boletaNumber: null,
        paymentGroup: {
          id: 50,
          tenantId: 'colegio-a',
          boletaFileUrl: '/uploads/boleta-demo.pdf',
          boletaNumber: 'BOL-050',
        },
      });

      const resolved = await tenantContext.run(
        { tenantId: 'colegio-a', isSuperAdmin: false },
        () => serviceWithConfig.getPaymentBoletaFile(12),
      );

      expect(prisma.payment.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 12,
            tenantId: 'colegio-a',
            deletedAt: null,
          }),
        }),
      );
      expect(resolved.filename).toBe('boleta-BOL-050.pdf');
      expect(resolved.size).toBeGreaterThan(0);
      expect(path.basename(resolved.filePath)).toBe('boleta-demo.pdf');
    });

    it('responde 404 cuando el pago pertenece a otro colegio', async () => {
      prisma.payment.findFirst.mockResolvedValue(null);

      await expect(
        tenantContext.run({ tenantId: 'colegio-b', isSuperAdmin: false }, () =>
          serviceWithConfig.getPaymentBoletaFile(12),
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('responde 404 cuando el pago no tiene boleta adjunta', async () => {
      prisma.payment.findFirst.mockResolvedValue({
        id: 13,
        tenantId: 'colegio-a',
        boletaFileUrl: null,
        boletaNumber: null,
        paymentGroup: {
          id: 51,
          tenantId: 'colegio-a',
          boletaFileUrl: null,
          boletaNumber: null,
        },
      });

      await expect(
        tenantContext.run({ tenantId: 'colegio-a', isSuperAdmin: false }, () =>
          serviceWithConfig.getPaymentBoletaFile(13),
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('rechaza path traversal almacenado en boletaFileUrl', async () => {
      prisma.paymentGroup.findFirst.mockResolvedValue({
        id: 52,
        tenantId: 'colegio-a',
        boletaFileUrl: '/uploads/../../package.json',
        boletaNumber: 'BOL-052',
      });

      await expect(
        tenantContext.run({ tenantId: 'colegio-a', isSuperAdmin: false }, () =>
          serviceWithConfig.getPaymentGroupBoletaFile(52),
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('responde 404 cuando la boleta es una URL externa http(s)', async () => {
      prisma.paymentGroup.findFirst.mockResolvedValue({
        id: 53,
        tenantId: 'colegio-a',
        boletaFileUrl: 'https://archivos.ejemplo.cl/boleta.pdf',
        boletaNumber: 'BOL-053',
      });

      await expect(
        tenantContext.run({ tenantId: 'colegio-a', isSuperAdmin: false }, () =>
          serviceWithConfig.getPaymentGroupBoletaFile(53),
        ),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
