import type { Charge } from "@/lib/api";
import { formatCLP } from "@/lib/currency-utils";
import { billingTerms, percentRange } from "@/lib/monthly-plan";

/** Descuentos del alumno en el período: lo normal, la rebaja y lo que paga. */
export function BillingTermsPanel({ charges }: { charges: Charge[] }) {
  const terms = billingTerms(charges);
  // La promoción anual ya muestra su propio detalle en la ficha.
  if (!charges.some(({ pricing }) => pricing && !pricing.isPromotion))
    return null;
  return (
    <section
      aria-labelledby="billing-terms-title"
      className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4"
    >
      <h2 id="billing-terms-title" className="font-semibold text-white">
        Descuentos aplicados
      </h2>
      <dl className="mt-2 max-w-xl space-y-1.5 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-[var(--color-text-secondary)]">Valor normal</dt>
          <dd className="tabular-nums text-white">
            {formatCLP(terms.listAmount)}
          </dd>
        </div>
        {terms.items.map(({ name, percents, count, amount }) => (
          <div key={name} className="flex justify-between gap-4">
            <dt className="text-[var(--color-text-secondary)]">
              {name} · {percentRange(percents)} en {count}{" "}
              {count === 1 ? "cuota" : "cuotas"}
            </dt>
            <dd className="shrink-0 tabular-nums text-emerald-300">
              −{formatCLP(amount)}
            </dd>
          </div>
        ))}
        <div className="flex justify-between gap-4 border-t border-[var(--color-border)] pt-1.5 font-semibold text-white">
          <dt>Valor a pagar</dt>
          <dd className="tabular-nums">{formatCLP(terms.billedAmount)}</dd>
        </div>
      </dl>
    </section>
  );
}
