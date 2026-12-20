/**
 * RUT enmascarado (ADR-0031 §3): conserva los últimos 3 dígitos del cuerpo y
 * el dígito verificador, p. ej. `**.***.123-K`. `null` si no hay RUT. El RUT
 * completo nunca sale de BL-002 en este namespace.
 */
export function maskRut(rut: string | null | undefined): string | null {
  if (!rut) return null;
  const clean = rut.replace(/[^0-9Kk]/g, '').toUpperCase();
  if (clean.length < 2) return null;
  const body = clean.slice(0, -1);
  const dv = clean.slice(-1);
  const tail = body.length > 3 ? body.slice(-3) : '***';
  return `**.***.${tail}-${dv}`;
}

/** Normalización idéntica a la columna generada `rut_normalized`. */
export function normalizeRutForLookup(rut: string): string {
  return rut.replace(/[^0-9Kk]/g, '').toUpperCase();
}
