import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CommunicationType, DeliveryStatus } from '@prisma/client';
import { Test, TestingModule } from '@nestjs/testing';
import { CommunicationsService } from '../communications/communications.service';
import { MailService } from './mail.service';

describe('MailService', () => {
  let service: MailService;
  const communicationsService = {
    logCommunication: jest.fn().mockResolvedValue({ id: 'comm-1' }),
    updateDelivery: jest.fn().mockResolvedValue({ id: 'comm-1' }),
    getEmailSettings: jest.fn().mockResolvedValue({
      tenantId: 'colegio-conquistadores',
      senderName: 'Colegio Conquistadores',
      senderEmail: null,
      replyToEmail: null,
      emailFooter: null,
      enableAllEmails: true,
      enableManualPaymentEmails: true,
      enableBoletaEmails: true,
      enableReminderEmails: true,
    }),
  };
  const send = jest.fn();
  const sendBatch = jest.fn();
  const listEmails = jest.fn();
  let configGet: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    send.mockResolvedValue({ data: { id: 'email-1' }, error: null });
    configGet = jest.fn((key: string, fallback?: string) => {
      if (key === 'RESEND_API_KEY') return 're_test_key';
      if (key === 'ENABLE_EMAILS') return true;
      return fallback;
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MailService,
        {
          provide: ConfigService,
          useValue: {
            get: configGet,
          },
        },
        {
          provide: CommunicationsService,
          useValue: communicationsService,
        },
      ],
    }).compile();

    service = module.get(MailService);
    Object.defineProperty(service, 'resend', {
      value: { emails: { send, list: listEmails }, batch: { send: sendBatch } },
    });
  });

  it('returns only delivery results for the requested provider IDs', async () => {
    listEmails.mockResolvedValueOnce({
      data: {
        has_more: false,
        data: [
          { id: 'known-delivered', last_event: 'opened' },
          { id: 'known-pending', last_event: 'sent' },
          { id: 'foreign-id', last_event: 'bounced' },
        ],
      },
      error: null,
    });
    await expect(
      service.getRecentDeliveryStatuses(
        new Set(['known-delivered', 'known-pending']),
      ),
    ).resolves.toEqual({
      checked: 2,
      byStatus: { DELIVERED: ['known-delivered'] },
    });
    expect(send).not.toHaveBeenCalled();
    expect(sendBatch).not.toHaveBeenCalled();
  });

  it('creates separate emails for each annual recipient and preserves the batch key', async () => {
    const recipients = ['familia-1@example.com', 'familia-2@example.com'];
    sendBatch.mockResolvedValueOnce({
      data: { data: [{ id: 'email-1' }, { id: 'email-2' }] },
      error: null,
    });
    await expect(
      service.sendAcademicYearMessageBatch({
        recipients,
        subject: 'Aviso de prueba',
        message: 'Mensaje sintético',
        idempotencyKey: 'academic-year/test',
      }),
    ).resolves.toEqual(['email-1', 'email-2']);
    expect(sendBatch).toHaveBeenCalledWith(
      recipients.map((to) =>
        expect.objectContaining({
          to,
          subject: 'Aviso de prueba',
          html: expect.stringContaining('Escudo de Colegio Conquistadores'),
        }),
      ),
      { idempotencyKey: 'academic-year/test', batchValidation: 'strict' },
    );
  });

  it('does not simulate success or contact Resend when annual email is disabled', async () => {
    configGet.mockReturnValue(false);
    await expect(
      service.sendAcademicYearMessageBatch({
        recipients: ['familia@example.com'],
        subject: 'Aviso de prueba',
        message: 'Mensaje sintético',
        idempotencyKey: 'academic-year/test',
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'ACADEMIC_YEAR_MAIL_DISABLED',
      }),
    });
    expect(sendBatch).not.toHaveBeenCalled();
  });

  it('registra SENT después de un envío exitoso', async () => {
    await service.sendReminder({
      to: 'apoderado@example.com',
      recipientName: 'María Pérez',
      studentName: 'Ana Pérez',
      studentId: 1,
      amount: 45000,
      conceptName: 'Mensualidad',
    });

    expect(send).toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: '"Colegio Conquistadores" <notificaciones@baselogic.cl>',
        html: expect.stringContaining('Escudo de Colegio Conquistadores'),
      }),
    );
    expect(communicationsService.logCommunication).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientEmail: 'apoderado@example.com',
        type: CommunicationType.PAYMENT_REMINDER,
        status: DeliveryStatus.SENT,
        resendEmailId: 'email-1',
      }),
    );
  });

  it('actualiza la comunicación original al reintentar', async () => {
    await service.sendReminder({
      to: 'apoderado@example.com',
      studentName: 'Ana Pérez',
      amount: 45000,
      trackingCommunicationId: 'comm-1',
    });

    expect(communicationsService.updateDelivery).toHaveBeenCalledWith(
      'comm-1',
      expect.objectContaining({
        status: DeliveryStatus.SENT,
        resendEmailId: 'email-1',
      }),
    );
    expect(communicationsService.logCommunication).not.toHaveBeenCalled();
  });

  it('omite el envío si el tenant deshabilita los recordatorios', async () => {
    communicationsService.getEmailSettings.mockResolvedValueOnce({
      senderName: 'Colegio Conquistadores',
      senderEmail: null,
      replyToEmail: null,
      emailFooter: null,
      enableAllEmails: true,
      enableManualPaymentEmails: true,
      enableBoletaEmails: true,
      enableReminderEmails: false,
    });

    await service.sendReminder({
      to: 'apoderado@example.com',
      studentName: 'Ana Pérez',
      amount: 45000,
    });

    expect(send).not.toHaveBeenCalled();
    expect(communicationsService.logCommunication).not.toHaveBeenCalled();
  });

  it('simula y registra DELIVERED cuando ENABLE_EMAILS es false', async () => {
    const logger = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    configGet.mockImplementation((key: string, fallback?: string) => {
      if (key === 'RESEND_API_KEY') return 're_test_key';
      if (key === 'ENABLE_EMAILS') return 'false';
      return fallback;
    });

    await service.sendReminder({
      to: 'apoderado@example.com',
      studentName: 'Ana Pérez',
      amount: 45000,
    });

    expect(send).not.toHaveBeenCalled();
    expect(logger).toHaveBeenCalledWith(
      'Envío simulado (ENABLE_EMAILS=false). Destinatario: apoderado@example.com',
    );
    expect(communicationsService.logCommunication).toHaveBeenCalledWith(
      expect.objectContaining({
        status: DeliveryStatus.DELIVERED,
      }),
    );
    logger.mockRestore();
  });

  it('simula y registra DELIVERED cuando el tenant apaga el switch maestro', async () => {
    const logger = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    communicationsService.getEmailSettings.mockResolvedValueOnce({
      senderName: 'Colegio Conquistadores',
      senderEmail: null,
      replyToEmail: null,
      emailFooter: null,
      enableAllEmails: false,
      enableManualPaymentEmails: true,
      enableBoletaEmails: true,
      enableReminderEmails: true,
    });

    await service.sendReminder({
      to: 'apoderado@example.com',
      studentName: 'Ana Pérez',
      amount: 45000,
    });

    expect(send).not.toHaveBeenCalled();
    expect(logger).toHaveBeenCalledWith(
      'Envío simulado (enableAllEmails=false). Destinatario: apoderado@example.com',
    );
    expect(communicationsService.logCommunication).toHaveBeenCalledWith(
      expect.objectContaining({ status: DeliveryStatus.DELIVERED }),
    );
    logger.mockRestore();
  });

  it('registra FAILED y propaga el error de Resend', async () => {
    const loggerError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    send.mockResolvedValue({
      data: null,
      error: { message: 'Resend unavailable' },
    });

    await expect(
      service.sendReminder({
        to: 'apoderado@example.com',
        studentName: 'Ana Pérez',
        amount: 45000,
      }),
    ).rejects.toThrow('Resend unavailable');

    expect(communicationsService.logCommunication).toHaveBeenCalledWith(
      expect.objectContaining({
        type: CommunicationType.PAYMENT_REMINDER,
        status: DeliveryStatus.FAILED,
        errorMessage: 'Resend unavailable',
      }),
    );
    loggerError.mockRestore();
  });

  it('adjunta boleta PDF desde disco (UPLOAD_DIR) al enviar correo', async () => {
    const tempUploadDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'edupay-mail-boleta-'),
    );
    const pdfBytes = Buffer.from('%PDF-1.4\nboleta-correo-prueba\n%%EOF\n');
    await fs.writeFile(
      path.join(tempUploadDir, '550e8400-e29b-41d4-a716-446655440000.pdf'),
      pdfBytes,
    );

    configGet.mockImplementation((key: string, fallback?: string) => {
      if (key === 'RESEND_API_KEY') return 're_test_key';
      if (key === 'ENABLE_EMAILS') return true;
      if (key === 'UPLOAD_DIR') return tempUploadDir;
      return fallback;
    });

    try {
      await service.sendBoletaNotification({
        to: 'apoderado@example.com',
        recipientName: 'María Pérez',
        studentName: 'Ana Pérez',
        studentId: 1,
        paymentGroupId: 44,
        boletaNumber: 'BOL-044',
        boletaFileUrl: '/uploads/550e8400-e29b-41d4-a716-446655440000.pdf',
      });

      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'apoderado@example.com',
          attachments: [
            {
              filename: 'boleta-BOL-044.pdf',
              content: pdfBytes,
              contentType: 'application/pdf',
            },
          ],
        }),
      );
    } finally {
      await fs.rm(tempUploadDir, { recursive: true, force: true });
    }
  });

  it('conserva el adjunto por URL externa http(s) en Resend', async () => {
    await service.sendBoletaNotification({
      to: 'apoderado@example.com',
      recipientName: 'María Pérez',
      studentName: 'Ana Pérez',
      studentId: 1,
      paymentGroupId: 45,
      boletaNumber: 'BOL-045',
      boletaFileUrl: 'https://archivos.ejemplo.cl/boletas/BOL-045.pdf',
    });

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: [
          {
            filename: 'boleta-BOL-045.pdf',
            path: 'https://archivos.ejemplo.cl/boletas/BOL-045.pdf',
            contentType: 'application/pdf',
          },
        ],
      }),
    );
  });

  it('rechaza un adjunto local con path traversal antes de leer disco', async () => {
    const loggerError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    await expect(
      service.sendBoletaNotification({
        to: 'apoderado@example.com',
        studentName: 'Ana Pérez',
        paymentGroupId: 46,
        boletaFileUrl: '/uploads/../../package.json',
      }),
    ).rejects.toThrow('Ruta de adjunto inválida');

    expect(send).not.toHaveBeenCalled();
    loggerError.mockRestore();
  });
});
