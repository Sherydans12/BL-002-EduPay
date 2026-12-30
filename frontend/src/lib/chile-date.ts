const chileDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Santiago",
});

/** Suma días a una fecha YYYY-MM-DD. */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Fecha de hoy en Chile (YYYY-MM-DD), también después de las 21:00. */
export function todayInChile(now = new Date()): string {
  return chileDate.format(now);
}

/** Primer día de la semana (lunes), del mes o del año de `today`. */
export function periodStart(
  period: "week" | "month" | "year",
  today = todayInChile(),
): string {
  if (period === "month") return `${today.slice(0, 7)}-01`;
  if (period === "year") return `${today.slice(0, 4)}-01-01`;
  const weekday = new Date(`${today}T00:00:00.000Z`).getUTCDay();
  return addDays(today, -((weekday + 6) % 7));
}

/**
 * Día de un pago o vencimiento. La caja guarda el día elegido a las 00:00 UTC;
 * Webpay guarda la hora real, que vale por su día en Chile.
 */
export function civilDay(value: string | Date): string {
  const date = new Date(value);
  return date.getTime() % 86_400_000 === 0
    ? date.toISOString().slice(0, 10)
    : chileDate.format(date);
}
