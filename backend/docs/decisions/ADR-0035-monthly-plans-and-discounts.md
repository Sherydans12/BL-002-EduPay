# ADR-0035 Mensualidades por curso y descuentos con motivo

Decisión del 29 de diciembre de 2026. No todos los alumnos pagan la misma mensualidad: hay segundos hijos, funcionarios, becas y acuerdos. Hasta ahora BL-002 solo guardaba el monto final. Para explicar una rebaja se creaba un concepto de pago por cada caso, el plan se armaba alumno por alumno y ni el Portal ni Dirección podían mostrar cuánto se descontó ni por qué.

## Decisión

**Cada cargo guarda su monto normal y su descuento.** `charges.listAmount` es lo que pagaría sin rebaja y `charges.discountId` apunta al motivo. `charges.amount` sigue siendo lo que se debe: pagos, Webpay, mora y boletas no cambian. En los cargos anteriores `listAmount` queda en `null`: el monto normal no se conoce y no se inventa.

**Los descuentos son un catálogo del colegio, separado de los conceptos.** `discounts` guarda nombre y porcentaje sugerido opcional. Se desactivan, no se borran. El concepto dice qué se cobra («Mensualidad 2027», el mismo para todos) y el descuento dice por qué se paga menos.

**Toda rebaja lleva su motivo.** El servidor valida cada cargo (`charge-pricing.ts`):

| Caso | Resultado |
|---|---|
| Monto igual al normal | Sin descuento. |
| Monto menor que el normal | Exige un descuento activo. Uno desactivado solo sirve en los cargos que ya lo usan. |
| Monto mayor que el normal | 400. |
| Monto $0 | Solo una mensualidad con su monto normal y su descuento. Queda `PAID`. La matrícula no puede quedar en $0. |
| Un cliente que no envía `listAmount` | Si no cambia el monto, se conservan el normal y el descuento; si lo cambia, se limpian. |

El porcentaje sugerido no obliga: cada alumno, y cada mes, puede llevar otro monto.

**Las mensualidades se emiten por curso.** El operador fija el valor normal, revisa la lista y marca las excepciones. La pantalla muestra los hermanos y lo que pagó cada alumno el año anterior, y ofrece repetir esa rebaja; no la aplica sola ni supone el motivo. La emisión envía la lista explícita de alumnos y montos, es una sola transacción `Serializable` y responde 409 sin crear nada si cambió el curso o si alguno ya tiene mensualidades. Al emitir, las cuotas quedan visibles en el Portal y entran a la cobranza cuando vencen.

**«Mensualidad» es todo cargo que no es matrícula.** `isMonthlyCharge` decide quién tiene plan. `yearPlanSummary` entrega cobertura y descuentos del año a Setup, Inicio, Conceptos y Dirección, para que muestren lo mismo. `financialSetup = CONFIGURED` ya no se usa como indicador de avance: la emisión de matrícula también lo marca.

**La promoción anual reemplaza las mensualidades pendientes.** Cambia la regla de [ADR-0034](ADR-0034-annual-prepayment.md) que rechazaba a quien ya tuviera cuotas del año. Si no tienen pagos y son del concepto de la promoción, salen del plan (`deletedAt` y `prepaymentId`) y vuelven al anular el pago. Con un pago en cualquiera de ellas, o con cuotas de otro concepto, se rechaza.

**Retiro.** Una cuota que se ajusta a lo abonado ([ADR-0032](ADR-0032-student-withdrawal.md)) pierde su monto normal y su descuento: la diferencia no es un beneficio.

## Contrato

La cartola, el Portal y Dirección reciben el mismo objeto, calculado por `chargePricing`:

```json
{"listAmount": 240000, "discountAmount": 36000, "percent": 15, "name": "Segundo hijo", "isPromotion": false}
```

En la promoción, `name` es «Promoción Año completo por adelantado», `isPromotion` es `true` y la matrícula cubierta llega con `percent` 100. Es aditivo: quien no lo conoce lo ignora.

| Consumidor | Dónde | Sin descuento |
|---|---|---|
| Ficha del alumno, `GET /charges/statement/:studentId` y `GET /charges/plan/:studentId` | `charges[].pricing` | `null` |
| Portal, `GET /v1/portal/guardian/:rut/statement` | `students[].installments[].pricing` | la clave no viene |
| Dirección, `financial-summary` | `financial.charges[].pricing` | `null` |
| Dirección, `dashboard` | `monthlyPlan` y `discounts` | ceros y lista vacía |
| Dirección, `enrollment-summary` | `monthlyPlan` en `totals` y en cada curso | ceros |

`monthlyPlan` es `{ studentsWithPlan, studentsPending, studentsPrepaid, studentsWithDiscount }`. `discounts` es `{ listAmount, discountAmount, billedAmount, items: [{ name, isPromotion, students, amount }] }`, donde normal − descuentos = emitido, con matrícula y mensualidades de los alumnos activos.

Rutas nuevas del panel administrativo:

- `GET /charges/monthly-plans/:academicYearId`, `GET /charges/monthly-plans/:academicYearId/courses/:courseId` y `POST /charges/monthly-plans`, con `manage:payments`.
- `GET /discounts` con `view:payment-concepts`; `POST /discounts` y `PUT /discounts/:id` con `manage:payment-concepts`.
- `GET /payment-concepts?academicYearId=` limita los totales a un año.
- `GET /students/:id` agrega `enrollments`, con el curso de cada año, para el alumno y sus hermanos.
- `GET /payments/annual-prepayment/:academicYearId` agrega `replacedInstallments` y `replacedDiscount`.

## Publicación

Migración aditiva `20261229180000_charge_discounts`: dos columnas opcionales en `charges` y la tabla `discounts`. No modifica datos. Orden: migración, BACK, FRONT. El BACK anterior rechaza los campos nuevos, por eso va antes que FRONT. El Portal y Dirección se publican después, en cualquier orden.

Rollback: las imágenes anteriores funcionan con la migración aplicada. Desde que una promoción haya reemplazado mensualidades, corrige hacia adelante: el BACK anterior no las repone al anular el pago.
