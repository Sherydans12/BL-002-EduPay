import Link from "next/link";
import {
  DiscountSelect,
  MoneyInput,
  PercentInput,
} from "@/components/price-fields";
import type { CoursePlanStudent, Discount } from "@/lib/api";
import { formatPercent } from "@/lib/annual-prepayment";
import { formatCLP } from "@/lib/currency-utils";
import {
  describePlan,
  priceError,
  pricePercent,
  reasonName,
  repeatPrevious,
  withDiscount,
  withPercent,
  type Price,
} from "@/lib/monthly-plan";

/** Lo que ayuda a reconocer a quien paga otro monto. */
function Hints({
  student,
  canApply,
  onRepeat,
}: {
  student: CoursePlanStudent;
  canApply: boolean;
  onRepeat: () => void;
}) {
  const { previous, siblings, plan } = student;
  return (
    <>
      {siblings.length > 0 && (
        <p className="text-sm text-[var(--color-text-secondary)]">
          Mismo apoderado:{" "}
          {siblings
            .map(
              (sibling) =>
                `${sibling.name} (${sibling.courseName}), ${
                  sibling.plan
                    ? describePlan(sibling.plan)
                    : "sin mensualidades aún"
                }`,
            )
            .join("; ")}
          .
        </p>
      )}
      {!plan && previous && previous.percent > 0 && (
        <p className="text-sm text-amber-200">
          En {previous.yearLabel} pagó {formatCLP(previous.amount)},{" "}
          {formatPercent(previous.percent)} menos que lo normal (
          {previous.reason}).
          {canApply && (
            <button
              type="button"
              onClick={onRepeat}
              className="ml-2 min-h-8 font-semibold text-blue-300 underline underline-offset-2 hover:text-white"
            >
              Usar {formatPercent(previous.percent)}
              <span className="sr-only"> para {student.name}</span>
            </button>
          )}
        </p>
      )}
      {!plan && !previous && (
        <p className="text-sm text-[var(--color-text-secondary)]">
          Sin mensualidades anteriores en Pagos.
        </p>
      )}
    </>
  );
}

export function StudentPlanRow({
  student,
  price,
  discounts,
  included,
  disabled,
  onInclude,
  onPrice,
  onDiscountCreated,
}: {
  student: CoursePlanStudent;
  /** Ausente si el año no se puede editar. */
  price?: Price;
  discounts: Discount[];
  included: boolean;
  disabled: boolean;
  onInclude: (included: boolean) => void;
  onPrice: (price: Price) => void;
  onDiscountCreated: (discount: Discount) => void;
}) {
  const { plan, previous, name, hasGuardian, enrollmentId } = student;
  const id = `plan-${enrollmentId}`;
  const editable = !plan && hasGuardian && price;
  const error = editable && included ? priceError(price) : undefined;
  const custom = editable && (price.discountId || price.amount !== price.listAmount);

  return (
    <li className="grid gap-x-6 gap-y-3 px-5 py-4 xl:grid-cols-[minmax(0,1fr)_29rem]">
      <div className="flex min-w-0 items-start gap-3">
        {editable ? (
          <input
            type="checkbox"
            checked={included}
            disabled={disabled}
            aria-label={`Crear las mensualidades de ${name}`}
            onChange={({ target }) => onInclude(target.checked)}
            className="mt-0.5 size-5 shrink-0 accent-[var(--color-primary)]"
          />
        ) : (
          <span aria-hidden className="size-5 shrink-0" />
        )}
        <div className="min-w-0 space-y-1">
          <Link
            href={`/alumnos/${student.studentId}/finanzas`}
            className="font-medium text-white hover:underline"
          >
            {name}
          </Link>
          <Hints
            student={student}
            canApply={Boolean(editable) && !disabled}
            onRepeat={() =>
              price &&
              previous &&
              onPrice(repeatPrevious(price, previous, discounts))
            }
          />
        </div>
      </div>

      {plan ? (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <p className="text-emerald-300">
            {describePlan(plan)}
            {plan.isPromotion && " · pagado"}
          </p>
          {!plan.isPromotion && price && (
            <Link
              href={`/cobranzas/setup?alumno=${student.studentId}`}
              className="inline-flex min-h-11 items-center text-blue-300 underline underline-offset-2 hover:text-white"
            >
              Cambiar<span className="sr-only"> el plan de {name}</span>
            </Link>
          )}
        </div>
      ) : !hasGuardian ? (
        <p className="text-sm text-amber-200">
          Sin apoderado habilitado. Asígnalo en{" "}
          <Link href="/alumnos" className="underline">
            Alumnos
          </Link>{" "}
          para crear su plan.
        </p>
      ) : editable && included ? (
        <div>
          <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-3 sm:grid-cols-[minmax(0,1fr)_5.5rem_7.5rem]">
            <div className="col-span-2 sm:col-span-1">
              <DiscountSelect
                id={`${id}-discount`}
                aria-label={`Descuento de ${name}`}
                noneLabel="Mensualidad normal"
                value={price.discountId}
                discounts={discounts}
                draft={{
                  name: previous?.percent ? reasonName(previous.reason) : "",
                  percent: pricePercent(price) || null,
                }}
                disabled={disabled}
                onSelect={(discount) => onPrice(withDiscount(price, discount))}
                onCreated={onDiscountCreated}
                className={custom ? "border-blue-400" : undefined}
              />
            </div>
            <PercentInput
              aria-label={`Rebaja de ${name}`}
              value={pricePercent(price)}
              disabled={disabled}
              onCommit={(percent) => onPrice(withPercent(price, percent))}
            />
            <MoneyInput
              aria-label={`Mensualidad de ${name}`}
              value={price.amount}
              disabled={disabled}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? `${id}-error` : undefined}
              onCommit={(amount) => onPrice({ ...price, amount })}
              className="font-semibold"
            />
          </div>
          {error && (
            <p id={`${id}-error`} className="mt-1 text-sm text-red-300">
              {error}
            </p>
          )}
        </div>
      ) : (
        <p className="text-sm text-[var(--color-text-secondary)]">
          {editable ? "Queda pendiente para después." : "Sin mensualidades."}
        </p>
      )}
    </li>
  );
}
