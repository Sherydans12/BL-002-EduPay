# ADR-0031 · Namespace ejecutivo de solo lectura (`/api/integrations/executive/v1/*`) y validación JWT/JWKS de EduPay Identity

- **Estado:** Aceptado (2026-12-17)
- **Decisiones relacionadas:** [ADR-0023](ADR-0023-bl-administrative-canonical-mapping.md), [ADR-0026](ADR-0026-billing-by-academic-year.md), [ADR-0027](ADR-0027-academic-projection-write-mode.md), [ADR-0028](ADR-0028-academic-records-managed-by-academico.md), [ADR-0029](ADR-0029-academic-enrollment-payment-status.md), `EduPayAcademico` ADR-0021 (decisión 8), `EduPayAcademico` ADR-0030, `EduPayIdentity` ADR-0008, `EduPayIdentity` ADR-0013
- **Alcance de este corte:** Solo documentación (ADR y contratos). Pendiente de implementación en el siguiente corte; no modifica código TypeScript, dependencias, `schema.prisma`, migraciones ni configuración de despliegue. **El MVP de BL-002 no incluye cambios de esquema.**

## Contexto

El 17 de diciembre de 2026 se aprobó la **Opción A** (sección 3.2 de `PANEL_DIRECCION_DISENO.md`) y las decisiones definitivas para alimentar el **Panel de Dirección** (`edupay-direccion`, Next.js con BFF del lado servidor, de solo lectura, sin base de dominio propia, con origen `https://direccion.edupay.baselogic.cl` cuyo DNS y Coolify se configuran en un corte de publicación posterior con autorización aparte): BL-002 expondrá un namespace dedicado y estrictamente de solo lectura que valida el JWT de EduPay Identity vía JWKS (`jose`) y resuelve el tenant local mediante `TenantCanonicalMapping` ([ADR-0023](ADR-0023-bl-administrative-canonical-mapping.md)).

En la base verificada (`50f426061bb0168cfbadf70d86eeda6edc99a131`), BL-002 tiene las siguientes características relevantes:

