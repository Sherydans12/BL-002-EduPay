"use client";

import { useState, type FormEvent } from "react";
import { MoneyInput } from "@/components/amount-inputs";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { discountsApi, type Discount } from "@/lib/api";
import { formatPercent } from "@/lib/annual-prepayment";
import { formatCLP } from "@/lib/currency-utils";
import { discountedAmount, parsePercent, pricePercent } from "@/lib/monthly-plan";

const fieldClass =
  "min-h-11 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 text-base text-white outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] sm:text-sm";

/** Datos iniciales; con `id` edita, sin él crea. */
export type DiscountDraft = {
  id?: number;
  name: string;
  percent: number | null;
  /** Monto normal: permite escribir la rebaja en pesos. */
  listAmount?: number;
  /** Rebaja en pesos de la cuota desde la que se crea. */
  discountAmount?: number;
};

export function DiscountDialog({
  draft,
  onClose,
  onSaved,
}: {
  /** Null mantiene cerrado el diálogo. */
  draft: DiscountDraft | null;
  onClose: () => void;
  /** `amount`: rebaja exacta en pesos para la cuota que se está editando. */
  onSaved: (discount: Discount, amount?: number) => void;
}) {
  return (
    <Dialog open={draft !== null} onOpenChange={(open) => !open && onClose()}>
      {draft && (
        <DialogContent>
          <DiscountForm draft={draft} onClose={onClose} onSaved={onSaved} />
        </DialogContent>
      )}
    </Dialog>
  );
}

function DiscountForm({
  draft,
  onClose,
  onSaved,
}: {
  draft: DiscountDraft;
  onClose: () => void;
  /** `amount`: rebaja exacta en pesos para la cuota que se está editando. */
  onSaved: (discount: Discount, amount?: number) => void;
}) {
  const [name, setName] = useState(draft.name);
  const [percent, setPercent] = useState(
    draft.percent === null ? "" : String(draft.percent).replace(".", ","),
  );
  /** Rebaja escrita en pesos; el porcentaje guardado solo tiene dos decimales. */
  const [exact, setExact] = useState(draft.discountAmount);
  const { listAmount } = draft;
  const typedPercent = percent.trim() ? parsePercent(percent) : 0;
  const suggested = listAmount
    ? listAmount - discountedAmount(listAmount, typedPercent ?? 0)
    : 0;
  const rebate = exact ?? suggested;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(event: FormEvent) {
    event.preventDefault();
    // El diálogo puede abrirse desde otro formulario de React.
    event.stopPropagation();
    const value = percent.trim() ? parsePercent(percent) : null;
    if (name.trim().length < 2) {
      setError("Escribe el nombre del descuento.");
      return;
    }
    if (percent.trim() && !value) {
      setError("Escribe un porcentaje mayor que 0 y hasta 100, o déjalo vacío.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const data = { name: name.trim(), percent: value };
      onSaved(
        draft.id
          ? await discountsApi.update(draft.id, data)
          : await discountsApi.create(data),
        rebate || undefined,
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "No se pudo guardar el descuento.",
      );
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(event) => void save(event)} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>
          {draft.id ? "Editar descuento" : "Nuevo descuento"}
        </DialogTitle>
        <DialogDescription className="text-[var(--color-text-secondary)]">
          {draft.id
            ? "El nombre cambia en todos los lugares donde ya se usa. Los montos emitidos no cambian."
            : "Su nombre aparece en la ficha del alumno, el Portal de Pagos y el Panel de Dirección."}
        </DialogDescription>
      </DialogHeader>
      <div>
        <label htmlFor="discount-name" className="mb-1 block text-sm">
          Nombre
        </label>
        <input
          id="discount-name"
          autoFocus
          maxLength={80}
          placeholder="Ej.: Segundo hijo"
          value={name}
          onChange={({ target }) => setName(target.value)}
          className={fieldClass}
        />
      </div>
      <div>
        <div className="flex flex-wrap gap-x-4 gap-y-3">
        <div>
        <label htmlFor="discount-percent" className="mb-1 block text-sm">
          Porcentaje sugerido (opcional)
        </label>
        <div className="flex items-center gap-2">
          <input
            id="discount-percent"
            inputMode="decimal"
            autoComplete="off"
            aria-describedby="discount-percent-help"
            value={percent}
            onChange={({ target }) => {
              setPercent(target.value);
              setExact(undefined);
            }}
            className={`${fieldClass} !w-24 text-right`}
          />
          <span aria-hidden>%</span>
        </div>
        </div>
        {listAmount !== undefined && (
          <div>
            <label htmlFor="discount-amount" className="mb-1 block text-sm">
              O rebaja en pesos
            </label>
            <MoneyInput
              id="discount-amount"
              prefix="−$"
              placeholder="0"
              aria-describedby="discount-percent-help"
              value={rebate || null}
              onCommit={(value) => {
                const amount = Math.min(value, listAmount);
                const next = pricePercent({
                  listAmount,
                  discountId: null,
                  amount: listAmount - amount,
                });
                setExact(amount || undefined);
                setPercent(next ? formatPercent(next).slice(0, -1) : "");
              }}
              className="!w-32"
            />
          </div>
        )}
        </div>
        <p
          id="discount-percent-help"
          className="mt-1 text-sm text-[var(--color-text-secondary)]"
        >
          {listAmount && rebate
            ? `De ${formatCLP(listAmount)} se cobran ${formatCLP(listAmount - rebate)}. `
            : ""}
          {exact && exact !== suggested
            ? `Se guarda como ${percent}%, que en otros alumnos propone ${formatCLP(suggested)} de rebaja. `
            : ""}
          Se propone al elegirlo y puedes cambiarlo en cada alumno.
        </p>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-300">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          disabled={saving}
          onClick={onClose}
        >
          Cancelar
        </Button>
        <Button type="submit" className="min-h-11" disabled={saving}>
          {saving ? "Guardando…" : "Guardar descuento"}
        </Button>
      </DialogFooter>
    </form>
  );
}
