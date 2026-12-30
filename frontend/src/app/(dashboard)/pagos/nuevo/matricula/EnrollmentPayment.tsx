"use client";

import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  ApiRequestError,
  buildPaymentBatchFormData,
  paymentsApi,
  type AcademicYear,
} from "@/lib/api";
import {
  deadlineError,
  discountError,
  PREPAYMENT_NAME,
  summarizeQuotes,
} from "@/lib/annual-prepayment";
import { formatCLP } from "@/lib/currency-utils";
import {
  todayInChile,
  validateDraft,
  type DraftField,
  type EnrollmentPaymentDraft,
} from "@/lib/enrollment-fee";
import { PaymentReceiptModal, type ReceiptData } from "../PaymentReceiptModal";
import { BoletaField } from "./BoletaField";
import { FamilySearch } from "./FamilySearch";
import { MethodAndDate } from "./MethodAndDate";
import { PaymentTypeChoice } from "./PaymentTypeChoice";
import { PrepaymentReview } from "./PrepaymentReview";
import { StudentFeeList } from "./StudentFeeList";
import { useFamilyFees, type FamilyRequest } from "./use-family-fees";

/** Campo que recibe el foco cuando falla la validación, en orden visual. */
const FIELD_IDS: Array<[DraftField, string]> = [
  ["method", "enrollment-method-TRANSFER"],
  ["paymentDate", "enrollment-payment-date"],
  ["boletaNumber", "enrollment-boleta-number"],
];

