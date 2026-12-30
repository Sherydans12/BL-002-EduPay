import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
export { overdueCharge, todayInChile } from '../../common/billing/billing-sql';
import { EXECUTIVE_MAX_SEARCH_TOKENS } from './executive.constants';

/**
 * Plantillas SQL parametrizadas del namespace ejecutivo. Todo valor variable
 * entra como parámetro (`Prisma.sql`); los fragmentos solo contienen texto
 * estático. Convención de alias: charges = c, enrollments = e, students = s.
 */

/** Monto moroso de un cargo; solo es válido dentro de `FILTER (WHERE overdueCharge)`. */
export const OVERDUE_AMOUNT = Prisma.sql`(c.amount - c."paidAmount")`;

/**
 * Cargos del año: matrículas ACTIVE de alumnos no eliminados. Termina en
 * WHERE; los llamadores agregan `AND ...`. Filtra siempre por tenant explícito.
 */
export function yearCharges(
  tenantId: string,
  academicYearId: number,
): Prisma.Sql {
  return Prisma.sql`
    FROM charges c
    JOIN enrollments e ON e.id = c."enrollmentId" AND e."tenantId" = c."tenantId"
    JOIN students s ON s.id = e."studentId" AND s."tenantId" = e."tenantId" AND s."deletedAt" IS NULL
    WHERE c."tenantId" = ${tenantId}
      AND e."academicYearId" = ${academicYearId}
      AND e.status = 'ACTIVE'
      AND c."deletedAt" IS NULL`;
}

/** Escapa los comodines de LIKE para que el usuario no controle el patrón. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** Tokens AND de búsqueda; más de 6 es un error del cliente (400). */
export function parseSearchTokens(search: string | undefined): string[] {
  const trimmed = search?.trim();
  if (!trimmed) return [];
  const tokens = trimmed.split(/\s+/);
  if (tokens.length > EXECUTIVE_MAX_SEARCH_TOKENS) {
    throw new BadRequestException({
      code: 'EXECUTIVE_SEARCH_TOO_MANY_TOKENS',
      message: `La búsqueda admite como máximo ${EXECUTIVE_MAX_SEARCH_TOKENS} palabras.`,
    });
  }
  return tokens;
}

/** Fecha civil (YYYY-MM-DD) de una columna `date`/`timestamp` de BL-002. */
export function toCalendarDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}
