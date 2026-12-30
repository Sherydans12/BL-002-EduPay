"use client";

import { useState, type ComponentProps } from "react";
import {
  DiscountDialog,
  type DiscountDraft,
} from "@/components/discount-dialog";
import {
  MoneyInput,
  PercentInput,
  priceFieldClass,
} from "@/components/amount-inputs";
import { NativeSelectField } from "@/components/ui/dropdown-chevron";
import type { Discount } from "@/lib/api";
import { formatPercent } from "@/lib/annual-prepayment";
import {
  priceDiscount,
  priceError,
  pricePercent,
  withDiscount,
  withDiscountAmount,
  withListAmount,
  withPercent,
  type Price,
} from "@/lib/monthly-plan";
import { cn } from "@/lib/utils";

const NEW = "new";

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
  /** `amount`: rebaja en pesos escrita al crear el descuento. */
  onSelect: (discount: Discount | null, amount?: number) => void;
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
        onSaved={(discount, amount) => {
          setCreating(false);
          onCreated(discount);
          onSelect(discount, amount);
        }}
      />
    </>
  );
}

/** Precio de una cuota como punto de partida para crear un descuento. */
export const discountDraft = (price: Price, name = ""): DiscountDraft => ({
  name,
  percent: pricePercent(price) || null,
  listAmount: price.listAmount ?? price.amount,
  discountAmount: priceDiscount(price) || undefined,
});

/**
 * Monto normal, descuento y monto a cobrar de una cuota. La rebaja se escribe
 * en porcentaje, en pesos o como monto final: los otros dos se calculan.
 */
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
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-[1fr_1.4fr_6rem_1fr_1fr]">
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
            draft={discountDraft(price)}
            disabled={disabled}
            onSelect={(discount, amount) =>
              onChange(withDiscount(price, discount, amount))
            }
            onCreated={onDiscountCreated}
          />
        </div>
        <div>
          {label("Rebaja %", "percent")}
          <PercentInput
            id={`${id}-percent`}
            value={pricePercent(price)}
            disabled={disabled}
            onCommit={(percent) => onChange(withPercent(price, percent))}
          />
        </div>
        <div>
          {label("Rebaja $", "rebate")}
          <MoneyInput
            id={`${id}-rebate`}
            placeholder="0"
            value={priceDiscount(price) || null}
            disabled={disabled}
            onCommit={(amount) => onChange(withDiscountAmount(price, amount))}
          />
        </div>
        <div className="col-span-2 sm:col-span-1">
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
