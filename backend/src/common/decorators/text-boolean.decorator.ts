import { Transform } from 'class-transformer';

/**
 * Boolean sent as text in a form or query string. It reads the original field:
 * the global pipe converts implicitly first, and that turns "false" into true.
 * Anything else stays as sent, so `@IsBoolean()` rejects it.
 */
export const TextBoolean = () =>
  Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
    const sent = obj[key];
    if (sent == null || sent === '') return undefined;
    if (sent === true || sent === 'true') return true;
    if (sent === false || sent === 'false') return false;
    return sent;
  });
