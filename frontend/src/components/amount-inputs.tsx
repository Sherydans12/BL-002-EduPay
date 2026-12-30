"use client";

import { useState, type ComponentProps } from "react";
import { formatPercent } from "@/lib/annual-prepayment";
import { formatNumberCLP, parseCLP } from "@/lib/currency-utils";
import { parsePercent } from "@/lib/monthly-plan";
import { cn } from "@/lib/utils";

export const priceFieldClass =
  "min-h-11 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 text-base text-white outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] disabled:opacity-60 aria-invalid:border-red-400 sm:text-sm";

type InputProps = Omit<ComponentProps<"input">, "value" | "onChange">;

/** Pesos con separador de miles. */
export function MoneyInput({
  value,
  onCommit,
  onLeave = false,
  prefix,
  className,
  ...props
}: Omit<InputProps, "prefix"> & {
  value: number | null;
  onCommit: (value: number) => void;
  /** Avisa al salir del campo, para no recalcular con un monto a medias. */
  onLeave?: boolean;
  /** Signo visible delante del campo: «−$» en una rebaja. */
  prefix?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const leave = () => {
    if (onLeave && draft !== null) onCommit(parseCLP(draft));
    setDraft(null);
  };
  const input = (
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
  if (!prefix) return input;
  return (
    <span className="flex items-center gap-1.5">
      <span aria-hidden className="whitespace-nowrap text-sm">
        {prefix}
      </span>
      {input}
    </span>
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
      <span aria-hidden className="whitespace-nowrap text-sm">
        %
      </span>
    </span>
  );
}
