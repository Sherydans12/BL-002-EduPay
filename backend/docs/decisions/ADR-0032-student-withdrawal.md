# ADR-0032 Retiro de un alumno en Pagos

Decisión del 28 de diciembre de 2026. Un alumno que se retira deja cuotas que el colegio no va a cobrar. Pagos necesita cerrar esa deuda sin perder el dinero recibido ni el motivo.

## Decisión

- **Registrar retiro** está en la ficha financiera y requiere `manage:payments`. El operador indica fecha y motivo, y elige qué cuotas impagas se anulan, de cualquier año. Lo que no elige sigue como deuda.
- Una cuota sin pagos pasa a `CANCELLED`. Una cuota con abono conserva el dinero: su monto se ajusta a lo pagado y queda `PAID`. El registro guarda el monto original.
- Un cargo de matrícula con abono no se anula. Dejarlo en `PAID` confirmaría la matrícula en Académico ([ADR-0029](ADR-0029-academic-enrollment-payment-status.md)). Primero se resuelve ese pago.
- Ningún pago ni boleta cambia. Las devoluciones quedan fuera de este flujo.
- `student_withdrawals` guarda quién, cuándo, por qué y el detalle previo de cada cuota. Solo se agregan filas.
- Una cuota `CANCELLED` no vuelve a ser deuda: el editor del plan la conserva sin cambios, el recálculo mantiene su estado y el pago por lote la rechaza.
- La matrícula pertenece a Académico ([ADR-0028](ADR-0028-academic-records-managed-by-academico.md)). Al terminar, la pantalla muestra las matrículas que siguen activas y enlaza a Académico para la baja. La baja en Académico, por sí sola, no anula cargos.

## Contrato

- `GET /api/charges/withdrawals/:studentId` devuelve matrículas, cuotas impagas, total pagado, pagos de años que no comienzan y retiros registrados.
- `POST /api/charges/withdrawals/:studentId` recibe `{ withdrawalDate, reason, chargeIds, expectedAmount }`. Responde 409 sin cambios si la deuda ya no coincide con lo confirmado en pantalla.

Ambos exigen un colegio en el contexto y solo ven a sus alumnos.

## Después de la baja en Académico

- Los cursos de Pagos (listado, detalle y exportación) cuentan y muestran solo matrículas `ACTIVE`. `Student.courseId` sigue apuntando al último curso, por lo que no basta para saber quién está matriculado.
- El dinero recibido se conserva en los montos del curso y en el Panel de Dirección ([ADR-0031](ADR-0031-executive-read-namespace.md), decisión 12).
- El alumno sigue disponible en **Alumnos**, con su ficha, pagos y boletas. Aparece como **Retirado** y se puede filtrar. El estado sale de la matrícula del año seleccionado; sin año, es retirado quien no tiene ninguna matrícula activa. `Student.status` no cambia con la baja.
- `GET /api/students` devuelve `enrollmentStatus` y acepta ese mismo filtro (`ACTIVE` o `INACTIVE`).
- Una cuota `CANCELLED` no suma en Inicio, en la matriz de Reportes ni en Conceptos de pago, con o sin año seleccionado.

## Publicación

La migración `20261228160000_student_withdrawals` crea una tabla y no modifica datos. Orden: respaldo y migración, BACK, FRONT. El FRONT nuevo oculta la acción si el BACK aún no tiene la ruta. El rollback de las imágenes no requiere eliminar la tabla.