1. `JwtAuthGuard` global (`backend/src/app.module.ts:70-73`) valida únicamente el JWT **local** HS256 de BL-002 (`backend/package.json:33, 49` solo incluye `@nestjs/jwt` y `passport-jwt`, sin `jose`).
2. `TenantMiddleware` (`backend/src/core/tenant/tenant.middleware.ts:31-38`) excluye hoy `/integrations/(academico|academic-financial-projection)` ejecutando `tenantContext.run({ tenantId: null, isSuperAdmin: true }, () => next())` (L36).
3. `PrismaService` (`backend/src/prisma/prisma.service.ts:130`) aplica la extensión `global-tenant-isolation` sobre `TENANT_MODELS` (L7), pero solo inyecta `tenantId` cuando `context?.tenantId` existe (fail-open si es `null`) y **no** intercepta `$queryRaw`.
4. `TransformInterceptor` (`backend/src/main.ts:33`, `backend/src/common/interceptors/transform.interceptor.ts:50-68`) envuelve las respuestas JSON en `{ data }` (o conserva `{ data, meta }`) salvo que el handler lleve `@SkipTransform()` (`SKIP_TRANSFORM_KEY`, `backend/src/common/interceptors/transform.interceptor.ts:10`).
5. Las boletas PDF ya se descargan con autenticación y control de colegio (`GET /api/payments/:id/boleta` y `GET /api/payments/groups/:id/boleta`, PR #25), y no se exponen en el namespace ejecutivo durante el MVP.
6. Los reportes actuales (`analytics.service.ts`, `reports.service.ts`, `courses.service.ts`, `payments.service.ts`) agregan cargos y pagos en memoria y aplican **tres criterios distintos** de morosidad.
7. `backend/prisma/schema.prisma` no contiene tabla `AuditLog` de aplicación; al entregar el RUT del apoderado únicamente enmascarado en el MVP (sin revelación), **no** se requiere crear ninguna tabla nueva en BL-002.

## Decisión

### 1. Autenticación JWKS y guardarraíles obligatorios (Opción A)

Este ADR autoriza a `BL BACK` a consumir el endpoint público JWKS de EduPay Identity (`GET /.well-known/jwks.json`) exclusivamente para el namespace ejecutivo de solo lectura, como primer paso aislado alineado con la decisión 8 de `EduPayAcademico` ADR-0021. **La autenticación administrativa local que usa la contadora (`JwtAuthGuard`, `JwtStrategy` HS256, `users`/`roles`, `edupay.baselogic.cl`) no se modifica ni comparte tablas, cookies o contraseñas con Identity.**

#### Guardarraíles obligatorios

1. **Namespace dedicado y estrictamente de solo lectura:** todas las rutas viven bajo `/api/integrations/executive/v1/*` (prefijo global `/api` en `backend/src/main.ts:22-24`). Solo se exponen handlers `@Get` más el único `@Post` de búsqueda exacta sin efectos secundarios (`POST /api/integrations/executive/v1/guardians/lookup`, sección 4.4). **Nunca** inyectar `IdentityJwksReadGuard` en los controladores administrativos actuales (`/api/students`, `/api/payments`, `/api/reports`, `/api/charges`, `/api/guardians`, `/api/courses`, `/api/analytics`).
2. **Dependencia:** agregar `jose` a `backend/package.json` en el corte de implementación (reutilizando el patrón de `EduPayAcademico/apps/api/src/identity/jwks-identity-access-token-verifier.ts`).
3. **Exclusión segura en `TenantMiddleware`:** en `backend/src/core/tenant/tenant.middleware.ts:31-38`, agregar una rama separada para `/\/integrations\/executive(?:\/|$)/` que inicialice:
   ```ts
   tenantContext.run({ tenantId: null, isSuperAdmin: false }, () => next());
   ```
   **Nunca** usar `isSuperAdmin: true` (a diferencia de la línea 36 existente).
4. **Validación en `IdentityJwksReadGuard` (junto a `@Public()` para saltar `JwtAuthGuard` local):**
   - Exigir `Authorization: Bearer <token>` (sin token o malformado → `401`).
   - Verificar firma vía JWKS remoto (`createRemoteJWKSet`), `alg ∈ {RS256, ES256, EdDSA}`, `iss === IDENTITY_ISSUER`, `aud` conteniendo `IDENTITY_EXECUTIVE_AUDIENCE` (`edupay-bl-executive-api`), `exp`, `nbf`, `maxTokenAge: '10 minutes'` (`exp - iat <= 600`), y `clockTolerance` acotado.
   - Exigir claims obligatorios: `sub`, `sid`, `jti`, `iat`, `nbf`, `exp`, `iss`, `aud`, `tenant_id` (UUID), `membership_id` (UUID), `roles` (arreglo no vacío, sin duplicados).
   - **Roles aprobados:** exigir que `roles` contenga al menos uno de **`['DIRECTIVO', 'TENANT_ADMIN']`** (cualquier otro rol como `TEACHER`, `STAFF`, `STUDENT`, `GUARDIAN` o `SYSTEM_ADMIN` sin rol tenant autorizado → `403`).
   - **Mapeo canónico y estado del tenant (fail-closed):** consultar `TenantCanonicalMapping` por `canonicalTenantId = claims.tenant_id` (`backend/prisma/schema.prisma:492-506`) incluyendo `tenant { id, isActive }` (`backend/prisma/schema.prisma:114`). Si no existe mapping **o** `tenant.isActive !== true` → **`403 Forbidden`**.
   - **Rechazo de `x-tenant-id` contradictorio:** el header `x-tenant-id` nunca otorga autorización. Si viene presente (case-insensitive) y su valor recortado no coincide con `mapping.tenantId` → **`403 Forbidden`**.
   - **Fijación del contexto de tenant (fail-closed):** obtener `const store = tenantContext.getStore()` (siguiendo el mismo patrón de `JwtStrategy` en `backend/src/auth/strategies/jwt.strategy.ts:47-52`). Si `!store` → **`403 Forbidden`**. Asignar `store.tenantId = mapping.tenantId` y `store.isSuperAdmin = false`. Adjuntar `request.executivePrincipal = { sub, sid, jti, membershipId, canonicalTenantId, localTenantId, roles }`.
   - **Defensa en profundidad en servicios y SQL:** todo método del servicio ejecutivo verifica `localTenantId` no nulo y toda consulta `$queryRaw` lleva explícitamente `WHERE "tenantId" = $1` (nunca depender únicamente de `global-tenant-isolation`).
5. **CORS cerrado:** el navegador del Panel de Dirección solo habla con su BFF y con Identity. **No** agregar `https://direccion.edupay.baselogic.cl` a `allowedOrigins` en `backend/src/main.ts:37-44`. La configuración de DNS y Coolify del panel corresponde a un corte de publicación posterior, con autorización aparte.
6. **Variables de entorno (solo nombres y propósito, sin secretos):**
   - `IDENTITY_JWKS_URI` (URL HTTPS en producción del JWKS de Identity)
   - `IDENTITY_ISSUER` (emisor exacto esperado)
   - `IDENTITY_EXECUTIVE_AUDIENCE` (valor acordado: `edupay-bl-executive-api`)
   - `IDENTITY_JWT_ALGORITHMS` (por defecto `RS256,ES256,EdDSA`)
   - `IDENTITY_CLOCK_SKEW_SECONDS` (tolerancia de reloj acotada, ej. `5`–`30`)
   - `IDENTITY_JWKS_CACHE_MAX_AGE_MS`, `IDENTITY_JWKS_COOLDOWN_MS`, `IDENTITY_JWKS_TIMEOUT_MS`

### 2. Criterio de morosidad canónico (SOLO en endpoints nuevos)

#### Tipo de columna y fórmula SQL definitiva

`Charge.dueDate` está declarado en Prisma como `DateTime` sin `@db.Timestamptz` (`backend/prisma/schema.prisma:344`), lo que en PostgreSQL corresponde a `"dueDate" TIMESTAMP(3) NOT NULL` (`backend/prisma/migrations/20260622051032_init_saas_billing_architecture/migration.sql:27`), es decir, `timestamp(3) without time zone`. En todas las rutas productivas se escribe con `new Date('YYYY-MM-DD')` (`backend/src/charges/charges.service.ts:233, 481, 736, 774`), quedando almacenado como medianoche UTC (`YYYY-MM-DD 00:00:00.000`) de la fecha de calendario.

En consecuencia, en todos los endpoints bajo `/api/integrations/executive/v1/*`, un cargo (`charges`) se considera **moroso** si y solo si cumple simultáneamente:

```sql
"deletedAt" IS NULL
AND status NOT IN ('CANCELLED', 'PAID')
AND "dueDate"::date < (now() AT TIME ZONE 'America/Santiago')::date
AND (amount - "paidAmount") > 0
```

- **Regla crítica:** **NUNCA** aplicar `AT TIME ZONE 'America/Santiago'` sobre `"dueDate"`. Al almacenarse como `timestamp(3) without time zone` en medianoche `00:00:00`, desplazarlo a UTC-3 / UTC-4 retrocedería la fecha de vencimiento un día completo.
- El cálculo de "hoy en Chile" usa `(now() AT TIME ZONE 'America/Santiago')::date`, consistente con `institutionalDate()` (`backend/src/academic-years/academic-years.service.ts:186`).
- El monto moroso de ese cargo es `amount - "paidAmount"`. Encapsular el predicado en un único helper SQL compartido por `dashboard`, `financial-summary`, `guardians`, `delinquents` y `enrollment-summary`.
- **Los reportes y endpoints actuales de BL-002 no cambian.**
- *Garantía de consistencia:* el conteo y monto total de morosidad en `GET /api/integrations/executive/v1/dashboard` debe coincidir exactamente con la suma de `GET /api/integrations/executive/v1/delinquents` para el mismo `canonicalAcademicYearId`.

#### Auditoría completa de todas las rutas de escritura de `dueDate` y excepciones

Se revisaron todas las escrituras sobre la tabla `charges` y referencias a `dueDate` en `backend/src/`, `backend/prisma/` y `backend/scripts/`:

| Ruta / módulo | Archivo y líneas | ¿Escribe `dueDate`? | Comportamiento y excepciones |
| --- | --- | --- | --- |
| `ChargesService.issueEnrollmentFees` | `backend/src/charges/charges.service.ts:233` | **Sí** | `new Date(dueDate)`. `PreviewEnrollmentFeesDto` (`backend/src/charges/dto/create-charge.dto.ts:45-47`) valida estrictamente `^\d{4}-\d{2}-\d{2}$` + `@IsDateString({ strict: true })` → siempre `YYYY-MM-DD 00:00:00.000`. |
| `ChargesService.setupFinancialPlan` | `backend/src/charges/charges.service.ts:481` | **Sí** | `new Date(charge.dueDate)`. **Excepción potencial de DTO:** `FinancialPlanChargeDto` (`backend/src/charges/dto/create-charge.dto.ts:22-23`) valida solo `@IsDateString()` (sin regex `YYYY-MM-DD`). El frontend de BL-002 envía `YYYY-MM-DD` (`frontend/src/app/(dashboard)/cobranzas/setup/page.tsx:143, 336, 401, 473`), por lo que en operación normal queda en `00:00:00.000`; sin embargo, un cliente externo que enviara un ISO con offset horario negativo (ej. `2026-12-18T22:00:00-03:00`) se normalizaría a `2026-12-19T01:00:00Z` corriendo `"dueDate"::date` al día siguiente. Se recomienda (hardening posterior fuera de este corte) restringir `FinancialPlanChargeDto.dueDate` a `YYYY-MM-DD`. |
| `ChargesService.updateFinancialPlan` (alta y edición) | `backend/src/charges/charges.service.ts:736, 774` | **Sí** | `new Date(payloadCharge.dueDate)` con el mismo `FinancialPlanChargeDto` (`create-charge.dto.ts:22-23`, misma observación). |
| `ChargesService` (reconciliación y soft-delete) | `backend/src/charges/charges.service.ts:350-356, 698-701` | **No** | Solo actualiza `paidAmount`, `status` o `deletedAt`. |
| `BillingCronService` | `backend/src/billing-cron/billing-cron.service.ts:20-21, 38, 56-59` | **No** | Solo lee `dueDate: { lt: today }` (L38, usando `today.setHours(0, 0, 0, 0)` hora local del servidor, L20-21) y actualiza `status: ChargeStatus.OVERDUE` (L58). Nunca modifica `dueDate`. |
| Proyección académica v2 | `backend/src/integrations/academic-financial-projection/academic-financial-projection.service.ts:149-160` | **No** | Nunca crea ni actualiza `Charge` ni escribe `dueDate`; solo consulta cargos existentes para reportar estado de pago de matrícula. |
| `PaymentsService` y `PortalService` | `backend/src/payments/payments.service.ts:190-196, 356-362` y `backend/src/portal/portal.service.ts:362-368` | **No** | Solo actualizan `paidAmount` y `status`. |
| `CommunicationsService` | `backend/src/communications/communications.service.ts:659-672` | **No** | Parsea `metadata.dueDate` únicamente para renderizar correos; no escribe en `charges`. |
| Scripts de seed (desarrollo/pruebas) | `backend/prisma/seed.ts:361, 381, 441`; `backend/prisma/seed-portal-test.ts:267, 281, 295, 309`; `backend/scripts/seed-colegio-pruebas.ts:297`; `backend/scripts/seed-demo-tenant.ts:333, 343, 353` | **Sí (solo dev/test)** | **Excepción en `seed.ts`:** construye `new Date(now.getFullYear(), month, day)` en hora local del host (en `America/Santiago` UTC-3/UTC-4 guarda `03:00`/`04:00` del mismo día; en un host UTC+X retrocedería un día al pasar a UTC). Los demás seeds usan `T12:00:00.000Z` (mediodía UTC), donde `"dueDate"::date` coincide siempre con la fecha calendario. No afectan datos productivos. |

#### Diferencias con los tres criterios existentes en BL-002

| # | Criterio existente | Archivos y líneas | Diferencia respecto al criterio canónico |
| --- | --- | --- | --- |
| **1** | `status === 'OVERDUE' \|\| (dueDate <= now && pending > 0)` (inclusivo del instante/día actual, reloj `now` del servidor) | `backend/src/analytics/analytics.service.ts:238-242` y `backend/src/reports/reports.service.ts:298-303` | Incluye cargos que vencen **hoy** (`<= now`), usa el reloj del servidor en lugar de la fecha calendario en `America/Santiago`, y además fuerza como moroso un cargo marcado `OVERDUE` aunque su `dueDate` sea futura. |
| **2** | `dueDate < now` (o `dueDate < today`) estricto, reloj local del servidor | `backend/src/courses/courses.service.ts:111-114` (`new Date(charge.dueDate) < new Date() \|\| status === 'OVERDUE'`) y `backend/src/charges/charges.service.ts:620-624` (`dueDate >= today` se excluye, junto a `CANCELLED`/`PAID`) | Depende de la zona horaria del servidor en vez de `America/Santiago`; además `courses.service.ts` incluye `status === 'OVERDUE'` aunque la fecha no haya vencido y compara con hora exacta (`new Date()`), no con inicio de día. |
| **3** | Solo `status === 'OVERDUE'` (materializado por `billing-cron.service.ts`) | `backend/src/students/students.service.ts:177-179`, `backend/src/guardians/guardians.service.ts:131-133` y `backend/src/reports/reports.service.ts:559-561` | Queda desfasado entre ejecuciones del cron diario: un cargo vencido hoy a las 00:00 no aparece hasta que el cron actualice su `status`, y un cargo con `status = 'OVERDUE'` y `dueDate` futura sí se contabiliza. |

### 3. Privacidad (RUN/IPE), boletas PDF y exportaciones en el MVP

- **Sin exportaciones** (XLSX/CSV) en el MVP.
- **Sin enlaces a boletas PDF:** ningún endpoint ejecutivo devuelve `boletaFileUrl` (solo `boletaNumber` y `isBoletaPending`). Las boletas PDF ya se descargan en BL-002 con autenticación y control de colegio (PR #25) y quedan fuera del alcance del Panel de Dirección en el MVP.
- **RUT del apoderado solo enmascarado en BL-002 (decisión aprobada):**
  - BL-002 **no** revela el RUT completo del apoderado en el MVP (no existe endpoint de revelación ni tabla de auditoría en BL-002).
  - En todos los endpoints que retornan datos de apoderado (`financial-summary`, `guardians`, `guardians/:id` y `guardians/lookup`), se entrega únicamente `rutMasked: string | null` (p. ej. `**.***.123-K`, conservando solo los últimos dígitos y dígito verificador; `null` si el apoderado no tiene RUT registrado). Nunca se entrega `rut` ni `payerRut` en texto plano.
  - Para **alumnos**, la revelación explícita y auditada de RUN/IPE ocurre en el servicio dueño (Académico: `GET /api/v1/students/:id/details`, `EduPayAcademico` ADR-0030).
  - **Nunca** enviar RUN/IPE/RUT en URLs, query strings, logs de acceso ni guardar respuestas de lookup en la caché del BFF.

### 4. Endpoints del namespace `/api/integrations/executive/v1/*` (sección 5.3, paso 3)

#### Convenciones comunes

- **Envelope JSON:** se aplica `@SkipTransform()` (`backend/src/common/decorators/skip-transform.decorator.ts:10`, `backend/src/common/interceptors/transform.interceptor.ts:50-52`) para devolver JSON directo (`{ ... }` o `{ items, nextCursor, totalCount? }`) sin doble envoltorio `{ data }`, alineado con la paginación por cursor de Académico.
- **Paginación por cursor:** cursor opaco en base64url que codifica la tupla de orden determinista (ej. `{ sortValue, id }`), validado estrictamente (`400` si es inválido o no coincide con `sortBy`/`sortOrder`). Consulta `LIMIT (limit + 1)`; `nextCursor` es `null` cuando no hay más filas.
- **Límites:** `limit` entero `1..100` (default `50`), salvo donde se indique un tope menor. `totalCount` es opcional (solo se calcula cuando se pide `includeTotal=true` para evitar `COUNT(*)` costosos en tablas grandes).
- **Búsqueda tokenizada (`search`):** máximo **6 tokens** (`1..160` caracteres); si la API recibe más de 6 tokens responde **`400 Bad Request`** (el BFF normaliza y recorta a ≤ 6 tokens antes de llamar).
- **Agregación:** **100 % en SQL** (`SUM(...) FILTER (WHERE ...)`, `COUNT(DISTINCT ...) FILTER (...)`, `DATE_TRUNC(...)`, `GROUP BY`). **Nunca** cargar todos los cargos o pagos de un año en memoria para agregar en JavaScript.
- **Identificadores canónicos:** los contratos públicos aceptan y devuelven `canonicalAcademicYearId`, `canonicalCourseId`, `canonicalStudentId` y `canonicalEnrollmentId` (UUID) en lugar de depender de IDs enteros locales (salvo `guardian.id` y `payment.id`, que son entidades propias de BL-002 sin equivalente en Académico).

#### 4.1 `GET /api/integrations/executive/v1/academic-years`

- **Propósito:** listar años académicos del tenant incluyendo `canonicalAcademicYearId` (resuelve la omisión del `select` en `backend/src/academic-years/academic-years.service.ts:34-40`) para emparejar el selector de año con Académico.
- **Query DTO:** ninguno (catálogo acotado; máx. 100 filas).
- **Response DTO:**
  ```ts
  {
    items: Array<{
      id: number;
      canonicalAcademicYearId: string | null; // UUID
      label: string;
      startDate: string; // YYYY-MM-DD
      endDate: string;   // YYYY-MM-DD
      status: 'DRAFT' | 'ACTIVE' | 'CLOSED' | 'ARCHIVED';
      isInstitutional: boolean;
    }>;
  }
  ```

#### 4.2 `GET /api/integrations/executive/v1/dashboard`

- **Propósito:** KPIs financieros, recaudación mensual, salud de matrícula/mensualidades, conteo de proyección `PENDING_INTAKE`/`CONFLICT` y resumen financiero de **todos** los cursos del año (no solo top 5).
- **Query DTO:**
  - `canonicalAcademicYearId: UUID` (**obligatorio**; `404` si el año no existe o no está vinculado en el tenant).
- **Response DTO:**
  ```ts
  {
    canonicalAcademicYearId: string;
    label: string;
    asOfDate: string; // YYYY-MM-DD en America/Santiago
    kpis: {
      activeStudents: number;
      activeCourses: number;
      expectedRevenue: number;
      collectedRevenue: number;
      collectedThisMonth: number;
      collectedPreviousMonth: number;
      overdueDebt: number;          // criterio canónico
      overdueStudentsCount: number; // criterio canónico
      collectionRate: number;       // 0..100 (2 decimales), 0 si expectedRevenue === 0
    };
    projectionIntake: {
      applied: number;
      pendingIntake: number;
      conflict: number;
      skipped: number;
    }; // desde academic_financial_projections."writeOutcome" (schema.prisma:545)
    matriculaBreakdown: {
      expected: number;
      collected: number;
      overdue: number;
      pending: number;
      studentsIssued: number;
      studentsPaid: number;
    };
    mensualidadesBreakdown: {
      expected: number;
      collected: number;
      overdue: number;
      pending: number;
    };
    revenueByMonth: Array<{
      month: string; // YYYY-MM (año académico y otros meses con pagos, ADR-0036)
      total: number;
      count: number;
    }>;
    courses: Array<{
      canonicalCourseId: string | null;
      courseName: string;
      activeStudents: number;
      expectedRevenue: number;
      collectedRevenue: number;
      overdueDebt: number;
      overdueStudentsCount: number;
      collectionRate: number;
    }>; // todos los cursos del año
  }
  ```
- **SQL:** todas las métricas se calculan con consultas SQL agregadas filtrando explícitamente `WHERE "tenantId" = $1`, `"academicYearId" = $2` y `enrollments.status = 'ACTIVE'` (salvo lo ya pagado por alumnos dados de baja, decisión 12), aplicando el predicado canónico `"dueDate"::date < (now() AT TIME ZONE 'America/Santiago')::date` para morosidad.

#### 4.3 `GET /api/integrations/executive/v1/students/by-canonical/:canonicalStudentId/financial-summary`

- **Propósito:** bloque financiero de Alumno 360 consultado por `canonicalStudentId` (UUID de Académico).
- **Params / Query DTO:**
  - `canonicalStudentId: UUID` (obligatorio)
  - `canonicalAcademicYearId: UUID` (**obligatorio**)
  - `chargesLimit?: number` (`1..100`, default `50`)
  - `paymentsCursor?: string` (opcional, cursor opaco)
  - `paymentsLimit?: number` (`1..50`, default `20`)
- **Resolución de estado:**
  - Si existe `Student` con `(tenantId, canonicalStudentId)` y `deletedAt IS NULL` → `linkStatus: 'LINKED'`.
  - Si no existe, revisar `AcademicFinancialProjection` (`tenantId`, `academicStudentId`, `schema.prisma:515, 545`): si existe con `writeOutcome = 'PENDING_INTAKE'` → `200` con `linkStatus: 'PENDING_INTAKE'` y bloque financiero `null`; si `writeOutcome = 'CONFLICT'` → `200` con `linkStatus: 'CONFLICT'` y bloque financiero `null`; si no existe en ninguna tabla → `404`.
- **Response DTO:**
  ```ts
  {
    canonicalStudentId: string;
    canonicalAcademicYearId: string;
    linkStatus: 'LINKED' | 'PENDING_INTAKE' | 'CONFLICT';
    financial: null | {
      financialSetup: 'PENDING' | 'CONFIGURED' | null;
      guardian: {
        id: number;
        name: string;
        email: string | null;
        phone: string | null;
        rutMasked: string | null; // solo enmascarado, nunca texto plano
      } | null;
      siblings: Array<{
        canonicalStudentId: string | null;
        name: string;
        canonicalCourseId: string | null;
        courseName: string | null;
      }>; // máx. 20, sin rut
      summary: {
        totalInvoiced: number;
        totalPaid: number;
        totalOverdue: number; // criterio canónico
        totalPending: number; // totalInvoiced - totalPaid (>= 0)
      }; // agregado en SQL
      charges: Array<{
        id: number;
        conceptName: string;
        isEnrollmentFee: boolean;
        dueDate: string; // YYYY-MM-DD (desde "dueDate"::date)
        amount: number;
        paidAmount: number;
        pendingAmount: number;
        status: 'PENDING' | 'PARTIALLY_PAID' | 'PAID' | 'OVERDUE' | 'CANCELLED';
        isOverdueCanonical: boolean;
      }>;
      payments: {
        items: Array<{
          id: number;
          paymentDate: string; // ISO-8601
          amount: number;
          method: 'CASH' | 'DEBIT' | 'CREDIT' | 'CHECK' | 'TRANSFER' | 'WEBPAY';
          source: 'MANUAL' | 'PORTAL';
          conceptName: string | null;
          boletaNumber: string | null; // sin boletaFileUrl
          isBoletaPending: boolean;
          // sin payerRut
        }>;
        nextCursor: string | null;
      };
    };
  }
  ```

#### 4.4 `GET /api/integrations/executive/v1/guardians`, detalle y `POST /api/integrations/executive/v1/guardians/lookup`

- **Listado `GET /api/integrations/executive/v1/guardians`:**
  - **Query DTO:**
    - `canonicalAcademicYearId: UUID` (**obligatorio**; evita mezclar deuda histórica de otros años)
    - `cursor?: string` (opcional, cursor opaco)
    - `limit?: number` (`1..100`, default `50`)
    - `search?: string` (`trim().min(1).max(160)`, máx. 6 tokens AND sobre `name`, `email`, `phone`; `400` si excede 6 tokens; **no** busca por `rut` en `GET`)
    - `onlyOverdue?: 'true'` (opcional; `HAVING` deuda familiar canónica `> 0`)
    - `includeTotal?: 'true'` (opcional)
  - **Orden determinista:** `name ASC`, `id ASC`.
  - **Response DTO:**
    ```ts
    {
      items: Array<{
        id: number;
        name: string;
        email: string | null;
        phone: string | null;
        rutMasked: string | null; // solo enmascarado, nunca texto plano
        familyOverdueDebt: number; // suma SQL con criterio canónico para canonicalAcademicYearId
        students: Array<{
          canonicalStudentId: string | null;
          name: string;
          canonicalCourseId: string | null;
          courseName: string | null;
          overdueDebt: number;
        }>;
      }>;
      nextCursor: string | null;
      totalCount?: number;
    }
    ```
- **Detalle `GET /api/integrations/executive/v1/guardians/:id?canonicalAcademicYearId=<UUID>`:** devuelve el mismo objeto de apoderado (con `rutMasked`, nunca RUT en texto plano), `familyOverdueDebt` y sus hijos vinculados; `404` si no pertenece al tenant.
- **Lookup exacto por RUT en el MVP — `POST /api/integrations/executive/v1/guardians/lookup`:**
  - **Propósito:** soportar búsqueda de apoderado por RUT en la búsqueda global del BFF (`POST /api/search`) sin exponer el RUT en URLs, query strings ni historial de proxy.
  - **Efectos secundarios:** ninguno (estrictamente de solo lectura).
  - **Headers de respuesta:** `Cache-Control: private, no-store`. Sujeto a rate-limiting dedicado.
  - **Request Body DTO:**
    ```ts
    {
      rut: string; // 2..20 caracteres; normalizado en servidor para comparar contra rut_normalized
      canonicalAcademicYearId?: string; // UUID opcional para calcular familyOverdueDebt del año
    }
    ```
  - **Response DTO (RUT enmascarado, nunca en texto plano):**
    ```ts
    {
      items: Array<{
        id: number;
        name: string;
        email: string | null;
        phone: string | null;
        rutMasked: string | null;
        familyOverdueDebt: number | null; // presente si se envió canonicalAcademicYearId
        students: Array<{
          canonicalStudentId: string | null;
          name: string;
          canonicalCourseId: string | null;
          courseName: string | null;
        }>;
      }>; // acotado (máx. 5 resultados por tenant; en la práctica 0 o 1 por @@unique([tenantId, rut]))
    }
    ```
  - **Log estructurado obligatorio:** registra **únicamente** `requestId`, `actorSub` (`executivePrincipal.sub`) y `resultCount` (cantidad de resultados). **Nunca** incluye el RUT consultado, el `rutNormalized` ni nombres/contactos.

#### 4.5 `GET /api/integrations/executive/v1/delinquents`

- **Propósito:** listado paginado por cursor de alumnos morosos bajo el criterio canónico, ordenable por monto o antigüedad.
- **Query DTO:**
  - `canonicalAcademicYearId: UUID` (**obligatorio**)
  - `canonicalCourseId?: UUID` (opcional)
  - `sortBy?: 'overdueAmount' | 'oldestDueDate'` (default `'overdueAmount'`)
  - `sortOrder?: 'asc' | 'desc'` (default `'desc'` para `overdueAmount`, `'asc'` para `oldestDueDate`)
  - `cursor?: string` (opcional, cursor opaco `{ sortValue, studentId }`)
  - `limit?: number` (`1..100`, default `50`)
  - `includeTotal?: 'true'` (opcional)
- **Agregación:** SQL `GROUP BY "studentId"` con `HAVING SUM(amount - "paidAmount") FILTER (criterio canónico) > 0`.
- **Response DTO:**
  ```ts
  {
    items: Array<{
      canonicalStudentId: string | null;
      studentName: string;
      canonicalCourseId: string | null;
      courseName: string;
      guardianId: number;
      guardianName: string;
      overdueAmount: number;
      overdueChargesCount: number;
      oldestDueDate: string; // YYYY-MM-DD (desde MIN("dueDate"::date))
    }>;
    nextCursor: string | null;
    totalCount?: number;
  }
  ```

#### 4.6 `GET /api/integrations/executive/v1/enrollment-summary`

- **Propósito:** avance financiero de matrícula (setup, emisión y pago de cargo `"isEnrollmentFee"`) por curso para el año seleccionado.
- **Query DTO:**
  - `canonicalAcademicYearId: UUID` (**obligatorio**)
  - `cursor?: string` (opcional)
  - `limit?: number` (`1..100`, default `50`)
- **Agregación:** 100 % SQL sobre `enrollments` (`status = 'ACTIVE'`), `charges` (`"isEnrollmentFee" = true`) y `academic_financial_projections` (`"writeOutcome"`), filtrando explícitamente `WHERE "tenantId" = $1`.
- **Response DTO:**
  ```ts
  {
    canonicalAcademicYearId: string;
    totals: {
      activeEnrollments: number;
      financialSetupConfigured: number;
      financialSetupPending: number;
      enrollmentFeeIssued: number;
      enrollmentFeePaid: number;
      enrollmentFeePending: number;
      enrollmentFeeOverdue: number; // criterio canónico
      pendingIntakeCount: number;
      conflictCount: number;
    };
    items: Array<{
      canonicalCourseId: string | null;
      courseName: string;
      activeEnrollments: number;
      financialSetupConfigured: number;
      financialSetupPending: number;
      enrollmentFeeIssued: number;
      enrollmentFeePaid: number;
      enrollmentFeePending: number;
      enrollmentFeeOverdue: number;
      pendingIntakeCount: number;
      conflictCount: number;
    }>;
    nextCursor: string | null;
  }
  ```

## Índices compuestos — Estado: **Diferido** (fuera del MVP)

Por decisión aprobada el **2026-12-17**, **el MVP de BL-002 no incluye cambios de esquema** (ninguna migración Prisma, ningún índice nuevo y ninguna tabla de auditoría; `RUN_MIGRATIONS` permanece `false`). Al volumen actual (~242 alumnos y 12 cursos), las consultas agregadas en SQL son suficientes sin alterar la base productiva.

### Candidatos diferidos para reevaluación

- `Payment` (`payments`, `schema.prisma:325`): `(tenantId, paymentDate)`, `(tenantId, studentId)`, `(tenantId, chargeId)`, `(tenantId, paymentGroupId)`.
- `Charge` (`charges`, `schema.prisma:352-353`): `(tenantId, status, dueDate)`, `(tenantId, studentId)`, `(tenantId, isEnrollmentFee)`, `(tenantId, enrollmentId, dueDate)`.
- `Student` (`students`, `schema.prisma:226-230`): `(tenantId, rutNormalized)`.
- `Guardian` (`guardians`, `schema.prisma:184-185`): `(tenantId, rutNormalized)` (relevante para `POST /guardians/lookup`).

### Criterio de reevaluación y gates obligatorios futuros

1. **Medición previa obligatoria:** antes de proponer una migración futura, ejecutar `EXPLAIN ANALYZE` de todas las consultas ejecutivas sobre **datos sintéticos de volumen ≥ 10x el actual** (≥ 2.420 alumnos y su volumen equivalente de `charges`/`payments`) en una instancia local/clon PostgreSQL 18.
2. **Gates obligatorios si las mediciones justifican proponer una migración** (`BL-002/AGENTS.md` y `docs/operations/RUNBOOK.md:37-126`):
   - Mantener `RUN_MIGRATIONS=false` en `BL BACK`.
   - Verificar el ledger `_prisma_migrations` contra el catálogo de migraciones (`backend/prisma/migrations/`, 33 migraciones en la base `50f42606`, última `20261127171000_enrollment_fee_draft`) y confirmar destino PostgreSQL 18 por UUID en Coolify.
   - Backup verificado de PostgreSQL 18 BL-002 (`edupay-backup.service` cubre Académico e Identity PG15, **no** BL-002 PG18, `RUNBOOK.md:99`).
   - Ensayo previo en un clon PostgreSQL 18 con restauración verificada (evaluando `CREATE INDEX CONCURRENTLY` fuera de transacción si el volumen lo amerita).
   - Autorización específica para la ventana productiva y migrador inmutable pinneado por digest.

## Pruebas mínimas obligatorias (corte de implementación)

- **Autenticación y guardarraíles JWKS:**
  - Sin token / token malformado / firma inválida / expirado / `exp - iat > 600` / `alg` no permitido (ej. `HS256` local de BL-002) → `401`.
  - `iss` o `aud` distinto a `IDENTITY_ISSUER` / `edupay-bl-executive-api` → `401`.
  - Token sin `tenant_id` o `membership_id` o con `roles` duplicados → `401`/`403`.
  - Roles `TEACHER`, `STAFF`, `STUDENT`, `GUARDIAN` → `403`.
  - Roles `DIRECTIVO` y `TENANT_ADMIN` → `200`.
  - Tenant sin `TenantCanonicalMapping` → `403`.
  - Tenant con `TenantCanonicalMapping` pero `Tenant.isActive = false` → `403`.
  - Header `x-tenant-id` contradictorio → `403`.
  - `TenantMiddleware` fija `{ tenantId: null, isSuperAdmin: false }` (nunca `isSuperAdmin: true`).
  - Mutaciones (`POST`/`PATCH`/`PUT`/`DELETE`) sobre `/api/integrations/executive/v1/*` (salvo `POST /guardians/lookup`) → `404`/`405`.
  - Token JWT de Identity enviado a `/api/students` o `/api/payments` → `401` (nunca aceptado por `JwtAuthGuard` local).
- **Aislamiento cross-tenant:** 2 tenants sintéticos con mappings distintos; ningún parámetro (`canonicalStudentId`, `canonicalAcademicYearId`, `guardianId`, `cursor`, `POST /guardians/lookup` con `{ rut }`) permite leer datos del otro tenant.
- **Consistencia de morosidad canónica y pruebas de borde de zona horaria (obligatorias):**
  - `dashboard.kpis.overdueDebt` === suma de `delinquents[].overdueAmount` y `overdueStudentsCount` === total de `delinquents`.
  - **Prueba de borde 1 (mismo día tarde en Chile, ya día siguiente en UTC):** cargo con `dueDate = 2026-12-18` (`2026-12-18 00:00:00`) y saldo `> 0`, consultado el **18-dic a las 22:00 hora de Chile** (`America/Santiago`, correspondiente a `2026-12-19T01:00:00Z` en UTC) → **NO es moroso**.
  - **Prueba de borde 2 (inicio del día siguiente en Chile):** el mismo cargo con `dueDate = 2026-12-18` consultado el **19-dic a las 00:05 hora de Chile** (`America/Santiago`, correspondiente a `2026-12-19T03:05:00Z` en UTC) → **SÍ es moroso**.
  - Cargo vencido ayer con `status = 'PENDING'` y saldo `> 0` → **sí** cuenta; cargo `CANCELLED`, `PAID` o `deletedAt != null` → **no** cuenta.
- **Lookup de apoderado y privacidad:**
  - `POST /api/integrations/executive/v1/guardians/lookup` devuelve `rutMasked` (nunca RUT en texto plano), incluye `Cache-Control: private, no-store`, no produce efectos secundarios y su log estructurado contiene únicamente `requestId`, `actorSub` y `resultCount` (verificado mediante spy/captura de logs que **no** contiene el RUT).
  - Ninguna respuesta del namespace contiene `rut` en texto plano, `payerRut` ni `boletaFileUrl`.
  - `GET /guardians?search=` con más de 6 tokens responde `400`.
- **Regresión:** suite de autenticación administrativa local de BL-002 (contadora) y reportes existentes sin cambios ni regresiones.

## Orden de despliegue obligatorio y rollback

> **Motivo crítico:** EduPay Académico valida el claim `roles` del JWT con un `z.enum(identityRoles)` estricto (`EduPayAcademico/apps/api/src/identity/jwks-identity-access-token-verifier.ts:23`). Si EduPay Identity emite un token con `DIRECTIVO` antes de desplegar Académico actualizado, Académico rechazará ese JWT con `401 Unauthorized` (`The access token is invalid.`).

### Secuencia obligatoria

1. **EduPay Académico (primero, en paralelo con paso 2):** desplegar la versión de API y Web que acepta `DIRECTIVO` en `identityRoles`, incorpora `ReadAcademicStructure` / `academicReadScope()`, expone los endpoints de lectura acordados, audita la revelación de RUN/IPE mediante `ACADEMIC_AUDIT_PORT`, habilita el alta de cuentas `DIRECTIVO` solo para `TENANT_ADMIN` y muestra el aviso con enlace al Panel de Dirección en `apps/web` para usuarios `DIRECTIVO`. Confirmar que `IDENTITY_AUDIENCE` coincide con la audiencia académica existente (Académico ya acepta `aud` como string o arreglo en `jwks-identity-access-token-verifier.ts:15`).
2. **BL-002 (primero, en paralelo con paso 1):** desplegar `BL BACK` con `IdentityJwksReadGuard`, la exclusión segura `{ tenantId: null, isSuperAdmin: false }` en `TenantMiddleware` y el namespace `/api/integrations/executive/v1/*` configurado con `IDENTITY_ISSUER`, `IDENTITY_JWKS_URI` e `IDENTITY_EXECUTIVE_AUDIENCE=edupay-bl-executive-api`. El MVP de BL-002 **no** incluye cambios de esquema (los índices compuestos quedan diferidos y `RUN_MIGRATIONS` permanece `false`). Verificar que la autenticación local de la contadora no presenta regresiones.
3. **EduPay Identity (después de verificar pasos 1 y 2):** aplicar la migración aditiva idempotente de `RoleCode` (`DIRECTIVO`) tras verificar ledger, backup y ensayo en clon; desplegar Identity con soporte multi-audiencia (`JWT_AUDIENCE=edupay-academico-api,edupay-bl-executive-api`, exigiendo internamente la audiencia primaria) y el origen exacto `https://direccion.edupay.baselogic.cl` en `IDENTITY_TRUSTED_WEB_ORIGINS`. Verificar que los tokens existentes siguen siendo aceptados por Académico y que las rutas DIE excluyen `DIRECTIVO`.
4. **Habilitación final (solo tras verificar paso 3):** en un corte de publicación posterior con autorización específica para DNS y Coolify, desplegar la aplicación independiente `edupay-direccion` (Next.js + BFF) en `https://direccion.edupay.baselogic.cl` y, recién entonces, provisionar/asignar las primeras memberships con rol `DIRECTIVO` y ejecutar las pruebas de humo con datos sintéticos.

### Rollback por servicio

- **Panel de Dirección (`edupay-direccion`):** detener o revertir el servicio/imagen en Coolify. No almacena datos de dominio propios; Académico, Identity y BL-002 siguen operando sin cambios.
- **Memberships `DIRECTIVO`:** revocar o suspender las memberships `DIRECTIVO` desde Identity (corta las sesiones activas y el refresh; los access tokens vigentes expiran como máximo en `JWT_ACCESS_TTL_SECONDS`, ≤ 600 s).
- **EduPay Identity:** revertir la configuración (`JWT_AUDIENCE` de vuelta al valor único `edupay-academico-api` y retirar `https://direccion.edupay.baselogic.cl` de `IDENTITY_TRUSTED_WEB_ORIGINS`) y la imagen al digest anterior pinneado. **No** eliminar el valor `'DIRECTIVO'` del enum PostgreSQL `RoleCode` (PostgreSQL no soporta `DROP VALUE` de forma segura; el valor inactivo en el enum es inocuo si ninguna membership lo usa).
- **BL-002:** revertir la imagen de `BL BACK` al digest anterior pinneado y retirar las variables `IDENTITY_*` nuevas. Los endpoints ejecutivos dejan de responder, no hay cambios de esquema que revertir en el MVP y la autenticación local de la contadora permanece intacta.
- **EduPay Académico:** revertir las imágenes de API/Web al digest anterior pinneado **únicamente después** de confirmar que Identity no está emitiendo tokens con `DIRECTIVO` ni con audiencias incompatibles (paso de rollback de Identity y revocación de memberships completados).

## Estado de decisiones

Todas las decisiones de alcance de `ADR-0031` quedaron cerradas y aceptadas el **2026-12-17**:

- Roles aceptados: `roles ∈ {DIRECTIVO, TENANT_ADMIN}`; audiencia `edupay-bl-executive-api`; CORS cerrado al panel (`https://direccion.edupay.baselogic.cl`, cuyo DNS y Coolify van en corte de publicación posterior con autorización aparte).
- RUT de apoderado solo enmascarado en el MVP (sin revelación ni tabla de auditoría); se incluye `POST /api/integrations/executive/v1/guardians/lookup` con body `{ rut }`, respuesta enmascarada y log estructurado sin RUT.
- Morosidad canónica: `"dueDate"::date < (now() AT TIME ZONE 'America/Santiago')::date` y saldo `> 0`, sin aplicar `AT TIME ZONE` sobre `"dueDate"`, con pruebas de borde obligatorias (18-dic 22:00 CL vs 19-dic 00:05 CL).
- Índices compuestos movidos a **Diferido** (MVP de BL-002 sin cambios de esquema; reevaluar con `EXPLAIN ANALYZE` sobre volumen sintético ≥ 10x).

## Implementación (Corte 4)

Implementada en la rama local `codex/panel-direccion-bl` (base `109ef303`), sin `push` ni despliegue. El código vive en `backend/src/integrations/executive/`; no hay cambios en `schema.prisma`, migraciones, `frontend/`, CORS ni en los controladores administrativos. La integración con el resto de BL-002 se limita a registrar `ExecutiveModule` en `AppModule` y a la rama del `TenantMiddleware` descrita en el guardarraíl 3 (`tenantId: null`, `isSuperAdmin: false`; el guard fija el tenant antes de cualquier consulta).

### Decisiones de implementación y desviaciones respecto del texto del ADR

1. **Reloj inyectable.** La fórmula canónica se conserva (`"dueDate"::date < (<instante> AT TIME ZONE 'America/Santiago')::date`, saldo `> 0`, sin `AT TIME ZONE` sobre `"dueDate"`), pero `now()` se reemplaza por el parámetro `${asOf}::timestamptz` que entrega `ExecutiveClock`. En producción el reloj devuelve `new Date()`; así dashboard y morosos comparten un único instante por solicitud y las pruebas fijan la hora.
2. **`jose` 5.10.0 exacta** (misma versión que Académico; build dual CJS compatible con el backend CommonJS). No se usó la serie 6.
3. **Configuración perezosa y fail-closed.** Sin `IDENTITY_JWKS_URI` o `IDENTITY_ISSUER` el namespace responde `503 EXECUTIVE_NOT_CONFIGURED` en lugar de impedir el arranque de BL-002 (la contadora no debe caer por esta integración). En producción el JWKS debe ser HTTPS; `IDENTITY_JWT_ALGORITHMS` rechaza `HS*` y `none`; `IDENTITY_CLOCK_SKEW_SECONDS` admite 0–30 (por defecto 5).
4. **Claims estructuralmente inválidos → 401** (`EXECUTIVE_INVALID_TOKEN`); rol no permitido, tenant sin mapping/inactivo y `x-tenant-id` contradictorio → 403. Un `x-tenant-id` presente pero vacío también es 403.
5. **Lookup.** El registro estructurado contiene solo `event`, `requestId`, `actorSub` y `resultCount`. Límite adicional de 30 solicitudes/minuto por (tenant, actor), en memoria y sin variable de entorno nueva; máximo 5 resultados.
6. **Listado de apoderados** restringido a apoderados con al menos una matrícula `ACTIVE` en el año consultado; el detalle y el lookup muestran todos sus hijos no eliminados, con curso y deuda del año cuando se indica.
7. **`revenueByMonth`** (actualizado el 29-12-2026, [ADR-0036](ADR-0036-money-totals-and-payment-rules.md)) cubre los 12 meses desde el inicio del año académico y también los meses anteriores o posteriores en que hubo pagos, de modo que su suma coincide con los pagos del año. Puede traer más de 12 elementos. El día de cada pago sigue la regla de ADR-0036: 00:00 UTC es un día civil y cualquier otra hora vale por su fecha en Chile.
8. **Matrícula.** El desglose de `dashboard` usa `isEnrollmentFee` o un concepto de matrícula, porque los cargos de 2026 no tienen la marca ([ADR-0036](ADR-0036-money-totals-and-payment-rules.md)); `enrollment-summary` usa solo la marca; `enrollmentFeePending = emitido − pagado` incluye lo vencido, mientras que `pending` del desglose es lo pendiente no vencido. La matrícula cubierta por la promoción anual tiene monto 0 y cuenta como pagada ([ADR-0034](ADR-0034-annual-prepayment.md)). Los conteos de proyección excluyen `TOMBSTONE` y exigen `enrollmentStatus = 'ACTIVE'`.
9. **Sin `Cache-Control`** salvo en el lookup (`private, no-store`).
10. El regex del middleware se usó tal como figura en el ADR (sin anclar).
11. **Estado de `tsc`:** `tsc --noEmit -p tsconfig.json` reporta 5 errores preexistentes en `src/portal/portal.service.spec.ts` (propiedades `enrollment2027`/`historicalEnrollment2027`); no se modificó ese archivo. `tsc -p tsconfig.build.json` y `nest build` pasan.
12. **Alumnos dados de baja (28-12-2026).** `dashboard` conserva el dinero recibido de matrículas `INACTIVE` y, desde ADR-0036, de alumnos eliminados: cuenta en `collectedRevenue`, en los desgloses, en el curso, en los ingresos del mes y en `revenueByMonth`. En `expectedRevenue` suma ese mismo monto. Su saldo impago no entra en emitido, vencido ni pendiente, y el alumno no cuenta en `activeStudents`, `overdueStudentsCount`, `studentsIssued` ni `studentsPaid`. La forma de la respuesta no cambia.
13. **Mensualidades y descuentos (29-12-2026).** `dashboard` agrega `monthlyPlan` y `discounts`; `enrollment-summary` agrega `monthlyPlan` en `totals` y en cada curso; `financial-summary` agrega `pricing` en cada cargo. Son campos aditivos definidos en [ADR-0035](ADR-0035-monthly-plans-and-discounts.md). Consideran solo alumnos con matrícula `ACTIVE`, por lo que `discounts.billedAmount` puede ser menor que `expectedRevenue`, que incluye lo pagado por los retirados. `financialSetupConfigured` se conserva, pero no indica que las mensualidades estén emitidas: para eso está `monthlyPlan`.

### Medición para los índices diferidos

Con `backend/scripts/executive-explain.ts` (ver `docs/TESTING.md`) sobre PostgreSQL 18.6, un colegio sintético de 2.500 alumnos, 60 cursos, 1.750 apoderados, 27.500 cargos y 25.500 pagos, instante de consulta 19-dic-2026 00:05 Chile:

| Endpoint | Consultas SQL | Tiempo de ejecución por consulta (EXPLAIN ANALYZE) | Latencia del servicio, mediana de 7 (sin HTTP) |
|---|---|---|---|
| `dashboard` | 9 (en paralelo) | 0,02 · 0,04 · 3,4 · 10,4 · 34,5 · 41,9 · 58,0 · 66,2 · 78,4 ms | 63 ms (primera corrida) · 154 ms (segunda, con ruido del equipo) |
| `delinquents` (`overdueAmount`, 50, `includeTotal`) | 2 | 34,7 · 40,7 ms | 38 ms · 67 ms |
| `delinquents` (`oldestDueDate`, 100) | 1 | 30,3 ms | 29 ms · 30 ms |
| `enrollment-summary` | 3 | 0,03 · 21,7 · 22,5 ms | 24 ms · 155 ms |

Los planes leen `charges`, `payments`, `students` y `enrollments` con `Seq Scan` (solo `guardians` entra por su clave primaria) porque la base contiene un único tenant: todas las filas pertenecen al colegio consultado y un índice `(tenantId, …)` no sería elegido ni aportaría. Con este volumen ninguna consulta supera ~80 ms de ejecución; **la evidencia no justifica una migración de índices hoy**. Lo que sigue sin medirse es el comportamiento con varios tenants grandes en la misma tabla (donde sí cambiaría el plan) y el lookup por `rut_normalized`, trivial con 1.750 apoderados; ambos deben entrar en la reevaluación de índices antes de incorporar más colegios.
