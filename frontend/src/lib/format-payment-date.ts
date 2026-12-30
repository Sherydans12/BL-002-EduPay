import { civilDay } from "./chile-date";

/** Muestra el día de un pago o vencimiento, según `civilDay`. */
export function formatPaymentDate(
  value: string | Date,
  options?: Intl.DateTimeFormatOptions,
): string {
  return new Date(`${civilDay(value)}T00:00:00.000Z`).toLocaleDateString(
    "es-CL",
    { ...options, timeZone: "UTC" },
  );
}
