# ADR-0031 · Namespace ejecutivo de solo lectura (`/api/integrations/executive/v1/*`) y validación JWT/JWKS de EduPay Identity

- **Estado:** Propuesto (2026-12-17)
- **Decisiones relacionadas:** [ADR-0023](ADR-0023-bl-administrative-canonical-mapping.md), [ADR-0026](ADR-0026-billing-by-academic-year.md), [ADR-0027](ADR-0027-academic-projection-write-mode.md), [ADR-0028](ADR-0028-academic-records-managed-by-academico.md), [ADR-0029](ADR-0029-academic-enrollment-payment-status.md), `EduPayAcademico` ADR-0021 (decisión 8), `EduPayAcademico` ADR-0030, `EduPayIdentity` ADR-0008, `EduPayIdentity` ADR-0013
- **Alcance de este corte:** Solo documentación (ADR, contratos y gates de esquema). No modifica código TypeScript, dependencias, `schema.prisma`, migraciones ni configuración de despliegue.

## Contexto

El 17 de diciembre de 2026 se aprobó la **Opción A** (sección 3.2 de `PANEL_DIRECCION_DISENO.md`) para alimentar el **Panel de Dirección** (`edupay-direccion`, Next.js con BFF del lado servidor, de solo lectura, sin base de dominio propia): BL-002 expondrá un namespace dedicado y estrictamente de solo lectura que valida el JWT de EduPay Identity vía JWKS (`jose`) y resuelve el tenant local mediante `TenantCanonicalMapping` ([ADR-0023](ADR-0023-bl-administrative-canonical-mapping.md)).

En la base verificada (`50f426061bb0168cfbadf70d86eeda6edc99a131`), BL-002 tiene las siguientes características relevantes:

1. `JwtAuthGuard` global (`backend/src/app.module.ts:70-73`) valida únicamente el JWT **local** HS256 de BL-002 (`backend/package.json:33, 49` solo incluye `@nestjs/jwt` y `passport-jwt`, sin `jose`).
2. `TenantMiddleware` (`backend/src/core/tenant/tenant.middleware.ts:31-38`) excluye hoy `/integrations/(academico|academic-financial-projection)` ejecutando `tenantContext.run({ tenantId: null, isSuperAdmin: true }, () => next())` (L36).
3. `PrismaService` (`backend/src/prisma/prisma.service.ts:130`) aplica la extensión `global-tenant-isolation` sobre `TENANT_MODELS` (L7), pero solo inyecta `tenantId` cuando `context?.tenantId` existe (fail-open si es `null`) y **no** intercepta `$queryRaw`.
4. `TransformInterceptor` (`backend/src/main.ts:33`, `backend/src/common/interceptors/transform.interceptor.ts:50-68`) envuelve las respuestas JSON en `{ data }` (o conserva `{ data, meta }`) salvo que el handler lleve `@SkipTransform()` (`SKIP_TRANSFORM_KEY`, `backend/src/common/interceptors/transform.interceptor.ts:10`).
5. `app.useStaticAssets(uploadDir, { prefix: '/api/uploads' })` (`backend/src/main.ts:68`) sirve los PDFs de boletas como archivos estáticos sin guard de autenticación ni tenant.
6. Los reportes actuales (`analytics.service.ts`, `reports.service.ts`, `courses.service.ts`, `payments.service.ts`) agregan cargos y pagos en memoria y aplican **tres criterios distintos** de morosidad.
7. `backend/prisma/schema.prisma` **no** contiene actualmente una tabla `AuditLog` de aplicación (solo `TenantCanonicalMapping` registra `assignedByUserId`/`correlationId`/`reason`).

## Decisión

### 1. Autenticación JWKS y guardarraíles obligatorios (Opción A)

Este ADR autoriza a `BL BACK` a consumir el endpoint público JWKS de EduPay Identity (`GET /.well-known/jwks.json`) exclusivamente para el namespace ejecutivo de solo lectura, como primer paso aislado alineado con la decisión 8 de `EduPayAcademico` ADR-0021. **La autenticación administrativa local que usa la contadora (`JwtAuthGuard`, `JwtStrategy` HS256, `users`/`roles`, `edupay.baselogic.cl`) no se modifica ni comparte tablas, cookies o contraseñas con Identity.**

