import { maskRut, normalizeRutForLookup } from './executive-privacy';

describe('maskRut', () => {
  it('conserva solo los últimos 3 dígitos del cuerpo y el verificador', () => {
    expect(maskRut('12.345.678-5')).toBe('**.***.678-5');
    expect(maskRut('11111111-K')).toBe('**.***.111-K');
    expect(maskRut('7654321k')).toBe('**.***.321-K');
  });

  it('devuelve null sin RUT y no revela cuerpos muy cortos', () => {
    expect(maskRut(null)).toBeNull();
    expect(maskRut('')).toBeNull();
    expect(maskRut('  ')).toBeNull();
    expect(maskRut('12-3')).toBe('**.***.***-3');
  });

  it('nunca incluye el RUT completo', () => {
    const masked = maskRut('18.765.432-1')!;
    expect(masked).not.toContain('18');
    expect(masked).not.toContain('765');
  });
});

describe('normalizeRutForLookup', () => {
  it('replica la columna generada rut_normalized', () => {
    expect(normalizeRutForLookup('12.345.678-k')).toBe('12345678K');
    expect(normalizeRutForLookup(' 1-9 ')).toBe('19');
  });
});
