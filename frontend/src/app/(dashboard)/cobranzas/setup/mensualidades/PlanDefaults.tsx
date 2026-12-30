import { MoneyInput, priceFieldClass } from "@/components/amount-inputs";
import { NativeSelectField } from "@/components/ui/dropdown-chevron";
import type { PaymentConcept } from "@/lib/api";
import { monthName } from "@/lib/monthly-plan";

export interface PlanSettings {
  conceptId: number;
  listAmount: number;
  firstMonth: number;
  installments: number;
  dueDay: number;
}

const range = (length: number) =>
  Array.from({ length }, (_, index) => index + 1);

/** Lo que comparten las cuotas de un curso. */
export function PlanDefaults({
  concepts,
  settings,
  marked,
  onChange,
}: {
  concepts: PaymentConcept[];
  settings: PlanSettings;
  /** Alumnos con otro monto que todavía no se confirman. */
  marked: number;
  onChange: (settings: PlanSettings) => void;
}) {
  const set = (fields: Partial<PlanSettings>) =>
    onChange({ ...settings, ...fields });
  const lastMonth = settings.firstMonth + settings.installments - 1;
  const select = (
    label: string,
    field: "conceptId" | "firstMonth" | "installments" | "dueDay",
    options: Array<[number, string]>,
  ) => (
    <div>
      <label htmlFor={`plan-${field}`} className="mb-1 block text-sm">
        {label}
      </label>
      <NativeSelectField>
        <select
          id={`plan-${field}`}
          value={settings[field]}
          onChange={({ target }) => set({ [field]: Number(target.value) })}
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
      aria-labelledby="plan-defaults-title"
      className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5"
    >
      <h2 id="plan-defaults-title" className="font-semibold text-white">
        Mensualidad normal del colegio
      </h2>
      <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-[1.6fr_1fr_1fr_0.7fr_1fr]">
        <div className="col-span-2 lg:col-span-1">
          {select(
            "Concepto",
            "conceptId",
            concepts.map(({ id, name }) => [id, name]),
          )}
        </div>
        <div>
          <label htmlFor="plan-list-amount" className="mb-1 block text-sm">
            Monto normal
          </label>
          <MoneyInput
            id="plan-list-amount"
            onLeave
            value={settings.listAmount}
            aria-describedby={marked ? "plan-list-help" : undefined}
            onCommit={(listAmount) => listAmount >= 50 && set({ listAmount })}
          />
        </div>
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
          "Vence cada mes",
          "dueDay",
          range(28).map((day) => [day, `Día ${day}`]),
        )}
      </div>
      {marked > 0 && (
        <p
          id="plan-list-help"
          className="mt-2 text-sm text-[var(--color-text-secondary)]"
        >
          Cambiar el monto normal borra los descuentos marcados sin confirmar.
        </p>
      )}
      {lastMonth > 12 && (
        <p role="alert" className="mt-2 text-sm text-red-300">
          Desde {monthName(settings.firstMonth)} caben{" "}
          {13 - settings.firstMonth} cuotas hasta diciembre.
        </p>
      )}
    </section>
  );
}
