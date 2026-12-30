"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  Bell,
  CheckCircle2,
  CreditCard,
  FileText,
  Loader2,
  ReceiptText,
  Wallet,
  Sparkles,
  Printer,
  Calendar,
  AlertTriangle,
  Mail,
  Phone,
  ArrowUpRight,
  Search,
  Wand2,
  ShieldCheck,
  Pencil,
  Users,
  UserMinus,
} from "lucide-react";
import { toast } from "sonner";
import { useSelectedAcademicYear } from "@/components/academic-year-context";
import { NativeSelectField } from "@/components/ui/dropdown-chevron";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ApiRequestError, chargesApi, studentsApi } from "@/lib/api";
import { BoletaDownloadButton } from "@/components/boleta-download-button";
import { fetchAllCourses } from "@/lib/fetch-all-pages";
import type {
  AccountStatementPayment,
  Charge,
  ChargeStatus,
  Course,
  NotificationLog,
  NotificationStatus,
  Student,
  StudentAccountStatement,
  StudentWithdrawal,
  StudentYearCourse,
} from "@/lib/api";
import { formatCLP, formatNumberCLP } from "@/lib/currency-utils";
import { formatPaymentDate } from "@/lib/format-payment-date";
import {
  formatPercent,
  isCoveredFee,
  PREPAYMENT_NAME,
} from "@/lib/annual-prepayment";
import { BillingTermsPanel } from "./BillingTermsPanel";
import { METHOD_LABELS } from "@/lib/payment-method-labels";
import {
  PaymentReceiptModal,
  type ReceiptData,
} from "@/app/(dashboard)/pagos/nuevo/PaymentReceiptModal";
import { EditStudentFinancialDialog } from "./EditStudentFinancialDialog";
import { EditGuardianFinancialDialog } from "./EditGuardianFinancialDialog";
import { RegisterWithdrawalDialog } from "./RegisterWithdrawalDialog";
import { PrepaymentHistory } from "./PrepaymentHistory";
import { WithdrawalHistory } from "./WithdrawalHistory";

type Movement =
  | {
      id: string;
      rawId: number;
      kind: "charge";
      date: string;
      description: string;
      debit: number;
      credit: null;
      status: ChargeStatus;
      balance: number;
      chargeData: Charge;
    }
  | {
      id: string;
      rawId: number;
      kind: "payment";
      date: string;
      description: string;
      debit: null;
      credit: number;
      status: AccountStatementPayment["method"];
      balance: number;
      boletaFileUrl: string | null;
      paymentData: AccountStatementPayment;
    };

const CHARGE_STATUS_LABELS: Record<ChargeStatus, string> = {
  PENDING: "Pendiente",
  PARTIALLY_PAID: "Abonada",
  PAID: "Pagada",
  OVERDUE: "Vencida",
  CANCELLED: "Anulada",
};

const LOG_STATUS_LABELS: Record<NotificationStatus, string> = {
  PENDING: "Pendiente",
  SENT: "Enviado",
  FAILED: "Fallido",
};

const LOG_STATUS_VARIANTS: Record<
  NotificationStatus,
  "success" | "warning" | "destructive"
> = {
  PENDING: "warning",
  SENT: "success",
  FAILED: "destructive",
};

const DATE_STYLE = {
  day: "2-digit",
  month: "short",
  year: "numeric",
} as const;

const formatDate = (value: string) => formatPaymentDate(value, DATE_STYLE);

function getPaymentDescription(payment: AccountStatementPayment): string {
  const boleta = payment.paymentGroup?.boletaNumber
    ? `Boleta #${payment.paymentGroup.boletaNumber}`
    : payment.boletaNumber
      ? `Boleta #${payment.boletaNumber}`
      : "Comprobante de Pago";
  const concept = payment.concept?.name ? ` · ${payment.concept.name}` : "";
  const ref = payment.referenceCode ? ` (${payment.referenceCode})` : "";
  return `${boleta}${concept}${ref}`;
}

function buildMovements(
  charges: Charge[],
  payments: AccountStatementPayment[],
): Movement[] {
  const rows = [
    ...charges.map((charge) => ({
      id: `charge-${charge.id}`,
      rawId: charge.id,
      sortDate: charge.dueDate,
      sortKind: 0,
      kind: "charge" as const,
      date: charge.dueDate,
      description: `${charge.concept?.name ?? "Cuota / Arancel"}${isCoveredFee(charge) ? ` · cubierta por la promoción ${PREPAYMENT_NAME}` : charge.pricing ? ` · ${charge.pricing.name} ${formatPercent(charge.pricing.percent)}` : ""}`,
      debit: charge.amount,
      credit: null,
      status: charge.status,
      chargeData: charge,
    })),
    ...payments.map((payment) => ({
      id: `payment-${payment.id}`,
      rawId: payment.id,
      sortDate: payment.paymentDate,
      sortKind: 1,
      kind: "payment" as const,
      date: payment.paymentDate,
      description: getPaymentDescription(payment),
      debit: null,
      credit: payment.amount,
      status: payment.method,
      boletaFileUrl:
        payment.paymentGroup?.boletaFileUrl ??
        payment.boletaFileUrl ??
        null,
      paymentData: payment,
    })),
  ].sort((a, b) => {
    const dateDiff =
      new Date(a.sortDate).getTime() - new Date(b.sortDate).getTime();
    return dateDiff || a.sortKind - b.sortKind;
  });

  let balance = 0;
  return rows.map((row) => {
    if (row.kind === "payment") balance -= row.credit;
    else if (row.status !== "CANCELLED") balance += row.debit;
    return { ...row, balance };
  });
}