#### Guardarraíles obligatorios

1. **Namespace dedicado y estrictamente de solo lectura:** todas las rutas viven bajo `/api/integrations/executive/v1/*` (prefijo global `/api` en `backend/src/main.ts:22-24`). Solo se exponen handlers `@Get` (salvo un eventual `@Post` de lookup exacto sin efectos secundarios; ver sección 4.4). **Nunca** inyectar `IdentityJwksReadGuard` en los controladores administrativos actuales (`/api/students`, `/api/payments`, `/api/reports`, `/api/charges`, `/api/guardians`, `/api/courses`, `/api/analytics`).
2. **Dependencia:** agregar `jose` a `backend/package.json` en el corte de implementación (reutilizando el patrón de `EduPayAcademico/apps/api/src/identity/jwks-identity-access-token-verifier.ts`).
3. **Exclusión segura en `TenantMiddleware`:** en `backend/src/core/tenant/tenant.middleware.ts:31-38`, agregar una rama separada para `/\/integrations\/executive(?:\/|$)/` que inicialice:
   ```ts
   tenantContext.run({ tenantId: null, isSuperAdmin: false }, () => next());
   ```
   **Nunca** usar `isSuperAdmin: true` (a diferencia de la línea 36 existente).
4. **Validación en `IdentityJwksReadGuard` (junto a `@Public()` para saltar `JwtAuthGuard` local):**
   - Exigir `Authorization: Bearer <token>` (sin token o malformado → `401`).
   - Verificar firma vía JWKS remoto (`createRemoteJWKSet`), `alg ∈ {RS256, ES256, EdDSA}`, `iss === IDENTITY_ISSUER`, `aud` conteniendo `IDENTITY_EXECUTIVE_AUDIENCE`, `exp`, `nbf`, `maxTokenAge: '10 minutes'` (`exp - iat <= 600`), y `clockTolerance` acotado.
   - Exigir claims obligatorios: `sub`, `sid`, `jti`, `iat`, `nbf`, `exp`, `iss`, `aud`, `tenant_id` (UUID), `membership_id` (UUID), `roles` (arreglo no vacío, sin duplicados).
   - Exigir que `roles` contenga al menos uno de `['DIRECTIVO', 'TENANT_ADMIN']` (cualquier otro rol como `TEACHER`, `STAFF`, `STUDENT`, `GUARDIAN` o `SYSTEM_ADMIN` sin rol tenant autorizado → `403`).
   - **Mapeo canónico y estado del tenant (fail-closed):** consultar `TenantCanonicalMapping` por `canonicalTenantId = claims.tenant_id` (`backend/prisma/schema.prisma:492-506`) incluyendo `tenant { id, isActive }` (`backend/prisma/schema.prisma:114`). Si no existe mapping **o** `tenant.isActive !== true` → **`403 Forbidden`**.
   - **Rechazo de `x-tenant-id` contradictorio:** el header `x-tenant-id` nunca otorga autorización. Si viene presente (case-insensitive) y su valor recortado no coincide con `mapping.tenantId` (ni con `mapping.canonicalTenantId` si se envía el UUID canónico; ante cualquier duda, exigir coincidencia estricta con `mapping.tenantId` y rechazar cualquier otro valor) → **`403 Forbidden`**.
   - **Fijación del contexto de tenant (fail-closed):** obtener `const store = tenantContext.getStore()` (siguiendo el mismo patrón de `JwtStrategy` en `backend/src/auth/strategies/jwt.strategy.ts:47-52`). Si `!store` → **`403 Forbidden`**. Asignar `store.tenantId = mapping.tenantId` y `store.isSuperAdmin = false`. Adjuntar `request.executivePrincipal = { sub, sid, jti, membershipId, canonicalTenantId, localTenantId, roles }`.
   - **Defensa en profundidad en servicios y SQL:** todo método del servicio ejecutivo verifica `localTenantId` no nulo y toda consulta `$queryRaw` lleva explícitamente `WHERE tenant_id = $1` (nunca depender únicamente de `global-tenant-isolation`).
