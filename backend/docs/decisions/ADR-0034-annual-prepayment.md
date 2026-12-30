# ADR-0034 Promoción «Año completo por adelantado»

Decisión del 28 de diciembre de 2026. Una familia puede pagar en el colegio las diez mensualidades del año siguiente en un solo pago, con 7% de descuento y la matrícula sin costo.

| | Normal | Promoción |
|---|---|---|
| Mensualidades | 10 × $240.000 = $2.400.000 | 10 × $223.200 = $2.232.000 |
| Matrícula | $240.000 | sin costo |
| Total | $2.640.000 | $2.232.000 (ahorro $408.000) |

Si la matrícula ya estaba pagada, sus $240.000 se descuentan: la familia paga $1.992.000 (10 × $199.200) y conserva su pago y su boleta anteriores.

### Descuento de hermanos

Ampliación del 29 de diciembre de 2026. En una familia con dos o más hijos, el colegio puede autorizar otro porcentaje para cualquiera de ellos. Se aplica sobre los $2.400.000 y reemplaza al 7%; no se suma. Es por alumno, así que sirve también para tres hijos o más.

| Dos hermanos | Descuento | Paga |
|---|---|---|
| Primer hijo | 7% | $2.232.000 |
| Segundo hijo | 15% | $2.040.000 |
| Total | | $4.272.000 |

La pantalla ofrece 7%, 10%, 15% u otro porcentaje o monto. El servidor acepta entre 1% y 50%, con dos decimales como máximo para que cada mensualidad sea un monto entero. Desde el 30 de diciembre de 2026 también acepta el descuento en pesos, entre $24.000 y $1.200.000 y en múltiplos de $10 por la misma razón. Exige que otro hijo del mismo apoderado tenga matrícula activa ese año, aunque no pague en ese momento. BL-002 no guarda quién es alumno antiguo ni quién autorizó el descuento: la pantalla avisa si no hay mensualidades anteriores y el operador confirma.

## Decisión

**El dinero registrado es el que entró.** La promoción crea diez cargos pagados por el total recibido. No crea un pago de matrícula. La matrícula impaga queda en `amount = 0`, `PAID` y vinculada a la promoción; la ya pagada conserva su monto y también queda vinculada.

**Registro.** `annual_prepayments` guarda una fila por alumno: montos normales, descuento, matrícula, monto descontado, total pagado, quién la aplicó y cuándo. No se borra: al anular el pago se completan `revokedAt`, `revokedById` y `revokedByName`. `charges.prepaymentId` une los diez cargos y la matrícula con ese registro. La cartola la devuelve en `prepayments`. El porcentaje aplicado se obtiene de esos montos: `discountAmount / (monthlyAmount × installments)`.

**Los montos los calcula el backend** (`annual-prepayment.offer.ts`). La pantalla elige el descuento de cada alumno, en porcentaje o en pesos, y el servidor comprueba los límites y que exista un hermano. El descuento en pesos evita redondeos: $250.000 son 10,42%, y ese porcentaje daría $250.080. La pantalla envía el total que mostró en `expectedAmount`: si no coincide, la respuesta es 409 y no se guarda nada.

**Apagada por defecto.** Se activa por colegio con `ANNUAL_PREPAYMENT_OFFERS`:

```json
{"<tenantId>": {"year": "2027", "deadline": "AAAA-MM-DD", "concept": "<nombre exacto del concepto de mensualidad>"}}
```

Sin la variable, o con un valor inválido, no hay promoción. La fecha límite se compara con la **fecha del pago**: un pago recibido a tiempo se puede registrar después. El registro guarda además cuándo se ingresó.

**Quién puede usarla.** Matrícula activa en el año, alumno activo, plan configurado, un solo cargo de matrícula de $240.000 sin abono parcial y ninguna mensualidad de ese año con pagos. Las mensualidades pendientes del mismo concepto se reemplazan y vuelven al anular el pago; si son de otro concepto, se rechaza ([ADR-0035](ADR-0035-monthly-plans-and-discounts.md)). Los hermanos van juntos solo si comparten apoderado y todos cumplen. Si esas mensualidades tenían un descuento, la pantalla lo muestra. BL-002 no sabe quién es funcionario o becado: el operador debe confirmar que no son funcionarios ni becados y que el colegio autorizó los descuentos de hermanos (`regularFeeConfirmed`).

**Una transacción.** Bloquea las matrículas con `lockCharges` ([ADR-0033](ADR-0033-single-payment-per-charge.md)), vuelve a leer y recién entonces escribe. Otra caja, Webpay y el editor del plan pasan por esa misma fila: solo uno gana.

## Contrato

Ambas rutas exigen `manage:payments`.

- `GET /payments/annual-prepayment/:academicYearId?studentIds=1,2&discountPercents=7,15`: `{ offer, students: [{ studentId, hasSibling, reason, quote, replacedInstallments, replacedDiscount }] }`. `discountPercents` es opcional y sigue el orden de `studentIds`; sin él rige el 7%. `discountAmounts=168000,300000` lo reemplaza con descuentos en pesos. Enviar ambos responde 400. `offer` es `null` si está apagada.
- `POST /payments/annual-prepayment` (multipart): `academicYearId`, `studentIds` (arreglo JSON), `discountPercents` o `discountAmounts` (arreglo JSON opcional, mismo orden), `expectedAmount`, `regularFeeConfirmed`, `method`, `paymentDate`, `boletaNumber` y `boleta` opcionales. Devuelve el grupo de pago. Sin número de boleta queda pendiente.

## Efecto en lo demás

| Dónde | Comportamiento |
|---|---|
| Académico (ADR-0029) | Una matrícula vinculada a la promoción es `PAID`, aunque su monto sea 0. |
| Dashboard de Pagos y namespace ejecutivo (ADR-0031) | Cuenta como matrícula pagada. Los montos solo suman dinero real. |
| Portal y Webpay | `PAGADO` con saldo 0: no se puede pagar. |
| Recordatorios y cobranza diaria | Sin saldo, no se incluye. |
| Emisión masiva de matrícula | Ya tiene cargo: se omite. |
| Editor del plan | No modifica ni borra sus cargos, no reasigna sus pagos y rechaza otra matrícula u otra mensualidad del mismo concepto. |
| Registrar retiro (ADR-0032) | No hay deuda que anular. El pago y la promoción se conservan; una devolución se gestiona fuera del sistema. |
| Anular el pago | Quita los diez cargos, repone las mensualidades que había reemplazado y devuelve la matrícula a $240.000 por pagar. Vale para todos los alumnos del pago. |
| Anular la matrícula que se descontó | 409 mientras la promoción siga vigente. Se anula primero la promoción. |

## Publicación

Migración aditiva `20261228210000_annual_prepayments`: una tabla nueva y una columna opcional en `charges`. Orden: migración, BACK, FRONT y, al final, la variable.

El descuento de hermanos no requiere migración ni variable nueva. BACK va antes que FRONT: el FRONT anterior sigue registrando con 7%. Lo mismo vale para el descuento en pesos: el FRONT nuevo envía `discountAmounts`, que el BACK anterior no conoce. Volver a la versión anterior de ambos conserva los descuentos ya registrados.

Rollback: quitar la variable apaga la promoción y conserva lo registrado. La imagen anterior de BACK funciona con la migración aplicada, pero no reconoce la promoción: informaría esas matrículas como `DUE` a Académico y, al anular el pago, no repondría la matrícula. Desde que exista una promoción vigente, corrige hacia adelante en vez de volver a esa imagen.
