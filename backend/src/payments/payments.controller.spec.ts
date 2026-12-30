import { StreamableFile } from '@nestjs/common';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Test, TestingModule } from '@nestjs/testing';
import type { Response } from 'express';
import { AnnualPrepaymentsService } from './annual-prepayments.service';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';

jest.mock('./multer.config', () => ({ multerConfig: {} }));

describe('PaymentsController', () => {
  let controller: PaymentsController;
  const paymentsService = {
    create: jest.fn(),
    createBatch: jest.fn(),
    attachBoleta: jest.fn(),
    getPaymentBoletaFile: jest.fn(),
    getPaymentGroupBoletaFile: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [PaymentsController],
      providers: [
        { provide: PaymentsService, useValue: paymentsService },
        { provide: AnnualPrepaymentsService, useValue: {} },
      ],
    }).compile();

    controller = module.get(PaymentsController);
  });

  it('createBatch pasa boletaFileUrl desde el archivo subido', async () => {
    const dto = {
      totalAmount: 75000,
      method: 'CASH',
      paymentDate: '2026-06-01',
      allocations: [{ studentId: 1, conceptId: 1, chargeId: 1, amount: 75000 }],
    };
    const file = { filename: 'abc.pdf' } as Express.Multer.File;
    paymentsService.createBatch.mockResolvedValue({ id: 1 });

    await controller.createBatch(dto as never, file);

    expect(paymentsService.createBatch).toHaveBeenCalledWith(
      dto,
      '/uploads/abc.pdf',
    );
  });

  it('createBatch sin archivo no envía URL de boleta', async () => {
    const dto = {
      totalAmount: 75000,
      method: 'CASH',
      paymentDate: '2026-06-01',
      allocations: [{ studentId: 1, conceptId: 1, chargeId: 1, amount: 75000 }],
    };
    paymentsService.createBatch.mockResolvedValue({ id: 2 });

    await controller.createBatch(dto as never, undefined);

    expect(paymentsService.createBatch).toHaveBeenCalledWith(dto, undefined);
  });

  it('attachBoleta pasa la URL del PDF subido al servicio', async () => {
    const file = { filename: 'boleta.pdf' } as Express.Multer.File;
    paymentsService.attachBoleta.mockResolvedValue({ id: 10 });

    await controller.attachBoleta(10, {}, file);

    expect(paymentsService.attachBoleta).toHaveBeenCalledWith(
      10,
      {},
      '/uploads/boleta.pdf',
    );
  });

  it('downloadPaymentBoleta configura cabeceras seguras y retorna StreamableFile', async () => {
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'edupay-ctrl-boleta-'),
    );
    const pdfPath = path.join(tempDir, 'demo.pdf');
    await fs.writeFile(pdfPath, '%PDF-1.4\ndemo\n%%EOF\n');
    const stat = await fs.stat(pdfPath);

    try {
      paymentsService.getPaymentBoletaFile.mockResolvedValue({
        filePath: pdfPath,
        size: stat.size,
        filename: 'boleta-BOL-001.pdf',
      });
      const res = { set: jest.fn() } as unknown as Response;

      const result = await controller.downloadPaymentBoleta(15, res);

      expect(paymentsService.getPaymentBoletaFile).toHaveBeenCalledWith(15);
      expect(res.set).toHaveBeenCalledWith({
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'inline; filename="boleta-BOL-001.pdf"',
        'Content-Length': String(stat.size),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      expect(result).toBeInstanceOf(StreamableFile);
      result.getStream().destroy();
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('downloadGroupBoleta delega al servicio y retorna StreamableFile', async () => {
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'edupay-ctrl-group-boleta-'),
    );
    const pdfPath = path.join(tempDir, 'demo-group.pdf');
    await fs.writeFile(pdfPath, '%PDF-1.4\ndemo-group\n%%EOF\n');
    const stat = await fs.stat(pdfPath);

    try {
      paymentsService.getPaymentGroupBoletaFile.mockResolvedValue({
        filePath: pdfPath,
        size: stat.size,
        filename: 'boleta-22.pdf',
      });
      const res = { set: jest.fn() } as unknown as Response;

      const result = await controller.downloadGroupBoleta(22, res);

      expect(paymentsService.getPaymentGroupBoletaFile).toHaveBeenCalledWith(
        22,
      );
      expect(res.set).toHaveBeenCalledWith(
        expect.objectContaining({
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'inline; filename="boleta-22.pdf"',
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        }),
      );
      expect(result).toBeInstanceOf(StreamableFile);
      result.getStream().destroy();
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});
