import {
  EMAIL_TEMPLATE_TYPES,
  renderEmailTemplatePreview,
  renderInstitutionalEmail,
  renderReminderTemplate,
} from './email-templates';

describe('email templates', () => {
  it.each(EMAIL_TEMPLATE_TYPES)(
    'genera una vista previa completa para %s',
    (type) => {
      const html = renderEmailTemplatePreview(type);

      expect(html).toContain('<!doctype html>');
      expect(html).toContain('Antonia González');
      expect(html).toContain('Equipo de Administración');
      expect(html).toContain('Colegio Conquistadores');
      expect(html).toContain(
        'https://portal.edupay.baselogic.cl/login/colegio-emblema.png',
      );
    },
  );

  it('escapa los valores interpolados en las plantillas', () => {
    const html = renderReminderTemplate({
      recipientName: '<María>',
      studentName: 'Ana',
      conceptName: '<script>',
      formattedAmount: '$45.000',
    });

    expect(html.body).toContain('&lt;María&gt;');
    expect(html.body).toContain('&lt;script&gt;');
  });

  it('incluye el pie configurado en la firma institucional', () => {
    const html = renderInstitutionalEmail(
      { title: 'Recordatorio', body: '<p>Su pago está pendiente.</p>' },
      {
        tenantId: 'colegio-conquistadores',
        emailFooter: '<strong>Horario de atención</strong>',
      },
    );

    expect(html).toContain('<strong>Horario de atención</strong>');
    expect(html.indexOf('Equipo de Administración')).toBeLessThan(
      html.indexOf('Horario de atención'),
    );
  });

  it('mantiene una firma neutra para otros colegios', () => {
    const html = renderInstitutionalEmail(
      { title: 'Recordatorio', body: '<p>Su pago está pendiente.</p>' },
      { tenantId: 'otro-colegio' },
    );

    expect(html).toContain('Equipo de Administración');
    expect(html).not.toContain('Colegio Conquistadores');
    expect(html).not.toContain('colegio-emblema.png');
  });
});
