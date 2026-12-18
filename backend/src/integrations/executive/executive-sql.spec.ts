import { BadRequestException } from '@nestjs/common';
import {
  decodeCursor,
  encodeCursor,
  filterFingerprint,
  isBoundedText,
  isCalendarDate,
  isNonNegativeInteger,
} from './executive-cursor';
import {
  escapeLike,
  overdueCharge,
  parseSearchTokens,
  todayInChile,
} from './executive-sql';

describe('predicado de morosidad canónica', () => {
  const asOf = new Date('2026-12-19T03:05:00Z');
  const sql = overdueCharge(asOf).sql.replace(/\s+/g, ' ');

  it('compara la fecha de vencimiento con el día civil de Chile', () => {
    expect(sql).toContain(`c."dueDate"::date < ((`);
    expect(sql).toContain(`AT TIME ZONE 'America/Santiago')::date`);
    expect(sql).toContain(`c.status NOT IN ('CANCELLED', 'PAID')`);
    expect(sql).toContain(`c."deletedAt" IS NULL`);
    expect(sql).toContain(`(c.amount - c."paidAmount") > 0`);
  });

  it('NUNCA aplica AT TIME ZONE sobre "dueDate"', () => {
    expect(sql).not.toMatch(/"dueDate"\s+AT TIME ZONE/i);
    expect(sql).not.toMatch(/"dueDate"::date\s+AT TIME ZONE/i);
    expect(sql).not.toMatch(/AT TIME ZONE[^)]*"dueDate"/i);
  });

  it('entrega el instante como parámetro y no lo concatena', () => {
    expect(overdueCharge(asOf).values).toEqual(['2026-12-19T03:05:00.000Z']);
    expect(sql).not.toContain('2026-12-19');
    expect(todayInChile(asOf).values).toEqual(['2026-12-19T03:05:00.000Z']);
  });
});

describe('búsqueda tokenizada', () => {
  it('normaliza espacios y devuelve hasta 6 tokens', () => {
    expect(parseSearchTokens('  ana   pérez ')).toEqual(['ana', 'pérez']);
    expect(parseSearchTokens(undefined)).toEqual([]);
    expect(parseSearchTokens('a b c d e f')).toHaveLength(6);
  });

  it('rechaza más de 6 tokens con 400', () => {
    expect(() => parseSearchTokens('a b c d e f g')).toThrow(
      BadRequestException,
    );
  });

  it('escapa los comodines de LIKE', () => {
    expect(escapeLike('100%_\\')).toBe('100\\%\\_\\\\');
  });
});

describe('cursor opaco', () => {
  const fingerprint = filterFingerprint({ kind: 'x', year: 'y' });

  it('hace ida y vuelta de la tupla de orden', () => {
    const raw = encodeCursor(fingerprint, 'Ana', 7);
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(raw, fingerprint, isBoundedText)).toEqual({
      sort: 'Ana',
      id: 7,
    });
    expect(
      decodeCursor(
        encodeCursor(fingerprint, 12345, 3),
        fingerprint,
        (v): v is number => isNonNegativeInteger(v),
      ),
    ).toEqual({ sort: 12345, id: 3 });
  });

  it('no depende del orden de las claves del filtro', () => {
    expect(filterFingerprint({ a: 1, b: 2 })).toBe(
      filterFingerprint({ b: 2, a: 1 }),
    );
  });

  it.each([
    ['filtros distintos', () => encodeCursor('otro', 'A', 1)],
    ['basura', () => '@@@'],
    ['no JSON', () => Buffer.from('hola').toString('base64url')],
    [
      'sin id',
      () =>
        Buffer.from(JSON.stringify({ v: 1, f: fingerprint, s: 'A' })).toString(
          'base64url',
        ),
    ],
    ['id negativo', () => encodeCursor(fingerprint, 'A', -1)],
    [
      'clave extra',
      () =>
        Buffer.from(
          JSON.stringify({ v: 1, f: fingerprint, s: 'A', i: 1, x: 1 }),
        ).toString('base64url'),
    ],
    [
      'versión desconocida',
      () =>
        Buffer.from(
          JSON.stringify({ v: 2, f: fingerprint, s: 'A', i: 1 }),
        ).toString('base64url'),
    ],
    ['demasiado largo', () => 'A'.repeat(600)],
  ])('rechaza con 400: %s', (_label, make) => {
    expect(() => decodeCursor(make(), fingerprint, isBoundedText)).toThrow(
      BadRequestException,
    );
  });

  it('valida el tipo del valor de orden', () => {
    const date = encodeCursor(fingerprint, '2026-12-19', 1);
    expect(
      decodeCursor(date, fingerprint, (v): v is string => isCalendarDate(v)),
    ).toEqual({
      sort: '2026-12-19',
      id: 1,
    });
    expect(() =>
      decodeCursor(
        encodeCursor(fingerprint, '2026-13-45', 1),
        fingerprint,
        (v): v is string => isCalendarDate(v),
      ),
    ).toThrow(BadRequestException);
    expect(() =>
      decodeCursor(date, fingerprint, (v): v is number =>
        isNonNegativeInteger(v),
      ),
    ).toThrow(BadRequestException);
  });
});
