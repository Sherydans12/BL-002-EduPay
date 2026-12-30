import { getActiveTenantId } from "@/lib/tenant-store";
import { selectedAcademicYearId } from "@/lib/academic-year-selection";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api";

/** Indica si `boletaFileUrl` apunta a una URL externa HTTP(S). */
export function isExternalBoletaUrl(boletaFileUrl?: string | null): boolean {
  return Boolean(boletaFileUrl && /^https?:\/\//i.test(boletaFileUrl.trim()));
}

export interface BlobDownloadResult {
  blob: Blob;
  filename: string | null;
}

function parseContentDispositionFilename(
  header: string | null,
): string | null {
  if (!header) return null;
  const quoted = /filename="([^"]+)"/i.exec(header);
  if (quoted?.[1]) return quoted[1].trim();
  const bare = /filename=([^;\s]+)/i.exec(header);
  return bare?.[1]?.trim() || null;
}

// ─── Blob Download Helper ─────────────────────────────────────
/**
 * Triggers a browser file download from a Blob object using the DOM trick.
 * Works in all modern browsers; cleans up the object URL after use.
 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

// ─── Auth Token Helper ────────────────────────────────────────
/**
 * Extrae el JWT desde la cookie `auth_token`.
 * Protegido contra SSR (typeof document check).
 */
function getAuthToken(): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(/(^|;\s*)auth_token=([^;]*)/);
  return match ? match[2] : null;
}

function decodeJwtPayload(token: string | null): { role?: string } | null {
  if (!token) return null;

  try {
    const payload = token.split(".")[1];
    if (!payload) return null;

    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(
      base64.length + ((4 - (base64.length % 4)) % 4),
      "=",
    );

    return JSON.parse(globalThis.atob(padded)) as { role?: string };
  } catch {
    return null;
  }
}

function getTenantContextHeaders(token: string | null): Record<string, string> {
  const activeTenantId = getActiveTenantId();
  const payload = decodeJwtPayload(token);

  if (payload?.role === "SUPER_ADMIN" && activeTenantId) {
    return { "x-tenant-id": activeTenantId };
  }

  return {};
}

export class ApiRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

// ─── Binary Request Wrapper ───────────────────────────────────
/**
 * Like `request`, but returns a raw Blob for binary responses (e.g. XLSX downloads).
 * Does NOT unwrap the TransformInterceptor envelope — the server sends raw bytes.
 */
async function requestBlobWithMetadata(
  path: string,
  options?: RequestInit,
): Promise<BlobDownloadResult> {
  const headers: Record<string, string> = {};
  const token = getAuthToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const tenantHeaders = getTenantContextHeaders(token);

  const callerHeaders = options?.headers
    ? Object.fromEntries(
        options.headers instanceof Headers
          ? options.headers.entries()
          : Object.entries(options.headers as Record<string, string>),
      )
    : {};

  const res = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: { ...headers, ...callerHeaders, ...tenantHeaders },
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const msg = Array.isArray(body.message)
      ? body.message.join(". ")
      : body.message || `Error ${res.status}`;
    throw new ApiRequestError(
      msg,
      res.status,
      typeof body.code === "string" ? body.code : undefined,
    );
  }

  const filename = parseContentDispositionFilename(
    res.headers?.get?.("content-disposition") ?? null,
  );
  const blob = await res.blob();
  return { blob, filename };
}

async function requestBlob(path: string, options?: RequestInit): Promise<Blob> {
  const { blob } = await requestBlobWithMetadata(path, options);
  return blob;
}

// ─── Request Wrapper ──────────────────────────────────────────
/**
 * Wrapper global de fetch que:
 * 1. Inyecta `Authorization: Bearer <token>` automáticamente si existe cookie.
 * 2. Inyecta `Content-Type: application/json` salvo para FormData.
 * 3. Parsea errores del GlobalExceptionFilter: { statusCode, message }.
 * 4. Desenvuelve el envelope del TransformInterceptor: { data } → T.
 */
type RequestConfig = {
  includeTenantContext?: boolean;
};

async function request<T>(
  path: string,
  options?: RequestInit,
  config?: RequestConfig,
): Promise<T> {
  // Construir headers base
  const headers: Record<string, string> = {};

  // JWT automático
  const token = getAuthToken();
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  const tenantHeaders =
    config?.includeTenantContext === false
      ? {}
      : getTenantContextHeaders(token);

  // Content-Type (no para FormData, el browser lo pone con boundary)
  if (!(options?.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }

  // Merge con headers explícitos del caller (tienen prioridad)
  const callerHeaders = options?.headers
    ? Object.fromEntries(
        options.headers instanceof Headers
          ? options.headers.entries()
          : Object.entries(options.headers as Record<string, string>),
      )
    : {};

  const res = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: { ...headers, ...callerHeaders, ...tenantHeaders },
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const msg = Array.isArray(body.message)
      ? body.message.join(". ")
      : body.message || `Error ${res.status}`;
    throw new ApiRequestError(msg, res.status, typeof body.code === "string" ? body.code : undefined);
  }

  const json = await res.json();

  // Desenvolver { data, meta? } del TransformInterceptor
  if (json && typeof json === "object" && "data" in json) {
    if ("meta" in json) return json as T;
    return json.data as T;
  }

  return json as T;
}

// ─── Types ────────────────────────────────────────────────────
export interface Course {
  id: number;
  name: string;
  _count?: { students: number };
}

export interface CourseWithStats extends Course {
  activeStudents: number;
  expectedRevenue: number;
  collectedRevenue?: number;
  overdueDebt: number;
  collectionRate?: number;
}

/** Curso del alumno en cada año. */
export interface StudentYearCourse {
  academicYearId: number;
  status: "ACTIVE" | "INACTIVE";
  course: { name: string };
}

export interface Guardian {
  id: number;
  rut?: string | null;
  name: string;
  email?: string | null;
  phone?: string | null;
  familyOverdueDebt: number;
  students: Array<{
    id: string;
    name: string;
    course: { name: string };
    /** Solo en la ficha del alumno. */
    enrollments?: StudentYearCourse[];
    overdueDebt: number;
  }>;
}

export interface GuardianDetail extends Omit<
  Guardian,
  "familyOverdueDebt" | "students"
> {
  students?: Array<{
    id: number;
    rut: string;
    name: string;
    courseId: number;
    course?: Course;
  }>;
}

