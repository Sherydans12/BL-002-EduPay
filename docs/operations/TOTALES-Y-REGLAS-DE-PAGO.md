# Cómo leer los totales y registrar pagos

## Dos cifras que no son la misma

- **Cobrado del año** (Inicio, Conceptos, Reportes): lo pagado de las cuotas de ese año escolar, aunque el pago haya entrado antes. Sirve para saber cuánto falta por cobrar.
- **Dinero recibido por mes** (Inicio): lo que entró cada mes. Sirve para comparar con el banco.

Ejemplo: una matrícula 2027 pagada el 20 de diciembre de 2026 suma en **Cobrado del año 2027** y en el dinero recibido en diciembre de 2026.

**Recibido este mes** muestra los pagos del año elegido y, debajo, la suma de todos los años cuando es distinta. **Descargar Cierre Mes** trae todo el dinero del mes, con el año escolar y el concepto de cada pago.

Una cuota está vencida desde el día siguiente a su vencimiento.

## Registrar un pago

Todo pago corresponde a una cuota. Si la familia adelanta dinero para algo que aún no tiene cuota, usa **Crear una cuota** en Registrar Pago, guárdala en Setup Financiero y luego registra el pago. Ya no existe **Abono libre**.

Los pagos antiguos sin cuota aparecen en amarillo en **Setup Financiero**, dentro del plan del alumno. Antes de asociar uno, comprueba que no sea copia de otro ya registrado: al asociarlo cuenta como dinero cobrado.

## Recibir un abono

Los abonos se reciben solo en el colegio. El Portal cobra siempre el saldo completo de la cuota.

1. En **Registrar Pago → Pago general** busca al alumno. Si el dinero es también para sus hermanos, agrégalos.
2. Escribe lo que entregó el apoderado en **Monto recibido**. Se reparte desde la cuota más antigua, y la pantalla dice cuál queda con saldo.
3. Si acordaron otra cosa, cambia el monto de cada cuota. El reparto debe sumar lo recibido.
4. Registra el pago. El comprobante indica el saldo de la cuota abonada.

**Efectivo entregado** sirve solo para calcular el vuelto.

Una cuota vencida con un abono sigue vencida por el saldo. Se ve como **Vencida con abono** en la ficha y en el Panel de Dirección, y el apoderado ve lo abonado en el Portal. El sistema no repite el aviso automático de mora por esa cuota. Puedes enviar un recordatorio desde **Comunicaciones**.

## Corregir

| Quieres | Qué hacer |
|---|---|
| Mover un pago a otra cuota | Setup Financiero → plan del alumno → **Imputar a Cuota** |
| Anular un pago | Historial Pagos → anular, y escribe el motivo |
| Quitar cuotas de un plan | Quítalas, guarda el plan y escribe el motivo |
| Cambiar el medio o la fecha de un pago Webpay | No se puede: los confirmó Webpay. La boleta y las notas sí se editan. |

El motivo queda guardado con tu nombre y la fecha. Las reglas completas están en [ADR-0036](../../backend/docs/decisions/ADR-0036-money-totals-and-payment-rules.md) y, para los abonos, en [ADR-0037](../../backend/docs/decisions/ADR-0037-partial-payments.md).
