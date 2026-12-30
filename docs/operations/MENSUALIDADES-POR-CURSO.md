# Mensualidades por curso

Para configurar las mensualidades de un año completo, curso por curso. Está en **Setup Financiero → Configurar por curso** (`/cobranzas/setup/mensualidades`) y requiere `manage:payments`.

Trabaja con el **Año de trabajo** elegido arriba. Para 2027, selecciónalo antes de empezar.

## Configurar un curso

1. Revisa **Mensualidad normal del colegio**: concepto, monto, primer mes, número de cuotas y día de vencimiento. Vale para todos los cursos que emitas a continuación.
2. Elige el curso. Todos parten con el valor normal.
3. Cambia solo a quienes pagan otro monto. Elige un descuento y, si hace falta, escribe el porcentaje, la rebaja en pesos o el monto a cobrar; los otros se calculan.
4. Desmarca a quien aún no quieras configurar. Queda en **Sin mensualidades**.
5. **Revisar y crear cuotas** muestra el total, las excepciones y los casos que conviene mirar. Al confirmar se crean las cuotas.
6. **Seguir con…** abre el próximo curso pendiente.

Las familias ven las cuotas en el Portal de inmediato. Si un dato del curso cambió mientras revisabas, no se crea ninguna y la pantalla pide actualizar.

### Pistas de cada alumno

| Aviso | Qué significa |
|---|---|
| Mismo apoderado | Tiene hermanos en el colegio, con su curso y lo que ya se les configuró. |
| En 2026 pagó $187.000, 15% menos que lo normal | **Usar 15%** repite esa rebaja sobre el valor nuevo. Si el motivo no está en la lista, hay que elegirlo o crearlo. |
| Sin mensualidades anteriores en Pagos | Es nuevo, o su historial no está en Pagos. |
| Sin apoderado habilitado | No se le puede cobrar todavía. Asígnalo en **Alumnos**. |

**Por revisar** reúne a quienes tienen hermanos o pagaron menos el año anterior. Es una ayuda: el descuento lo decide el colegio.

## Descuentos

Se administran en **Conceptos de Pago → Descuentos**, o con **+ Nuevo descuento…** desde cualquier lista. Cada uno tiene un nombre y un porcentaje sugerido opcional, por ejemplo «Segundo hijo» 15% o «Funcionario». También puedes escribir la rebaja en pesos y el porcentaje se calcula. El descuento guarda el porcentaje con dos decimales; el alumno conserva el monto exacto que escribiste. Ambos se pueden cambiar en cada alumno.

- El nombre lo ven la familia en el Portal y la Dirección en su panel. Usa uno que se pueda mostrar.
- No hace falta un concepto por cada descuento: «Mensualidad 2027» sirve para todos.
- **Desactivar** lo quita de las listas. Los alumnos que ya lo tienen lo conservan.

Para una beca completa, deja el monto en $0 con su descuento. La cuota queda pagada y no se cobra.

## Cambiar a un alumno

En **Setup Financiero**, abre su plan; desde la lista del curso, **Cambiar**; desde la ficha, **Editar plan**.

- **Aplicar monto a N pendientes** cambia todas las mensualidades sin pagos.
- Cada cuota tiene su monto normal, descuento, rebaja en porcentaje y en pesos, y monto a cobrar. Sirve para rebajar un solo mes.
- Las cuotas pagadas no se editan.
- Los cambios se guardan con **Guardar plan**. Si quitas cuotas ya guardadas, pide el motivo.

## Promoción «Año completo por adelantado»

Se registra en **Registrar Pago → Matrícula 2027** aunque el alumno ya tenga sus mensualidades. El pago las reemplaza y, si se anula, vuelven. La pantalla avisa si tenían un descuento, para elegir el porcentaje correcto. Más en [Cobro rápido de matrícula](COBRO-RAPIDO-DE-MATRICULA.md).

## Dónde se ve

| Lugar | Qué muestra |
|---|---|
| **Inicio** | Alumnos con mensualidades, con descuento, con promoción y total descontado del año. |
| **Setup Financiero** | Quiénes faltan y quiénes ya tienen mensualidades. |
| **Conceptos de Pago** | Totales por año y cuánto rebaja cada descuento. |
| **Ficha del alumno** | Valor normal, descuentos y valor a pagar. |
| **Portal y Panel de Dirección** | Lo mismo por cuota, cuando se publique la versión de cada uno que lo muestra. |

Los cargos creados antes de esta versión no guardaban el monto normal, así que aparecen sin descuento. Las reglas y contratos están en [ADR-0035](../../backend/docs/decisions/ADR-0035-monthly-plans-and-discounts.md).