export type GuardianPayload = Partial<
  Pick<Guardian, "rut" | "name" | "email" | "phone">
> & {
  studentIds?: number[];
};

/** Respuesta de GET /courses/:id (incluye alumnos activos con apoderado) */
export interface CourseWithStudents extends Course {
  students: Array<Omit<Student, "course" | "integrationReady" | "overdueDebt">>;
}

export type StudentStatus = "ACTIVE" | "INACTIVE" | "GRADUATED";
export type FinancialSetupStatus = "PENDING" | "CONFIGURED";

export interface Student {
  id: number;
  integrationId: string;
  rut: string;
  name: string;
  firstName: string | null;
  lastName: string | null;
  integrationReady: boolean;
  status: StudentStatus;
  financialSetup: FinancialSetupStatus;
  enrollmentStatus?: "ACTIVE" | "INACTIVE";
  /** Solo en la ficha del alumno. */
  enrollments?: StudentYearCourse[];
  yearBilling?: {
    enrollmentFeeCount: number;
    monthlyCount: number;
    /** Pagó el año con la promoción anual. */
    prepaid: boolean;
  };
  overdueDebt: number;
  courseId: number;
  guardianId: number;
  course: Course;
  guardian: Guardian;
}

export interface StudentAdminInput {
  rut: string;
  firstName: string;
  lastName: string;
  courseId: number;
  guardianId: number;
  status?: StudentStatus;
}

export interface PendingStudentReviewItem {
  id: number;
  integrationId: string;
  name: string;
  firstName: string;
  lastName: string;
  status: StudentStatus;
  course: {
    id: number;
    name: string;
  };
  reason: string;
  tokenCount: number;
}

export interface PlanChargeInput {
  conceptId: number;
  /** Lo que se cobra, con el descuento aplicado. */
  amount: number;
  dueDate: string;
  /** Monto normal y motivo de la rebaja (ADR-0035). */
  listAmount?: number;
  discountId?: number;
}

export interface SetupFinancialPlanDto {
  charges: PlanChargeInput[];
  paymentAllocations?: Array<{
    paymentId: number;
    chargeIndex?: number | null;
  }>;
}

export interface UpdateFinancialPlanDto {
  charges: Array<PlanChargeInput & { id?: number }>;
  /** Obligatorio si el plan pierde cuotas ya guardadas (ADR-0036). */
  removalReason?: string;
  paymentAllocations?: Array<{
    paymentId: number;
    chargeIndex?: number | null;
  }>;
}