5. **CORS cerrado:** el navegador del Panel de Dirección solo habla con su BFF y con Identity. **No** agregar el origen de `edupay-direccion` a `allowedOrigins` en `backend/src/main.ts:37-44`.
6. **Variables de entorno (solo nombres y propósito, sin secretos):**
   - `IDENTITY_JWKS_URI` (URL HTTPS en producción del JWKS de Identity)
   - `IDENTITY_ISSUER` (emisor exacto esperado)
   - `IDENTITY_EXECUTIVE_AUDIENCE` (audiencia exclusiva de este namespace, ej. `edupay-bl-executive-api`)
   - `IDENTITY_JWT_ALGORITHMS` (por defecto `RS256,ES256,EdDSA`)
   - `IDENTITY_CLOCK_SKEW_SECONDS` (tolerancia de reloj acotada, ej. `5`–`30`)
   - `IDENTITY_JWKS_CACHE_MAX_AGE_MS`, `IDENTITY_JWKS_COOLDOWN_MS`, `IDENTITY_JWKS_TIMEOUT_MS`

### 2. Criterio de morosidad canónico (SOLO en endpoints nuevos)

En todos los endpoints bajo `/api/integrations/executive/v1/*`, un cargo (`charges`) se considera **moroso** si y solo si cumple simultáneamente:

1. `deleted_at IS NULL`
2. `status NOT IN ('CANCELLED', 'PAID')`
3. `(due_date convertido a fecha en 'America/Santiago') < (hoy en 'America/Santiago')` (reutilizando la zona horaria institucional `America/Santiago` de `institutionalDate()` en `backend/src/academic-years/academic-years.service.ts:186`)
4. `(amount - paid_amount) > 0`

El monto moroso de ese cargo es `amount - paid_amount`. **Los reportes y endpoints actuales de BL-002 no cambian.**

*Nota técnica de implementación:* `Charge.dueDate` está declarado como `DateTime` (`backend/prisma/schema.prisma:344`). Antes de escribir la expresión SQL exacta (`AT TIME ZONE`), verificar en la migración/esquema real de PostgreSQL si la columna es `timestamp without time zone` o `timestamptz`, y encapsular el predicado en un único helper SQL compartido por `dashboard`, `financial-summary`, `guardians`, `delinquents` y `enrollment-summary`.

*Garantía de consistencia:* el conteo y monto total de morosidad en `GET /api/integrations/executive/v1/dashboard` debe coincidir exactamente con la suma de `GET /api/integrations/executive/v1/delinquents` para el mismo `canonicalAcademicYearId`.

#### Diferencias con los tres criterios existentes en BL-002

| # | Criterio existente | Archivos y líneas | Diferencia respecto al criterio canónico |
| --- | --- | --- | --- |
| **1** | `status === 'OVERDUE' \|\| (dueDate <= now && pending > 0)` (inclusivo del instante/día actual, reloj `now` del servidor) | `backend/src/analytics/analytics.service.ts:238-242` y `backend/src/reports/reports.service.ts:298-303` | Incluye cargos que vencen **hoy** (`<= now`), usa el reloj del servidor en lugar de la fecha calendario en `America/Santiago`, y además fuerza como moroso un cargo marcado `OVERDUE` aunque su `dueDate` sea futura. |
| **2** | `dueDate < now` (o `dueDate < today`) estricto, reloj local del servidor | `backend/src/courses/courses.service.ts:111-114` (`new Date(charge.dueDate) < new Date() \|\| status === 'OVERDUE'`) y `backend/src/charges/charges.service.ts:620-624` (`dueDate >= today` se excluye, junto a `CANCELLED`/`PAID`) | Depende de la zona horaria del servidor en vez de `America/Santiago`; además `courses.service.ts` incluye `status === 'OVERDUE'` aunque la fecha no haya vencido y compara con hora exacta (`new Date()`), no con inicio de día. |
| **3** | Solo `status === 'OVERDUE'` (materializado por `billing-cron.service.ts`) | `backend/src/students/students.service.ts:177-179`, `backend/src/guardians/guardians.service.ts:131-133` y `backend/src/reports/reports.service.ts:559-561` | Queda desfasado entre ejecuciones del cron diario: un cargo vencido hoy a las 00:00 no aparece hasta que el cron actualice su `status`, y un cargo con `status = 'OVERDUE'` y `dueDate` futura sí se contabiliza. |

