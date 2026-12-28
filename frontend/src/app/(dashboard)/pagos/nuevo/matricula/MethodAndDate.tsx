import type { PaymentMethod } from "@/lib/api";
import {
  todayInChile,
  type DraftField,
  type EnrollmentPaymentDraft,
} from "@/lib/enrollment-fee";
import { METHOD_LABELS } from "@/lib/payment-method-labels";
import { FieldError, fieldClass } from "./fields";

const METHODS: PaymentMethod[] = [
  "TRANSFER",
  "CASH",
  "DEBIT",
  "CREDIT",
  "CHECK",
];

/** Medio y fecha del pago. */
export function MethodAndDate({
  draft,
  errors,
  disabled,
  onChange,
}: {
  draft: EnrollmentPaymentDraft;
  errors: Partial<Record<DraftField, string>>;
  disabled: boolean;
  onChange: (change: Partial<EnrollmentPaymentDraft>) => void;
}) {
  return (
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
                disabled={disabled}
                aria-describedby={
                  errors.method
                    ? "enrollment-method-error"
                    : undefined
                }
                onChange={() => onChange({ method })}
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
          disabled={disabled}
          aria-invalid={Boolean(errors.paymentDate)}
          aria-describedby={
            errors.paymentDate
              ? "enrollment-payment-date-error"
              : undefined
          }
          onChange={(event) =>
            onChange({ paymentDate: event.target.value })
          }
          className={fieldClass(Boolean(errors.paymentDate))}
        />
        <FieldError id="enrollment-payment-date-error">
          {errors.paymentDate}
        </FieldError>
      </div>
    </div>
  );
}
