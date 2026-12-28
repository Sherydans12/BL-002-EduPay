"use client";

import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  ApiRequestError,
  buildPaymentBatchFormData,
  paymentsApi,
  type AcademicYear,
  type PaymentMethod,
} from "@/lib/api";
import { formatCLP } from "@/lib/currency-utils";
import {
  todayInChile,
  validateDraft,
  type DraftField,
  type EnrollmentPaymentDraft,
} from "@/lib/enrollment-fee";
import { METHOD_LABELS } from "@/lib/payment-method-labels";
import { PaymentReceiptModal, type ReceiptData } from "../PaymentReceiptModal";
import { BoletaField } from "./BoletaField";
import { FamilySearch } from "./FamilySearch";
import { FieldError, fieldClass } from "./fields";
import { StudentFeeList } from "./StudentFeeList";
import { useFamilyFees, type FamilyRequest } from "./use-family-fees";

const METHODS: PaymentMethod[] = [
  "TRANSFER",
  "CASH",
  "DEBIT",
  "CREDIT",
  "CHECK",
];
/** Campo que recibe el foco cuando falla la validación, en orden visual. */
const FIELD_IDS: Array<[DraftField, string]> = [
  ["method", "enrollment-method-TRANSFER"],
  ["paymentDate", "enrollment-payment-date"],
  ["boletaNumber", "enrollment-boleta-number"],
];

