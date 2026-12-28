import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { EXECUTIVE_MAX_SEARCH_TOKENS } from './executive.constants';

/**
 * Plantillas SQL parametrizadas del namespace ejecutivo. Todo valor variable
 * entra como parámetro (`Prisma.sql`); los fragmentos solo contienen texto
 * estático. Convención de alias: charges = c, enrollments = e, students = s.
 */

/**
 * Fecha civil de "hoy" en Chile para el instante inyectado (ADR-0031 §2).
 * Equivale a `(now() AT TIME ZONE 'America/Santiago')::date`, con el instante
 * del reloj inyectable en lugar de now() para que las pruebas lo controlen.
 */
export function todayInChile(asOf: Date): Prisma.Sql {
  return Prisma.sql`((${asOf.toISOString()}::timestamptz) AT TIME ZONE 'America/Santiago')::date`;
}

/**
 * Predicado ÚNICO de morosidad canónica sobre `charges c`. "dueDate" es
 * `timestamp without time zone` (medianoche del día civil): NUNCA se le aplica
 * AT TIME ZONE; solo se castea a date.
 */
export function overdueCharge(asOf: Date): Prisma.Sql {
  return Prisma.sql`(
    c."deletedAt" IS NULL
    AND c.status NOT IN ('CANCELLED', 'PAID')
    AND c."dueDate"::date < ${todayInChile(asOf)}
    AND (c.amount - c."paidAmount") > 0
  )`;
}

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

/**
 * Dinero del año (ADR-0031, ADR-0032). Suma a `yearCharges` lo ya pagado por
 * alumnos dados de baja: el ingreso ocurrió aunque la matrícula sea INACTIVE.
 * Se usa con `BILLED_AMOUNT`, para que su saldo impago no cuente.
 */
export function yearRevenueCharges(
  tenantId: string,
  academicYearId: number,
): Prisma.Sql {
  return Prisma.sql`
    FROM charges c
    JOIN enrollments e ON e.id = c."enrollmentId" AND e."tenantId" = c."tenantId"
    JOIN students s ON s.id = e."studentId" AND s."tenantId" = e."tenantId" AND s."deletedAt" IS NULL
    WHERE c."tenantId" = ${tenantId}
      AND e."academicYearId" = ${academicYearId}
      AND (e.status = 'ACTIVE' OR c."paidAmount" > 0)
      AND c."deletedAt" IS NULL`;
}

/** Monto emitido de un cargo; de una matrícula de baja, solo lo pagado. */
export const BILLED_AMOUNT = Prisma.sql`(CASE WHEN e.status = 'ACTIVE' THEN c.amount ELSE c."paidAmount" END)`;

/** Pagos vigentes del año, incluidos los de alumnos dados de baja. */
export function yearPayments(
  tenantId: string,
  academicYearId: number,
): Prisma.Sql {
  return Prisma.sql`
    FROM payments p
    JOIN charges c ON c.id = p."chargeId" AND c."tenantId" = p."tenantId"
    JOIN enrollments e ON e.id = c."enrollmentId" AND e."tenantId" = c."tenantId"
    JOIN students s ON s.id = e."studentId" AND s."tenantId" = e."tenantId" AND s."deletedAt" IS NULL
    LEFT JOIN payment_groups g ON g.id = p."paymentGroupId"
    WHERE p."tenantId" = ${tenantId}
      AND e."academicYearId" = ${academicYearId}
      AND p."deletedAt" IS NULL
      AND (p."paymentGroupId" IS NULL OR g."deletedAt" IS NULL)`;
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