### 3. Privacidad (RUN/IPE), boletas PDF y exportaciones en el MVP

- **Sin exportaciones** (XLSX/CSV) en el MVP.
- **Sin enlaces a boletas PDF:** ningún endpoint ejecutivo devuelve `boletaFileUrl` (solo `boletaNumber` y `isBoletaPending`). Esto evita exponer `/api/uploads/...` (`backend/src/main.ts:68`), que hoy se sirve sin autenticación ni tenant.
- **RUN/IPE oculto por defecto:** las listas y resúmenes **omiten** `rut` (alumno y apoderado) y `payerRut` en texto plano, devolviendo solo `hasRut: boolean` cuando corresponda.
  - Para **alumnos**, la revelación explícita de RUN/IPE se realiza contra el servicio dueño (Académico: `GET /api/v1/students/:id/details`, `EduPayAcademico` ADR-0030).
  - Para **apoderados**, se define un endpoint explícito `GET /api/integrations/executive/v1/guardians/:id/national-id` con `Cache-Control: private, no-store` y auditoría (ver *Decisiones abiertas* sobre persistencia en tabla vs log estructurado, ya que `schema.prisma` no tiene tabla `AuditLog`).
  - **Nunca** enviar RUN/IPE en URLs, query strings, logs de acceso ni guardar respuestas con RUN/IPE en la caché del BFF.

### 4. Endpoints del namespace `/api/integrations/executive/v1/*` (sección 5.3, paso 3)

#### Convenciones comunes

- **Envelope JSON:** se aplica `@SkipTransform()` (`backend/src/common/decorators/skip-transform.decorator.ts:10`, `backend/src/common/interceptors/transform.interceptor.ts:50-52`) para devolver JSON directo (`{ ... }` o `{ items, nextCursor, totalCount? }`) sin doble envoltorio `{ data }`, alineado con la paginación por cursor de Académico.
- **Paginación por cursor:** cursor opaco en base64url que codifica la tupla de orden determinista (ej. `{ sortValue, id }`), validado estrictamente (`400` si es inválido o no coincide con `sortBy`/`sortOrder`). Consulta `LIMIT (limit + 1)`; `nextCursor` es `null` cuando no hay más filas.
- **Límites:** `limit` entero `1..100` (default `50`), salvo donde se indique un tope menor. `totalCount` es opcional (solo se calcula cuando se pide `includeTotal=true` para evitar `COUNT(*)` costosos en tablas grandes).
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
    }; // desde academic_financial_projections.write_outcome (schema.prisma:545)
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
      month: string; // YYYY-MM (12 meses del año académico, agrupado en SQL en America/Santiago)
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
    }>; // todos los cursos del año (solo Enrollments ACTIVE)
  }
  ```
- **SQL:** todas las métricas se calculan con consultas SQL agregadas (y `DATE_TRUNC('month', payment_date AT TIME ZONE 'America/Santiago')` para `revenueByMonth`), filtrando explícitamente `tenant_id = $1`, `academic_year_id = $2` y `enrollments.status = 'ACTIVE'`.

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
        hasRut: boolean; // sin rut en texto plano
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
        dueDate: string; // YYYY-MM-DD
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

#### 4.4 `GET /api/integrations/executive/v1/guardians` (y detalle / revelación de RUT)

- **Propósito:** directorio paginado de apoderados con deuda familiar acotada al año académico y enlace canónico a sus hijos.
- **Query DTO:**
  - `canonicalAcademicYearId: UUID` (**obligatorio**; evita mezclar deuda histórica de otros años)
  - `cursor?: string` (opcional, cursor opaco)
  - `limit?: number` (`1..100`, default `50`)
  - `search?: string` (`trim().min(1).max(160)`, máx. 6 tokens AND sobre `name`, `email`, `phone`; **no** busca por `rut` en `GET` para evitar RUT en URLs/logs)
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
      hasRut: boolean;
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
- **Detalle:** `GET /api/integrations/executive/v1/guardians/:id?canonicalAcademicYearId=<UUID>` devuelve el mismo objeto de apoderado (sin `rut` en texto plano) con `familyOverdueDebt` y sus hijos vinculados; `404` si no pertenece al tenant.
- **Revelación explícita de RUT:** `GET /api/integrations/executive/v1/guardians/:id/national-id` devuelve `{ guardianId, nationalIdType: 'RUN', rut }` con `Cache-Control: private, no-store` y registro de auditoría (`guardian.national_id.revealed`, sin el RUT en logs).
- *Nota sobre búsqueda por RUT de apoderado:* si la búsqueda global del BFF (`POST /api/search`) requiere buscar un apoderado por RUT exacto, **no** se hará por `GET ?search=`; deberá agregarse `POST /api/integrations/executive/v1/guardians/lookup` (body `{ rut }`, sin efectos secundarios, `Cache-Control: private, no-store`, rate-limited y auditado sin loguear el RUT).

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
- **Agregación:** SQL `GROUP BY student_id` con `HAVING SUM(amount - paid_amount) FILTER (criterio canónico) > 0`.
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
      oldestDueDate: string; // YYYY-MM-DD
    }>;
    nextCursor: string | null;
    totalCount?: number;
  }
  ```

