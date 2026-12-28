# ADR-0033 Un cargo pagado no se cobra dos veces

Decisión del 28 de diciembre de 2026. Un cargo se puede pagar desde **Registrar Pago**, desde el pago rápido de una cuota y desde el Portal con Webpay. Cada camino leía el saldo sin impedir que otro lo cambiara a la vez. Dos cobros simultáneos dejaban dos pagos para una misma deuda, y `POST /payments/batch` aceptaba cobrar un cargo ya pagado.

## Decisión

- Todo camino que registra o elimina un pago bloquea primero sus cargos con `lockCharges` (`SELECT … FOR UPDATE`, ordenados por id) y lee el saldo después. El segundo cobro espera al primero y ve el resultado. El editor del plan y el retiro usan transacciones `Serializable`: si un pago cambia el cargo mientras tanto, fallan sin guardar. Un camino nuevo que cambie `paidAmount` debe usar una de las dos protecciones.
- `POST /payments/batch` responde 409 si un cargo no tiene saldo, cualquiera sea su concepto. No queda nada del lote.
- La matrícula (`isEnrollmentFee`) tampoco acepta un monto mayor que su saldo. En una cuota con saldo, pagar de más sigue permitido: es el saldo a favor que ofrece la pantalla general.
- Eliminar el pago devuelve el saldo y el cargo se puede cobrar de nuevo.

El contrato no cambia de forma: se agrega el 409 a `POST /payments/batch`. `mark-paid` conserva su 400 y el Portal su 409.

## Consecuencia pendiente

Si el apoderado ya inició Webpay cuando el colegio registra el pago en caja, Transbank puede autorizar el cobro y BL-002 lo rechaza con 409. El dinero queda en el Portal como autorizado y sin sincronizar, y se devuelve a mano. Antes de este cambio, si ambos coincidían, podían quedar dos pagos registrados.

## Publicación

Sin migración. BACK y FRONT se publican en cualquier orden; conviene BACK primero, porque trae la protección. Rollback: imagen anterior de cada recurso.
