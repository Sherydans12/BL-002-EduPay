# Gestión financiera por año en BL-002

## Auditoría del flujo anterior

- Académico es dueño de años, cursos y matrículas. BL-002 recibía los años mediante la proyección de matrículas vinculadas. Si el año se creaba vacío, o si sus alumnos aún requerían incorporación, el catálogo local podía seguir mostrando solo el año anterior.
- El modelo de BL-002 ya separa `AcademicYear`, `Enrollment` y `Charge`. Cada cargo pertenece a una matrícula. `Payment.paymentDate` registra la fecha efectiva del abono y una línea vinculada conserva su `chargeId`. Un comprobante puede agrupar cargos de varios años.
- Las rutas de planes y cartola ya aceptaban `academicYearId`. Varias listas, el panel y los informes usaban fechas de calendario o el curso vigente de la ficha del alumno. El Radar tenía un selector propio y los reportes ofrecían años fijos.
- El JWT autentica al usuario y BL-002 verifica sus permisos en la base. La sincronización reutiliza el mapeo canónico por colegio y las credenciales del snapshot de proyección.

## Operación en BL-002

1. Crea o revisa el período en Académico. En el encabezado de BL-002, selecciona el colegio cuando corresponda y pulsa **Sincronizar con Académico** con permiso `manage:courses`. El catálogo incluye años sin matrículas. La selección se recuerda en el navegador por usuario y colegio.
2. Elige el **Año de trabajo**. El **Vigente institucional** se informa aparte. BL-002 usa el último año activo cuya fecha de inicio ya llegó en Chile y mantiene la compatibilidad cuando el colegio solo tiene un año marcado activo.
3. En **Radar de Configuración Financiera → Emitir matrícula por año**, ingresa concepto, monto y vencimiento. **Guardar tarifa** permite preparar el cobro con el año vacío. **Revisar emisión** muestra las matrículas elegibles, las ya cobradas y las omitidas. Emite cuando los alumnos y sus apoderados estén vinculados.
4. Para un monto particular, usa **Configurar** o **Reestructurar** desde el Radar del año elegido. Una matrícula ya registrada en ese año se detecta por su marca o por el concepto de matrícula. La emisión masiva conserva su monto y vencimiento.
5. La **Ficha financiera** permite revisar deuda pendiente y vencida del año elegido o de **Todos los años**. En **Pagos**, el período filtra por la obligación y el rango de fechas por la fecha efectiva del pago. Puedes abrir el comprobante completo, incluso si abarca más de un año. La vista consolidada también muestra abonos libres.
6. Los años cerrados o archivados permiten consultar los planes y sus movimientos. BL-002 aplica las reglas de permisos y estado al preparar, reestructurar y emitir cargos. El registro de un abono a una obligación existente sigue sujeto a los permisos de pagos.

La selección del año no produce rollover. La sincronización actualiza solo el catálogo de años y conserva identificadores, tarifas y relaciones existentes. La incorporación de personas sigue siendo un flujo por alumno y puede vincular sus matrículas de varios períodos. Los recordatorios de cobranza manuales respetan el año de trabajo.

## Despliegue

1. Ejecutar **Publish Academic API runtime** para el commit que contiene el catálogo de años. Desplegar la imagen publicada en `edupay-academico-pinned`. Mantener la configuración del producer y las credenciales S2S vigentes.
2. Redesplegar el **backend de BL-002** y comprobar `GET /api/academic-years` con sesión y contexto de colegio. Para sincronizar, el backend usa las variables existentes `ACADEMIC_FINANCIAL_PROJECTION_ENABLED`, `ACADEMIC_FINANCIAL_PROJECTION_WRITE_ENABLED`, `ACADEMIC_FINANCIAL_PROJECTION_BASE_URL` y `ACADEMIC_FINANCIAL_PROJECTION_SNAPSHOT_CREDENTIALS`.
3. Redesplegar el **frontend de BL-002**. Sincronizar, cambiar de año y comprobar el Radar, Cartola y Reportes. Revisar la emisión antes de confirmar cargos reales.

Este cambio usa el esquema y el contrato del Portal de Pagos actuales. Los cambios de runtime se limitan a Académico API y BL-002.
