# Cobro rápido de matrícula en caja

Para registrar matrículas pagadas en el colegio, una familia tras otra. Está en **Registrar Pago → Matrícula 2027** (`/pagos/nuevo/matricula`) y requiere `create:payment`.

El año es el próximo que aún no comienza, aunque el **Año de trabajo** sea otro. Los cargos se emiten antes, según [Cobro de matrícula 2027](MATRICULA-2027-PORTAL.md).

## Registrar un pago

1. Escribe el nombre o RUN del alumno o del apoderado. Elige con las flechas y Enter. Si buscas al alumno queda marcado solo él; si buscas al apoderado, todos los hermanos que se pueden cobrar.
2. Revisa curso, estado y monto. Se cobra el saldo completo. Para un abono usa **Pago general**.
3. Elige medio y fecha.
4. En **Boleta**, escribe el número y adjunta el PDF, o elige **Dejar pendiente**. Un cobro de varios hermanos lleva una sola boleta por el total.
5. **Registrar** (o Ctrl+Enter). El medio, la fecha y la opción de boleta se conservan para la familia siguiente; el número y el PDF no.

Con número y PDF, la boleta se envía adjunta al correo del apoderado. Una boleta pendiente queda en **Historial Pagos → Bandeja de Pendientes**, que muestra las de todos los años. Al adjuntarla ahí, con `manage:payments`, se envía el mismo correo.

El envío depende de **Comunicaciones → Configurar Envíos → Notificación de boleta**. Si está desactivado, el pago y la boleta se guardan, pero no sale ningún correo ni queda registro del envío.

## Qué significa cada estado

| Estado | Qué hacer |
|---|---|
| Matrícula por pagar, o con abono | Se puede cobrar el saldo. |
| Matrícula pagada | Muestra fecha, medio y boleta. No se cobra de nuevo. |
| Sin cargo de matrícula | Emitirlo en **Setup Financiero**. |
| Más de un cargo de matrícula | Revisar la ficha financiera antes de cobrar. |
| Dada de baja en Académico | No se cobra aquí. |

Una deuda de otro año aparece como aviso y no impide cobrar la matrícula.

## Año completo por adelantado

Con la promoción activa y `manage:payments`, aparece **Qué paga la familia**. Elige **Año completo por adelantado** y verás el valor normal, el descuento, la matrícula sin costo y el total antes de confirmar.

1. Revisa los alumnos marcados. Quien no puede usarla muestra el motivo.
2. Si corresponde un descuento de hermanos, elígelo en **Descuento**, debajo del alumno.
3. Marca la confirmación. La promoción no aplica a funcionarios ni becados, y el sistema no sabe quiénes son: la **mensualidad del año anterior** es solo una pista.
4. Elige medio, fecha y boleta. Un pago con varios hermanos lleva una boleta por el total.

Sin descuento de hermanos son $2.232.000 por alumno. Si ya pagó la matrícula, sus $240.000 se restan y conserva su pago y su boleta anteriores. Si ya tenía mensualidades pendientes, el pago las reemplaza y la pantalla indica cuántas y qué descuento tenían. Quedan pagadas las diez mensualidades, de marzo a diciembre, y la matrícula aparece **cubierta por la promoción**. La ficha financiera muestra quién la aplicó, cuándo y con qué montos.

### Descuento de hermanos

Aparece cuando el apoderado tiene dos o más hijos con matrícula activa en el año. Cada alumno lleva el suyo: 7% de la promoción, 10%, 15% u **Otro porcentaje o monto**. Con esta última opción completas el porcentaje, el descuento en pesos o lo que paga hoy, y los otros dos se calculan. El límite es de 1% a 50%, es decir, de $24.000 a $1.200.000 en múltiplos de $10. Reemplaza al 7%, no se suma, y se calcula sobre el valor normal de $2.400.000.

Ejemplo: un hijo con 7% paga $2.232.000 y el segundo con 15% paga $2.040.000. El total es $4.272.000, con una sola boleta. Con tres hijos o más, elige el porcentaje de cada uno.

Si los hermanos pagan en días distintos, el descuento también se puede aplicar a uno solo. Si el alumno no tiene mensualidades de años anteriores, la pantalla pide confirmar que sea antiguo. El porcentaje queda en su ficha financiera, con 2027 o **Todos los años** en **Período de la cartola**.

| Mensaje | Qué hacer |
|---|---|
| El descuento de hermanos exige otro hijo | El apoderado tiene un solo hijo activo ese año. Revisa si el hermano está asociado a otro apoderado. |
| Tiene un abono en la matrícula | Completa o anula ese abono primero. |
| Ya pagó cuotas del año | La promoción exige el año completo sin pagos. Cobra las cuotas que faltan. |
| Tiene cuotas de otro concepto | Revisa su plan en **Setup Financiero**. |
| El total cambió | Alguien cobró mientras tanto. Revisa el detalle nuevo y confirma otra vez. |

Para deshacerla, anula su pago en **Historial Pagos**. Se anula para todos los alumnos de ese pago: salen las mensualidades pagadas, vuelven las que tenía antes y la matrícula queda por pagar. Si se había descontado una matrícula ya pagada, esa matrícula sigue pagada.

Si el alumno se retira, el pago se conserva. Una devolución se acuerda y registra fuera del sistema.

### Activar o apagar

La activa quien administra el servidor, con `ANNUAL_PREPAYMENT_OFFERS` en EDUPAY BACK ([ADR-0034](../../backend/docs/decisions/ADR-0034-annual-prepayment.md)). Necesita el año, la última fecha de pago aceptada y el nombre exacto del concepto de mensualidad. La fecha límite se compara con la fecha del pago, así que un pago recibido a tiempo se puede ingresar después. Sin la variable, la opción no aparece.

## Si algo falla

- **«La matrícula ya está pagada»**: otra caja o el Portal la cobró antes. No se registró nada y la pantalla muestra el estado nuevo.
- **«No pudimos confirmar si el pago quedó registrado»**: se perdió la conexión. Mira el estado actualizado del alumno; si figura pagada, no la registres otra vez.
- **Pago equivocado**: elimínalo en **Historial Pagos**. El saldo vuelve y se puede cobrar de nuevo.
- **El apoderado pagó por Webpay y también en caja**: solo queda un pago en Pagos. Revisa la transacción en el Portal para devolver la otra ([ADR-0033](../../backend/docs/decisions/ADR-0033-single-payment-per-charge.md)).
