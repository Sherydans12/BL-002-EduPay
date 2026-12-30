"use client";

import { conceptWithYear } from "@/lib/charge-state";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, Loader2 } from "lucide-react";

import { useAcademicAuthority } from "@/components/academic-authority";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ACADEMICO_URL } from "@/lib/academic-authority";
import { ApiRequestError, chargesApi } from "@/lib/api";
import type { WithdrawalOverview } from "@/lib/api";
import { formatCLP } from "@/lib/currency-utils";
import {
  formatCivilDate,
  selectableChargeIds,
  withdrawalTotals,
} from "@/lib/withdrawal";

type Step = "form" | "review" | "done";

const fieldClass =
  "mt-1 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2.5 text-sm text-white outline-none focus:border-[var(--color-primary)]";
const shortcutClass =
  "min-h-9 rounded-lg border border-[var(--color-border)] px-3 text-xs font-medium text-white hover:bg-[var(--color-surface-hover)] disabled:opacity-50";

export function RegisterWithdrawalDialog({
  open,
  onOpenChange,
  studentId,
  studentName,
  onRegistered,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  studentId: number;
  studentName: string;
  onRegistered: () => void;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [registered, setRegistered] = useState(false);
  const changeOpen = (next: boolean) => {
    if (submitting) return;
    onOpenChange(next);
    // Recargar la ficha la desmonta: se espera a que lean el paso siguiente.
    if (!next && registered) {
      setRegistered(false);
      onRegistered();
    }
  };
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className="max-h-[calc(100dvh-7.5rem)] overflow-y-auto sm:max-h-[90dvh] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Registrar retiro</DialogTitle>
          <DialogDescription>{studentName}</DialogDescription>
        </DialogHeader>
        {/* Se monta al abrir: cada retiro parte con datos frescos. */}
        {open && (
          <WithdrawalForm
            studentId={studentId}
            submitting={submitting}
            setSubmitting={setSubmitting}
            onRegistered={() => setRegistered(true)}
            onClose={() => changeOpen(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function WithdrawalForm({
  studentId,
  submitting,
  setSubmitting,
  onRegistered,
  onClose,
}: {
  studentId: number;
  submitting: boolean;
  setSubmitting: (value: boolean) => void;
  onRegistered: () => void;
  onClose: () => void;
}) {
  const managedByAcademico = useAcademicAuthority() !== "local";
  const [step, setStep] = useState<Step>("form");
  const [overview, setOverview] = useState<WithdrawalOverview | null>(null);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [date, setDate] = useState("");
  const [reason, setReason] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());

  const load = useCallback(
    (isCurrent: () => boolean = () => true) =>
      chargesApi
        .getWithdrawalOverview(studentId)
        .then((data) => {
          if (!isCurrent()) return;
          setOverview(data);
          setLoadError("");
        })
        .catch((err: unknown) => {
          if (!isCurrent()) return;
          setLoadError(
            err instanceof Error ? err.message : "No se pudo cargar la deuda.",
          );
        }),
    [studentId],
  );

  useEffect(() => {
    let current = true;
    void load(() => current);
    return () => {
      current = false;
    };
  }, [load]);

  if (loadError && !overview) {
    return (
      <div role="alert" className="space-y-3 py-6 text-center">
        <p>{loadError}</p>
        <Button type="button" variant="outline" onClick={() => void load()}>
          Reintentar
        </Button>
      </div>
    );
  }
  if (!overview) {
    return (
      <p role="status" className="flex items-center justify-center gap-2 py-10">
        <Loader2 className="size-4 animate-spin" aria-hidden /> Cargando cuotas…
      </p>
    );
  }

  const { charges } = overview;
  const totals = withdrawalTotals(charges, selected);
  const chosen = charges.filter(({ id }) => selected.has(id));
  const activeEnrollments = overview.enrollments.filter(
    ({ status, academicYearStatus }) =>
      status === "ACTIVE" && ["DRAFT", "ACTIVE"].includes(academicYearStatus),
  );

  const toggle = (id: number) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const review = (event: React.FormEvent) => {
    event.preventDefault();
    if (!date || date > overview.today) {
      setError("Indica una fecha de retiro que no sea posterior a hoy.");
    } else if (reason.trim().length < 5) {
      setError("Escribe el motivo del retiro (al menos 5 caracteres).");
    } else {
      setError("");
      setStep("review");
    }
  };

  const confirm = async () => {
    setSubmitting(true);
    setError("");
    try {
      await chargesApi.registerWithdrawal(studentId, {
        withdrawalDate: date,
        reason: reason.trim(),
        chargeIds: chosen.map(({ id }) => id),
        expectedAmount: totals.cancelled,
      });
      setStep("done");
      onRegistered();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "No se pudo registrar el retiro.",
      );
      if (err instanceof ApiRequestError && err.status === 409) {
        // Cambió la deuda: se vuelve a elegir sobre los datos actuales.
        setSelected(new Set());
        setStep("form");
        await load();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const summary = (
    <dl className="grid gap-2 sm:grid-cols-3" aria-live="polite">
      {[
        ["Se anula", totals.cancelled, "text-amber-300"],
        ["Seguirá como deuda", totals.remaining, totals.remaining ? "text-red-300" : "text-white"],
        ["Ya pagado, se conserva", overview.paidAmount, "text-emerald-300"],
      ].map(([label, amount, color]) => (
        <div key={label} className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-3">
          <dt className="text-xs text-[var(--color-text-secondary)]">{label}</dt>
          <dd className={`text-lg font-bold tabular-nums ${color}`}>
            {formatCLP(Number(amount))}
          </dd>
        </div>
      ))}
    </dl>
  );

  const errorMessage = error && (
    <p role="alert" className="rounded-xl border border-red-500/35 bg-red-500/10 p-3 text-red-200">
      {error}
    </p>
  );

  if (step === "done") {
    return (
      <div className="space-y-4">
        <p role="status" className="flex items-start gap-2 text-base font-semibold text-emerald-300">
          <CheckCircle2 className="mt-0.5 size-5 shrink-0" aria-hidden />
          Retiro registrado. Se anularon {formatCLP(totals.cancelled)}.
        </p>
        {activeEnrollments.length > 0 && (
          <div className="space-y-2 rounded-xl border border-sky-500/30 bg-sky-500/10 p-4">
            <p className="font-semibold text-white">
              Falta un paso: la matrícula sigue activa
            </p>
            <ul className="list-disc pl-5">
              {activeEnrollments.map((enrollment) => (
                <li key={enrollment.academicYearId}>
                  {enrollment.academicYearLabel} · {enrollment.courseName}
                </li>
              ))}
            </ul>
            <p>
              {managedByAcademico
                ? "En Académico, abre Cursos, elige el curso y, en Alumnos, usa «Dar de baja». Pagos se actualiza solo."
                : "En esta ficha, usa «Editar Alumno» y cambia su estado a Inactivo / Retirado."}
            </p>
            {managedByAcademico && (
              <a
                href={ACADEMICO_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-sky-400/40 px-4 text-xs font-semibold text-white hover:bg-sky-500/20"
              >
                Abrir Académico <ExternalLink className="size-3.5" aria-hidden />
                <span className="sr-only">(se abre en otra pestaña)</span>
              </a>
            )}
          </div>
        )}
        <div className="flex justify-end">
          <Button type="button" className="min-h-11" onClick={onClose}>
            Cerrar
          </Button>
        </div>
      </div>
    );
  }

  if (step === "review") {
    return (
      <div className="space-y-4">
        <p>
          Retiro del <strong>{formatCivilDate(date)}</strong>. Motivo:{" "}
          <span className="break-words">{reason.trim()}</span>
        </p>
        {summary}
        {chosen.length > 0 ? (
          <ul className="max-h-60 divide-y divide-[var(--color-border)] overflow-y-auto rounded-xl border border-[var(--color-border)]">
            {chosen.map((charge) => (
              <li key={charge.id} className="flex justify-between gap-3 px-3 py-2">
                <span>
                  {conceptWithYear(charge.conceptName, charge.academicYearLabel)} · vence{" "}
                  {formatCivilDate(charge.dueDate)}
                </span>
                <span className="font-semibold tabular-nums">
                  {formatCLP(charge.balance)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p>No se anulará ninguna cuota. Solo quedará registrado el retiro.</p>
        )}
        <p className="flex items-start gap-2 text-amber-200">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          Las cuotas anuladas dejan de cobrarse y no se pueden reactivar desde
          esta pantalla. Los pagos y boletas no cambian.
        </p>
        {errorMessage}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" className="min-h-11" disabled={submitting} onClick={() => setStep("form")}>
            Volver
          </Button>
          <Button type="button" className="min-h-11" disabled={submitting} onClick={() => void confirm()}>
            {submitting && <Loader2 className="size-4 animate-spin" aria-hidden />}
            {submitting ? "Registrando…" : "Confirmar retiro"}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={review} noValidate className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {overview.enrollments.map((enrollment) => (
          <Badge
            key={enrollment.academicYearId}
            variant={enrollment.status === "ACTIVE" ? "secondary" : "warning"}
          >
            {enrollment.academicYearLabel} · {enrollment.courseName} ·{" "}
            {enrollment.status === "ACTIVE" ? "Matrícula activa" : "Dada de baja"}
          </Badge>
        ))}
      </div>
      <div className="grid gap-4 sm:grid-cols-[12rem_1fr]">
        <label className="block text-[var(--color-text-secondary)]">
          Fecha de retiro
          <input
            type="date"
            required
            max={overview.today}
            value={date}
            onChange={(event) => setDate(event.target.value)}
            className={fieldClass}
          />
        </label>
        <label className="block text-[var(--color-text-secondary)]">
          Motivo
          <textarea
            required
            rows={2}
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Ej.: cambio de colegio, informado por el apoderado"
            className={fieldClass}
          />
        </label>
      </div>

      <fieldset className="space-y-2">
        <legend className="font-semibold text-white">
          ¿Qué cuotas impagas se anulan?
        </legend>
        {charges.length === 0 ? (
          <p>El alumno no tiene cuotas impagas.</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={shortcutClass} onClick={() => setSelected(new Set(selectableChargeIds(charges)))}>
                Todas
              </button>
              <button type="button" className={shortcutClass} disabled={!date} title={date ? undefined : "Indica primero la fecha de retiro"} onClick={() => setSelected(new Set(selectableChargeIds(charges, date)))}>
                Solo las que vencen después del retiro
              </button>
              <button type="button" className={shortcutClass} onClick={() => setSelected(new Set())}>
                Ninguna
              </button>
            </div>
            <ul className="max-h-64 divide-y divide-[var(--color-border)] overflow-y-auto rounded-xl border border-[var(--color-border)]">
              {charges.map((charge) => (
                <li key={charge.id}>
                  <label className={`flex min-h-11 items-center gap-3 px-3 py-2 ${charge.cancellable ? "cursor-pointer hover:bg-[var(--color-surface-hover)]" : "opacity-70"}`}>
                    <input
                      type="checkbox"
                      className="size-4 shrink-0"
                      checked={selected.has(charge.id)}
                      disabled={!charge.cancellable}
                      onChange={() => toggle(charge.id)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-white">
                        {conceptWithYear(charge.conceptName, charge.academicYearLabel)}
                      </span>
                      <span className="block text-xs text-[var(--color-text-secondary)]">
                        {charge.dueDate < overview.today ? "Venció" : "Vence"} el{" "}
                        {formatCivilDate(charge.dueDate)}
                        {charge.paidAmount > 0 &&
                          ` · abono de ${formatCLP(charge.paidAmount)}${charge.cancellable ? " (se conserva)" : ": resuélvelo antes de anular"}`}
                      </span>
                    </span>
                    <span className="font-semibold tabular-nums">
                      {formatCLP(charge.balance)}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
      </fieldset>

      {overview.futurePayments.length > 0 && (
        <div role="note" className="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-amber-100">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>
            Ya hay pagos de un año que aún no comienza:{" "}
            {overview.futurePayments
              .map((item) => `${conceptWithYear(item.conceptName, item.academicYearLabel)}, ${formatCLP(item.paidAmount)}`)
              .join("; ")}
            . Este registro no los devuelve.
          </p>
        </div>
      )}
      {summary}
      {errorMessage}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>
          Cancelar
        </Button>
        <Button type="submit" className="min-h-11">
          Revisar retiro
        </Button>
      </div>
    </form>
  );
}
