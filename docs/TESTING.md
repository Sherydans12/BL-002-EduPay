# Pruebas automatizadas — EduPay (BL-002)

Esta guía documenta la suite de tests creada para el **flujo de registro de pagos** (`POST /api/payments/batch` y formulario `/pagos/nuevo`), y cómo ejecutarla en local y en CI.

---

## Resumen

| Capa | Herramienta | Archivos | Qué valida |
|------|-------------|----------|------------|
| Backend — unitarios | Jest | `backend/src/**/*.spec.ts` | DTO, servicio y controlador de pagos |
| Backend — e2e | Jest + Supertest + Postgres | `backend/test/**/*.e2e-spec.ts` | API HTTP real (multipart, JWT, BD) |
| Frontend — unitarios | Vitest | `frontend/src/**/*.test.ts` | Schema Zod y serialización `FormData` |
| CI | GitHub Actions | `.github/workflows/ci.yml` | Lint, tests, build en cada push/PR a `main` |

**Total aproximado:** 12 tests backend unitarios · 6 tests backend e2e · 6 tests frontend.

---

## Bug de producción que cubren estas pruebas

Al registrar un pago desde el frontend, el body llega como **`multipart/form-data`**. El campo `allocations` es un **JSON en string** y los montos vienen como **strings** (`"75000"`).

Sin coerción numérica, el validador sumaba `0 + "75000"` → `"075000"` y rechazaba el pago aunque los datos fueran correctos.

Los tests de `CreatePaymentBatchDto` y el e2e `POST /api/payments/batch` reproducen exactamente ese escenario.

---

## Cómo ejecutar las pruebas

### Requisitos

- **Docker** con PostgreSQL en `localhost:5432` (ver `docker compose up -d`).
- Dependencias instaladas en `backend/` y `frontend/`.

### Backend — tests unitarios

```bash
cd backend
npm test
```

Modo watch:

```bash
npm run test:watch
```

Cobertura:

```bash
npm run test:cov
```

### Backend — tests e2e

Usan la base **`edupay_test`** (se crea sola si no existe). **No uses la base de desarrollo `edupay`** para evitar borrar datos reales: el seed e2e limpia tablas antes de cada suite.

```bash
cd backend
npm run test:e2e
```

Variables por defecto (sobreescribibles):

| Variable | Valor por defecto |
|----------|-------------------|
| `DATABASE_URL` | `postgresql://postgres:postgres@localhost:5432/edupay_test?schema=public` |
| `JWT_SECRET` | `e2e-jwt-secret-key-at-least-32-characters` |
| `ENABLE_EMAILS` | `false` |

El archivo `test/global-setup.ts` ejecuta `prisma migrate deploy` antes de los e2e.

### Backend — entrega de boletas

`test/boleta-delivery.e2e-spec.ts` reemplaza solo al proveedor de correo.
Comprueba que el PDF guardado va adjunto al registrar o al completar una boleta
pendiente, los filtros emitida/pendiente y que editar un pago no cambie su estado.

### Backend — promoción anual (ADR-0034)

`test/annual-prepayment.e2e-spec.ts` cubre montos exactos, matrícula ya pagada,
hermanos, boleta, oferta apagada o vencida, alumnos no elegibles, dos cajas a la
vez, Webpay simultáneo, anulación, editor del plan, retiro, Académico, Dirección,
Portal, reportes, permisos y otro colegio. Los términos y la variable se prueban
en `src/payments/annual-prepayment.offer.spec.ts`.

### Backend — totales y reglas de pago (ADR-0036)

`test/accounting-totals.e2e-spec.ts` comprueba que Inicio, Conceptos y Dirección
entreguen los mismos totales, el corte por día en Chile, el cierre mensual, la
cuota obligatoria, la protección de los pagos Webpay y el motivo al anular o
quitar cuotas. La regla del día se prueba en
`src/common/billing/payment-day.spec.ts` y, en FRONT, en
`src/lib/chile-date.test.ts`.

### Backend — mensualidades y descuentos (ADR-0035)

`test/monthly-plans.e2e-spec.ts` cubre la emisión por curso, excepciones, beca
completa, emisiones simultáneas, edición de un solo mes, catálogo de descuentos,
permisos y otro colegio. Comprueba que la ficha, el Portal y Dirección reciban el
mismo descuento y que la promoción reemplace y reponga las mensualidades. Las
reglas de cada cargo se prueban en `src/charges/charge-pricing.spec.ts`.

### Backend — cobro de matrícula (ADR-0033)

`test/enrollment-fee-payments.e2e-spec.ts` cubre el cobro de matrícula: montos,
permiso, otro colegio, boleta pendiente y cobros simultáneos en caja y Webpay
([ADR-0033](../backend/docs/decisions/ADR-0033-single-payment-per-charge.md)).

### Backend — namespace ejecutivo (ADR-0031)

