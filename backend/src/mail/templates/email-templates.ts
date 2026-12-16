export const EMAIL_TEMPLATE_TYPES = [
  'MANUAL_PAYMENT',
  'BOLETA',
  'REMINDER',
  'CONSOLIDATED_REMINDER',
  'CUSTOM',
] as const;

export type EmailTemplateType = (typeof EMAIL_TEMPLATE_TYPES)[number];

export type EmailTemplate = {
  title: string;
  body: string;
};

const conquistadoresTenantId = 'colegio-conquistadores';
const schoolName = 'Colegio Conquistadores';
const schoolWebsite = 'https://www.colegioconquistadores.com/';
const schoolCrest =
  'https://portal.edupay.baselogic.cl/login/colegio-emblema.png';
const navy = '#14234f';
const gold = '#e6b83f';
const bodyFont = 'Arial, Helvetica, sans-serif';

export function renderInstitutionalEmail(
  { title, body }: EmailTemplate,
  {
    tenantId,
    emailFooter,
  }: { tenantId?: string; emailFooter?: string | null } = {},
): string {
  const isConquistadores = tenantId === conquistadoresTenantId;
  const accent = isConquistadores ? gold : '#cbd5e1';
  const institution = isConquistadores ? schoolName : '';
  const optionalFooter = emailFooter?.trim();

  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}</title>
  </head>
  <body style="margin:0; padding:0; background-color:#eff2f7;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#eff2f7" style="width:100%;">
      <tr>
        <td align="center" style="padding:24px 12px;">
          <!--[if mso]><table role="presentation" width="600" align="center" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#ffffff" style="width:100%; max-width:600px; border:1px solid #dce1eb; font-family:${bodyFont}; color:#202b43;">
            <tr>
              <td bgcolor="${navy}" style="padding:24px; border-top:4px solid ${accent}; background-color:${navy}; color:#ffffff;">
                ${institution ? `<p style="margin:0 0 10px; color:#f2e6bf; font-size:14px; line-height:20px; font-weight:bold;">${institution}</p>` : ''}
                <h1 style="margin:0; color:#ffffff; font-size:24px; line-height:30px; font-weight:bold; overflow-wrap:anywhere;">${escapeHtml(title)}</h1>
              </td>
            </tr>
            <tr>
              <td style="padding:24px; font-size:16px; line-height:25px; overflow-wrap:anywhere;">
                ${body}
              </td>
            </tr>
            <tr>
              <td bgcolor="#f7f8fb" style="padding:20px 24px; border-top:1px solid #dce1eb; background-color:#f7f8fb;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    ${
                      isConquistadores
                        ? `<td width="64" valign="middle" style="width:64px; padding-right:14px;">
                      <img src="${schoolCrest}" alt="Escudo de Colegio Conquistadores" width="64" height="64" style="display:block; width:64px; height:64px; color:${navy}; font-size:10px; line-height:12px;" />
                    </td>`
                        : ''
                    }
                    <td valign="middle" style="font-family:${bodyFont}; color:${navy}; font-size:14px; line-height:20px;">
                      <strong>Equipo de Administración</strong>
                      ${institution ? `<br />${institution}<br /><a href="${schoolWebsite}" style="color:#1d2f70; text-decoration:underline;">Sitio web del colegio</a>` : ''}
                    </td>
                  </tr>
                </table>
                ${optionalFooter ? `<div style="margin-top:14px; font-family:${bodyFont}; color:#45536c; font-size:13px; line-height:20px;">${optionalFooter}</div>` : ''}
              </td>
            </tr>
          </table>
          <!--[if mso]></td></tr></table><![endif]-->
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function greeting(recipientName?: string) {
  return recipientName
    ? `Estimada/o <strong>${escapeHtml(recipientName)}</strong>,`
    : 'Estimada familia,';
}

