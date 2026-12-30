"use client";

import { useState, type ComponentProps } from "react";
import {
  DiscountDialog,
  type DiscountDraft,
} from "@/components/discount-dialog";
import { NativeSelectField } from "@/components/ui/dropdown-chevron";
import type { Discount } from "@/lib/api";
import { formatPercent } from "@/lib/annual-prepayment";
import { formatNumberCLP, parseCLP } from "@/lib/currency-utils";
import {
  parsePercent,
  priceError,
  pricePercent,
  withDiscount,
  withListAmount,
  withPercent,
  type Price,
} from "@/lib/monthly-plan";
import { cn } from "@/lib/utils";

export const priceFieldClass =
  "min-h-11 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 text-base text-white outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] disabled:opacity-60 aria-invalid:border-red-400 sm:text-sm";

const NEW = "new";

type InputProps = Omit<ComponentProps<"input">, "value" | "onChange">;

/** Pesos con separador de miles. */
export function MoneyInput({
  value,
  onCommit,
  onLeave = false,
  className,
  ...props
}: InputProps & {
  value: number | null;
  onCommit: (value: number) => void;
  /** Avisa al salir del campo, para no recalcular con un monto a medias. */
  onLeave?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const leave = () => {
    if (onLeave && draft) onCommit(parseCLP(draft));
    setDraft(null);
  };
  return (
    <input
      {...props}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      value={draft ?? (value === null ? "" : formatNumberCLP(value))}
      onFocus={({ target }) => target.select()}
      onChange={({ target }) => {
        const digits = target.value.replace(/\D/g, "").slice(0, 8);
        setDraft(digits && formatNumberCLP(digits));
        if (!onLeave) onCommit(parseCLP(digits));
      }}
      onBlur={leave}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !onLeave) return;
        event.preventDefault();
        event.currentTarget.blur();
      }}
      className={cn(priceFieldClass, "text-right tabular-nums", className)}
    />
  );
}

export function PercentInput({
  value,
  onCommit,
  className,
  ...props
}: InputProps & { value: number; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <span className="flex items-center gap-1.5">
      <input
        {...props}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        placeholder="0"
        value={draft ?? (value ? formatPercent(value).slice(0, -1) : "")}
        onFocus={({ target }) => target.select()}
        onChange={({ target }) => {
          setDraft(target.value);
          const percent = target.value.trim() ? parsePercent(target.value) : 0;
          if (percent !== null) onCommit(percent);
        }}
        onBlur={() => setDraft(null)}
        className={cn(priceFieldClass, "text-right tabular-nums", className)}
      />
      <span aria-hidden className="text-sm">
        %
      </span>
    </span>
  );
}

export function DiscountSelect({
  value,
  discounts,
  onSelect,
  onCreated,
  noneLabel = "Sin descuento",
  draft,
  className,
  ...props
}: Omit<ComponentProps<"select">, "value" | "onSelect" | "onChange"> & {
  value: number | null;
  discounts: Discount[];
  onSelect: (discount: Discount | null) => void;
  onCreated: (discount: Discount) => void;
  noneLabel?: string;
  /** Lo que ya se sabe del descuento, si se crea desde aquí. */
  draft?: DiscountDraft;
}) {
  const [creating, setCreating] = useState(false);
  return (
    <>
      <NativeSelectField>
        <select
          {...props}
          value={value ?? ""}
          onChange={({ target }) => {
            if (target.value === NEW) setCreating(true);
            else
              onSelect(
                discounts.find(({ id }) => String(id) === target.value) ?? null,
              );
          }}
          className={cn(priceFieldClass, className)}
        >
          <option value="">{noneLabel}</option>
          {discounts
            .filter(({ id, isActive }) => isActive || id === value)
            .map(({ id, name, percent }) => (
              <option key={id} value={id}>
                {name}
                {/* El elegido no repite el sugerido: su rebaja puede ser otra. */}
                {percent === null || id === value
                  ? ""
                  : ` · ${formatPercent(percent)}`}
              </option>
            ))}
          <option value={NEW}>+ Nuevo descuento…</option>
        </select>
      </NativeSelectField>
      <DiscountDialog
        draft={creating ? (draft ?? { name: "", percent: null }) : null}
        onClose={() => setCreating(false)}
        onSaved={(discount) => {
          setCreating(false);
          onCreated(discount);
          onSelect(discount);
        }}
      />
    </>
  );
}

/** Monto normal, descuento, porcentaje y monto a cobrar de una cuota. */
export function PriceFields({
  id,
  subject,
  price,
  discounts,
  onChange,
  onDiscountCreated,
  isEnrollmentFee = false,
  disabled = false,
}: {
  id: string;
  /** Completa las etiquetas para lectores de pantalla: «de la cuota 3». */
  subject: string;
  price: Price;
  discounts: Discount[];
  onChange: (price: Price) => void;
  onDiscountCreated: (discount: Discount) => void;
  isEnrollmentFee?: boolean;
  disabled?: boolean;
}) {
  const error = disabled ? undefined : priceError(price, isEnrollmentFee);
  const label = (text: string, field: string) => (
    <label htmlFor={`${id}-${field}`} className="mb-1 block text-sm">
      {text}
      <span className="sr-only"> {subject}</span>
    </label>
  );
  return (
    <div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-[1fr_1.5fr_6rem_1fr]">
        <div className="col-span-2 sm:col-span-1">
          {label("Monto normal", "list")}
          <MoneyInput
            id={`${id}-list`}
            onLeave
            placeholder="Sin registrar"
            value={price.listAmount}
            disabled={disabled}
            onCommit={(value) =>
              value && onChange(withListAmount(price, value))
            }
          />
        </div>
        <div className="col-span-2 sm:col-span-1">
          {label("Descuento", "discount")}
          <DiscountSelect
            id={`${id}-discount`}
            value={price.discountId}
            discounts={discounts}
            draft={{ name: "", percent: pricePercent(price) || null }}
            disabled={disabled}
            onSelect={(discount) => onChange(withDiscount(price, discount))}
            onCreated={onDiscountCreated}
          />
        </div>
        <div>
          {label("Rebaja", "percent")}
          <PercentInput
            id={`${id}-percent`}
            value={pricePercent(price)}
            disabled={disabled}
            onCommit={(percent) => onChange(withPercent(price, percent))}
          />
        </div>
        <div>
          {label("A cobrar", "amount")}
          <MoneyInput
            id={`${id}-amount`}
            value={price.amount}
            disabled={disabled}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? `${id}-error` : undefined}
            onCommit={(amount) => onChange({ ...price, amount })}
            className="font-semibold"
          />
        </div>
      </div>
      {error && (
        <p id={`${id}-error`} className="mt-1 text-sm text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}
