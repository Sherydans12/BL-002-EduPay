/**
 * Muestra una fecha de pago o de vencimiento tal como se eligió (YYYY-MM-DD).
 * En BD/API viene como instante UTC 00:00 de ese día; formatear en UTC evita
 * que en Chile (UTC-3/4) aparezca el día anterior con toLocaleDateString local.
 */
export function formatPaymentDate(
  value: string | Date,
  options?: Intl.DateTimeFormatOptions,
): string {
  const d = typeof value === "string" ? new Date(value) : value;
  return d.toLocaleDateString("es-CL", { ...options, timeZone: "UTC" });
}
