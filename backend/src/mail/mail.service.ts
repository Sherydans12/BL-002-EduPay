import {
  BadGatewayException,
  BadRequestException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CommunicationType,
  DeliveryStatus,
  type Prisma,
  type TenantEmailConfig,
} from '@prisma/client';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Resend } from 'resend';
import { CommunicationsService } from '../communications/communications.service';
import {
  isExternalBoletaUrl,
  resolveVerifiedLocalBoletaFile,
} from '../payments/boleta-storage.util';
import {
  renderBoletaTemplate,
  renderConsolidatedReminderTemplate,
  renderCustomMessageTemplate,
  renderInstitutionalEmail,
  renderPaymentConfirmationTemplate,
  renderReminderTemplate,
  type ConsolidatedReminderCharge,
  type EmailTemplate,
} from './templates/email-templates';

type PaymentConfirmationPayload = {
  to: string;
  recipientName?: string;
  studentName: string;
  studentId?: number;
  paymentGroupId?: number;
  amount: number;
  paymentDate: Date;
  boletaFileUrl?: string | null;
  trackingCommunicationId?: string;
};

type BoletaNotificationPayload = {
  to: string;
  recipientName?: string;
  studentName: string;
  studentId?: number;
  paymentGroupId: number;
  boletaNumber?: string | null;
  boletaFileUrl: string;
  trackingCommunicationId?: string;
};

type ReminderPayload = {
  to: string;
  recipientName?: string;
  studentName: string;
  studentId?: number;
  amount: number;
  dueDate?: Date;
  conceptName?: string;
  trackingCommunicationId?: string;
};

type ConsolidatedReminderPayload = {
  to: string;
  recipientName?: string;
  studentName: string;
  studentId?: number;
  courseName?: string;
  totalAmount: number;
  charges: Array<{
    conceptName: string;
    amount: number;
    dueDate?: Date | null;
  }>;
  paymentPortalUrl?: string;
  trackingCommunicationId?: string;
};

type CustomMessagePayload = {
  to: string;
  recipientName?: string;
  studentName?: string;
  studentId?: number;
  courseName?: string;
  subject: string;
  message: string;
  trackingCommunicationId?: string;
};

