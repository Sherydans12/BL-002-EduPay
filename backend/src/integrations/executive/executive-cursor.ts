import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';

/**
 * Cursor opaco (base64url de JSON) con la tupla de orden determinista. No
 * lleva tenant ni datos personales; cada consulta filtra por tenant aunque el
 * cursor sea ajeno. `f` fija el cursor a los filtros/orden con que se emitió.
 */
type CursorEnvelope = { v: 1; f: string; s: string | number; i: number };

export type DecodedCursor<T extends string | number> = { sort: T; id: number };

export function filterFingerprint(filters: Record<string, unknown>): string {
  const canonical = JSON.stringify(
    Object.keys(filters)
      .sort()
      .map((key) => [key, filters[key] ?? null]),
  );
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

export function encodeCursor(
  fingerprint: string,
  sort: string | number,
  id: number,
): string {
  const envelope: CursorEnvelope = { v: 1, f: fingerprint, s: sort, i: id };
  return Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url');
}

function invalidCursor(): BadRequestException {
  return new BadRequestException({
    code: 'EXECUTIVE_INVALID_CURSOR',
    message: 'El cursor es inválido para esta consulta.',
  });
}

export function decodeCursor<T extends string | number>(
  raw: string | undefined,
  fingerprint: string,
  validateSort: (value: unknown) => value is T,
): DecodedCursor<T> | null {
  if (raw === undefined) return null;
  if (raw.length === 0 || raw.length > 512 || !/^[A-Za-z0-9_-]+$/.test(raw)) {
    throw invalidCursor();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  if (!parsed || typeof parsed !== 'object') throw invalidCursor();
  const envelope = parsed as Record<string, unknown>;
  const keys = Object.keys(envelope).sort().join(',');
  if (
    keys !== 'f,i,s,v' ||
    envelope.v !== 1 ||
    envelope.f !== fingerprint ||
    !Number.isSafeInteger(envelope.i) ||
    (envelope.i as number) < 0 ||
    !validateSort(envelope.s)
  ) {
    throw invalidCursor();
  }
  return { sort: envelope.s, id: envelope.i as number };
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const isIsoTimestamp = (value: unknown): value is string =>
  typeof value === 'string' &&
  ISO_TIMESTAMP.test(value) &&
  !Number.isNaN(Date.parse(value));

export const isCalendarDate = (value: unknown): value is string =>
  typeof value === 'string' &&
  CALENDAR_DATE.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

export const isNonNegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export const isBoundedText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 255;