/** Cobro de matrícula: buscar, elegir, pagar y seguir con la siguiente familia. */
export function EnrollmentPayment({ year }: { year: AcademicYear }) {
  const family = useFamilyFees(year.id);
  const [draft, setDraft] = useState<EnrollmentPaymentDraft>(() => ({
    method: null,
    paymentDate: todayInChile(),
    boleta: "ATTACHED",
    boletaNumber: "",
    boletaFile: null,
  }));
  const [errors, setErrors] = useState<Partial<Record<DraftField, string>>>({});
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState("");
  const [registered, setRegistered] = useState<ReceiptData[]>([]);
  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  /** Frena un segundo envío antes de que se deshabilite el botón. */
  const inFlight = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const familyHeading = useRef<HTMLHeadingElement>(null);
  const failureRef = useRef<HTMLParagraphElement>(null);

  const lines = family.rows.flatMap(({ student, fee }) =>
    fee.state === "PAYABLE" && family.selected.has(student.id)
      ? [{ student, charge: fee.charge, amount: fee.balance }]
      : [],
  );
  const total = lines.reduce((sum, { amount }) => sum + amount, 0);
  const hasPayable = family.rows.some(({ fee }) => fee.state === "PAYABLE");
  const guardianEmail =
    family.rows[0]?.student.guardian.email?.trim() || null;

  function change(next: Partial<EnrollmentPaymentDraft>) {
    setDraft((current) => ({ ...current, ...next }));
    setErrors((current) => {
      const rest = { ...current };
      for (const key of Object.keys(next)) delete rest[key as DraftField];
      return rest;
    });
  }

  async function choose(request: FamilyRequest) {
    setFailure("");
    setErrors({});
    // La boleta pertenece a un cobro: no pasa de una familia a otra.
    setDraft((current) => ({ ...current, boletaNumber: "", boletaFile: null }));
    await family.load(request);
    familyHeading.current?.focus();
  }

  function next() {
    family.clear();
    setFailure("");
    setErrors({});
    setDraft((current) => ({ ...current, boletaNumber: "", boletaFile: null }));
    searchRef.current?.focus();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || family.loading || !lines.length) return;
    const invalid = validateDraft(draft);
    setErrors(invalid);
    const firstInvalid = FIELD_IDS.find(([field]) => invalid[field]);
    if (firstInvalid) document.getElementById(firstInvalid[1])?.focus();
    if (Object.keys(invalid).length || !draft.method) return;

    inFlight.current = true;
    setSubmitting(true);
    setFailure("");
    const pending = draft.boleta === "PENDING";
    try {
      const group = await paymentsApi.createBatch(
        buildPaymentBatchFormData({
          totalAmount: total,
          method: draft.method,
          paymentDate: draft.paymentDate,
          allocations: lines.map(({ student, charge, amount }) => ({
            studentId: student.id,
            chargeId: charge.id,
            conceptId: charge.conceptId,
            amount,
          })),
          boletaNumber: pending ? undefined : draft.boletaNumber,
          isBoletaPending: pending,
          boleta: pending ? undefined : (draft.boletaFile ?? undefined),
        }),
      );
      setRegistered((current) => [
        {
          groupId: group.id,
          paymentDate: draft.paymentDate,
          totalAmount: total,
          method: draft.method!,
          boletaNumber: pending ? undefined : draft.boletaNumber.trim(),
          isBoletaPending: pending,
          guardianName: family.request?.guardianName,
          items: lines.map(({ student, charge, amount }) => ({
            studentName: student.name,
            courseName: student.course.name,
            rut: student.rut,
            conceptName: charge.concept.name,
            amount,
          })),
        },
        ...current,
      ]);
      next();
    } catch (cause) {
      setFailure(
        cause instanceof ApiRequestError
          ? cause.message
          : "No pudimos confirmar si el pago quedó registrado. Revisa el estado actualizado de cada alumno antes de intentar de nuevo.",
      );
      // Otra persona o el Portal pudo cobrar mientras tanto.
      await family.reload();
      failureRef.current?.focus();
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  function submitWithShortcut(event: KeyboardEvent<HTMLFormElement>) {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.requestSubmit();
    }
  }

  const [latest] = registered;

  return (
    <div className="space-y-5">
      <FamilySearch
        year={year}
        inputRef={searchRef}
        onSelect={(request) => void choose(request)}
      />

      {/* Siempre presente: un lector de pantalla anuncia cada registro. */}
      <div role="status">
        {latest && !family.request && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-100">
            <p>
              Pago registrado:{" "}
              {latest.items.map(({ studentName }) => studentName).join(", ")} ·{" "}
              {formatCLP(latest.totalAmount)} ·{" "}
              {latest.isBoletaPending
                ? "boleta pendiente"
                : `boleta ${latest.boletaNumber}`}
              . Busca la siguiente familia.
            </p>
            <button
              type="button"
              onClick={() => setReceipt(latest)}
              className="min-h-11 rounded-lg border border-emerald-400/50 px-3 font-medium hover:bg-emerald-500/20 focus-visible:outline-2"
            >
              Ver comprobante
            </button>
          </div>
        )}
      </div>

      {family.request && (
        <form
          noValidate
          onSubmit={(event) => void submit(event)}
          onKeyDown={submitWithShortcut}
          aria-busy={family.loading || submitting}
          className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 sm:p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2
              ref={familyHeading}
              tabIndex={-1}
              className="text-lg font-semibold text-white outline-none"
            >
              Familia de {family.request.guardianName}
            </h2>
            <button
              type="button"
              onClick={next}
              disabled={submitting}
              className="min-h-11 rounded-lg border border-[var(--color-border)] px-3 text-sm text-white hover:bg-[var(--color-surface-hover)] focus-visible:outline-2 disabled:opacity-60"
            >
              Buscar otra familia
            </button>
          </div>

          {failure && (
            <p
              ref={failureRef}
              role="alert"
              tabIndex={-1}
              className="mt-4 rounded-lg border border-red-400/50 bg-red-500/10 px-4 py-3 text-sm text-red-200 outline-none"
            >
              {failure}
            </p>
          )}

          {family.loading && !family.rows.length ? (
            <p role="status" className="py-8 text-sm text-[var(--color-text-secondary)]">
              Cargando matrículas {year.label}…
            </p>
          ) : family.error ? (
            <div role="alert" className="space-y-3 py-6 text-sm text-red-200">
              <p>No se pudo cargar el estado de la familia.</p>
              <button
                type="button"
                onClick={() => void family.reload()}
                className="min-h-11 rounded-lg border border-[var(--color-border)] px-4 text-white hover:bg-[var(--color-surface-hover)]"
              >
                Reintentar
              </button>
            </div>
          ) : !family.rows.length ? (
            <p className="py-6 text-sm text-[var(--color-text-secondary)]">
              Este apoderado no tiene alumnos con matrícula {year.label}.
            </p>
          ) : (
            <>
              <StudentFeeList
                rows={family.rows}
                yearLabel={year.label}
                selected={family.selected}
                disabled={submitting || family.loading}
                onToggle={family.toggle}
              />
              {hasPayable && (
                <div className="space-y-5 border-t border-[var(--color-border)] pt-5">
                  <div className="grid gap-5 lg:grid-cols-2">
                    <div className="space-y-5">
                      <fieldset>
                        <legend className="mb-2 text-sm font-medium text-[var(--color-text-secondary)]">
                          Medio de pago
                        </legend>
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3">
                          {METHODS.map((method) => (
                            <label
                              key={method}
                              className="flex min-h-11 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] px-2 text-sm text-[var(--color-text-secondary)] has-checked:border-[var(--color-primary)] has-checked:bg-[var(--color-primary)]/15 has-checked:text-white has-focus-visible:outline-2 has-focus-visible:outline-[var(--color-primary)]"
                            >
                              <input
                                id={`enrollment-method-${method}`}
                                type="radio"
                                name="enrollment-method"
                                value={method}
                                checked={draft.method === method}
                                disabled={submitting}
                                aria-describedby={
                                  errors.method
                                    ? "enrollment-method-error"
                                    : undefined
                                }
                                onChange={() => change({ method })}
                                className="sr-only"
                              />
                              {METHOD_LABELS[method]}
                            </label>
                          ))}
                        </div>
                        <FieldError id="enrollment-method-error">
                          {errors.method}
                        </FieldError>
                      </fieldset>
                      <div>
                        <label
                          htmlFor="enrollment-payment-date"
                          className="mb-1 block text-sm font-medium text-[var(--color-text-secondary)]"
                        >
                          Fecha del pago
                        </label>
                        <input
                          id="enrollment-payment-date"
                          type="date"
                          value={draft.paymentDate}
                          max={todayInChile()}
                          disabled={submitting}
                          aria-invalid={Boolean(errors.paymentDate)}
                          aria-describedby={
                            errors.paymentDate
                              ? "enrollment-payment-date-error"
                              : undefined
                          }
                          onChange={(event) =>
                            change({ paymentDate: event.target.value })
                          }
                          className={fieldClass(Boolean(errors.paymentDate))}
                        />
                        <FieldError id="enrollment-payment-date-error">
                          {errors.paymentDate}
                        </FieldError>
                      </div>
                    </div>
                    <BoletaField
                      draft={draft}
                      errors={errors}
                      studentCount={lines.length}
                      guardianEmail={guardianEmail}
                      disabled={submitting}
                      onChange={change}
                    />
                  </div>
                  <div className="flex flex-col gap-3 border-t border-[var(--color-border)] pt-5 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-sm text-[var(--color-text-secondary)]">
                      {lines.length
                        ? `${lines.length === 1 ? "1 matrícula" : `${lines.length} matrículas`}, saldo completo. Para un abono parcial usa Pago general.`
                        : "Elige al menos un alumno para cobrar."}
                    </p>
                    <button
                      type="submit"
                      disabled={submitting || family.loading || !lines.length}
                      className="min-h-12 w-full shrink-0 whitespace-nowrap rounded-lg bg-[var(--color-primary)] px-6 font-semibold text-white hover:bg-[var(--color-primary-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-50 sm:w-auto"
                    >
                      {submitting
                        ? "Registrando…"
                        : `Registrar ${formatCLP(total)}`}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </form>
      )}

      {registered.length > 1 && (
        <section aria-labelledby="registered-title" className="space-y-2">
          <h2
            id="registered-title"
            className="text-sm font-medium text-[var(--color-text-secondary)]"
          >
            Registrados en esta sesión: {registered.length}
          </h2>
          <ul className="divide-y divide-[var(--color-border)] rounded-xl border border-[var(--color-border)]">
            {registered.slice(0, 5).map((item) => (
              <li
                key={item.groupId}
                className="flex flex-wrap items-center justify-between gap-x-4 px-4 py-1 text-sm"
              >
                <span className="min-w-0 text-white">
                  {item.items.map(({ studentName }) => studentName).join(", ")}
                  <span className="ml-2 text-[var(--color-text-secondary)]">
                    {formatCLP(item.totalAmount)}
                    {item.isBoletaPending && " · boleta pendiente"}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setReceipt(item)}
                  aria-label={`Ver comprobante de ${item.items.map(({ studentName }) => studentName).join(", ")}`}
                  className="min-h-11 text-blue-300 underline focus-visible:outline-2"
                >
                  Comprobante
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <PaymentReceiptModal
        open={receipt !== null}
        onClose={() => setReceipt(null)}
        receiptData={receipt}
      />
    </div>
  );
}