function detailTable(rows: Array<[label: string, value: string]>) {
  return `<table width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%; margin-top:16px; border-collapse:collapse; border:1px solid #dce1eb; font-size:14px; line-height:20px;">
    ${rows
      .map(
        ([label, value]) => `<tr>
      <th scope="row" align="left" bgcolor="#f0f3f8" style="padding:9px 12px; border-bottom:1px solid #dce1eb; color:${navy};">${label}</th>
      <td style="padding:9px 12px; border-bottom:1px solid #dce1eb;">${escapeHtml(value)}</td>
    </tr>`,
      )
      .join('')}
  </table>`;
}

export function renderPaymentConfirmationTemplate({
  recipientName,
  studentName,
  formattedAmount,
  formattedDate,
}: {
  recipientName?: string;
  studentName: string;
  formattedAmount: string;
  formattedDate: string;
}): EmailTemplate {
  return {
    title: 'Comprobante de pago',
    body: `<p style="margin:0 0 12px;">${greeting(recipientName)}</p>
      <p style="margin:0;">Confirmamos que se registró el siguiente pago.</p>
      ${detailTable([
        ['Estudiante', studentName],
        ['Monto pagado', formattedAmount],
        ['Fecha de pago', formattedDate],
      ])}`,
  };
}

export function renderBoletaTemplate({
  recipientName,
  studentName,
  boletaNumber,
}: {
  recipientName?: string;
  studentName: string;
  boletaNumber?: string | null;
}): EmailTemplate {
  const numberLabel = boletaNumber ? ` N° ${escapeHtml(boletaNumber)}` : '';
  return {
    title: 'Su boleta de pago está lista',
    body: `<p style="margin:0 0 12px;">${greeting(recipientName)}</p>
      <p style="margin:0;">Adjuntamos la boleta${numberLabel} asociada al pago de <strong>${escapeHtml(studentName)}</strong>.</p>`,
  };
}

export function renderReminderTemplate({
  recipientName,
  studentName,
  conceptName,
  formattedAmount,
  formattedDueDate,
}: {
  recipientName?: string;
  studentName: string;
  conceptName: string;
  formattedAmount: string;
  formattedDueDate?: string | null;
}): EmailTemplate {
  const rows: Array<[string, string]> = [
    ['Estudiante', studentName],
    ['Concepto', conceptName],
    ['Monto pendiente', formattedAmount],
  ];
  if (formattedDueDate) rows.push(['Vencimiento', formattedDueDate]);

  return {
    title: 'Recordatorio de pago',
    body: `<p style="margin:0 0 12px;">${greeting(recipientName)}</p>
      <p style="margin:0;">Le recordamos que el siguiente pago figura pendiente.</p>
      ${detailTable(rows)}
      <p style="margin:16px 0 0; color:#45536c; font-size:14px;">Si ya realizó el pago, puede desestimar este aviso.</p>`,
  };
}

export type ConsolidatedReminderCharge = {
  conceptName: string;
  formattedAmount: string;
  formattedDueDate?: string;
};

