"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmActionModal } from "@/components/ui/confirm-action-modal";
import {
  chargesApi,
  type AcademicYear,
  type CoursePlan,
  type CoursePlanStudent,
  type Discount,
  type YearPlanSummary,
} from "@/lib/api";
import { formatPercent } from "@/lib/annual-prepayment";
import { formatCLP } from "@/lib/currency-utils";
import {
  needsReview,
  priceError,
  priceInput,
  pricePercent,
  type Price,
} from "@/lib/monthly-plan";
import { todayInChile } from "@/lib/enrollment-fee";
import type { PlanSettings } from "./PlanDefaults";
import { StudentPlanRow } from "./StudentPlanRow";

type Filter = "all" | "pending" | "review" | "discounted";
type Course = YearPlanSummary["courses"][number];

const listNames = (names: string[]) =>
  new Intl.ListFormat("es", { type: "conjunction" }).format(names);

export function CoursePlanEditor({
  year,
  course,
  settings,
  discounts,
  onDiscountCreated,
  prices,
  onPrices,
  next,
  onNext,
  onIssued,
}: {
  year: AcademicYear;
  course: Course;
  /** Ausente en un año cerrado o sin concepto de mensualidad. */
  settings?: PlanSettings;
  discounts: Discount[];
  onDiscountCreated: (discount: Discount) => void;
  prices: ReadonlyMap<number, Price>;
  onPrices: (prices: ReadonlyMap<number, Price>) => void;
  next?: Course;
  onNext: (courseId: number) => void;
  onIssued: () => Promise<void>;
}) {
  const [plan, setPlan] = useState<CoursePlan>();
  const [excluded, setExcluded] = useState<ReadonlySet<number>>(new Set());
  const [filter, setFilter] = useState<Filter>("all");
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [reload, setReload] = useState(0);
  const { courseId } = course;

  useEffect(() => {
    let current = true;
    void chargesApi
      .getCoursePlan(year.id, courseId)
      .then((result) => current && setPlan(result))
      .catch((cause: unknown) => {
        if (current)
          setError(
            cause instanceof Error
              ? cause.message
              : "No se pudo cargar el curso.",
          );
      });
    return () => {
      current = false;
    };
  }, [year.id, courseId, reload]);

  const priceOf = useMemo(() => {
    const listAmount = settings?.listAmount ?? 0;
    const normal: Price = { listAmount, discountId: null, amount: listAmount };
    return ({ enrollmentId }: CoursePlanStudent) =>
      prices.get(enrollmentId) ?? normal;
  }, [prices, settings?.listAmount]);

  if (!plan)
    return error ? (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-red-300">
          {error}
        </p>
        <Button
          variant="outline"
          className="min-h-11"
          onClick={() => {
            setError("");
            setReload((value) => value + 1);
          }}
        >
          Reintentar
        </Button>
      </div>
    ) : (
      <p role="status" className="text-sm text-[var(--color-text-secondary)]">
        Cargando {course.name}…
      </p>
    );

  const { students } = plan;
  const pending = students.filter((student) => !student.plan);
  const selected = settings
    ? pending.filter(
        ({ hasGuardian, enrollmentId }) =>
          hasGuardian && !excluded.has(enrollmentId),
      )
    : [];
  const isReduced = (student: CoursePlanStudent) =>
    pricePercent(priceOf(student)) > 0;
  const reduced = selected.filter(isReduced);
  const unreviewed = selected.filter(
    (student) => needsReview(student) && !isReduced(student),
  );
  const invalid = selected.filter((student) => priceError(priceOf(student)));
  const installments = settings?.installments ?? 0;
  const total =
    selected.reduce((sum, student) => sum + priceOf(student).amount, 0) *
    installments;
  const overflow = settings
    ? settings.firstMonth + installments - 1 > 12
    : false;
  const firstDue = settings
    ? `${year.startDate.slice(0, 4)}-${String(settings.firstMonth).padStart(2, "0")}-${String(settings.dueDay).padStart(2, "0")}`
    : "";

  const filters: Array<[Filter, string, CoursePlanStudent[]]> = [
    ["all", "Todos", students],
    ["pending", "Sin mensualidades", pending],
    ["review", "Por revisar", students.filter(needsReview)],
    [
      "discounted",
      "Con descuento",
      students.filter((student) =>
        student.plan
          ? student.plan.discountName !== null && !student.plan.isPromotion
          : isReduced(student),
      ),
    ],
  ];
  const visible = filters.find(([value]) => value === filter)![2];

  const setPrice = ({ enrollmentId }: CoursePlanStudent, price: Price) =>
    onPrices(new Map(prices).set(enrollmentId, price));

  async function issue() {
    if (!settings) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const result = await chargesApi.issueMonthlyPlans({
        academicYearId: year.id,
        courseId,
        ...settings,
        students: selected.map((student) => {
          const { amount, discountId } = priceInput(priceOf(student));
          return {
            enrollmentId: student.enrollmentId,
            amount,
            ...(discountId ? { discountId } : {}),
          };
        }),
      });
      setMessage(
        `Listo: ${result.chargeCount} cuotas para ${result.studentCount} ${result.studentCount === 1 ? "alumno" : "alumnos"} de ${course.name}, por ${formatCLP(result.totalAmount)}.`,
      );
      toast.success(`Mensualidades de ${course.name} creadas`);
      const remaining = new Map(prices);
      for (const { enrollmentId } of selected) remaining.delete(enrollmentId);
      onPrices(remaining);
      setFilter("all");
      await onIssued();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "No se pudieron crear las mensualidades.",
      );
    } finally {
      // También tras un rechazo: el curso pudo cambiar mientras se editaba.
      setReload((value) => value + 1);
      setConfirming(false);
      setSaving(false);
    }
  }

  return (
    <section
      aria-labelledby="course-plan-title"
      className="min-w-0 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]"
    >
      <div className="space-y-3 border-b border-[var(--color-border)] p-5">
        <h2
          id="course-plan-title"
          className="text-lg font-semibold text-white"
        >
          {course.name}
        </h2>
        <div role="group" aria-label="Mostrar" className="flex flex-wrap gap-2">
          {filters.map(([value, label, items]) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
              className={`min-h-11 rounded-lg border px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] ${
                filter === value
                  ? "border-[var(--color-primary)] bg-[var(--color-primary)]/20 font-semibold text-white"
                  : "border-[var(--color-border)] text-[var(--color-text-secondary)] hover:text-white"
              }`}
            >
              {label} <span className="tabular-nums">({items.length})</span>
            </button>
          ))}
        </div>
        {error && (
          <p role="alert" className="text-sm text-red-300">
            {error}
          </p>
        )}
        {message && (
          <div
            role="status"
            className="flex flex-wrap items-center gap-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-100"
          >
            <span className="flex-1">{message}</span>
            {next && (
              <Button className="min-h-11" onClick={() => onNext(next.courseId)}>
                Seguir con {next.name}
              </Button>
            )}
          </div>
        )}
      </div>

      {visible.length ? (
        <ul className="divide-y divide-[var(--color-border)]">
          {visible.map((student) => (
            <StudentPlanRow
              key={student.enrollmentId}
              student={student}
              price={settings && priceOf(student)}
              discounts={discounts}
              included={!excluded.has(student.enrollmentId)}
              disabled={saving}
              onInclude={(included) => {
                const nextExcluded = new Set(excluded);
                if (included) nextExcluded.delete(student.enrollmentId);
                else nextExcluded.add(student.enrollmentId);
                setExcluded(nextExcluded);
              }}
              onPrice={(price) => setPrice(student, price)}
              onDiscountCreated={onDiscountCreated}
            />
          ))}
        </ul>
      ) : (
        <p className="p-5 text-sm text-[var(--color-text-secondary)]">
          {students.length
            ? "Ningún alumno del curso con ese filtro."
            : "El curso no tiene matrículas activas."}
        </p>
      )}

      {settings && pending.length > 0 && (
        <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 rounded-b-xl border-t border-[var(--color-border)] bg-[var(--color-surface)] p-5">
          <div className="text-sm text-[var(--color-text-secondary)]">
            <p className="text-white">
              {selected.length - reduced.length} con mensualidad normal ·{" "}
              {reduced.length} con descuento
            </p>
            <p className="tabular-nums">
              {formatCLP(total)} en {selected.length * installments} cuotas
            </p>
            {invalid.length > 0 && (
              <p className="text-red-300">
                Falta completar a {listNames(invalid.map(({ name }) => name))}.
              </p>
            )}
          </div>
          <Button
            className="min-h-11 px-4"
            disabled={
              saving || !selected.length || invalid.length > 0 || overflow
            }
            onClick={() => setConfirming(true)}
          >
            Revisar y crear cuotas
          </Button>
        </div>
      )}

      <ConfirmActionModal
        open={confirming}
        onOpenChange={(open) => !saving && setConfirming(open)}
        title={`Crear mensualidades de ${course.name}`}
        variant="default"
        confirmLabel={
          saving ? "Creando…" : `Crear ${selected.length * installments} cuotas`
        }
        cancelLabel="Volver"
        isLoading={saving}
        onConfirm={issue}
        description={
          <span className="block space-y-3 text-left">
            <span className="block">
              {selected.length} {selected.length === 1 ? "alumno" : "alumnos"},{" "}
              {installments} cuotas cada uno desde el{" "}
              {firstDue.split("-").reverse().join("-")}. Total{" "}
              {formatCLP(total)}.
            </span>
            {reduced.length > 0 && (
              <span className="block">
                {reduced.map((student) => {
                  const price = priceOf(student);
                  return (
                    <span key={student.enrollmentId} className="block">
                      {student.name}: {formatCLP(price.amount)} ·{" "}
                      {discounts.find(({ id }) => id === price.discountId)?.name}{" "}
                      {formatPercent(pricePercent(price))}
                    </span>
                  );
                })}
              </span>
            )}
            {unreviewed.length > 0 && (
              <span className="block text-amber-200">
                Quedan con la mensualidad normal, aunque pagaron menos antes o
                tienen hermanos:{" "}
                {listNames(unreviewed.map(({ name }) => name))}.
              </span>
            )}
            <span className="block">
              Las familias verán estas cuotas en el Portal de Pagos de inmediato.
              {firstDue < todayInChile() &&
                " Algunas ya están vencidas: aparecerán como deuda y entrarán en la cobranza diaria."}
            </span>
          </span>
        }
      />
    </section>
  );
}