export interface PaymentConcept {
  id: number;
  name: string;
  defaultAmount: number;
  totalBilled: number;
  totalCollected: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export type ChargeStatus =
  "PENDING" | "PARTIALLY_PAID" | "PAID" | "OVERDUE" | "CANCELLED";

export type PaymentMethod =
  "CASH" | "DEBIT" | "CREDIT" | "CHECK" | "TRANSFER" | "WEBPAY";

/** Monto normal y descuento de un cargo; lo calcula el servidor (ADR-0035). */
export interface ChargePricing {
  listAmount: number;
  discountAmount: number;
  percent: number;
  name: string;
  isPromotion: boolean;
}

/** Descuento del catálogo del colegio. */
export interface Discount {
  id: number;
  name: string;
  /** Porcentaje sugerido; null si se define en cada alumno. */
  percent: number | null;
  isActive: boolean;
}

export interface PlanCoverage {
  students: number;
  withPlan: number;
  prepaid: number;
  discounted: number;
  pending: number;
}

/** Avance de las mensualidades del año y descuentos otorgados. */
export interface YearPlanSummary {
  coverage: PlanCoverage;
  courses: Array<PlanCoverage & { courseId: number; name: string }>;
  amounts: { list: number; discount: number; billed: number };
  discounts: Array<{
    discountId: number | null;
    name: string;
    isPromotion: boolean;
    students: number;
    amount: number;
  }>;
}

export interface StudentPlan {
  installments: number;
  minAmount: number;
  maxAmount: number;
  totalAmount: number;
  paidAmount: number;
  discountName: string | null;
  discountPercent: number | null;
  isPromotion: boolean;
}

export interface CoursePlanStudent {
  enrollmentId: number;
  studentId: number;
  name: string;
  guardianName: string;
  hasGuardian: boolean;
  plan: StudentPlan | null;
  siblings: Array<{
    studentId: number;
    name: string;
    courseName: string;
    plan: StudentPlan | null;
  }>;
  /** Mensualidad más frecuente de su último año, frente a la normal. */
  previous: {
    yearLabel: string;
    amount: number;
    normalAmount: number;
    percent: number;
    reason: string;
  } | null;
}

export interface CoursePlan {
  course: { id: number; name: string };
  students: CoursePlanStudent[];
}

export interface IssueMonthlyPlansInput {
  academicYearId: number;
  courseId: number;
  conceptId: number;
  listAmount: number;
  firstMonth: number;
  installments: number;
  dueDay: number;
  students: Array<{ enrollmentId: number; amount: number; discountId?: number }>;
}

export interface Charge {
  enrollment?: { academicYear: { id: number; label: string } };
  id: number;
  studentId: number;
  conceptId: number;
  amount: number;
  paidAmount: number;
  isEnrollmentFee?: boolean;
  /** Cargo creado, cubierto o descontado por la promoción anual (ADR-0034). */
  prepaymentId?: number | null;
  listAmount?: number | null;
  discountId?: number | null;
  /** Solo en el estado de cuenta; null si paga lo normal. */
  pricing?: ChargePricing | null;
  dueDate: string;
  status: ChargeStatus;
  notes?: string | null;
  concept: PaymentConcept;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

/** Montos de la promoción para un alumno; los calcula el servidor (ADR-0034). */
export interface PrepaymentQuote {
  normalAnnualAmount: number;
  discountPercent: number;
  discountAmount: number;
  enrollmentFeeAmount: number;
  enrollmentFeeCredited: number;
  installmentAmount: number;
  totalAmount: number;
}

export interface PrepaymentOffer {
  year: string;
  deadline: string;
  expired: boolean;
  conceptName: string;
  monthlyAmount: number;
  installments: number;
  discountPercent: number;
  /** Límites del descuento especial por hermanos. */
  minDiscountPercent: number;
  maxDiscountPercent: number;
}

export interface PrepaymentPreview {
  offer: PrepaymentOffer | null;
  students: Array<{
    studentId: number;
    /** Otro hijo del apoderado está matriculado en el año. */
    hasSibling: boolean;
    reason: string | null;
    quote: PrepaymentQuote | null;
    /** Mensualidades pendientes de su plan que la promoción reemplaza. */
    replacedInstallments: number;
    /** Descuento que tenían esas mensualidades. */
    replacedDiscount?: { name: string; percent: number } | null;
  }>;
}

/** Retiro financiero de un alumno (ADR-0032). */
export interface WithdrawalCharge {
  id: number;
  conceptName: string;
  academicYearLabel: string;
  dueDate: string;
  amount: number;
  paidAmount: number;
  balance: number;
  isEnrollmentFee: boolean;
  cancellable: boolean;
}

export interface StudentWithdrawal {
  id: number;
  withdrawalDate: string;
  reason: string;
  cancelledAmount: number;
  items: Array<{
    chargeId: number;
    conceptName: string;
    academicYearLabel: string;
    dueDate: string;
    amount: number;
    paidAmount: number;
    cancelledAmount: number;
  }>;
  createdByName: string;
  createdAt: string;
}

export interface WithdrawalOverview {
  today: string;
  enrollments: Array<{
    academicYearId: number;
    academicYearLabel: string;
    academicYearStatus: "DRAFT" | "ACTIVE" | "CLOSED" | "ARCHIVED";
    courseName: string;
    status: "ACTIVE" | "INACTIVE";
  }>;
  paidAmount: number;
  charges: WithdrawalCharge[];
  futurePayments: Array<{
    conceptName: string;
    academicYearLabel: string;
    paidAmount: number;
  }>;
  withdrawals: StudentWithdrawal[];
}

export interface RegisterWithdrawalInput {
  withdrawalDate: string;
  reason: string;
  chargeIds: number[];
  expectedAmount: number;
}

export interface Payment {
  id: number;
  charge?: { amount?: number; dueDate?: string; isEnrollmentFee?: boolean; prepaymentId?: number | null; enrollment: { academicYearId: number; course: Course; academicYear: { label: string } } } | null;
  amount: number;
  method: string;
  paymentDate: string;
  studentId: number;
  chargeId?: number | null;
  student: Student;
  paymentGroupId?: number | null;
  paymentGroup?: Pick<
    PaymentGroup,
    "id" | "boletaFileUrl" | "boletaNumber" | "notes" | "totalAmount"
  > | null;
  conceptId?: number | null;
  concept?: PaymentConcept | null;
  payerName?: string;
  payerRut?: string;
  referenceCode?: string;
  notes?: string;
  boletaFileUrl?: string;
  boletaNumber?: string;
  createdAt: string;
  deletedAt?: string | null;
}

export interface PaymentGroup {
  id: number;
  /** PORTAL: lo confirmó Webpay. */
  source?: "MANUAL" | "PORTAL";
  periodAmount?: number;
  buyOrder?: string | null;
  totalAmount: number;
  method: PaymentMethod;
  paymentDate: string;
  boletaFileUrl?: string | null;
  boletaNumber?: string | null;
  isBoletaPending: boolean;
  notes?: string | null;
  payments: Payment[];
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export type NotificationType =
  | "BOLETA_DELIVERY"
  | "PAYMENT_RECEIPT"
  | "COBRANZA_PREVENTIVA"
  | "COBRANZA_MORA";

export type NotificationStatus = "PENDING" | "SENT" | "FAILED";

export interface NotificationLog {
  id: number;
  type: NotificationType;
  status: NotificationStatus;
  recipientEmail: string;
  subject: string;
  body: string;
  errorMessage?: string | null;
  studentId?: number | null;
  student?: Student | null;
  paymentGroupId?: number | null;
  paymentGroup?: PaymentGroup | null;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface NotificationLogFilters {
  page?: number;
  limit?: number;
  search?: string;
  status?: NotificationStatus;
  type?: NotificationType;
}

export type CommunicationType =
  | "BOLETA_EMITTED"
  | "MANUAL_PAYMENT_RECEIPT"
  | "PAYMENT_REMINDER"
  | "ACCOUNT_STATEMENT";

export type DeliveryStatus =
  "SENT" | "DELIVERED" | "BOUNCED" | "COMPLAINED" | "FAILED";

export interface SentCommunication {
  id: string;
  recipientEmail: string;
  recipientName?: string | null;
  type: CommunicationType;
  subject: string;
  status: DeliveryStatus;
  metadata?: Record<string, unknown> | null;
  errorMessage?: string | null;
  resendEmailId?: string | null;
  createdAt: string;
}

export interface SentCommunicationFilters {
  page?: number;
  limit?: number;
  search?: string;
  status?: DeliveryStatus;
  type?: CommunicationType;
}

export interface CommunicationStats {
  totalSent: number;
  deliveredCount: number;
  bouncedCount: number;
  failedCount: number;
  sentViaResendCount: number;
  deliveryRate: number;
  pendingRemindersCount: number;
  totalOverdueAmount: number;
}

export interface ReminderChargeDetail {
  id: number;
  conceptName: string;
  amount: number;
  dueDate: string;
}

export interface ReminderStudentPreview {
  studentId: number;
  studentName: string;
  studentRut: string | null;
  courseId: number | null;
  courseName: string;
  guardianName: string;
  guardianEmail: string;
  guardianPhone: string | null;
  totalOverdueAmount: number;
  chargesCount: number;
  charges: ReminderChargeDetail[];
}

export interface RemindersPreviewResponse {
  totalRecipients: number;
  totalStudents: number;
  totalCharges: number;
  totalOverdueAmount: number;
  students: ReminderStudentPreview[];
}

export interface SendCustomCommunicationInput {
  recipientEmail: string;
  recipientName?: string;
  subject: string;
  message: string;
  studentId?: number;
  courseId?: number;
}

export interface TenantEmailConfig {
  id: string;
  tenantId: string;
  senderName: string;
  senderEmail?: string | null;
  replyToEmail?: string | null;
  emailFooter?: string | null;
  enableAllEmails: boolean;
  enableManualPaymentEmails: boolean;
  enableBoletaEmails: boolean;
  enableReminderEmails: boolean;
  updatedAt: string;
}

export type UpdateTenantEmailConfigInput = Pick<
  TenantEmailConfig,
  | "senderName"
  | "senderEmail"
  | "replyToEmail"
  | "emailFooter"
  | "enableAllEmails"
  | "enableManualPaymentEmails"
  | "enableBoletaEmails"
  | "enableReminderEmails"
>;

export type AccountStatementPayment = Omit<Payment, "paymentGroup"> & {
  paymentGroup?: Pick<
    PaymentGroup,
    | "id"
    | "totalAmount"
    | "method"
    | "paymentDate"
    | "boletaFileUrl"
    | "boletaNumber"
    | "isBoletaPending"
    | "notes"
    | "createdAt"
    | "updatedAt"
    | "deletedAt"
  > | null;
};

export interface StudentAccountStatement {
  summary: {
    totalPending?: number;
    totalInvoiced: number;
    totalPaid: number;
    totalOverdue: number;
  };
  charges: Charge[];
  payments: AccountStatementPayment[];
  logs: NotificationLog[];
  /** Promociones anuales, incluidas las anuladas (ADR-0034). */
  prepayments?: AnnualPrepayment[];
}

export interface AnnualPrepayment {
  id: number;
  monthlyAmount: number;
  installments: number;
  discountAmount: number;
  enrollmentFeeAmount: number;
  enrollmentFeeCredited: number;
  paidAmount: number;
  createdByName: string;
  createdAt: string;
  revokedByName: string | null;
  revokedAt: string | null;
  enrollment: { academicYear: { label: string } };
}

/** Serializa el payload de pago agrupado para POST /payments/batch (multipart). */
export function buildPaymentBatchFormData(data: {
  totalAmount: number;
  method: string;
  paymentDate: string;
  allocations: Array<{
    studentId: number;
    conceptId: number;
    amount: number;
    chargeId: number;
  }>;
  boletaNumber?: string;
  isBoletaPending?: boolean;
  notes?: string;
  boleta?: File;
}): FormData {
  const fd = new FormData();
  fd.append("totalAmount", String(data.totalAmount));
  fd.append("method", data.method);
  fd.append("paymentDate", data.paymentDate);
  fd.append(
    "allocations",
    JSON.stringify(
      data.allocations.map((a) => ({
        studentId: a.studentId,
        conceptId: a.conceptId,
        amount: a.amount,
        chargeId: a.chargeId,
      })),
    ),
  );
  if (data.boletaNumber?.trim())
    fd.append("boletaNumber", data.boletaNumber.trim());
  if (data.isBoletaPending) fd.append("isBoletaPending", "true");
  if (data.notes?.trim()) fd.append("notes", data.notes.trim());
  if (data.boleta) fd.append("boleta", data.boleta);
  return fd;
}

export interface PaginatedResponse<T> {
  data: T[];
  meta: {
    total: number;
    page: number;
    limit: number;
    /** Listados de cursos, alumnos, apoderados */
    lastPage?: number;
    /** Pagos u otros listados */
    totalPages?: number;
  };
}

export interface CourseSummary {
  courseId: number;
  courseName: string;
  total: number;
  count: number;
}

// ─── Courses ──────────────────────────────────────────────────
function appendAcademicYear(params: URLSearchParams, id: number | null | undefined = selectedAcademicYearId()) {
  if (id != null) params.set("academicYearId", String(id));
  return params.size ? `?${params.toString()}` : "";
}

export const coursesApi = {
  getAll: (page?: number, limit?: number, search?: string, academicYearId?: number | null) => {
    const params = new URLSearchParams();
    if (page) params.set("page", page.toString());
    if (limit) params.set("limit", limit.toString());
    if (search?.trim()) params.set("search", search.trim());
    const query = appendAcademicYear(params, academicYearId);
    return request<PaginatedResponse<CourseWithStats>>(`/courses${query}`);
  },
  getOne: (id: number) => request<CourseWithStudents>(`/courses/${id}${financialYearQuery(selectedAcademicYearId())}`),
  create: (data: { name: string }) =>
    request<Course>("/courses", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  update: (id: number, data: { name: string }) =>
    request<Course>(`/courses/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  delete: (id: number) =>
    request<Course>(`/courses/${id}`, { method: "DELETE" }),
  export: () => requestBlob(`/courses/export${financialYearQuery(selectedAcademicYearId())}`),
};

// ─── Guardians ────────────────────────────────────────────────
export const guardiansApi = {
  getAll: (page?: number, limit?: number, search?: string) => {
    const params = new URLSearchParams();
    if (page) params.set("page", page.toString());
    if (limit) params.set("limit", limit.toString());
    if (search?.trim()) params.set("search", search.trim());
    const query = params.toString() ? `?${params.toString()}` : "";
    return request<PaginatedResponse<Guardian>>(`/guardians${query}`);
  },
  getOne: (id: number) => request<GuardianDetail>(`/guardians/${id}`),
  create: (data: GuardianPayload) =>
    request<GuardianDetail>("/guardians", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  update: (id: number, data: GuardianPayload) =>
    request<GuardianDetail>(`/guardians/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  delete: (id: number) =>
    request<Guardian>(`/guardians/${id}`, { method: "DELETE" }),
  export: () => requestBlob("/guardians/export"),
};

// ─── Students ─────────────────────────────────────────────────
export type StudentsListParams = {
  courseId?: number;
  academicYearId?: number | null;
  /** Hermanos de una familia: alumnos del apoderado indicado. */
  guardianId?: number;
  status?: StudentStatus;
  /** Matrícula activa o de baja en el año consultado. */
  enrollmentStatus?: "ACTIVE" | "INACTIVE";
  page?: number;
  limit?: number;
  search?: string;
};

export const studentsApi = {
  getAll: (params?: StudentsListParams) => {
    const qs = new URLSearchParams();
    if (params?.courseId) qs.set("courseId", params.courseId.toString());
    if (params?.guardianId) qs.set("guardianId", params.guardianId.toString());
    if (params?.status) qs.set("status", params.status);
    if (params?.enrollmentStatus) qs.set("enrollmentStatus", params.enrollmentStatus);
    if (params?.page) qs.set("page", params.page.toString());
    if (params?.limit) qs.set("limit", params.limit.toString());
    if (params?.search?.trim()) qs.set("search", params.search.trim());
    const query = appendAcademicYear(qs, params?.academicYearId);
    return request<PaginatedResponse<Student>>(`/students${query}`);
  },
  getOne: (id: number) => request<Student>(`/students/${id}`),
  create: (data: StudentAdminInput) =>
    request<Student>("/students", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  update: (id: number, data: Partial<StudentAdminInput>) =>
    request<Student>(`/students/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  delete: (id: number) =>
    request<Student>(`/students/${id}`, { method: "DELETE" }),
  export: (courseId?: number) => {
    const params = new URLSearchParams();
    if (courseId) params.set("courseId", String(courseId));
    return requestBlob(`/students/export${appendAcademicYear(params)}`);
  },
  getNameReviewQueue: () =>
    request<{ data: PendingStudentReviewItem[]; meta: { pendingCount: number } }>(
      "/students/name-review/queue",
    ),
  reviewName: (id: number, data: { firstName: string; lastName: string }) =>
    request<{ data: Student; integrationReady: boolean }>(
      `/students/${id}/name-review`,
      {
        method: "POST",
        body: JSON.stringify(data),
      },
    ),
};

// ─── Alumnos nuevos desde Académico (ADR-0027) ───────────────
export type AcademicIntakeItem = {
  academicStudentId: string;
  firstName: string;
  lastName: string;
  nationalIdType: "RUN" | "IPE" | null;
  nationalId: string | null;
  courseLabel: string;
  academicYearLabel: string;
  academicYearStatus: string;
  /** Alumno de Pagos con el mismo RUN, aún sin vincular: lo decide el operador. */
  possibleMatch: { studentId: number; name: string; courseName: string } | null;
};

export type AcademicIntakeAcceptInput =
  | { guardianId: number }
  | { existingStudentId: number };

export const academicIntakeApi = {
  list: () => request<AcademicIntakeItem[]>("/academic-intake"),
  accept: (academicStudentId: string, input: AcademicIntakeAcceptInput) =>
    request<{ studentId: number }>(
      `/academic-intake/${encodeURIComponent(academicStudentId)}/accept`,
      { method: "POST", body: JSON.stringify(input) },
    ),
};

// ADR-0028: alumnos, cursos y años del tenant se gestionan en Académico.
export const academicAuthorityApi = {
  status: () =>
    request<{ managedByAcademico: boolean }>("/academic-authority"),
};

// ─── Payments ─────────────────────────────────────────────────
export const paymentsApi = {
  getAll: (params?: Record<string, string>, academicYearId?: number | null) => {
    const query = appendAcademicYear(new URLSearchParams(params), academicYearId);
    return request<PaginatedResponse<Payment>>(`/payments${query}`);
  },
  getGroups: (params?: {
    page?: string;
    limit?: string;
    dateFrom?: string;
    dateTo?: string;
    studentId?: string;
    courseId?: string;
    method?: PaymentMethod;
    isBoletaPending?: string;
  }, academicYearId?: number | null) => {
    const query = appendAcademicYear(new URLSearchParams(params), academicYearId);
    return request<PaginatedResponse<PaymentGroup>>(`/payments/groups${query}`);
  },
  getOne: (id: number) => request<Payment>(`/payments/${id}`),
  create: (formData: FormData) =>
    request<Payment>("/payments", {
      method: "POST",
      body: formData,
    }),
  createBatch: (formData: FormData) =>
    request<PaymentGroup>("/payments/batch", {
      method: "POST",
      body: formData,
    }),
  /** `discountAmounts`, en pesos, sigue el orden de `studentIds`; sin él rige el de la promoción. */
  previewAnnualPrepayment: (
    academicYearId: number,
    studentIds: number[],
    discountAmounts?: number[],
  ) =>
    request<PrepaymentPreview>(
      `/payments/annual-prepayment/${academicYearId}?studentIds=${studentIds.join(",")}${
        discountAmounts ? `&discountAmounts=${discountAmounts.join(",")}` : ""
      }`,
    ),
  registerAnnualPrepayment: (data: {
    academicYearId: number;
    studentIds: number[];
    discountAmounts: number[];
    expectedAmount: number;
    method: PaymentMethod;
    paymentDate: string;
    boletaNumber?: string;
    boleta?: File;
  }) => {
    const fd = new FormData();
    fd.append("academicYearId", String(data.academicYearId));
    fd.append("studentIds", JSON.stringify(data.studentIds));
    fd.append("discountAmounts", JSON.stringify(data.discountAmounts));
    fd.append("expectedAmount", String(data.expectedAmount));
    fd.append("regularFeeConfirmed", "true");
    fd.append("method", data.method);
    fd.append("paymentDate", data.paymentDate);
    if (data.boletaNumber?.trim())
      fd.append("boletaNumber", data.boletaNumber.trim());
    if (data.boleta) fd.append("boleta", data.boleta);
    return request<PaymentGroup>("/payments/annual-prepayment", {
      method: "POST",
      body: fd,
    });
  },
  markChargePaid: (
    chargeId: number,
    data: { method?: PaymentMethod; paymentDate?: string; notes?: string },
  ) =>
    request<PaymentGroup>(`/payments/charges/${chargeId}/mark-paid`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateGroupDetails: (id: number, formData: FormData) =>
    request<PaymentGroup>(`/payments/groups/${id}`, {
      method: "PATCH",
      body: formData,
    }),
  deleteGroup: (id: number, reason: string) =>
    request<PaymentGroup>(`/payments/groups/${id}`, {
      method: "DELETE",
      body: JSON.stringify({ reason }),
    }),
  resolveBoleta: (id: number, formData: FormData) =>
    request<PaymentGroup>(`/payments/groups/${id}/boleta`, {
      method: "PATCH",
      body: formData,
    }),
  resolvePendingBoleta: (
    id: number,
    data: { boletaNumber: string; boleta?: File },
  ) => {
    const fd = new FormData();
    fd.append("boletaNumber", data.boletaNumber);
    if (data.boleta) fd.append("boleta", data.boleta);
    return paymentsApi.resolveBoleta(id, fd);
  },
  attachBoleta: (
    id: number,
    data: { boleta?: File; boletaFileUrl?: string },
  ) => {
    const fd = new FormData();
    if (data.boleta) fd.append("boleta", data.boleta);
    if (data.boletaFileUrl) fd.append("boletaFileUrl", data.boletaFileUrl);
    return request<PaymentGroup>(`/v1/payments/groups/${id}/attach-boleta`, {
      method: "PATCH",
      body: fd,
    });
  },
  summaryByCourse: (dateFrom?: string, dateTo?: string) => {
    const params = new URLSearchParams();
    if (dateFrom) params.set("dateFrom", dateFrom);
    if (dateTo) params.set("dateTo", dateTo);
    const query = appendAcademicYear(params);
    return request<CourseSummary[]>(`/payments/summary/by-course${query}`);
  },
  export: (params?: Record<string, string>, academicYearId?: number | null) => {
    const query = appendAcademicYear(new URLSearchParams(params), academicYearId);
    return requestBlob(`/payments/export${query}`);
  },
  downloadBoleta: (paymentId: number) =>
    requestBlobWithMetadata(`/payments/${paymentId}/boleta`, {
      cache: "no-store",
    }),
  downloadGroupBoleta: (groupId: number) =>
    requestBlobWithMetadata(`/payments/groups/${groupId}/boleta`, {
      cache: "no-store",
    }),
};

// ─── Notifications ───────────────────────────────────────────
export const notificationsApi = {
  getAll: (filters: NotificationLogFilters = {}) => {
    const params = new URLSearchParams();
    if (filters.page != null) params.set("page", String(filters.page));
    if (filters.limit != null) params.set("limit", String(filters.limit));
    if (filters.search) params.set("search", filters.search);
    if (filters.status) params.set("status", filters.status);
    if (filters.type) params.set("type", filters.type);
    const query = params.size > 0 ? `?${params.toString()}` : "";
    return request<PaginatedResponse<NotificationLog>>(
      `/notifications${query}`,
    );
  },
};

// ─── Communications ──────────────────────────────────────────
export type AcademicYearCommunicationAudience = {
  label: string;
  version: string;
  totalGuardians: number;
  deliverable: number;
  withoutEmail: number;
  sharedEmail: number;
};

export const communicationsApi = {
  getAll: (filters: SentCommunicationFilters = {}) => {
    const params = new URLSearchParams();
    if (filters.page != null) params.set("page", String(filters.page));
    if (filters.limit != null) params.set("limit", String(filters.limit));
    if (filters.search) params.set("search", filters.search);
    if (filters.status) params.set("status", filters.status);
    if (filters.type) params.set("type", filters.type);
    const query = params.size > 0 ? `?${params.toString()}` : "";
    return request<PaginatedResponse<SentCommunication>>(
      `/v1/communications${query}`,
    );
  },
  getStats: () => request<CommunicationStats>("/v1/communications/stats"),
  getRemindersPreview: (
    filters: { courseId?: number; studentId?: number } = {},
  ) => {
    const params = new URLSearchParams();
    if (filters.courseId != null)
      params.set("courseId", String(filters.courseId));
    if (filters.studentId != null)
      params.set("studentId", String(filters.studentId));
    const query = appendAcademicYear(params);
    return request<RemindersPreviewResponse>(
      `/v1/communications/reminders/preview${query}`,
    );
  },
  sendPaymentReminders: (
    data: { courseId?: number; studentId?: number } = {},
  ) =>
    request<{
      processed: number;
      totalCharges: number;
      sent: number;
      failed: number;
      skipped: number;
    }>("/v1/communications/reminders", {
      method: "POST",
      body: JSON.stringify({ ...data, academicYearId: selectedAcademicYearId() }),
    }),
  sendCustom: (data: SendCustomCommunicationInput) =>
    request<{ success: boolean; message: string }>("/v1/communications/custom", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  getAcademicYearAudience: (yearId: number) =>
    request<AcademicYearCommunicationAudience>(
      `/v1/communications/custom/academic-year/${yearId}`,
      { cache: "no-store" },
    ),
  sendAcademicYearBatch: (
    yearId: number,
    data: { subject: string; message: string; audienceVersion: string; offset: number },
  ) =>
    request<{
      sent: number;
      previouslySent: number;
      nextOffset: number;
      blocked?: { code: string; count: number };
    }>(
      `/v1/communications/custom/academic-year/${yearId}`,
      { method: "POST", body: JSON.stringify({ ...data, reportBlocked: true }) },
    ),
  getAcademicYearProgress: (
    yearId: number,
    data: { subject: string; message: string; audienceVersion: string },
  ) =>
    request<{ confirmed: number; total: number }>(
      `/v1/communications/custom/academic-year/${yearId}/progress`,
      { method: "POST", body: JSON.stringify(data) },
    ),
  syncDeliveryStatuses: () =>
    request<{ checked: number; updated: number }>("/v1/communications/delivery/sync", {
      method: "POST",
    }),
  retry: (id: string) =>
    request<SentCommunication>(`/v1/communications/${id}/retry`, {
      method: "POST",
    }),
  getSettings: () => request<TenantEmailConfig>("/v1/communications/settings"),
  updateSettings: (data: UpdateTenantEmailConfigInput) =>
    request<TenantEmailConfig>("/v1/communications/settings", {
      method: "PATCH",
      body: JSON.stringify(data),
    }),
};

type RevenueTrendItem = { month: string; total: number };

export interface DashboardTopCourse {
  courseId: number;
  courseName: string;
  totalStudents: number;
  expectedRevenue: number;
  collectedRevenue: number;
  overdueDebt: number;
  collectionRate: number;
}

export interface DashboardRecentPayment {
  id: number;
  amount: number;
  paymentDate: string;
  method: string;
  studentName: string;
  courseName: string;
  payerName: string;
}

export interface FinancialDashboard {
  totalActiveStudents: number;
  totalCourses: number;
  currentMonthRevenue: number;
  prevMonthRevenue?: number;
  monthOverMonthGrowth?: number;
  currentMonthTransactions?: number;
  /** Recibido este mes en todos los años escolares. */
  currentMonthIncome?: number;
  /** Cobrado de las cuotas del año escolar, sin importar la fecha del pago. */
  collectedRevenue?: number;
  /** Pagos sin cuota: no pertenecen a ningún año escolar. */
  unassignedPayments?: { count: number; total: number };
  totalOverdueDebt: number;
  totalExpectedRevenue: number;
  collectionRate?: number;
  alumnosAlDiaCount?: number;
  alumnosMorososCount?: number;
  revenueByMonth: RevenueTrendItem[];
  topCourses?: DashboardTopCourse[];
  recentPayments?: DashboardRecentPayment[];
  matriculaBreakdown?: {
    totalStudentsWithMatricula: number;
    paidStudentsCount: number;
    pendingStudentsCount: number;
    totalExpectedAmount: number;
    totalCollectedAmount: number;
    healthRate: number;
  };
  mensualidadesBreakdown?: {
    totalExpectedAmount: number;
    totalCollectedAmount: number;
    totalOverdueAmount: number;
    healthRate: number;
  };
  /** Null al ver todos los años. */
  monthlyPlan?: Omit<YearPlanSummary, "courses"> | null;
}

export const analyticsApi = {
  getDashboard: () => request<FinancialDashboard>(`/analytics/dashboard${financialYearQuery(selectedAcademicYearId())}`),
};

// ─── Charges / Accounts Receivable ───────────────────────────
export type EnrollmentFeeInput = {
  academicYearId: number;
  conceptId: number;
  amount: number;
  dueDate: string;
};

export type EnrollmentFeePreview = {
  fingerprint: string;
  academicYearLabel: string;
  conceptName: string;
  rosterCount: number;
  withoutGuardianCount: number;
  existingCount: number;
  pendingCount: number;
  issuedCount: number;
};

export type AcademicYear = {
  id: number;
  label: string;
  startDate: string;
  endDate: string;
  status: "DRAFT" | "ACTIVE" | "CLOSED" | "ARCHIVED";
  isInstitutional?: boolean;
};

export const academicYearsApi = {
  getAll: () => request<AcademicYear[]>("/academic-years", { cache: "no-store" }),
  sync: () => request<{ synchronized: number }>("/academic-years/sync", { method: "POST" }),
};

function financialYearQuery(academicYearId?: number) {
  return academicYearId === undefined ? "" : `?academicYearId=${academicYearId}`;
}

export const chargesApi = {
  getWithdrawalOverview: (studentId: number) =>
    request<WithdrawalOverview>(`/charges/withdrawals/${studentId}`),
  registerWithdrawal: (studentId: number, data: RegisterWithdrawalInput) =>
    request<{ id: number; cancelledAmount: number; count: number }>(
      `/charges/withdrawals/${studentId}`,
      { method: "POST", body: JSON.stringify(data) },
    ),
  getEnrollmentFeeDraft: (academicYearId: number) =>
    request<{ draft: Omit<EnrollmentFeeInput, "academicYearId"> | null }>(
      `/charges/enrollment-fees/draft/${academicYearId}`,
    ),
  saveEnrollmentFeeDraft: (input: EnrollmentFeeInput) =>
    request<{ draft: Omit<EnrollmentFeeInput, "academicYearId"> }>("/charges/enrollment-fees/draft", {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  previewEnrollmentFees: (data: EnrollmentFeeInput) =>
    request<EnrollmentFeePreview>("/charges/enrollment-fees/preview", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  issueEnrollmentFees: (data: EnrollmentFeeInput & { fingerprint: string }) =>
    request<EnrollmentFeePreview>("/charges/enrollment-fees/issue", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  setupFinancialPlan: (studentId: number, data: SetupFinancialPlanDto, academicYearId = selectedAcademicYearId()) =>
    request<{ message: string; count: number }>(`/charges/setup/${studentId}${financialYearQuery(academicYearId)}`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  getMonthlyPlans: (academicYearId: number) =>
    request<YearPlanSummary>(`/charges/monthly-plans/${academicYearId}`),
  getCoursePlan: (academicYearId: number, courseId: number) =>
    request<CoursePlan>(
      `/charges/monthly-plans/${academicYearId}/courses/${courseId}`,
    ),
  issueMonthlyPlans: (data: IssueMonthlyPlansInput) =>
    request<{ studentCount: number; chargeCount: number; totalAmount: number }>(
      "/charges/monthly-plans",
      { method: "POST", body: JSON.stringify(data) },
    ),
  getPlan: (studentId: number, academicYearId = selectedAcademicYearId()) =>
    request<Charge[]>(`/charges/plan/${studentId}${financialYearQuery(academicYearId)}`),
  updateFinancialPlan: (studentId: number, data: UpdateFinancialPlanDto, academicYearId = selectedAcademicYearId()) =>
    request<Charge[]>(`/charges/plan/${studentId}${financialYearQuery(academicYearId)}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  getPendingCharges: (studentId: number, academicYearId: number | null | undefined = selectedAcademicYearId()) =>
    request<Charge[]>(`/charges/pending/${studentId}${financialYearQuery(academicYearId ?? undefined)}`),
  getAccountStatement: (studentId: number, academicYearId: number | null | undefined = selectedAcademicYearId()) =>
    request<StudentAccountStatement>(`/charges/statement/${studentId}${financialYearQuery(academicYearId ?? undefined)}`),
};

// ─── Payment Concepts ─────────────────────────────────────────
export const conceptsApi = {
  /** Con año, los totales son de ese año; sin él, de todos. */
  getAll: (academicYearId?: number) =>
    request<PaymentConcept[]>(
      `/payment-concepts${financialYearQuery(academicYearId)}`,
    ),
  getOne: (id: number) => request<PaymentConcept>(`/payment-concepts/${id}`),
  create: (data: { name: string; defaultAmount: number; isActive?: boolean }) =>
    request<PaymentConcept>("/payment-concepts", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  update: (
    id: number,
    data: Partial<{ name: string; defaultAmount: number; isActive: boolean }>,
  ) =>
    request<PaymentConcept>(`/payment-concepts/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  delete: (id: number) =>
    request<PaymentConcept>(`/payment-concepts/${id}`, { method: "DELETE" }),
};

// ─── Discounts ────────────────────────────────────────────────
export const discountsApi = {
  getAll: () => request<Discount[]>("/discounts"),
  create: (data: { name: string; percent: number | null }) =>
    request<Discount>("/discounts", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  update: (
    id: number,
    data: Partial<{ name: string; percent: number | null; isActive: boolean }>,
  ) =>
    request<Discount>(`/discounts/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
};

// ─── Reports ──────────────────────────────────────────────────
export interface ReportSummary {
  totalCollected: number;
  totalTransactions: number;
  byMethod: {
    method: string;
    total: number;
    count: number;
  }[];
}

export type FeeQuotaStatus = "PAID" | "PARTIAL" | "OVERDUE" | "PENDING" | "NONE";

export interface FeeQuotaItem {
  status: FeeQuotaStatus;
  amount: number;
  paidAmount: number;
  dueDate?: string | null;
}

export interface StudentMatrixItem {
  studentId: number;
  studentRut: string | null;
  studentName: string;
  guardianName: string;
  guardianPhone: string | null;
  guardianEmail: string | null;
  matricula: FeeQuotaItem;
  marzo: FeeQuotaItem;
  abril: FeeQuotaItem;
  mayo: FeeQuotaItem;
  junio: FeeQuotaItem;
  julio: FeeQuotaItem;
  agosto: FeeQuotaItem;
  septiembre: FeeQuotaItem;
  octubre: FeeQuotaItem;
  noviembre: FeeQuotaItem;
  diciembre: FeeQuotaItem;
  totalInvoiced: number;
  totalPaid: number;
  totalPending: number;
  generalStatus: "AL_DIA" | "MOROSO" | "SALDO_A_FAVOR" | "PENDIENTE";
}

export interface CourseMatrixGroup {
  courseId: number;
  courseName: string;
  students: StudentMatrixItem[];
  subtotalInvoiced: number;
  subtotalPaid: number;
  subtotalPending: number;
  totalStudents: number;
  alDiaCount: number;
  morosoCount: number;
  saldoAFavorCount: number;
  collectionRate: number;
}

export interface SchoolFeeMatrixResponse {
  year: number;
  courses: CourseMatrixGroup[];
  totalInvoiced: number;
  totalPaid: number;
  totalPending: number;
  totalStudents: number;
  totalAlDia: number;
  totalMorosos: number;
  totalSaldoAFavor: number;
  collectionRate: number;
}

export interface FilterReportsParams {
  dateFrom?: string;
  dateTo?: string;
  courseId?: string;
  studentId?: string;
  year?: number;
}

export const reportsApi = {
  getMatrix: (
    params: {
      year?: number;
      courseId?: number;
      status?: string;
      search?: string;
    } = {},
  ) => {
    const q = new URLSearchParams();
    if (params.year != null) q.set("year", String(params.year));
    if (params.courseId != null) q.set("courseId", String(params.courseId));
    if (params.status && params.status !== "ALL") q.set("status", params.status);
    if (params.search?.trim()) q.set("search", params.search.trim());
    const query = appendAcademicYear(q);
    return request<SchoolFeeMatrixResponse>(`/reports/matrix${query}`);
  },
  getSummary: (startDate?: string, endDate?: string, courseId?: string) => {
    const params = new URLSearchParams();
    if (startDate) params.set("startDate", startDate);
    if (endDate) params.set("endDate", endDate);
    if (courseId) params.set("courseId", courseId);
    const query = appendAcademicYear(params);
    return request<ReportSummary>(`/reports/summary${query}`);
  },
  export: (params: FilterReportsParams = {}) => {
    const search = new URLSearchParams();
    if (params.dateFrom) search.set("dateFrom", params.dateFrom);
    if (params.dateTo) search.set("dateTo", params.dateTo);
    if (params.courseId) search.set("courseId", params.courseId);
    if (params.studentId) search.set("studentId", params.studentId);
    if (params.year != null) search.set("year", String(params.year));
    const query = appendAcademicYear(search);
    return requestBlob(`/reports/export${query}`);
  },
  getRevenueTrend: (months = 12) =>
    request<RevenueTrendItem[]>(
      `/reports/dashboard/revenue-trend${appendAcademicYear(new URLSearchParams({ months: String(months) }))}`,
    ),
  monthly: () => requestBlob(`/reports/monthly${financialYearQuery(selectedAcademicYearId())}`),
};

// ─── Tenants ──────────────────────────────────────────────────
export interface Tenant {
  id: string;
  name: string;
}

export interface TenantCanonicalMapping {
  tenantId: string;
  canonicalTenantId: string;
  assignedByUserId?: string;
  correlationId?: string;
  reason?: string;
  createdAt?: string;
  created?: boolean;
  dryRun?: boolean;
}

function platformRequest<T>(path: string, options?: RequestInit): Promise<T> {
  return request<T>(path, options, { includeTenantContext: false });
}

export const tenantsApi = {
  getAll: () => request<Tenant[]>("/tenants"),
  getCanonicalMapping: (tenantId: string) =>
    platformRequest<TenantCanonicalMapping>(
      `/tenants/${encodeURIComponent(tenantId)}/canonical-mapping`,
    ),
  preflightCanonicalMapping: (tenantId: string, canonicalTenantId: string) =>
    platformRequest<TenantCanonicalMapping>(
      `/tenants/${encodeURIComponent(tenantId)}/canonical-mapping?dryRun=true`,
      {
        method: "POST",
        body: JSON.stringify({
          canonicalTenantId,
          reason: "Preflight local administrativo; sin escritura.",
        }),
      },
    ),
  assignCanonicalMapping: (
    tenantId: string,
    data: { canonicalTenantId: string; reason: string },
    correlationId: string,
  ) =>
    platformRequest<TenantCanonicalMapping>(
      `/tenants/${encodeURIComponent(tenantId)}/canonical-mapping`,
      {
        method: "POST",
        headers: { "X-Correlation-Id": correlationId },
        body: JSON.stringify(data),
      },
    ),
};

// ─── Roles & Permissions ──────────────────────────────────────
export interface Permission {
  id: number;
  action: string;
  module: string;
}

export interface Role {
  id: number;
  name: string;
  permissions?: Permission[];
}

export const rolesApi = {
  getAll: () => request<Role[]>("/roles"),
  create: (data: { name: string; permissionIds: number[] }) =>
    request<Role>("/roles", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  getPermissions: () => request<Permission[]>("/roles/permissions"),
};

// ─── Users ────────────────────────────────────────────────────
export interface User {
  id: number;
  name: string;
  email: string;
  roleId: number;
  role?: Role;
  isActive: boolean;
}

export const usersApi = {
  getAll: () => request<User[]>("/users"),
  create: (data: { name: string; email: string; roleId: number }) =>
    request<User>("/users", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  toggleActive: (id: number) =>
    request<User>(`/users/${id}/toggle`, { method: "PATCH" }),
  changePassword: (data: {
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
  }) =>
    request<{ message: string }>("/users/me/password", {
      method: "PATCH",
      body: JSON.stringify(data),
    }),
};
