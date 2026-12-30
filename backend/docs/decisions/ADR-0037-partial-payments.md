# ADR-0037 Abonos parciales en caja

Decisión del 30 de diciembre de 2026. Algunos apoderados pagan una parte de su deuda, siempre en el colegio. La caja ya permitía escribir un monto menor en cada cuota, pero había que repartirlo a mano, la cuota vencida dejaba de verse como vencida y el proceso diario volvía a enviar el aviso de mora.

## Dónde se puede abonar

Solo en caja. Webpay y el Portal cobran siempre el saldo completo de cada cuota; BL-002 rechaza una sincronización del Portal por otro monto. El Portal muestra lo abonado y cobra el saldo.

## Reparto

En **Registrar Pago → Pago general**, el operador escribe el **Monto recibido** y la pantalla lo reparte entre las cuotas pendientes de los alumnos agregados al cobro, de la que vence antes a la que vence después. La última puede quedar con saldo. Se puede corregir antes de guardar, y no se registra mientras el reparto no sume lo recibido. Si sobra dinero, la pantalla lo avisa: no se guarda como pago sin cuota ([ADR-0036](ADR-0036-money-totals-and-payment-rules.md)).

El reparto es una ayuda de la pantalla (`frontend/src/lib/payment-allocation.ts`). El contrato de `POST /payments/batch` no cambia: recibe una línea por cuota y el backend valida cada saldo con los bloqueos de [ADR-0033](ADR-0033-single-payment-per-charge.md).

## Estado de la cuota

`src/charges/charge-status.ts` es la única definición del estado después de registrar, mover o anular un pago:

| Situación | Estado |
|---|---|
| Anulada | `CANCELLED`, no cambia |
| Pagada completa | `PAID` |
| Estaba `OVERDUE` y sigue vencida con saldo | `OVERDUE` |
| Con abono | `PARTIALLY_PAID` |
| Sin pagos | `PENDING` |

`OVERDUE` significa que la mora ya se procesó. El proceso de las 08:00 solo toma cuotas que aún no están en ese estado, así que un abono no provoca otro aviso automático. Si una cuota con abono vence por primera vez, recibe su único aviso con el saldo nuevo. Los recordatorios que envía una persona desde Comunicaciones no cambian.

Las pantallas combinan el estado con `paidAmount`: Pagos y Dirección muestran **Vencida con abono**. Pagos muestra lo abonado y el saldo. Dirección y el Portal muestran lo abonado junto al saldo.

## Publicación

Sin migración ni variables nuevas. BACK y luego FRONT. Portal y Dirección pueden publicarse antes o después. Rollback: FRONT y luego BACK; con el BACK anterior, un abono a una cuota vencida vuelve a dejarla en `PARTIALLY_PAID`.