`test/executive.e2e-spec.ts` valida `/api/integrations/executive/v1/*` con un
JWKS **generado en la propia prueba** (claves RS256, ES256 y EdDSA efímeras y un
servidor HTTP local en `127.0.0.1`; nunca claves reales). Los datos son
sintéticos: dos colegios activos con mapping canónico, uno inactivo y uno sin
mapping (`test/helpers/executive-fixtures.ts`). El reloj es inyectable
(`ExecutiveClock`), por lo que los bordes de morosidad no dependen de la hora.

Cubre: roles permitidos y denegados, `aud`/`iss`/`exp`/`nbf`/`alg`, firma ajena,
sin mapping, tenant inactivo, `x-tenant-id` contradictorio, aislamiento entre
tenants, rechazo cruzado entre el JWT local de BL-002 y el de Identity, bordes
de morosidad (18-dic 22:00 vs 19-dic 00:05 en Chile), coherencia dashboard ↔
morosos, cursores y que el RUT jamás salga sin enmascarar ni quede en logs.

Las pruebas se corrieron contra `postgres:18-alpine` (versión de producción,
`coolify-inventory.json`); el CI y `docker-compose.yml` usan 15. Para repetirlo
en local:

```bash
docker run -d --name bl002-exec-pg18 -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=edupay_test -p 127.0.0.1:15432:5432 postgres:18-alpine
cd backend
DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:15432/edupay_test?schema=public' \
  npx jest --config ./test/jest-e2e.json --runInBand executive
```

#### Medición de consultas ejecutivas (índices diferidos)

`backend/scripts/executive-explain.ts` genera un colegio sintético de ~2.500
alumnos (27.500 cargos, 25.500 pagos), ejecuta `EXPLAIN (ANALYZE, BUFFERS)` sobre
las consultas de dashboard, morosos y resumen de matrícula y mide la latencia por
endpoint. Rechaza cualquier host que no sea local y borra sus datos al terminar:

```bash
cd backend
DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:15432/edupay_test?schema=public' \
  npx ts-node --project tsconfig.json scripts/executive-explain.ts --plans
```

### Frontend — tests unitarios

```bash
cd frontend
npm test
```

Modo watch:

```bash
npm run test:watch
```

### Lint (también corre en CI)

```bash
cd backend && npm run lint
cd frontend && npm run lint
```

### Todo el flujo (checklist manual)

```bash
docker compose up -d
cd backend && npm test && npm run test:e2e
cd ../frontend && npm test
```

---

## CI (GitHub Actions)

Workflow: [`.github/workflows/ci.yml`](../.github/workflows/ci.yml)

| Job | Pasos |
|-----|--------|
| `backend-tests` | Postgres 15 → `npm ci` → `prisma generate` → lint → unit → e2e → build |
| `frontend-tests` | `npm ci` → tests (Vitest) → lint → build |

Se dispara en **push** y **pull_request** a la rama `main`.

Revisar resultados: pestaña **Actions** del repositorio en GitHub.

---

## Inventario de archivos de prueba

### Backend — unitarios (`npm test`)

#### `src/payments/dto/create-payment-batch.dto.spec.ts`

Validación del DTO `CreatePaymentBatchDto` (misma lógica que el `ValidationPipe` en producción).

| Test | Descripción |
|------|-------------|
| multipart con montos string | `totalAmount` y `allocations` como en el browser (`"75000"`, JSON string) |
| cobro agrupado 2 alumnos | Dos líneas en `allocations`, suma = `totalAmount` |
| suma incorrecta | Debe fallar validación `allocationsSumMatchesTotal` |
| allocations vacío | Debe fallar `@ArrayMinSize` |
| body JSON directo | Sin `multipart`; array de objetos ya parseado |

#### `src/payments/payments.service.spec.ts`

`PaymentsService` con Prisma y Mail **mockeados**.

| Bloque | Tests |
|--------|--------|
| `createBatch` | Crea `PaymentGroup` + N `Payment`; verifica alumnos existentes |
| `createBatch` error | `NotFoundException` si falta un `studentId` |
| `create` | Pago individual + envío de correo si el apoderado tiene email válido |
| `create` sin correo | No llama a `sendPaymentConfirmation` si el email es inválido |
| `migrateLegacyPayments` | Pagos sin grupo se agrupan 1:1 (migración idempotente) |

#### `src/payments/payments.controller.spec.ts`

Controlador delgado: delegación al servicio y ruta del PDF subido.

| Test | Descripción |
|------|-------------|
| con archivo | Pasa `boletaFileUrl` = `/uploads/{filename}` |
| sin archivo | `createBatch(dto, undefined)` |

> Nota: se mockea `./multer.config` para evitar dependencia ESM de `uuid` en Jest.

---

### Backend — e2e (`npm run test:e2e`)

#### Helpers

| Archivo | Rol |
|---------|-----|
| `test/helpers/create-e2e-app.ts` | Arranca Nest con prefijo `/api`, `ValidationPipe`, filtros e interceptor igual que `main.ts` |
| `test/helpers/seed-e2e-db.ts` | Limpia BD y crea usuario `e2e@baselogic.cl`, curso, apoderado, 2 alumnos, concepto |
| `test/global-setup.ts` | Crea DB `edupay_test` si falta + `prisma migrate deploy` |

