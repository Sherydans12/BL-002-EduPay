# ADR-0030 · Habilitación del pago en el Portal 2027

El 28 de noviembre de 2026 Administración solicitó un ingreso guiado para los alumnos nuevos de 1.º básico y regularizar el saldo 2026 de cada alumno antiguo antes de iniciar el pago web de su matrícula 2027.

BL-002 entrega en el estado de cuenta la matrícula activa 2027, la existencia de matrícula 2026, el saldo de sus cargos vigentes del año 2026 y la indicación de cargo de matrícula. El Portal verifica el estado de cuenta actualizado del apoderado autenticado antes de crear una orden Webpay. Pagos ya autorizados se concilian por el flujo habitual.

El Portal identifica 1.º básico por el curso informado por BL-002 y mantiene el progreso por matrícula y cuenta de apoderado. La ficha se prepara en memoria en el navegador, incluidos los antecedentes de salud. El Portal guarda solo la versión de los documentos y los hitos de preparación y descarga. La descarga no acredita firma ni entrega. BL-002 sigue siendo el registro de pago.

Desde [ADR-0035](ADR-0035-monthly-plans-and-discounts.md), cada cuota con rebaja incluye `pricing`, con el monto normal, el descuento y su motivo.