/** Cobro de matrícula: buscar, elegir, pagar y seguir con la siguiente familia. */
export function EnrollmentPayment({ year }: { year: AcademicYear }) {
  const family = useFamilyFees(year.id, year.label);
  const [draft, setDraft] = useState<EnrollmentPaymentDraft>(() => ({
    method: null,
    paymentDate: todayInChile(),
    boleta: "ATTACHED",
    boletaNumber: "",
    boletaFile: null,
  }));
  const [errors, setErrors] = useState<Partial<Record<DraftField, string>>>({});
  /** Sigue elegida aunque la oferta desaparezca: nunca cobra otra cosa. */
  const [prepayment, setPrepayment] = useState(false);
  const [regularFee, setRegularFee] = useState(false);
  const [regularFeeError, setRegularFeeError] = useState("");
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
  const { offer } = family;
  const prepaid = family.rows.flatMap(({ student, fee, prepayment: item }) =>
    item?.quote && family.selected.has(student.id)
      ? [{ student, fee, quote: item.quote }]
      : [],
  );
  const summary = summarizeQuotes(prepaid.map(({ quote }) => quote));
  /** Con otro descuento sin completar no hay total que confirmar. */
  const incomplete =
    prepayment && offer
      ? prepaid.filter(({ student }) => {
          const choice = family.discounts.get(student.id);
          return choice && Boolean(discountError(offer, choice.amount));
        })
      : [];
  const ready =
    !family.loading &&
    !(
      prepayment &&
      (family.quoting || family.quoteFailed || incomplete.length > 0)
    );
  const count = prepayment ? prepaid.length : lines.length;
  const total = prepayment
    ? summary.total
    : lines.reduce((sum, { amount }) => sum + amount, 0);
  const hasPayable = family.rows.some(({ fee, prepayment: item }) =>
    prepayment ? item?.quote : fee.state === "PAYABLE",
  );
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

  /** La confirmación vale solo para los alumnos que se ven al marcarla. */
  function resetConfirmation() {
    setRegularFee(false);
    setRegularFeeError("");
  }

  /** La boleta y la promoción pertenecen a un cobro: no pasan a otra familia. */
  function resetPayment() {
    setFailure("");
    setErrors({});
    setPrepayment(false);
    resetConfirmation();
    setDraft((current) => ({ ...current, boletaNumber: "", boletaFile: null }));
  }

  function chooseType(next: boolean) {
    setPrepayment(next);
    setFailure("");
    setErrors({});
    resetConfirmation();
    const only = family.request?.studentId;
    family.select(
      family.rows
        .filter(({ fee, prepayment: item }) =>
          next ? item?.quote : fee.state === "PAYABLE",
        )
        .map(({ student }) => student.id)
        .filter((id) => !only || only === id),
    );
  }

  async function choose(request: FamilyRequest) {
    resetPayment();
    await family.load(request);
    familyHeading.current?.focus();
  }

  function next() {
    family.clear();
    resetPayment();
    searchRef.current?.focus();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || !ready || !count) return;
    const invalid = validateDraft(draft);
    if (prepayment && offer && !invalid.paymentDate) {
      const late = deadlineError(offer, draft.paymentDate);
      if (late) invalid.paymentDate = late;
    }
    setErrors(invalid);
    const unconfirmed = prepayment && !regularFee;
    setRegularFeeError(
      unconfirmed ? "Marca esta confirmación antes de registrar." : "",
    );
    const firstInvalid = FIELD_IDS.find(([field]) => invalid[field]);
    if (unconfirmed) document.getElementById("prepayment-confirmation")?.focus();
    else if (firstInvalid) document.getElementById(firstInvalid[1])?.focus();
    if (unconfirmed || Object.keys(invalid).length || !draft.method) return;

    inFlight.current = true;
    setSubmitting(true);
    setFailure("");
    const pending = draft.boleta === "PENDING";
    try {
      const receiptFields = {
        method: draft.method,
        paymentDate: draft.paymentDate,
        boletaNumber: pending ? undefined : draft.boletaNumber,
        boleta: pending ? undefined : (draft.boletaFile ?? undefined),
      };
      const group = prepayment
        ? await paymentsApi.registerAnnualPrepayment({
            ...receiptFields,
            academicYearId: year.id,
            studentIds: prepaid.map(({ student }) => student.id),
            discountAmounts: prepaid.map(({ quote }) => quote.discountAmount),
            expectedAmount: total,
          })
        : await paymentsApi.createBatch(
            buildPaymentBatchFormData({
              ...receiptFields,
              totalAmount: total,
              isBoletaPending: pending,
              allocations: lines.map(({ student, charge, amount }) => ({
                studentId: student.id,
                chargeId: charge.id,
                conceptId: charge.conceptId,
                amount,
              })),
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
          items: (prepayment
            ? prepaid.map(({ student, quote }) => ({
                student,
                conceptName: `${PREPAYMENT_NAME} ${year.label}`,
                amount: quote.totalAmount,
              }))
            : lines.map(({ student, charge, amount }) => ({
                student,
                conceptName: charge.concept.name,
                amount,
                dueDate: charge.dueDate,
              }))
          ).map(({ student, ...item }) => ({
            ...item,
            studentName: student.name,
            courseName: student.course.name,
            rut: student.rut,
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
      resetConfirmation();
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
              {offer && (
                <PaymentTypeChoice
                  offer={offer}
                  prepayment={prepayment}
                  disabled={submitting || family.loading}
                  onChange={chooseType}
                />
              )}
              {family.offerFailed && (
                <p role="status" className="mt-4 text-sm text-amber-200">
                  No se pudo consultar si hay una promoción vigente.{" "}
                  <button
                    type="button"
                    onClick={() => void family.reload()}
                    disabled={submitting || family.loading}
                    className="min-h-11 text-blue-300 underline focus-visible:outline-2"
                  >
                    Consultar de nuevo
                  </button>
                </p>
              )}
              <StudentFeeList
                rows={family.rows}
                yearLabel={year.label}
                selected={family.selected}
                prepayment={prepayment}
                offer={offer}
                discounts={family.discounts}
                disabled={submitting || family.loading}
                onDiscount={(studentId, choice) => {
                  resetConfirmation();
                  family.setDiscount(studentId, choice);
                }}
                onToggle={(studentId) => {
                  resetConfirmation();
                  family.toggle(studentId);
                }}
              />
              {prepayment && family.quoteFailed && (
                <p role="alert" className="pb-4 text-sm text-red-200">
                  No se pudo calcular el total con ese descuento.{" "}
                  <button
                    type="button"
                    onClick={family.retryQuote}
                    className="min-h-11 text-blue-300 underline focus-visible:outline-2"
                  >
                    Calcular de nuevo
                  </button>
                </p>
              )}
              {hasPayable && (
                <div className="space-y-5 border-t border-[var(--color-border)] pt-5">
                  {prepayment && offer && prepaid.length > 0 && !incomplete.length && (
                    <PrepaymentReview
                      offer={offer}
                      students={prepaid.map(({ student, quote }) => ({
                        name: student.name,
                        quote,
                      }))}
                      confirmed={regularFee}
                      error={regularFeeError}
                      disabled={submitting || !ready}
                      onConfirm={(confirmed) => {
                        setRegularFee(confirmed);
                        setRegularFeeError("");
                      }}
                    />
                  )}
                  <div className="grid gap-5 lg:grid-cols-2">
                    <MethodAndDate
                      draft={draft}
                      errors={errors}
                      disabled={submitting}
                      onChange={change}
                    />
                    <BoletaField
                      draft={draft}
                      errors={errors}
                      studentCount={count}
                      guardianEmail={guardianEmail}
                      disabled={submitting}
                      onChange={change}
                    />
                  </div>
                  <div className="flex flex-col gap-3 border-t border-[var(--color-border)] pt-5 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-sm text-[var(--color-text-secondary)]">
                      {incomplete.length
                        ? `Indica el descuento de ${incomplete.map(({ student }) => student.name).join(" y ")} para ver el total.`
                        : count && prepayment
                        ? `${PREPAYMENT_NAME} para ${count === 1 ? "1 alumno" : `${count} alumnos`}, en un solo pago.`
                        : count
                        ? `${lines.length === 1 ? "1 matrícula" : `${lines.length} matrículas`}, saldo completo. Para un abono parcial usa Pago general.`
                        : "Elige al menos un alumno para cobrar."}
                    </p>
                    <button
                      type="submit"
                      disabled={submitting || !ready || !count}
                      className="min-h-12 w-full shrink-0 whitespace-nowrap rounded-lg bg-[var(--color-primary)] px-6 font-semibold text-white hover:bg-[var(--color-primary-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-50 sm:w-auto"
                    >
                      {submitting
                        ? "Registrando…"
                        : family.quoting
                          ? "Calculando…"
                          : incomplete.length
                            ? "Registrar"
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