type SendTrackedEmailData = {
  to: string;
  recipientName?: string;
  type: CommunicationType;
  subject: string;
  template: EmailTemplate;
  metadata?: Prisma.InputJsonObject;
  attachment?: {
    fileUrl: string;
    filename: string;
  };
};

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly resend: Resend;
  private readonly from: string;

  constructor(
    private readonly config: ConfigService,
    @Inject(forwardRef(() => CommunicationsService))
    private readonly communicationsService: CommunicationsService,
  ) {
    const apiKey = this.config.get<string>('RESEND_API_KEY');
    this.resend = new Resend(apiKey || 're_placeholder_dev_no_email');
    this.from =
      this.config.get<string>('MAIL_FROM')?.trim() ||
      this.config.get<string>('RESEND_FROM')?.trim() ||
      'notificaciones@baselogic.cl';
  }

  async sendPaymentConfirmation({
    to,
    recipientName,
    studentName,
    studentId,
    paymentGroupId,
    amount,
    paymentDate,
    boletaFileUrl,
    trackingCommunicationId,
  }: PaymentConfirmationPayload): Promise<void> {
    const subject = 'Comprobante de Pago - BaseLogic EduPay';
    const formattedDate = new Intl.DateTimeFormat('es-CL', {
      dateStyle: 'long',
      timeZone: 'UTC',
    }).format(paymentDate);
    const formattedAmount = amount.toLocaleString('es-CL', {
      style: 'currency',
      currency: 'CLP',
      maximumFractionDigits: 0,
    });
    const template = renderPaymentConfirmationTemplate({
      recipientName,
      studentName,
      formattedAmount,
      formattedDate,
    });

    await this.sendTrackedEmail(
      {
        to,
        recipientName,
        type: CommunicationType.MANUAL_PAYMENT_RECEIPT,
        subject,
        template,
        metadata: {
          ...(paymentGroupId ? { paymentGroupId } : {}),
          ...(studentId ? { studentId } : {}),
          studentName,
          amount,
          paymentDate: paymentDate.toISOString(),
          ...(boletaFileUrl ? { boletaUrl: boletaFileUrl } : {}),
        },
        attachment: boletaFileUrl
          ? {
              fileUrl: boletaFileUrl,
              filename: path.basename(boletaFileUrl),
            }
          : undefined,
      },
      trackingCommunicationId,
    );
  }

  async sendBoletaNotification({
    to,
    recipientName,
    studentName,
    studentId,
    paymentGroupId,
    boletaNumber,
    boletaFileUrl,
    trackingCommunicationId,
  }: BoletaNotificationPayload): Promise<void> {
    const numberLabel = boletaNumber ? ` N° ${boletaNumber}` : '';
    const subject = `Su boleta de pago está lista${numberLabel}`;
    const template = renderBoletaTemplate({
      recipientName,
      studentName,
      boletaNumber,
    });

    await this.sendTrackedEmail(
      {
        to,
        recipientName,
        type: CommunicationType.BOLETA_EMITTED,
        subject,
        template,
        metadata: {
          paymentGroupId,
          ...(studentId ? { studentId } : {}),
          studentName,
          ...(boletaNumber ? { boletaNumber } : {}),
          boletaUrl: boletaFileUrl,
        },
        attachment: {
          fileUrl: boletaFileUrl,
          filename: boletaNumber
            ? `boleta-${boletaNumber}.pdf`
            : path.basename(boletaFileUrl),
        },
      },
      trackingCommunicationId,
    );
  }

  async sendReminder({
    to,
    recipientName,
    studentName,
    studentId,
    amount,
    dueDate,
    conceptName = 'cuota pendiente',
    trackingCommunicationId,
  }: ReminderPayload): Promise<void> {
    const formattedAmount = amount.toLocaleString('es-CL', {
      style: 'currency',
      currency: 'CLP',
      maximumFractionDigits: 0,
    });
    const formattedDueDate = dueDate
      ? new Intl.DateTimeFormat('es-CL', {
          dateStyle: 'short',
          timeZone: 'UTC',
        }).format(dueDate)
      : null;
    const subject = `Recordatorio de pago: ${conceptName}`;
    const template = renderReminderTemplate({
      recipientName,
      studentName,
      conceptName,
      formattedAmount,
      formattedDueDate,
    });

    await this.sendTrackedEmail(
      {
        to,
        recipientName,
        type: CommunicationType.PAYMENT_REMINDER,
        subject,
        template,
        metadata: {
          ...(studentId ? { studentId } : {}),
          studentName,
          amount,
          ...(dueDate ? { dueDate: dueDate.toISOString() } : {}),
          conceptName,
        },
      },
      trackingCommunicationId,
    );
  }

  async sendConsolidatedReminder({
    to,
    recipientName,
    studentName,
    studentId,
    courseName,
    totalAmount,
    charges,
    paymentPortalUrl,
    trackingCommunicationId,
  }: ConsolidatedReminderPayload): Promise<void> {
    const totalFormattedAmount = totalAmount.toLocaleString('es-CL', {
      style: 'currency',
      currency: 'CLP',
      maximumFractionDigits: 0,
    });

    const renderedCharges: ConsolidatedReminderCharge[] = charges.map((c) => ({
      conceptName: c.conceptName,
      formattedAmount: c.amount.toLocaleString('es-CL', {
        style: 'currency',
        currency: 'CLP',
        maximumFractionDigits: 0,
      }),
      formattedDueDate: c.dueDate
        ? new Intl.DateTimeFormat('es-CL', {
            dateStyle: 'short',
            timeZone: 'UTC',
          }).format(c.dueDate)
        : undefined,
    }));

    const subject = `Aviso de cobranza: Estado de cuotas de ${studentName}`;
    const template = renderConsolidatedReminderTemplate({
      recipientName,
      studentName,
      courseName,
      totalFormattedAmount,
      charges: renderedCharges,
      paymentPortalUrl,
    });

    await this.sendTrackedEmail(
      {
        to,
        recipientName,
        type: CommunicationType.PAYMENT_REMINDER,
        subject,
        template,
        metadata: {
          ...(studentId ? { studentId } : {}),
          studentName,
          ...(courseName ? { courseName } : {}),
          amount: totalAmount,
          chargesCount: charges.length,
          conceptsSummary: charges.map((c) => c.conceptName).join(', '),
        },
      },
      trackingCommunicationId,
    );
  }

  async sendCustomMessage({
    to,
    recipientName,
    studentName,
    studentId,
    courseName,
    subject,
    message,
    trackingCommunicationId,
  }: CustomMessagePayload): Promise<void> {
    const template = renderCustomMessageTemplate({
      recipientName,
      studentName,
      courseName,
      subject,
      message,
    });

    await this.sendTrackedEmail(
      {
        to,
        recipientName,
        type: CommunicationType.ACCOUNT_STATEMENT,
        subject,
        template,
        metadata: {
          ...(studentId ? { studentId } : {}),
          ...(studentName ? { studentName } : {}),
          ...(courseName ? { courseName } : {}),
          isCustomMessage: true,
        },
      },
      trackingCommunicationId,
    );
  }

  async sendAcademicYearMessageBatch({
    recipients,
    subject,
    message,
    idempotencyKey,
  }: {
    recipients: string[];
    subject: string;
    message: string;
    idempotencyKey: string;
  }): Promise<string[]> {
    const settings = await this.communicationsService.getEmailSettings();
    if (
      this.getSimulationReason(settings) ||
      !this.config.get<string>('RESEND_API_KEY')
    ) {
      throw new ServiceUnavailableException({
        code: 'ACADEMIC_YEAR_MAIL_DISABLED',
        message: 'El envío de correos está desactivado.',
      });
    }

    const from = this.formatSender(settings.senderName, settings.senderEmail);
    const html = renderInstitutionalEmail(
      renderCustomMessageTemplate({ subject, message }),
      settings,
    );
    const payload = recipients.map((to) => ({
      from,
      to,
      subject,
      html,
      replyTo: settings.replyToEmail || undefined,
    }));
    const options = { idempotencyKey, batchValidation: 'strict' } as const;
    let result = await this.resend.batch.send(payload, options);
    if (result.error?.name === 'rate_limit_exceeded') {
      await delay(1200);
      result = await this.resend.batch.send(payload, options);
    }
    if (result.error || result.data?.data.length !== recipients.length) {
      this.logger.warn(
        `El proveedor no confirmó el lote anual (${result.error?.name ?? 'respuesta incompleta'})`,
      );
      const quotaExceeded =
        result.error?.name === 'daily_quota_exceeded' ||
        result.error?.name === 'monthly_quota_exceeded';
      const httpStatus = result.error?.statusCode ?? 0;
      const rejected =
        httpStatus >= 400 &&
        httpStatus < 500 &&
        httpStatus !== 408 &&
        httpStatus !== 409;
      throw new BadGatewayException({
        code: quotaExceeded
          ? 'ACADEMIC_YEAR_MAIL_QUOTA'
          : rejected
            ? 'ACADEMIC_YEAR_MAIL_REJECTED'
            : 'ACADEMIC_YEAR_MAIL_UNCONFIRMED',
        message: 'El proveedor de correo no confirmó el lote.',
      });
    }
    return result.data.data.map(({ id }) => id);
  }

  async getRecentDeliveryStatuses(emailIds: ReadonlySet<string>) {
    const byStatus: Partial<Record<DeliveryStatus, string[]>> = {};
    const remaining = new Set(emailIds);
    let after: string | undefined;
    for (let page = 0; page < 4 && remaining.size; page++) {
      if (page > 0) await delay(700);
      const result = await this.resend.emails.list({ limit: 100, after });
      if (result.error || !result.data) {
        throw new BadRequestException(
          'No fue posible consultar las entregas en Resend. Revisa el acceso del proveedor e inténtalo nuevamente.',
        );
      }
      for (const email of result.data.data) {
        if (!remaining.delete(email.id)) continue;
        const status = this.finalDeliveryStatus(email.last_event);
        if (status) (byStatus[status] ??= []).push(email.id);
      }
      if (!result.data.has_more) break;
      after = result.data.data.at(-1)?.id;
      if (!after) break;
    }
    return { byStatus, checked: emailIds.size - remaining.size };
  }

  private finalDeliveryStatus(event: string): DeliveryStatus | undefined {
    switch (event) {
      case 'delivered':
      case 'opened':
      case 'clicked':
        return DeliveryStatus.DELIVERED;
      case 'bounced':
        return DeliveryStatus.BOUNCED;
      case 'complained':
        return DeliveryStatus.COMPLAINED;
      case 'failed':
      case 'suppressed':
      case 'canceled':
        return DeliveryStatus.FAILED;
      default:
        return undefined;
    }
  }

  private async sendTrackedEmail(
    data: SendTrackedEmailData,
    trackingCommunicationId?: string,
  ): Promise<void> {
    try {
      const emailConfig = await this.communicationsService.getEmailSettings();
      const simulationReason = this.getSimulationReason(emailConfig);
      if (simulationReason) {
        this.logger.log(
          `Envío simulado (${simulationReason}). Destinatario: ${data.to}`,
        );
        await this.logDelivery(
          data,
          DeliveryStatus.DELIVERED,
          undefined,
          undefined,
          trackingCommunicationId,
        );
        return;
      }

      const resendEmailId = await this.sendViaResend(data, emailConfig);
      if (!resendEmailId) {
        this.logger.log(
          `Email omitted by tenant configuration: ${data.type} to ${data.to}`,
        );
        return;
      }

      await this.logDelivery(
        data,
        DeliveryStatus.SENT,
        undefined,
        resendEmailId,
        trackingCommunicationId,
      );
      this.logger.log(`Email sent to ${data.to}: ${data.subject}`);
    } catch (error) {
      const errorMessage = this.toErrorMessage(error);
      await this.logDelivery(
        data,
        DeliveryStatus.FAILED,
        errorMessage,
        undefined,
        trackingCommunicationId,
      );
      this.logger.error(
        `Failed to send email to ${data.to}: ${errorMessage}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  private async sendViaResend(
    data: SendTrackedEmailData,
    emailConfig: TenantEmailConfig,
  ): Promise<string | null> {
    if (!this.isCommunicationEnabled(data.type, emailConfig)) {
      return null;
    }

    const recipientEmail = data.to.trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
      throw new Error('Correo electrónico de destino inválido');
    }

    if (!this.config.get<string>('RESEND_API_KEY')) {
      throw new Error(
        'Email deshabilitado en entorno local (sin RESEND_API_KEY)',
      );
    }

    const attachment = data.attachment
      ? await this.buildAttachment(data.attachment)
      : undefined;
    const result = await this.resend.emails.send({
      from: this.formatSender(emailConfig.senderName, emailConfig.senderEmail),
      to: recipientEmail,
      subject: data.subject,
      html: renderInstitutionalEmail(data.template, emailConfig),
      replyTo: emailConfig.replyToEmail || undefined,
      attachments: attachment ? [attachment] : undefined,
    });

    if (result.error) {
      throw new Error(result.error.message);
    }

    if (!result.data?.id) {
      throw new Error('Resend no devolvió el identificador del correo');
    }

    return result.data.id;
  }

  private isCommunicationEnabled(
    type: CommunicationType,
    config: {
      enableManualPaymentEmails: boolean;
      enableBoletaEmails: boolean;
      enableReminderEmails: boolean;
    },
  ): boolean {
    switch (type) {
      case CommunicationType.MANUAL_PAYMENT_RECEIPT:
        return config.enableManualPaymentEmails;
      case CommunicationType.BOLETA_EMITTED:
        return config.enableBoletaEmails;
      case CommunicationType.PAYMENT_REMINDER:
        return config.enableReminderEmails;
      default:
        return true;
    }
  }

  private areEmailsEnabled(): boolean {
    const enableEmails = this.config.get<boolean>('ENABLE_EMAILS') as
      | boolean
      | string
      | undefined;

    return enableEmails !== false && enableEmails !== 'false';
  }

  private getSimulationReason(config: TenantEmailConfig): string | null {
    if (!this.areEmailsEnabled()) return 'ENABLE_EMAILS=false';
    if (config.enableAllEmails === false) return 'enableAllEmails=false';
    return null;
  }

  private formatSender(
    senderName: string,
    tenantSenderEmail?: string | null,
  ): string {
    const senderEmail =
      this.extractEmail(tenantSenderEmail) ??
      this.extractEmail(this.from) ??
      'notificaciones@baselogic.cl';
    const safeName = senderName.replace(/[\r\n"]/g, '').trim();

    return safeName ? `"${safeName}" <${senderEmail}>` : senderEmail;
  }

  private extractEmail(value?: string | null): string | null {
    if (!value?.trim()) return null;

    const email = value.match(/<([^>]+)>/)?.[1] ?? value.trim();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
  }

  private async buildAttachment(attachment: {
    fileUrl: string;
    filename: string;
  }) {
    if (isExternalBoletaUrl(attachment.fileUrl)) {
      return {
        filename: attachment.filename,
        path: attachment.fileUrl,
        contentType: 'application/pdf',
      };
    }

    const resolved = await resolveVerifiedLocalBoletaFile(
      attachment.fileUrl,
      this.config.get<string>('UPLOAD_DIR'),
    );
    if (resolved.status !== 'ok') {
      throw new Error(
        resolved.status === 'invalid_path'
          ? 'Ruta de adjunto inválida'
          : 'Archivo de boleta no encontrado en disco',
      );
    }

    return {
      filename: attachment.filename,
      content: await fs.readFile(resolved.filePath),
      contentType: 'application/pdf',
    };
  }

  private async logDelivery(
    data: SendTrackedEmailData,
    status: DeliveryStatus,
    errorMessage?: string,
    resendEmailId?: string,
    trackingCommunicationId?: string,
  ): Promise<void> {
    try {
      if (trackingCommunicationId) {
        await this.communicationsService.updateDelivery(
          trackingCommunicationId,
          {
            status,
            resendEmailId: resendEmailId ?? null,
            errorMessage: errorMessage ?? null,
          },
        );
        return;
      }

      await this.communicationsService.logCommunication({
        recipientEmail: data.to,
        recipientName: data.recipientName,
        type: data.type,
        subject: data.subject,
        status,
        resendEmailId,
        metadata: data.metadata,
        errorMessage,
      });
    } catch (logError) {
      this.logger.error(
        `No fue posible registrar la trazabilidad del correo a ${data.to}: ${this.toErrorMessage(logError)}`,
        logError instanceof Error ? logError.stack : undefined,
      );
    }
  }

  private toErrorMessage(error: unknown): string {
    return error instanceof Error
      ? error.message
      : 'Error de correo desconocido';
  }
}