export default function StudentFinancialStatementPage() {
  const params = useParams<{ id: string }>();
  const studentId = Number(params.id);
  const year = useSelectedAcademicYear();
  const [consolidated, setConsolidated] = useState(false);
  const statementYearId = consolidated ? null : year?.id;
  const [student, setStudent] = useState<Student | null>(null);
  const [statement, setStatement] = useState<StudentAccountStatement | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<"cartola" | "cuotas" | "notificaciones">("cartola");
  const [movementSearch, setMovementSearch] = useState("");
  const [receiptModalData, setReceiptModalData] = useState<ReceiptData | null>(null);

  // References and edit modals
  const [courses, setCourses] = useState<Course[]>([]);
  const [editStudentOpen, setEditStudentOpen] = useState(false);
  const [editGuardianOpen, setEditGuardianOpen] = useState(false);
  const [withdrawalOpen, setWithdrawalOpen] = useState(false);
  const [canWithdraw, setCanWithdraw] = useState(false);
  const [withdrawals, setWithdrawals] = useState<StudentWithdrawal[]>([]);

  const fetchWithdrawals = useCallback(async (isCurrent: () => boolean = () => true) => {
    if (!Number.isFinite(studentId) || studentId <= 0) return;
    try {
      const overview = await chargesApi.getWithdrawalOverview(studentId);
      if (!isCurrent()) return;
      setWithdrawals(overview.withdrawals);
      setCanWithdraw(true);
    } catch (err: unknown) {
      if (!isCurrent()) return;
      // Sin permiso de pagos, o BACK anterior sin la ruta: no se ofrece.
      setCanWithdraw(
        !(err instanceof ApiRequestError && [403, 404].includes(err.status)),
      );
    }
  }, [studentId]);

  useEffect(() => {
    let current = true;
    void fetchWithdrawals(() => current);
    return () => { current = false; };
  }, [fetchWithdrawals]);

  useEffect(() => {
    fetchAllCourses().then(setCourses).catch(() => {});
  }, []);

  const fetchFinancialStatement = useCallback(async (isCurrent: () => boolean = () => true) => {
    if (!Number.isFinite(studentId) || studentId <= 0) return;
    setLoading(true);
    setStatement(null);
    try {
      const [studentRes, statementRes] = await Promise.all([
        studentsApi.getOne(studentId),
        chargesApi.getAccountStatement(studentId, statementYearId),
      ]);
      if (!isCurrent()) return;
      setStudent(studentRes);
      setStatement(statementRes);
    } catch (err: unknown) {
      if (!isCurrent()) return;
      toast.error(
        err instanceof Error ? err.message : "Error al cargar ficha financiera",
      );
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [studentId, statementYearId]);

  useEffect(() => {
    let current = true;
    void fetchFinancialStatement(() => current);
    return () => { current = false; };
  }, [fetchFinancialStatement]);

  // Siblings calculation
  const siblings = useMemo(() => {
    if (!student?.guardian?.students) return [];
    return student.guardian.students.filter(
      (s) => Number(s.id) !== Number(student.id),
    );
  }, [student]);

  const movements = useMemo(
    () =>
      statement
        ? buildMovements(statement.charges, statement.payments)
        : [],
    [statement],
  );

  const filteredMovements = useMemo(() => {
    const term = movementSearch.trim().toLowerCase();
    if (!term) return movements;
    return movements.filter(
      (m) =>
        m.description.toLowerCase().includes(term) ||
        m.date.toLowerCase().includes(term) ||
        (m.kind === "payment" && m.status.toLowerCase().includes(term)),
    );
  }, [movementSearch, movements]);

  const logs: NotificationLog[] = statement?.logs ?? [];

  // Summary figures
  const totalInvoiced = statement?.summary.totalInvoiced ?? 0;
  const totalPaid = statement?.summary.totalPaid ?? 0;
  const totalOverdue = statement?.summary.totalOverdue ?? 0;
  const totalPending = statement?.summary.totalPending ?? Math.max(0, totalInvoiced - totalPaid);
  const scopeLabel = consolidated ? "Todos los años" : year?.label ?? "Todos los años";
  /** El curso del año que se mira; sin matrícula en él, el vigente. */
  const courseLabel = ({
    course,
    enrollments,
  }: {
    course?: { name: string } | null;
    enrollments?: StudentYearCourse[];
  }) => {
    const enrollment = enrollments?.find(
      ({ academicYearId }) => academicYearId === year?.id,
    );
    if (!enrollment) return course?.name;
    return `${enrollment.course.name} · ${year?.label}${enrollment.status === "INACTIVE" ? " · retirado" : ""}`;
  };
  const scopeControl = year && (
    <label className="flex flex-wrap items-center gap-2 text-sm text-[var(--color-text-secondary)] print:hidden">
      Período de la cartola
      <NativeSelectField className="w-auto">
        <select value={consolidated ? "all" : "year"} onChange={(event) => setConsolidated(event.target.value === "all")} className="min-h-11 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 text-[var(--color-text)]">
          <option value="year">{year.label}</option>
          <option value="all">Todos los años</option>
        </select>
      </NativeSelectField>
    </label>
  );
  const netBalance = totalInvoiced - totalPaid; // > 0 = deudor, < 0 = a favor
  const isOverpaid = totalPaid > totalInvoiced;
  const isPaidInFull = totalInvoiced > 0 && totalPaid >= totalInvoiced;

  const handleOpenReceipt = (payment: AccountStatementPayment) => {
    if (!student) return;

    const receipt: ReceiptData = {
      groupId: payment.paymentGroupId ?? undefined,
      boletaNumber: payment.paymentGroup?.boletaNumber || payment.boletaNumber || undefined,
      paymentDate: payment.paymentDate,
      method: payment.paymentGroup?.method ?? payment.method as ReceiptData['method'],
      totalAmount: payment.amount,
      isBoletaPending: payment.paymentGroup?.isBoletaPending,
      payerName:
        payment.payerName ||
        student.guardian?.name ||
        "Apoderado",
      notes: payment.paymentGroup?.notes || payment.notes || undefined,
      items: [
        {
          studentName: student.name,
          conceptName: payment.concept?.name ?? "Pago registrado",
          amount: payment.amount,
          courseName: student.course?.name ?? undefined,
        },
      ],
    };

    setReceiptModalData(receipt);
  };

  if (loading) {
    return (
      <div className="flex min-h-[65vh] flex-col items-center justify-center gap-3">
        <div className="h-8 w-8 animate-spin rounded-full border-3 border-[var(--color-primary)] border-t-transparent" />
        <span className="text-xs text-[var(--color-text-muted)]">Cargando ficha financiera del alumno...</span>
      </div>
    );
  }

  if (!student || !statement) {
    return (
      <div className="mx-auto max-w-2xl rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-10 text-center space-y-4">
        <AlertTriangle className="w-10 h-10 text-amber-400 mx-auto" />
        <h2 className="text-lg font-bold text-white">Cartola no disponible para {scopeLabel}</h2>
        {scopeControl}
        <p className="text-sm text-[var(--color-text-muted)]">
          No fue posible cargar el estado de cuenta para este identificador.
        </p>
        <Link
          href="/alumnos"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[var(--color-surface-hover)] text-sm font-medium text-white hover:bg-[var(--color-border)] transition-colors"
        >
          <ArrowLeft className="h-4 w-4" /> Volver a Alumnos
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6 pb-16 animate-fade-in print:p-0 print:space-y-4">
      {/* Navegación y Cabecera del Alumno */}
      <div className="flex flex-col gap-4 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-xs text-[var(--color-text-muted)]">
            <Link
              href="/alumnos"
              className="inline-flex items-center gap-1 text-[var(--color-text-secondary)] hover:text-white transition-colors"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Alumnos
            </Link>
            <span>/</span>
            <Link
              href="/cobranzas/setup"
              className="text-[var(--color-text-secondary)] hover:text-white transition-colors"
            >
              Radar de Cobranzas
            </Link>
            <span>/</span>
            <span className="text-white font-medium">Ficha Financiera</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Botón Imprimir Cartola */}
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] text-xs font-medium text-[var(--color-text-secondary)] hover:text-white hover:bg-[var(--color-surface-hover)] transition-all"
              title="Imprimir cartola o guardar como PDF"
            >
              <Printer className="h-4 w-4" />
              <span>Imprimir Cartola</span>
            </button>

            {/* Botón Reestructurar Deuda */}
            <Link
              href={`/cobranzas/setup?alumno=${student.id}`}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-blue-500/35 bg-blue-500/10 text-xs font-medium text-blue-300 hover:bg-blue-500/20 hover:text-white transition-all"
            >
              <Wand2 className="h-4 w-4" />
              <span>Editar plan</span>
            </Link>

            {canWithdraw && (
              <button
                type="button"
                onClick={() => setWithdrawalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-amber-500/35 bg-amber-500/10 text-xs font-medium text-amber-200 hover:bg-amber-500/20 hover:text-white transition-all"
              >
                <UserMinus className="h-4 w-4" aria-hidden />
                <span>Registrar retiro</span>
              </button>
            )}

            {/* Botón Registrar Pago */}
            <Link
              href={`/pagos/nuevo?studentId=${student.id}`}
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-4 py-2 text-xs sm:text-sm font-semibold text-white shadow-lg shadow-blue-600/20 hover:shadow-blue-600/35 transition-all hover:scale-[1.02] active:scale-[0.98]"
            >
              <CreditCard className="h-4 w-4" />
              <span>Registrar Pago</span>
            </Link>
          </div>
        </div>

        {/* Tarjeta de Información del Alumno y Apoderado con Edición */}
        <div className="glass rounded-2xl border border-[var(--color-border)] p-5 sm:p-6 shadow-sm space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            {/* Alumno */}
            <div className="flex items-start gap-4">
              <div className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-blue-600 to-indigo-500 border border-blue-400/30 flex items-center justify-center text-white text-xl font-bold shrink-0 shadow-md">
                {student.name.charAt(0).toUpperCase()}
              </div>

              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                    {student.name}
                  </h1>
                  <Badge
                    variant={
                      student.financialSetup === "CONFIGURED"
                        ? "success"
                        : "warning"
                    }
                    className="gap-1 text-xs"
                  >
                    {student.financialSetup === "CONFIGURED" ? (
                      <>
                        <ShieldCheck className="w-3 h-3" /> Setup Activo
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="w-3 h-3" /> Setup Pendiente
                      </>
                    )}
                  </Badge>

                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setEditStudentOpen(true)}
                    className="h-7 gap-1 rounded-lg border-[var(--color-border)] bg-[var(--color-surface)] px-2.5 text-xs text-white hover:bg-[var(--color-surface-hover)] shadow-sm"
                  >
                    <Pencil className="size-3 text-blue-400" />
                    Editar Alumno
                  </Button>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--color-text-secondary)]">
                  <span className="font-mono text-blue-300 font-semibold">{student.rut}</span>
                  <span>·</span>
                  <Badge variant="secondary" className="text-xs">
                    {courseLabel(student) ?? "Sin curso"}
                  </Badge>
                  {student.status && student.status !== "ACTIVE" && (
                    <Badge variant="destructive" className="text-[10px]">
                      {student.status === "INACTIVE" ? "Inactivo" : "Egresado"}
                    </Badge>
                  )}
                </div>
              </div>
            </div>

            {/* Datos de Contacto del Apoderado con Edición */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-4 lg:gap-6 bg-[var(--color-bg)]/40 p-4 rounded-xl border border-[var(--color-border)]/60 text-xs">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-muted)] block">
                    Apoderado Titular
                  </span>
                  {student.guardian && (
                    <button
                      type="button"
                      onClick={() => setEditGuardianOpen(true)}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-emerald-400 hover:bg-emerald-500/10 transition-colors"
                    >
                      <Pencil className="size-2.5" />
                      Editar
                    </button>
                  )}
                </div>
                <span className="font-semibold text-white text-sm block">
                  {student.guardian?.name ?? "Sin apoderado asignado"}
                </span>
                {student.guardian?.rut && (
                  <span className="font-mono text-[11px] text-[var(--color-text-muted)] block">
                    RUT: {student.guardian.rut}
                  </span>
                )}
              </div>

              <div className="space-y-1 border-t sm:border-t-0 sm:border-l border-[var(--color-border)] sm:pl-4 pt-2 sm:pt-0">
                {student.guardian?.email ? (
                  <div className="flex items-center gap-1.5 text-[var(--color-text-secondary)] hover:text-white">
                    <Mail className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                    <span className="truncate max-w-[200px]">{student.guardian.email}</span>
                  </div>
                ) : (
                  <span className="text-[11px] text-[var(--color-text-muted)] italic block">
                    Sin correo registrado
                  </span>
                )}
                {student.guardian?.phone ? (
                  <div className="flex items-center gap-1.5 text-[var(--color-text-secondary)] hover:text-white">
                    <Phone className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>{student.guardian.phone}</span>
                  </div>
                ) : (
                  <span className="text-[11px] text-[var(--color-text-muted)] italic block">
                    Sin teléfono registrado
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Banner Inteligente de Hermanos / Grupo Familiar */}
          {siblings.length > 0 && (
            <div className="rounded-xl border border-blue-500/30 bg-gradient-to-r from-blue-500/15 via-indigo-500/10 to-transparent p-3.5 text-xs text-blue-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex size-8 items-center justify-center rounded-lg bg-blue-500/25 text-blue-300 shrink-0 shadow-sm">
                  <Users className="size-4" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-white text-xs">
                      Grupo Familiar en el Colegio
                    </span>
                    <Badge className="border-blue-400/40 bg-blue-500/20 text-[10px] text-blue-200">
                      {siblings.length + 1} alumnos a cargo
                    </Badge>
                  </div>
                  <p className="text-[11px] text-blue-200/80 mt-0.5">
                    Hermanos vinculados al mismo apoderado ({student.guardian?.name}):
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {siblings.map((sib) => (
                  <Link
                    key={sib.id}
                    href={`/alumnos/${sib.id}/finanzas`}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-blue-400/40 bg-[var(--color-surface)]/90 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-600/30 hover:border-blue-300 transition-all group shadow-sm"
                  >
                    <span>{sib.name}</span>
                    {courseLabel(sib) && (
                      <span className="text-xs text-blue-300 font-normal">
                        ({courseLabel(sib)})
                      </span>
                    )}
                    <ArrowUpRight className="size-3 text-blue-400 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" />
                  </Link>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        {scopeControl}
        <p className="text-sm font-semibold text-[var(--color-text)]">Deuda pendiente · {formatCLP(totalPending)}</p>
      </div>

      <WithdrawalHistory withdrawals={withdrawals} />
      <PrepaymentHistory prepayments={statement?.prepayments ?? []} />
      <BillingTermsPanel charges={statement?.charges ?? []} />

      {/* Tarjetas de Resumen Financiero (KPIs) */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {/* Facturado Anual */}
        <Card className="glass border-[var(--color-border)] bg-[var(--color-surface)] shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
              <span>Facturado Anual</span>
              <ReceiptText className="h-4 w-4 text-blue-400" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold font-mono tabular-nums text-white">
              {formatCLP(totalInvoiced)}
            </div>
            <p className="text-[11px] text-[var(--color-text-muted)] mt-1">
              Total cuotas y cargos proyectados
            </p>
          </CardContent>
        </Card>

        {/* Total Pagado / Recaudado */}
        <Card className="glass border-emerald-500/25 bg-emerald-500/10 shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-emerald-200">
              <span>Total Pagado</span>
              <CheckCircle2 className="h-4 w-4 text-emerald-300" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold font-mono tabular-nums text-emerald-300">
              {formatCLP(totalPaid)}
            </div>
            <p className="text-[11px] text-emerald-200/70 mt-1">
              Ingresos reales contabilizados
            </p>
          </CardContent>
        </Card>

        {/* Deuda Morosa / Vencida */}
        <Card className={`glass shadow-sm ${totalOverdue > 0 ? "border-red-500/35 bg-red-500/10" : "border-[var(--color-border)] bg-[var(--color-surface)]"}`}>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-red-200">
              <span>Deuda Vencida</span>
              <AlertTriangle className={`h-4 w-4 ${totalOverdue > 0 ? "text-red-400" : "text-slate-500"}`} />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className={`text-2xl font-bold font-mono tabular-nums ${totalOverdue > 0 ? "text-red-300" : "text-slate-400"}`}>
              {formatCLP(totalOverdue)}
            </div>
            <p className="text-[11px] text-[var(--color-text-muted)] mt-1">
              Cuotas con fecha de vencimiento cumplida
            </p>
          </CardContent>
        </Card>

        {/* Estado de Cuenta / Saldo Actual */}
        {isOverpaid ? (
          <Card className="glass border-emerald-400/40 bg-emerald-500/20 shadow-lg shadow-emerald-500/10 ring-1 ring-emerald-400/30">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-emerald-200">
                <span className="flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-emerald-300" />
                  Saldo a Favor
                </span>
                <span className="text-[10px] bg-emerald-400/30 text-emerald-100 px-2 py-0.5 rounded-full">
                  Crédito Disponible
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-extrabold font-mono tabular-nums text-emerald-200">
                +{formatCLP(totalPaid - totalInvoiced)}
              </div>
              <p className="text-[11px] text-emerald-100/80 mt-1">
                Abono anticipado libre para futuras cuotas
              </p>
            </CardContent>
          </Card>
        ) : isPaidInFull ? (
          <Card className="glass border-teal-500/30 bg-teal-500/10 shadow-sm">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-teal-200">
                <span>Estado de Cuenta</span>
                <CheckCircle2 className="h-4 w-4 text-teal-300" />
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold font-mono tabular-nums text-teal-300">
                Al Día ($0)
              </div>
              <p className="text-[11px] text-teal-200/70 mt-1">
                Sin saldo deudor pendiente
              </p>
            </CardContent>
          </Card>
        ) : (
          <Card className="glass border-[var(--color-border)] bg-[var(--color-surface)] shadow-sm">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
                <span>Saldo Por Cobrar</span>
                <Wallet className="h-4 w-4 text-amber-300" />
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold font-mono tabular-nums text-amber-300">
                {formatCLP(netBalance)}
              </div>
              <p className="text-[11px] text-[var(--color-text-muted)] mt-1">
                Pendiente por pagar del año escolar
              </p>
            </CardContent>
          </Card>
        )}
      </div>

      {/* Pestañas de la Ficha: Cartola de Movimientos / Plan de Cuotas / Notificaciones */}
      <div className="glass rounded-2xl border border-[var(--color-border)] overflow-hidden shadow-sm">
        {/* Cabecera de Tabs y Búsqueda */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 sm:p-5 border-b border-[var(--color-border)] bg-[var(--color-bg)]/40 print:hidden">
          <Tabs
            value={activeTab}
            onValueChange={(val) => setActiveTab(val as "cartola" | "cuotas" | "notificaciones")}
            className="w-auto"
          >
            <TabsList>
              <TabsTrigger value="cartola" className="gap-1.5 text-xs sm:text-sm">
                <ReceiptText className="w-4 h-4" />
                <span>Cartola de Movimientos ({movements.length})</span>
              </TabsTrigger>
              <TabsTrigger value="cuotas" className="gap-1.5 text-xs sm:text-sm">
                <Calendar className="w-4 h-4" />
                <span>Plan de Cuotas ({statement.charges.length})</span>
              </TabsTrigger>
              <TabsTrigger value="notificaciones" className="gap-1.5 text-xs sm:text-sm">
                <Bell className="w-4 h-4" />
                <span>Notificaciones ({logs.length})</span>
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {activeTab === "cartola" && (
            <div className="relative min-w-[240px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--color-text-muted)]" />
              <input
                type="text"
                value={movementSearch}
                onChange={(e) => setMovementSearch(e.target.value)}
                placeholder="Filtrar movimientos..."
                className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] py-1.5 pl-9 pr-3 text-xs text-white placeholder-[var(--color-text-muted)] outline-none focus:border-[var(--color-primary)]"
              />
            </div>
          )}
        </div>

        {/* CONTENIDO TAB 1: CARTOLA DE MOVIMIENTOS */}
        {activeTab === "cartola" && (
          <div>
            {filteredMovements.length === 0 ? (
              <div className="py-20 text-center space-y-2 text-[var(--color-text-muted)]">
                <ReceiptText className="w-8 h-8 mx-auto text-[var(--color-text-muted)]/50" />
                <p className="text-sm font-medium text-white">No hay movimientos para mostrar</p>
                <p className="text-xs">No se encontraron cargos o pagos registrados con el filtro actual.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-[var(--color-bg)]/60 text-left uppercase tracking-wider text-[var(--color-text-muted)] border-b border-[var(--color-border)]">
                      <th className="px-5 py-3.5 whitespace-nowrap">Fecha</th>
                      <th className="px-5 py-3.5">Tipo</th>
                      <th className="px-5 py-3.5">Detalle / Concepto</th>
                      <th className="px-5 py-3.5 text-right">Cargo (+)</th>
                      <th className="px-5 py-3.5 text-right">Abono (-)</th>
                      <th className="px-5 py-3.5 text-right">Saldo Progresivo</th>
                      <th className="px-5 py-3.5 text-center">Estado / Método</th>
                      <th className="px-5 py-3.5 text-center print:hidden">Documento</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border)]">
                    {filteredMovements.map((movement) => (
                      <tr
                        key={movement.id}
                        className="transition-colors hover:bg-[var(--color-surface-hover)] group"
                      >
                        {/* Fecha */}
                        <td className="px-5 py-3.5 font-mono text-[var(--color-text-secondary)] whitespace-nowrap">
                          {formatDate(movement.date)}
                        </td>

                        {/* Tipo de Movimiento */}
                        <td className="px-5 py-3.5 whitespace-nowrap">
                          {movement.kind === "payment" ? (
                            <Badge className="bg-emerald-500/15 border-emerald-500/30 text-emerald-300 font-semibold gap-1 text-[11px]">
                              <ArrowUpRight className="w-3 h-3 text-emerald-400 rotate-45" /> Abono
                            </Badge>
                          ) : (
                            <Badge variant="secondary" className="text-[11px] font-semibold text-[var(--color-text-secondary)]">
                              Cargo
                            </Badge>
                          )}
                        </td>

                        {/* Descripción / Detalle */}
                        <td className="px-5 py-3.5">
                          <span
                            className={
                              movement.kind === "payment"
                                ? "font-semibold text-emerald-200"
                                : "font-semibold text-white"
                            }
                          >
                            {movement.description}
                          </span>
                        </td>

                        {/* Cargo (Débito) */}
                        <td className={`px-5 py-3.5 text-right font-mono font-medium tabular-nums ${movement.kind === "charge" && movement.status === "CANCELLED" ? "text-[var(--color-text-muted)] line-through" : "text-white"}`}>
                          {movement.debit ? formatCLP(movement.debit) : "—"}
                        </td>

                        {/* Abono (Crédito) */}
                        <td className="px-5 py-3.5 text-right font-mono font-semibold text-emerald-300 tabular-nums">
                          {movement.credit ? `-${formatCLP(movement.credit)}` : "—"}
                        </td>

                        {/* Saldo Progresivo */}
                        <td
                          className={`px-5 py-3.5 text-right font-mono font-bold tabular-nums ${
                            movement.balance > 0
                              ? "text-amber-300"
                              : movement.balance < 0
                                ? "text-emerald-300"
                                : "text-slate-300"
                          }`}
                        >
                          {movement.balance < 0 ? (
                            <span className="inline-flex items-center gap-1 text-emerald-300 bg-emerald-500/15 px-2 py-0.5 rounded-md border border-emerald-500/30 text-[11px]">
                              <Sparkles className="w-2.5 h-2.5" />
                              +{formatCLP(Math.abs(movement.balance))} (A favor)
                            </span>
                          ) : (
                            formatCLP(movement.balance)
                          )}
                        </td>

                        {/* Estado / Método */}
                        <td className="px-5 py-3.5 text-center">
                          {movement.kind === "charge" ? (
                            <Badge
                              variant={
                                movement.status === "PAID"
                                  ? "success"
                                  : movement.status === "OVERDUE"
                                    ? "destructive"
                                    : movement.status === "PARTIALLY_PAID"
                                      ? "warning"
                                      : "secondary"
                              }
                              className="text-[11px]"
                            >
                              {CHARGE_STATUS_LABELS[movement.status]}
                            </Badge>
                          ) : (
                            <Badge variant="secondary" className="text-[11px] font-medium bg-blue-500/10 text-blue-300 border-blue-500/20">
                              {METHOD_LABELS[movement.status] ?? movement.status}
                            </Badge>
                          )}
                        </td>

                        {/* Documento / Comprobante */}
                        <td className="px-5 py-3.5 text-center print:hidden">
                          {movement.kind === "payment" ? (
                            <div className="inline-flex items-center justify-center gap-1">
                              {/* Botón Ver Recibo Oficial */}
                              <button
                                type="button"
                                onClick={() => handleOpenReceipt(movement.paymentData)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-blue-500/30 bg-blue-500/10 text-blue-300 hover:bg-blue-500/20 transition-colors text-[11px] font-semibold"
                                title="Ver e imprimir comprobante de pago oficial"
                              >
                                <Printer className="w-3 h-3" />
                                <span>Recibo</span>
                              </button>

                              {/* Botón Ver Boleta SII si está adjunta */}
                              {movement.boletaFileUrl && (
                                <BoletaDownloadButton
                                  paymentId={movement.rawId}
                                  groupId={
                                    movement.paymentData.paymentGroup?.id ??
                                    movement.paymentData.paymentGroupId
                                  }
                                  boletaFileUrl={movement.boletaFileUrl}
                                  boletaNumber={
                                    movement.paymentData.paymentGroup?.boletaNumber ??
                                    movement.paymentData.boletaNumber
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/10 transition-colors text-[11px] disabled:opacity-60 disabled:cursor-wait"
                                  title="Ver archivo de boleta tributaria"
                                  ariaLabel="Ver archivo de boleta tributaria"
                                >
                                  {({ loading }) =>
                                    loading ? (
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                    ) : (
                                      <FileText className="w-3 h-3" />
                                    )
                                  }
                                </BoletaDownloadButton>
                              )}
                            </div>
                          ) : (
                            movement.status !== "PAID" && movement.status !== "CANCELLED" ? (
                              <Link
                                href={`/pagos/nuevo?studentId=${student.id}&chargeId=${movement.rawId}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600/20 border border-emerald-500/35 text-emerald-300 hover:bg-emerald-600/30 transition-colors text-[11px] font-semibold"
                                title="Pagar esta cuota específica"
                              >
                                <CreditCard className="w-3 h-3" />
                                <span>Pagar</span>
                              </Link>
                            ) : (
                              <span className="text-[11px] text-[var(--color-text-muted)]">—</span>
                            )
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* CONTENIDO TAB 2: PLAN DE CUOTAS */}
        {activeTab === "cuotas" && (
          <div className="p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                  Cuotas · {scopeLabel} ({statement.charges.length})
                </h3>
                <p className="text-xs text-[var(--color-text-muted)]">
                  Detalle individual de cada cargo programado para el año escolar.
                </p>
              </div>
              <Link
                href={`/cobranzas/setup?alumno=${student.id}`}
                className="inline-flex items-center gap-1.5 text-xs text-blue-400 hover:text-blue-300 font-semibold"
              >
                <Wand2 className="w-3.5 h-3.5" /> Modificar en Setup
              </Link>
            </div>

            {statement.charges.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--color-border)] p-12 text-center text-xs text-[var(--color-text-muted)] space-y-3">
                <Calendar className="w-8 h-8 mx-auto text-[var(--color-text-muted)]/50" />
                <p className="font-semibold text-white text-sm">Sin plan de cuotas configurado</p>
                <p>El alumno aún no tiene cargos anuales asociados.</p>
                <Link
                  href={`/cobranzas/setup?alumno=${student.id}`}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 text-white font-semibold text-xs shadow-md"
                >
                  <Wand2 className="w-3.5 h-3.5" /> Generar Plan Anual
                </Link>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {statement.charges.map((charge, index) => {
                  const isCancelled = charge.status === "CANCELLED";
                  const balance = isCancelled ? 0 : Math.max(charge.amount - charge.paidAmount, 0);
                  const isPaid = !isCancelled && (charge.status === "PAID" || (charge.amount > 0 && charge.paidAmount >= charge.amount));
                  const isOverdue = new Date(charge.dueDate) < new Date() && !isPaid && !isCancelled;

                  return (
                    <div
                      key={charge.id}
                      className={`p-4 rounded-xl border transition-all ${
                        isPaid
                          ? "bg-emerald-500/5 border-emerald-500/25"
                          : isOverdue
                            ? "bg-red-500/5 border-red-500/30"
                            : "bg-[var(--color-bg)]/50 border-[var(--color-border)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2">
                          <span className="w-6 h-6 rounded-md bg-[var(--color-surface)] border border-[var(--color-border)] flex items-center justify-center font-mono text-xs font-bold text-[var(--color-text-secondary)]">
                            #{index + 1}
                          </span>
                          <span className="font-semibold text-white text-sm">
                            {charge.concept?.name ?? "Cuota"}
                            {consolidated && charge.enrollment && <span className="ml-2 text-xs font-normal text-[var(--color-text-secondary)]">{charge.enrollment.academicYear.label}</span>}
                          </span>
                        </div>
                        <Badge
                          variant={
                            isPaid
                              ? "success"
                              : isOverdue
                                ? "destructive"
                                : charge.paidAmount > 0
                                  ? "warning"
                                  : "secondary"
                          }
                          className="text-[10px]"
                        >
                          {isCancelled ? "Anulada" : charge.amount === 0 ? "Cubierta" : isPaid ? "Pagada" : isOverdue ? "Vencida" : charge.paidAmount > 0 ? "Abonada" : "Pendiente"}
                        </Badge>
                      </div>

                      <div className="space-y-1.5 text-xs text-[var(--color-text-secondary)] py-1">
                        <div className="flex items-center justify-between">
                          <span className="text-[var(--color-text-muted)]">Vencimiento:</span>
                          <span className="font-medium text-white flex items-center gap-1">
                            <Calendar className="w-3 h-3 text-[var(--color-text-muted)]" />
                            {formatDate(charge.dueDate)}
                          </span>
                        </div>
                        {charge.pricing && !isCancelled && (
                          <>
                            <div className="flex items-center justify-between">
                              <span className="text-[var(--color-text-muted)]">Monto normal:</span>
                              <span className="font-mono">{formatCLP(charge.pricing.listAmount)}</span>
                            </div>
                            <div className="flex items-center justify-between gap-3 text-emerald-300">
                              <span>{charge.pricing.name} {formatPercent(charge.pricing.percent)}:</span>
                              <span className="shrink-0 font-mono">−{formatCLP(charge.pricing.discountAmount)}</span>
                            </div>
                          </>
                        )}
                        <div className="flex items-center justify-between">
                          <span className="text-[var(--color-text-muted)]">Monto Cuota:</span>
                          <span className="font-mono font-semibold text-white">
                            {formatCLP(charge.amount)}
                          </span>
                        </div>
                        {charge.paidAmount > 0 && (
                          <div className="flex items-center justify-between text-emerald-300 font-medium">
                            <span>Abonado:</span>
                            <span className="font-mono">
                              {formatCLP(charge.paidAmount)}
                            </span>
                          </div>
                        )}
                        <div className="flex items-center justify-between pt-1 border-t border-[var(--color-border)]/50 font-bold">
                          <span className="text-[var(--color-text-muted)]">Saldo Pendiente:</span>
                          <span className={`font-mono ${balance > 0 ? "text-amber-300" : "text-emerald-300"}`}>
                            {formatCLP(balance)}
                          </span>
                        </div>
                      </div>

                      {charge.prepaymentId && (
                        <p className="pt-2 text-xs text-emerald-300">
                          {isCoveredFee(charge)
                            ? `Sin costo por la promoción ${PREPAYMENT_NAME}.`
                            : charge.isEnrollmentFee
                              ? `Descontada en la promoción ${PREPAYMENT_NAME}.`
                              : `Pagada con la promoción ${PREPAYMENT_NAME}.`}
                        </p>
                      )}

                      {isCancelled && charge.notes && (
                        <p className="whitespace-pre-line pt-2 text-xs text-[var(--color-text-secondary)]">{charge.notes}</p>
                      )}

                      {!isPaid && !isCancelled && (
                        <div className="pt-3">
                          <Link
                            href={`/pagos/nuevo?studentId=${student.id}&chargeId=${charge.id}`}
                            className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-emerald-600/20 border border-emerald-500/35 text-emerald-300 hover:bg-emerald-600/30 text-xs font-semibold transition-all"
                          >
                            <CreditCard className="w-3.5 h-3.5" />
                            <span>Pagar Saldo ({formatCLP(balance)})</span>
                          </Link>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* CONTENIDO TAB 3: NOTIFICACIONES */}
        {activeTab === "notificaciones" && (
          <div className="p-5">
            <div className="mb-4">
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                Historial de Comunicaciones y Cobranza ({logs.length})
              </h3>
              <p className="text-xs text-[var(--color-text-muted)]">
                Registro de notificaciones de cobranza y avisos enviados al apoderado.
              </p>
            </div>

            {logs.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--color-border)] p-12 text-center text-xs text-[var(--color-text-muted)] space-y-2">
                <Bell className="w-8 h-8 mx-auto text-[var(--color-text-muted)]/50" />
                <p className="font-semibold text-white">Sin notificaciones enviadas aún</p>
                <p>Las alertas de morosidad y recordatorios automáticos aparecerán listadas aquí.</p>
              </div>
            ) : (
              <div className="space-y-3">
                {logs.map((log) => (
                  <div
                    key={log.id}
                    className="p-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)]/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <Badge variant={LOG_STATUS_VARIANTS[log.status]} className="text-[10px]">
                          {LOG_STATUS_LABELS[log.status]}
                        </Badge>
                        <span className="font-semibold text-white">{log.subject}</span>
                      </div>
                      <p className="text-[var(--color-text-muted)]">
                        Destinatario: <strong className="text-[var(--color-text-secondary)]">{log.recipientEmail}</strong>
                      </p>
                    </div>
                    <time className="text-[var(--color-text-muted)] font-mono text-[11px] shrink-0">
                      {new Date(log.createdAt).toLocaleDateString("es-CL", DATE_STYLE)}
                    </time>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Modal de Comprobante / Recibo de Pago Oficial */}
      {receiptModalData && (
        <PaymentReceiptModal
          open={Boolean(receiptModalData)}
          onClose={() => setReceiptModalData(null)}
          receiptData={receiptModalData}
        />
      )}

      {/* Modal de Edición del Alumno */}
      <EditStudentFinancialDialog
        open={editStudentOpen}
        onOpenChange={setEditStudentOpen}
        student={student}
        courses={courses}
        onSaved={fetchFinancialStatement}
      />

      <RegisterWithdrawalDialog
        open={withdrawalOpen}
        onOpenChange={setWithdrawalOpen}
        studentId={student.id}
        studentName={student.name}
        onRegistered={() => {
          void fetchFinancialStatement();
          void fetchWithdrawals();
        }}
      />

      {/* Modal de Edición del Apoderado con Sincronización Familiar */}
      <EditGuardianFinancialDialog
        open={editGuardianOpen}
        onOpenChange={setEditGuardianOpen}
        guardian={student.guardian}
        currentStudent={student}
        onSaved={fetchFinancialStatement}
      />
    </div>
  );
}