#### `test/app.e2e-spec.ts`

| Test | Descripción |
|------|-------------|
| `GET /api` | Health check; respuesta `{ data: { ok: true, service: 'EduPay API' } }` |

#### `test/payments.e2e-spec.ts`

Flujo completo contra Postgres real.

| Test | HTTP | Esperado |
|------|------|----------|
| multipart montos string | `POST /api/payments/batch` | `201`, grupo con 1 pago |
| suma inválida | `POST /api/payments/batch` | `400`, mensaje de validación |
| cobro 2 alumnos | `POST /api/payments/batch` | `201`, 2 payments, `boletaNumber` |
| listar grupos | `GET /api/payments/groups` | `200`, `data` + `meta` |
| sin JWT | `POST /api/payments/batch` | `401` |

#### `test/overdue-reminders.e2e-spec.ts`

Cambia una cuota mientras se envía un recordatorio anterior. Cubre el proceso
diario de las 08:00 y los recordatorios que se envían desde Comunicaciones.

| Cambio durante la ejecución | Esperado |
|------|----------|
| Cuota pagada, o pago aún sin confirmar en la base | Queda `PAID` y no recibe recordatorio de mora |
| Abono parcial | Sin aviso con el saldo anterior; la ejecución siguiente marca la mora y avisa el saldo nuevo |
| Cuota anulada | Queda `CANCELLED` y no recibe recordatorio |
| Abono después del aviso | La cuota sigue `OVERDUE` y no recibe otro aviso automático ([ADR-0037](../backend/docs/decisions/ADR-0037-partial-payments.md)) |
| Pago durante un envío desde Comunicaciones | Se omite al alumno sin deuda (`skipped`) o se informa el saldo restante |

Credenciales e2e (solo BD de test): `e2e@baselogic.cl` / `e2e-secret`.

---

### Frontend — unitarios (`npm test` en `frontend/`)

Config: [`frontend/vitest.config.ts`](../frontend/vitest.config.ts).

#### `src/lib/schemas/payment.schema.test.ts`

Schema Zod del formulario [`pagos/nuevo`](../frontend/src/app/(dashboard)/pagos/nuevo/page.tsx).

| Test | Descripción |
|------|-------------|
| pago simple | Una allocation, apoderado requerido |
| suma ≠ total | `superRefine` en `totalAmount` |
| pagador alternativo | Exige `payerName` si `useAltPayer` |
| dos alumnos | Cobro agrupado válido |

#### `src/lib/api.payment-batch.test.ts`

Función `buildPaymentBatchFormData` (lo que envía el frontend al API).

| Test | Descripción |
|------|-------------|
| serialización | `totalAmount`, `method`, `allocations` como JSON string, trim de `boletaNumber`/`notes` |
| campos opcionales | No adjunta `boletaNumber`/`notes` si están vacíos |

---

## Relación con el código de producción

```
Frontend                          Backend
─────────                         ───────
payment.schema.ts (Zod)    →      ValidationPipe + CreatePaymentBatchDto
buildPaymentBatchFormData  →      POST /api/payments/batch (multipart)
pagos/nuevo/page.tsx       →      PaymentsController.createBatch
                                  PaymentsService.createBatch
```

Al agregar campos al formulario de pago:

1. Actualizar DTO backend + `@Transform` si es multipart.
2. Actualizar `buildPaymentBatchFormData` y `payment.schema.ts`.
3. Añadir casos en los `.spec.ts` / `.test.ts` correspondientes.
4. Si el comportamiento es HTTP, añadir caso en `payments.e2e-spec.ts`.

---

## Convenciones para nuevos tests

| Tipo | Ubicación | Sufijo |
|------|-----------|--------|
| Unitario backend | Junto al módulo en `src/` | `*.spec.ts` |
| E2E backend | `backend/test/` | `*.e2e-spec.ts` |
| Unitario frontend | Junto al módulo en `src/` | `*.test.ts` |

- **E2E:** siempre base `edupay_test`, nunca producción.
- **Mocks:** Prisma y Mail en unitarios de servicio; app real en e2e.
- **Multipart:** en e2e usar `.field()` de Supertest, no solo JSON.

---

## Solución de problemas

| Síntoma | Causa probable | Acción |
|---------|----------------|--------|
| e2e: `ECONNREFUSED` | Postgres no corre | `docker compose up -d` |
| e2e: migraciones fallan | `DATABASE_URL` incorrecta | Revisar `.env` o variable de entorno |
| unit backend: 0 tests | Ejecutar desde `backend/` | `cd backend && npm test` |
| Jest no encuentra specs | `rootDir` es `src/` | Los e2e viven en `test/` con config aparte |
| CI lint rojo | Reglas ESLint | Ver `backend/eslint.config.mjs` y `frontend/eslint.config.mjs` |

---

## Referencias

- [README.md](../README.md) — levantamiento local
- [README-deploy.md](../README-deploy.md) — despliegue
- Swagger (dev): http://localhost:3001/api/docs — endpoint `POST /payments/batch`