#### 4.6 `GET /api/integrations/executive/v1/enrollment-summary`

- **Propósito:** avance financiero de matrícula (setup, emisión y pago de cargo `isEnrollmentFee`) por curso para el año seleccionado.
- **Query DTO:**
  - `canonicalAcademicYearId: UUID` (**obligatorio**)
  - `cursor?: string` (opcional)
  - `limit?: number` (`1..100`, default `50`)
- **Agregación:** 100 % SQL sobre `enrollments` (`status = 'ACTIVE'`), `charges` (`is_enrollment_fee = true`) y `academic_financial_projections` (`write_outcome`), filtrando explícitamente `tenant_id = $1`.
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

## Índices compuestos propuestos (cambio de esquema — NO ejecutado)

Para evitar scans secuenciales al escalar las consultas agregadas SQL, se proponen los siguientes índices aditivos en `backend/prisma/schema.prisma`:

- **`Payment` (`payments`, `schema.prisma:325` — hoy solo `@@index([tenantId])`):**
  - `@@index([tenantId, paymentDate])`
  - `@@index([tenantId, studentId])`
  - `@@index([tenantId, chargeId])`
  - `@@index([tenantId, paymentGroupId])`
- **`Charge` (`charges`, `schema.prisma:352-353` — hoy solo `@@index([tenantId])` y `@@index([enrollmentId])`):**
  - `@@index([tenantId, status, dueDate])`
  - `@@index([tenantId, studentId])`
  - `@@index([tenantId, isEnrollmentFee])`
  - `@@index([tenantId, enrollmentId, dueDate])` *(acelera agregaciones anuales por matrícula y criterio canónico)*
- **`Student` (`students`, `schema.prisma:226-230`):**
  - `@@index([tenantId, rutNormalized])`
- **`Guardian` (`guardians`, `schema.prisma:184-185` — si se habilita `POST /guardians/lookup` por RUT):**
  - `@@index([tenantId, rutNormalized])`

### Gates obligatorios antes de aplicar cualquier cambio de esquema en producción

Conforme a `BL-002/AGENTS.md` y `docs/operations/RUNBOOK.md:37-126`, **esta migración no se ejecuta en este corte** y solo podrá aplicarse en el corte de implementación tras cumplir todos estos gates:

1. **`RUN_MIGRATIONS=false`:** mantener `RUN_MIGRATIONS` desactivado en `BL BACK`; jamás ejecutar migraciones automáticas ni la cadena histórica de `migrate deploy` a ciegas.
2. **Verificación del ledger:** comparar el catálogo de migraciones en `backend/prisma/migrations/` (33 migraciones en la base `50f42606`, última `20261127171000_enrollment_fee_draft`) contra la tabla `_prisma_migrations` productiva (checksums y pendientes reales). Confirmar destino PostgreSQL 18 por UUID en Coolify (no Compose local).
3. **Backup verificado de PostgreSQL 18 BL-002:** obtener y comprobar backup del recurso PostgreSQL 18 de BL-002. *(Advertencia crítica de `docs/operations/RUNBOOK.md:99`: `edupay-backup.service` cubre Académico e Identity PG15, **no** BL-002 PG18; el backup administrativo de Coolify tampoco reemplaza el backup de datos de negocio.)*
4. **Ensayo en un clon PostgreSQL 18:** restaurar el backup en un clon desechable PostgreSQL 18, aplicar la migración de índices, verificar tiempos/bloqueos (evaluar `CREATE INDEX CONCURRENTLY` fuera de transacción si el volumen lo amerita) y confirmar integridad de datos y rollback/restauración.
5. **Autorización específica:** obtener autorización explícita para la ventana productiva y ejecutar la migración con un migrador inmutable pinneado por digest.

