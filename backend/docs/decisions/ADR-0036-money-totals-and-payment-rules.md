# ADR-0036 Una sola definición de los totales y reglas para registrar pagos

Decisión del 29 de diciembre de 2026. Inicio, Reportes, Conceptos y Dirección calculaban la recaudación con reglas distintas. Mezclaban el año escolar con el año calendario, usaban la hora UTC del servidor y contaban de forma diferente a los alumnos eliminados. Además se podían registrar pagos sin cuota, que no pertenecen a ningún año escolar.

## Dos preguntas distintas

| Medida | Qué responde | Cómo se calcula |
|---|---|---|
| **Cobrado del año escolar** | Cuánto se ha pagado de las cuotas de ese año | `charges.paidAmount` de las cuotas del año, sin importar la fecha del pago |
| **Dinero recibido por mes** | Cuánto entró en cada mes | `payments` vigentes, por el día en que entró cada uno |

Una matrícula 2027 pagada en diciembre de 2026 suma en lo cobrado de 2027 y en el dinero recibido en diciembre de 2026.

`src/common/billing/billing-sql.ts` define ambas y todos los totales las leen de ahí:

- **Emitido:** cuotas de matrículas `ACTIVE` de alumnos no eliminados. De los demás cuenta solo lo que ya pagaron, y no deben nada.
- **Vencido:** saldo de una cuota cuyo vencimiento es anterior a hoy en Chile. El día del vencimiento todavía no está vencida.
- **Matrícula:** cargo con `isEnrollmentFee` o con un concepto de matrícula. Las de 2026 no tienen la marca. La proyección hacia Académico sigue leyendo solo la marca.
- **Pagos sin cuota:** aparecen aparte en `unassignedPayments`. Cuentan en el dinero recibido cuando no se elige un año.

## El día de un pago

La caja guarda el día elegido a las 00:00 UTC. Webpay guarda la hora real. Un pago a las 00:00 UTC exactas pertenece a esa fecha; cualquier otro, a su fecha en Chile. `paymentDay`, `paymentDayRange` y `PAYMENT_DAY` aplican la misma regla en TypeScript, filtros de Prisma y SQL. `civilDay` la aplica en FRONT.

## Reglas para registrar

- Todo pago lleva `chargeId`. El concepto se toma de la cuota, aunque la pantalla envíe otro. Desaparece «Abono libre»: para un adelanto se crea primero la cuota. Pagar más que el saldo de una mensualidad sigue permitido.
- En Setup un pago se puede mover a otra cuota o asociar por primera vez, pero no dejar sin cuota.
- El medio y la fecha de un pago `PORTAL` no se editan (409). La boleta y las notas sí.
- Anular un pago y quitar cuotas guardadas exigen un motivo de 5 a 500 caracteres. `payment_groups` y `charges` guardan `deletionReason`, `deletedById` y `deletedByName`. Los registros anteriores quedan en `null`.

## Contrato

`GET /analytics/dashboard` agrega `collectedRevenue`, `currentMonthIncome` y `unassignedPayments`. `revenueByMonth` cubre los doce meses del año escolar más los meses anteriores o posteriores con pagos; sin año, los últimos doce meses. `yearToDateRevenue` se conserva para el FRONT anterior.

`GET /reports/monthly` incluye en **Ingresos** todo el dinero del período, con el año escolar y el concepto de cada pago y el total al final. El año elegido limita solo **Morosidad Actual**.

`DELETE /payments/groups/:id` exige `{ "reason": "…" }`. `PUT /charges/plan/:studentId` exige `removalReason` cuando el plan pierde cuotas guardadas.

## Publicación

Migración aditiva `20261229230000_void_reasons`: seis columnas opcionales, sin cambios en los datos. Orden: migración, BACK y FRONT seguidos. Mientras FRONT sea el anterior, anular un pago, quitar cuotas y registrar un abono libre responden 400.

Rollback: FRONT y luego BACK. Las imágenes anteriores funcionan con la migración aplicada.

## Pendiente

Los pagos sin cuota ya registrados no se modifican. Los motivos se guardan, pero todavía no hay una pantalla para consultarlos.