export function renderConsolidatedReminderTemplate({
  recipientName,
  studentName,
  courseName,
  totalFormattedAmount,
  charges,
  paymentPortalUrl,
}: {
  recipientName?: string;
  studentName: string;
  courseName?: string;
  totalFormattedAmount: string;
  charges: ConsolidatedReminderCharge[];
  paymentPortalUrl?: string;
}): EmailTemplate {
  const chargeRows = charges
    .map(
      (charge) => `<tr>
    <td style="padding:9px 8px; border-bottom:1px solid #dce1eb;">
      ${escapeHtml(charge.conceptName)}
      ${charge.formattedDueDate ? `<br /><span style="font-size:13px; color:#45536c;">Vence el ${escapeHtml(charge.formattedDueDate)}</span>` : ''}
    </td>
    <td align="right" valign="top" style="padding:9px 8px; border-bottom:1px solid #dce1eb; font-weight:bold; white-space:nowrap;">${escapeHtml(charge.formattedAmount)}</td>
  </tr>`,
    )
    .join('');
  const portalLink = safeHttpUrl(paymentPortalUrl);

  return {
    title: 'Estado de pagos pendientes',
    body: `<p style="margin:0 0 12px;">${greeting(recipientName)}</p>
      <p style="margin:0 0 16px;">El siguiente es el detalle de cuotas pendientes de <strong>${escapeHtml(studentName)}</strong>${courseName ? ` (${escapeHtml(courseName)})` : ''}.</p>
      <table width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%; border-collapse:collapse; border:1px solid #dce1eb; font-size:14px; line-height:20px;">
        <thead>
          <tr bgcolor="#f0f3f8" style="color:${navy};">
            <th scope="col" align="left" style="padding:9px 8px;">Concepto</th>
            <th scope="col" align="right" style="padding:9px 8px;">Monto</th>
          </tr>
        </thead>
        <tbody>${chargeRows}</tbody>
        <tfoot>
          <tr bgcolor="#f0f3f8" style="color:${navy};">
            <th scope="row" align="left" style="padding:10px 8px;">Total pendiente</th>
            <td align="right" style="padding:10px 8px; font-weight:bold; white-space:nowrap;">${escapeHtml(totalFormattedAmount)}</td>
          </tr>
        </tfoot>
      </table>
      ${
        portalLink
          ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin-top:20px;">
        <tr><td bgcolor="${navy}" style="padding:10px 16px; border-radius:4px;">
          <a href="${escapeHtml(portalLink)}" style="display:inline-block; color:#ffffff; font-size:14px; font-weight:bold; text-decoration:none;">Ir al Portal de Pagos</a>
        </td></tr>
      </table>`
          : ''
      }
      <p style="margin:16px 0 0; color:#45536c; font-size:14px;">Si pagó por transferencia o en secretaría, puede enviarnos el comprobante. Si el pago ya está reflejado, puede desestimar este aviso.</p>`,
  };
}

export function renderCustomMessageTemplate({
  recipientName,
  studentName,
  courseName,
  subject,
  message,
}: {
  recipientName?: string;
  studentName?: string;
  courseName?: string;
  subject: string;
  message: string;
}): EmailTemplate {
  return {
    title: subject,
    body: `<p style="margin:0 0 12px;">${greeting(recipientName)}</p>
      ${studentName ? `<p style="margin:0 0 12px; color:#45536c; font-size:14px;"><strong>Estudiante</strong> · ${escapeHtml(studentName)}${courseName ? ` · ${escapeHtml(courseName)}` : ''}</p>` : ''}
      <div>${escapeHtml(message).replace(/\r?\n/g, '<br />')}</div>`,
  };
}

export function renderEmailTemplatePreview(type: EmailTemplateType): string {
  const sample = {
    recipientName: 'María Pérez',
    studentName: 'Antonia González',
  };
  const sampleReminder = {
    conceptName: 'Mensualidad de diciembre',
    formattedAmount: '$240.000',
    formattedDueDate: '18/12/2026',
  };
  const templates: Record<EmailTemplateType, () => EmailTemplate> = {
    MANUAL_PAYMENT: () =>
      renderPaymentConfirmationTemplate({
        ...sample,
        formattedAmount: '$240.000',
        formattedDate: '16 de diciembre de 2026',
      }),
    BOLETA: () => renderBoletaTemplate({ ...sample, boletaNumber: '12345' }),
    REMINDER: () => renderReminderTemplate({ ...sample, ...sampleReminder }),
    CONSOLIDATED_REMINDER: () =>
      renderConsolidatedReminderTemplate({
        ...sample,
        courseName: '5° Básico',
        totalFormattedAmount: '$480.000',
        charges: [
          sampleReminder,
          { ...sampleReminder, conceptName: 'Matrícula 2027' },
        ],
        paymentPortalUrl: 'https://portal.edupay.baselogic.cl/',
      }),
    CUSTOM: () =>
      renderCustomMessageTemplate({
        ...sample,
        subject: 'Matrícula 2027',
        message:
          'Les recordamos que el plazo para pagar la matrícula 2027 vence el viernes 18 de diciembre.\n\nPueden revisar el estado de su matrícula en el Portal de Pagos.',
      }),
  };

  return renderInstitutionalEmail(templates[type](), {
    tenantId: conquistadoresTenantId,
  });
}

function safeHttpUrl(value?: string): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
  } catch {
    return undefined;
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