## Pruebas mínimas obligatorias (corte de implementación)

- **Autenticación y guardarraíles JWKS:**
  - Sin token / token malformado / firma inválida / expirado / `exp - iat > 600` / `alg` no permitido (ej. `HS256` local de BL-002) → `401`.
  - `iss` o `aud` distinto al configurado → `401`.
  - Token sin `tenant_id` o `membership_id` o con `roles` duplicados → `401`/`403`.
  - Roles `TEACHER`, `STAFF`, `STUDENT`, `GUARDIAN` → `403`.
  - Roles `DIRECTIVO` y `TENANT_ADMIN` → `200`.
  - Tenant sin `TenantCanonicalMapping` → `403`.
  - Tenant con `TenantCanonicalMapping` pero `Tenant.isActive = false` → `403`.
  - Header `x-tenant-id` contradictorio → `403`.
  - `TenantMiddleware` fija `{ tenantId: null, isSuperAdmin: false }` (nunca `isSuperAdmin: true`).
  - Mutaciones (`POST`/`PATCH`/`PUT`/`DELETE`) sobre `/api/integrations/executive/v1/*` → `404`/`405`.
  - Token JWT de Identity enviado a `/api/students` o `/api/payments` → `401` (nunca aceptado por `JwtAuthGuard` local).
- **Aislamiento cross-tenant:** 2 tenants sintéticos con mappings distintos; ningún parámetro (`canonicalStudentId`, `canonicalAcademicYearId`, `guardianId`, `cursor`) permite leer datos del otro tenant.
- **Consistencia de morosidad y SQL:** `dashboard.kpis.overdueDebt` === suma de `delinquents[].overdueAmount` y `overdueStudentsCount` === total de `delinquents`; cargo con vencimiento hoy en `America/Santiago` **no** cuenta como moroso; cargo vencido ayer con `status = 'PENDING'` y saldo `> 0` **sí** cuenta; cargo `CANCELLED` o `PAID` **no** cuenta.
- **Privacidad:** ninguna respuesta por defecto contiene `rut`, `payerRut` ni `boletaFileUrl`.
- **Regresión:** suite de autenticación administrativa local de BL-002 (contadora) y reportes existentes sin cambios ni regresiones.

## Orden de despliegue obligatorio y rollback

> **Motivo crítico:** EduPay Académico valida el claim `roles` del JWT con un `z.enum(identityRoles)` estricto (`EduPayAcademico/apps/api/src/identity/jwks-identity-access-token-verifier.ts:23`). Si EduPay Identity emite un token con `DIRECTIVO` antes de desplegar Académico actualizado, Académico rechazará ese JWT con `401 Unauthorized` (`The access token is invalid.`).

### Secuencia obligatoria

1. **EduPay Académico (primero, en paralelo con paso 2):** desplegar la versión de API y Web que acepta `DIRECTIVO` en `identityRoles`, incorpora `ReadAcademicStructure` / `academicReadScope()`, expone los endpoints de lectura acordados, audita la revelación de RUN/IPE y muestra el aviso con enlace al Panel de Dirección en `apps/web` para usuarios `DIRECTIVO`. Confirmar que `IDENTITY_AUDIENCE` coincide con la audiencia académica existente (Académico ya acepta `aud` como string o arreglo en `jwks-identity-access-token-verifier.ts:15`).
2. **BL-002 (primero, en paralelo con paso 1):** desplegar `BL BACK` con `IdentityJwksReadGuard`, la exclusión segura `{ tenantId: null, isSuperAdmin: false }` en `TenantMiddleware` y el namespace `/api/integrations/executive/v1/*` configurado con `IDENTITY_ISSUER`, `IDENTITY_JWKS_URI` e `IDENTITY_EXECUTIVE_AUDIENCE`. Si se incluye la migración de índices compuestos, ejecutarla únicamente tras aprobar todos los gates de esquema (ledger, backup PG18, ensayo en clon y autorización específica), manteniendo `RUN_MIGRATIONS=false`. Verificar que la autenticación local de la contadora no presenta regresiones.
3. **EduPay Identity (después de verificar pasos 1 y 2):** aplicar la migración aditiva idempotente de `RoleCode` (`DIRECTIVO`) tras verificar ledger, backup y ensayo en clon; desplegar Identity con soporte multi-audiencia (`JWT_AUDIENCE` incluyendo la audiencia académica y la audiencia ejecutiva de BL-002) y el origen exacto del Panel de Dirección en `IDENTITY_TRUSTED_WEB_ORIGINS`. Verificar que los tokens existentes siguen siendo aceptados por Académico y que las rutas DIE excluyen `DIRECTIVO`.
4. **Habilitación final (solo tras verificar paso 3):** desplegar la aplicación independiente `edupay-direccion` (Next.js + BFF) y, recién entonces, provisionar/asignar las primeras memberships con rol `DIRECTIVO` y ejecutar las pruebas de humo con datos sintéticos.

