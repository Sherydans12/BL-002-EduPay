import type { PrepaymentOffer } from "@/lib/api";
import {
  discountError,
  formatPercent,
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
  isNew,
  disabled,
  onChange,
}: {
  studentId: number;
  studentName: string;
  offer: PrepaymentOffer;
  choice?: DiscountChoice;
  /** Sin mensualidades anteriores en Pagos: puede no ser alumno antiguo. */
  isNew: boolean;
  disabled: boolean;
  onChange: (choice: DiscountChoice) => void;
}) {
  const standard = String(offer.discountPercent);
  const { custom, text } = choice ?? { custom: false, text: standard };
  // Vacío no es un error todavía: el total queda en espera hasta completarlo.
  const error = text.trim() ? discountError(offer, text) : undefined;
  const id = `sibling-discount-${studentId}`;
  const help = `${id}-help`;
  return (
    <div className="space-y-1 pt-1">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label htmlFor={id} className="text-[var(--color-text-secondary)]">
          Descuento<span className="sr-only"> de {studentName}</span>
        </label>
        <select
          id={id}
          value={custom ? OTHER : text}
          disabled={disabled}
          onChange={({ target }) =>
            onChange(
              target.value === OTHER
                ? { custom: true, text: "" }
                : { custom: false, text: target.value },
            )
          }
          className={`${fieldClass(false)} !w-auto`}
        >
          <option value={standard}>
            {formatPercent(offer.discountPercent)} · promoción
          </option>
          {PRESETS.map((percent) => (
            <option key={percent} value={String(percent)}>
              {formatPercent(percent)} · hermano
            </option>
          ))}
          <option value={OTHER}>Otro porcentaje</option>
        </select>
        {custom && (
          <span className="flex items-center gap-2">
            <input
              // Aparece porque se eligió «Otro»: lo siguiente es escribirlo.
              autoFocus
              type="text"
              inputMode="decimal"
              autoComplete="off"
              aria-label={`Porcentaje de descuento de ${studentName}`}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? help : undefined}
              value={text}
              disabled={disabled}
              onChange={({ target }) =>
                onChange({ custom: true, text: target.value })
              }
              className={`${fieldClass(Boolean(error))} !w-20 text-right`}
            />
            <span aria-hidden className="text-white">
              %
            </span>
          </span>
        )}
      </div>
      <FieldError id={help}>{error}</FieldError>
      {isNew && text !== standard && (
        <p className="text-sm text-amber-200">
          No tiene mensualidades de años anteriores. Confirma que sea alumno
          antiguo.
        </p>
      )}
    </div>
  );
}
