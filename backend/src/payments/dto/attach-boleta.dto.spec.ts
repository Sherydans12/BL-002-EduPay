import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AttachBoletaDto } from './attach-boleta.dto';

async function validateAttachDto(body: Record<string, unknown>) {
  const dto = plainToInstance(AttachBoletaDto, body);
  return validate(dto);
}

describe('AttachBoletaDto', () => {
  it('acepta URL externa HTTPS a un PDF', async () => {
    const errors = await validateAttachDto({
      boletaFileUrl:
        'https://archivos.ejemplo.cl/boletas/BOL-00587.pdf?token=abc',
    });
    expect(errors).toHaveLength(0);
  });

  it('acepta URL externa HTTP a un PDF', async () => {
    const errors = await validateAttachDto({
      boletaFileUrl: 'http://archivos.ejemplo.cl/boletas/BOL-00587.pdf',
    });
    expect(errors).toHaveLength(0);
  });

  it('acepta una ruta local /uploads/<archivo>.pdf válida', async () => {
    const errors = await validateAttachDto({
      boletaFileUrl: '/uploads/550e8400-e29b-41d4-a716-446655440000.pdf',
    });
    expect(errors).toHaveLength(0);
  });

  it.each([
    '/uploads/../secret.pdf',
    '/uploads/../../etc/passwd.pdf',
    '/uploads/sub/boleta.pdf',
    '/uploads/..\\secret.pdf',
    'file:///etc/passwd.pdf',
  ])('rechaza rutas con traversal o formato no permitido: %s', async (url) => {
    const errors = await validateAttachDto({ boletaFileUrl: url });
    expect(errors.length).toBeGreaterThan(0);
  });
});
