import { MoneyInput, PercentInput } from "@/components/amount-inputs";
import type { PrepaymentOffer } from "@/lib/api";
import {
  annualAmount,
  discountError,
  discountPercent,
  formatPercent,
  percentDiscount,
  standardDiscount,
  type DiscountChoice,
} from "@/lib/annual-prepayment";
import { fieldClass, FieldError } from "./fields";

const PRESETS = [10, 15];
const OTHER = "other";

/** Descuento de un alumno cuando el apoderado tiene más de un hijo. */
export function SiblingDiscount({
  studentId,
  studentName,
  offer,
  choice,
  credited,
  isNew,
  disabled,
  onChange,
}: {
  studentId: number;
  studentName: string;
  offer: PrepaymentOffer;
  choice?: DiscountChoice;
  /** Matrícula ya pagada, que se descuenta de lo que paga hoy. */
  credited: number;
  /** Sin mensualidades anteriores en Pagos: puede no ser alumno antiguo. */
  isNew: boolean;
  disabled: boolean;
  onChange: (choice: DiscountChoice) => void;
}) {
  const standard = standardDiscount(offer);
  const { custom, amount } = choice ?? { custom: false, amount: standard };
  // Vacío no es un error todavía: el total queda en espera hasta completarlo.
  const error = amount ? discountError(offer, amount) : undefined;
  const id = `sibling-discount-${studentId}`;
  const help = `${id}-help`;
  const payable = annualAmount(offer) - credited;
  const set = (next: number) => onChange({ custom: true, amount: next });
  const input = {
    disabled,
    "aria-invalid": Boolean(error),
    "aria-describedby": error ? help : undefined,
  };
  const label = (text: string, field: string) => (
    <label htmlFor={`${id}-${field}`} className="mb-1 block text-sm">
      {text}
      <span className="sr-only"> de {studentName}</span>
    </label>
  );
  return (
    <div className="space-y-2 pt-1">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label htmlFor={id} className="text-[var(--color-text-secondary)]">
          Descuento<span className="sr-only"> de {studentName}</span>
        </label>
        <select
          id={id}
          value={custom ? OTHER : String(amount)}
          disabled={disabled}
          onChange={({ target }) =>
            onChange(
              target.value === OTHER
                ? { custom: true, amount: 0 }
                : { custom: false, amount: Number(target.value) },
            )
          }
          className={`${fieldClass(false)} !w-auto`}
        >
          <option value={String(standard)}>
            {formatPercent(offer.discountPercent)} · promoción
          </option>
          {PRESETS.map((percent) => (
            <option
              key={percent}
              value={String(percentDiscount(offer, percent))}
            >
              {formatPercent(percent)} · hermano
            </option>
          ))}
          <option value={OTHER}>Otro porcentaje o monto</option>
        </select>
      </div>
      {custom && (
        <>
          <p className="text-sm text-[var(--color-text-secondary)]">
            Completa uno de los tres: los otros se calculan.
          </p>
          <div className="grid max-w-lg grid-cols-2 gap-3 sm:grid-cols-[6rem_1fr_1fr]">
            <div>
              {label("Descuento %", "percent")}
              <PercentInput
                {...input}
                // Aparece porque se eligió «Otro»: lo siguiente es escribirlo.
                autoFocus
                id={`${id}-percent`}
                value={discountPercent(offer, amount)}
                onCommit={(percent) => set(percentDiscount(offer, percent))}
              />
            </div>
            <div>
              {label("Descuento $", "amount")}
              <MoneyInput
                {...input}
                id={`${id}-amount`}
                placeholder="0"
                value={amount > 0 ? amount : null}
                onCommit={set}
              />
            </div>
            <div className="col-span-2 sm:col-span-1">
              {label("Paga hoy", "total")}
              <MoneyInput
                {...input}
                id={`${id}-total`}
                value={amount && payable > amount ? payable - amount : null}
                onCommit={(paid) => set(paid ? payable - paid : 0)}
                className="font-semibold"
              />
            </div>
          </div>
        </>
      )}
      <FieldError id={help}>{error}</FieldError>
      {isNew && amount !== standard && (
        <p className="text-sm text-amber-200">
          No tiene mensualidades de años anteriores. Confirma que sea alumno
          antiguo.
        </p>
      )}
    </div>
  );
}
