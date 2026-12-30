"use client";

import { useState } from "react";
import { priceFieldClass } from "@/components/amount-inputs";
import { PriceFields } from "@/components/price-fields";
import { Button } from "@/components/ui/button";
import { NativeSelectField } from "@/components/ui/dropdown-chevron";
import type { Discount, PaymentConcept } from "@/lib/api";
import {
  commonPrice,
  monthName,
  priceError,
  type Price,
} from "@/lib/monthly-plan";

export interface MonthlySchedule {
  conceptId: number;
  firstMonth: number;
  installments: number;
  dueDay: number;
}

const range = (length: number) =>
  Array.from({ length }, (_, index) => index + 1);

/** Agrega las mensualidades de un alumno o cambia las que tiene pendientes. */
export function MonthlyTerms({
  concepts,
  discounts,
  yearLabel,
  firstMonth,
  openPrices,
  onAdd,
  onApply,
  onDiscountCreated,
}: {
  /** Conceptos de mensualidad; el primero es el del año. */
  concepts: PaymentConcept[];
  discounts: Discount[];
  yearLabel: string;
  firstMonth: number;
  /** Montos de las mensualidades sin pagos que ya tiene el plan. */
  openPrices: Price[];
  onAdd: (price: Price, schedule: MonthlySchedule) => void;
  onApply: (price: Price) => void;
  onDiscountCreated: (discount: Discount) => void;
}) {
  const openCount = openPrices.length;
  const [schedule, setSchedule] = useState<MonthlySchedule>({
    conceptId: concepts[0].id,
    firstMonth,
    installments: 10,
    dueDay: 5,
  });
  const [price, setPrice] = useState<Price>(
    () =>
      commonPrice(openPrices) ?? {
        listAmount: concepts[0].defaultAmount,
        discountId: null,
        amount: concepts[0].defaultAmount,
      },
  );
  const invalid = Boolean(priceError(price));

  const select = (
    label: string,
    field: keyof MonthlySchedule,
    options: Array<[number, string]>,
  ) => (
    <div className={field === "conceptId" ? "col-span-2 sm:col-span-1" : ""}>
      <label htmlFor={`monthly-${field}`} className="mb-1 block text-sm">
        {label}
      </label>
      <NativeSelectField>
        <select
          id={`monthly-${field}`}
          value={schedule[field]}
          onChange={({ target }) => {
            const value = Number(target.value);
            setSchedule({ ...schedule, [field]: value });
            const concept =
              field === "conceptId" && concepts.find(({ id }) => id === value);
            if (concept)
              setPrice({
                listAmount: concept.defaultAmount,
                discountId: null,
                amount: concept.defaultAmount,
              });
          }}
          className={priceFieldClass}
        >
          {options.map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
      </NativeSelectField>
    </div>
  );

  return (
    <section
      aria-labelledby="monthly-terms-title"
      className="space-y-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)]/40 p-4"
    >
      <div>
        <h3 id="monthly-terms-title" className="font-semibold text-white">
          Mensualidades {yearLabel}
        </h3>
        <p className="mt-0.5 text-sm text-[var(--color-text-secondary)]">
          {openCount
            ? "Define el monto y aplícalo a todas las pendientes. Abajo puedes ajustar un mes en particular."
            : "Define el monto y agrega las cuotas del año. Después puedes ajustar cada mes."}
        </p>
      </div>
      <PriceFields
        id="monthly-terms"
        subject="de las mensualidades"
        price={price}
        discounts={discounts}
        onChange={setPrice}
        onDiscountCreated={onDiscountCreated}
      />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-[1.6fr_1fr_0.8fr_0.9fr]">
        {select(
          "Concepto",
          "conceptId",
          concepts.map(({ id, name }) => [id, name]),
        )}
        {select(
          "Primer mes",
          "firstMonth",
          range(12).map((month) => [month, monthName(month)]),
        )}
        {select(
          "Cuotas",
          "installments",
          range(12).map((count) => [count, String(count)]),
        )}
        {select(
          "Vence",
          "dueDay",
          range(28).map((day) => [day, `Día ${day}`]),
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {openCount > 0 && (
          <Button
            type="button"
            className="min-h-11"
            disabled={invalid}
            onClick={() => onApply(price)}
          >
            Aplicar monto a {openCount}{" "}
            {openCount === 1 ? "pendiente" : "pendientes"}
          </Button>
        )}
        <Button
          type="button"
          variant={openCount ? "outline" : "default"}
          className="min-h-11"
          disabled={invalid}
          onClick={() => onAdd(price, schedule)}
        >
          Agregar cuotas al plan
        </Button>
      </div>
    </section>
  );
}
