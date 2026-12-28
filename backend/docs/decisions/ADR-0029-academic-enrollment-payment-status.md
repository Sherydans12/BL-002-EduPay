# ADR-0029 Consulta del pago de matrícula por Académico

Decisión del 27 de noviembre de 2026. BL-002 acredita la matrícula de acuerdo con el saldo del cargo. Una eventual anulación se deriva a revisión académica con el acceso vigente.

`POST /api/integrations/academic-financial-projection/enrollment-payment-status` acepta `{ enrollmentIds: string[] }` con hasta 100 IDs canónicos y devuelve `{ data: { observedAt, items: [{ enrollmentId, state }] } }`. Cada elemento corresponde al colegio autorizado por la credencial S2S y el mapping de tenant. Devuelve `PAID` para un único cargo de matrícula vigente totalmente cubierto, `DUE` para un cargo identificado pendiente, parcial o cancelado, y `UNKNOWN` cuando carece de cargo identificado o hay varios vigentes. Las matrículas sin vínculo canónico se omiten. El timestamp corresponde a la observación de la base de datos.

La emisión por año identifica los cargos nuevos de matrícula en el momento de crearlos. El saldo vigente unifica los caminos actuales de Webpay, pago manual y anulación sin duplicar su contabilidad. Para cargos históricos se conserva el estado previo hasta reconciliar el concepto y su vínculo. El dato viaja desde BL-002 hacia el consumidor académico mediante esta consulta. Los esquemas y las bases siguen bajo sus dueños respectivos.

**Actualización del 28 de diciembre de 2026:** una matrícula vinculada a la promoción «Año completo por adelantado» responde `PAID` aunque su monto sea 0 ([ADR-0034](ADR-0034-annual-prepayment.md)). El contrato no cambia de forma.
