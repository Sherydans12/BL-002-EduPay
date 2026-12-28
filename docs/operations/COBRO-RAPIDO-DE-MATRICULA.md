# Cobro rápido de matrícula en caja

Para registrar matrículas pagadas en el colegio, una familia tras otra. Está en **Registrar Pago → Matrícula 2027** (`/pagos/nuevo/matricula`) y requiere `create:payment`.

El año es el próximo que aún no comienza, aunque el **Año de trabajo** sea otro. Los cargos se emiten antes, según [Cobro de matrícula 2027](MATRICULA-2027-PORTAL.md).

## Registrar un pago

1. Escribe el nombre o RUN del alumno o del apoderado. Elige con las flechas y Enter. Si buscas al alumno queda marcado solo él; si buscas al apoderado, todos los hermanos que se pueden cobrar.
2. Revisa curso, estado y monto. Se cobra el saldo completo. Para un abono usa **Pago general**.
3. Elige medio y fecha.
4. En **Boleta**, escribe el número y adjunta el PDF, o elige **Dejar pendiente**. Un cobro de varios hermanos lleva una sola boleta por el total.
5. **Registrar** (o Ctrl+Enter). El medio, la fecha y la opción de boleta se conservan para la familia siguiente; el número y el PDF no.

Con número y PDF, la boleta se envía al correo del apoderado. Una boleta pendiente se adjunta en **Historial Pagos → Bandeja de Pendientes**, con `manage:payments`.

## Qué significa cada estado

| Estado | Qué hacer |
|---|---|
| Matrícula por pagar, o con abono | Se puede cobrar el saldo. |
| Matrícula pagada | Muestra fecha, medio y boleta. No se cobra de nuevo. |
| Sin cargo de matrícula | Emitirlo en **Setup Financiero**. |
| Más de un cargo de matrícula | Revisar la ficha financiera antes de cobrar. |
| Dada de baja en Académico | No se cobra aquí. |

Una deuda de otro año aparece como aviso y no impide cobrar la matrícula.

## Si algo falla

- **«La matrícula ya está pagada»**: otra caja o el Portal la cobró antes. No se registró nada y la pantalla muestra el estado nuevo.
- **«No pudimos confirmar si el pago quedó registrado»**: se perdió la conexión. Mira el estado actualizado del alumno; si figura pagada, no la registres otra vez.
- **Pago equivocado**: elimínalo en **Historial Pagos**. El saldo vuelve y se puede cobrar de nuevo.
- **El apoderado pagó por Webpay y también en caja**: solo queda un pago en Pagos. Revisa la transacción en el Portal para devolver la otra ([ADR-0033](../../backend/docs/decisions/ADR-0033-single-payment-per-charge.md)).