### Rollback por servicio

- **Panel de Dirección (`edupay-direccion`):** detener o revertir el servicio/imagen en Coolify. No almacena datos de dominio propios; Académico, Identity y BL-002 siguen operando sin cambios.
- **Memberships `DIRECTIVO`:** revocar o suspender las memberships `DIRECTIVO` desde Identity (corta las sesiones activas y el refresh; los access tokens vigentes expiran como máximo en `JWT_ACCESS_TTL_SECONDS`, ≤ 600 s).
- **EduPay Identity:** revertir la configuración (`JWT_AUDIENCE` de vuelta al valor único académico y retirar el origen del panel de `IDENTITY_TRUSTED_WEB_ORIGINS`) y la imagen al digest anterior pinneado. **No** eliminar el valor `'DIRECTIVO'` del enum PostgreSQL `RoleCode` (PostgreSQL no soporta `DROP VALUE` de forma segura; el valor inactivo en el enum es inocuo si ninguna membership lo usa).
- **BL-002:** revertir la imagen de `BL BACK` al digest anterior pinneado y retirar las variables `IDENTITY_*` nuevas. Los endpoints ejecutivos dejan de responder y la autenticación local de la contadora permanece intacta. Si la migración de índices ya se aplicó, **no** revertirla a ciegas ni borrar el ledger; los índices aditivos no rompen versiones anteriores (si se requiriera retirarlos, hacerlo con una migración aditiva posterior y autorización específica).
- **EduPay Académico:** revertir las imágenes de API/Web al digest anterior pinneado **únicamente después** de confirmar que Identity no está emitiendo tokens con `DIRECTIVO` ni con audiencias incompatibles (paso de rollback de Identity y revocación de memberships completados).

## Decisiones abiertas

1. **Auditoría persistente de revelación de RUT de apoderado:** `backend/prisma/schema.prisma` no tiene tabla `AuditLog`. Definir si `GET /api/integrations/executive/v1/guardians/:id/national-id` registra auditoría en log estructurado correlacionado en el MVP (sin tabla nueva) o si exige crear una tabla append-only `executive_audit_logs` (requiere migración adicional con los mismos gates de esquema).
2. **Búsqueda de apoderado por RUT en búsqueda global:** confirmar si se incluye `POST /api/integrations/executive/v1/guardians/lookup` (sin efectos secundarios, body `{ rut }`) en el MVP o si la búsqueda por RUT del MVP se limita a alumnos vía Académico.
3. **Acceso de `TENANT_ADMIN` al namespace ejecutivo:** confirmar si `TENANT_ADMIN` (además de `DIRECTIVO`) debe poder consultar `/api/integrations/executive/v1/*` como recomienda la sección 3.2 del informe, o si debe restringirse exclusivamente a `DIRECTIVO` (con impacto en la justificación de `MANAGED_ROLES` en Identity ADR-0013).
4. **Tipo exacto de `Charge.dueDate` en PostgreSQL:** verificar antes de escribir el SQL canónico si la columna es `timestamp without time zone` o `timestamptz` para evitar desplazamientos de ±3/±4 horas en `AT TIME ZONE 'America/Santiago'`.
