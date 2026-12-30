import type { PrepaymentOffer, PrepaymentQuote } from "@/lib/api";
import {
  formatPercent,
  standardDiscount,
  summarizeQuotes,
} from "@/lib/annual-prepayment";
import { formatCLP } from "@/lib/currency-utils";
import { FieldError } from "./fields";

const listNames = (names: string[]) =>
  new Intl.ListFormat("es", { type: "conjunction" }).format(names);

/** Desglose previo a confirmar y declaración de arancel normal. */
export function PrepaymentReview({
  offer,
  students,
  confirmed,
  error,
  disabled,
  onConfirm,
}: {
  offer: PrepaymentOffer;
  students: Array<{ name: string; quote: PrepaymentQuote }>;
  confirmed: boolean;
  error?: string;
  disabled: boolean;
  onConfirm: (confirmed: boolean) => void;
}) {
  const summary = summarizeQuotes(students.map(({ quote }) => quote));
  const several = students.length > 1;
  const special = students.filter(
    ({ quote }) => quote.discountAmount !== standardDiscount(offer),
  );
  const regular = students.filter((student) => !special.includes(student));
  // El hermano con descuento especial puede no tener la mensualidad normal.
  const statements = [
    regular.length > 0 &&
      `${listNames(regular.map(({ name }) => name))} ${regular.length > 1 ? "pagan" : "paga"} la mensualidad normal de ${formatCLP(offer.monthlyAmount)}`,
    special.length > 0 &&
      `el colegio autorizó un descuento de ${listNames(
        special.map(
          ({ name, quote }) =>
            `${formatPercent(quote.discountPercent)} (${formatCLP(quote.discountAmount)}) para ${name}`,
        ),
      )}, sobre el valor normal`,
  ].filter(Boolean);
  const lines: Array<[string, string]> = [
    [
      `Valor normal: ${several ? `${summary.students} alumnos × ` : ""}${offer.installments} mensualidades de ${formatCLP(offer.monthlyAmount)}`,
      formatCLP(summary.normalAnnual),
    ],
    ...(special.length
      ? students.map(({ name, quote }): [string, string] => [
          `Descuento ${formatPercent(quote.discountPercent)} · ${name}`,
          `−${formatCLP(quote.discountAmount)}`,
        ])
      : [
          [
            `Descuento ${formatPercent(offer.discountPercent)}`,
            `−${formatCLP(summary.discount)}`,
          ] satisfies [string, string],
        ]),
  ];
  if (summary.waivedFees)
    lines.push([
      `Matrícula ${offer.year} (normal ${formatCLP(summary.waivedFees)})`,
      "Sin costo",
    ]);
  if (summary.creditedFees)
    lines.push([
      `Matrícula ${offer.year} ya pagada`,
      `−${formatCLP(summary.creditedFees)}`,
    ]);

  return (
    <section
      aria-labelledby="prepayment-review-title"
      className="space-y-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-4"
    >
      <h3 id="prepayment-review-title" className="font-semibold text-white">
        Detalle de la promoción
      </h3>
      <dl className="space-y-2 text-sm">
        {lines.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-4">
            <dt className="text-[var(--color-text-secondary)]">{label}</dt>
            <dd className="shrink-0 tabular-nums text-white">{value}</dd>
          </div>
        ))}
        <div className="flex items-baseline justify-between gap-4 border-t border-[var(--color-border)] pt-2 font-semibold text-white">
          <dt>Total a pagar hoy</dt>
          <dd className="shrink-0 text-lg tabular-nums">
            {formatCLP(summary.total)}
          </dd>
        </div>
      </dl>
      <p className="text-sm text-emerald-300">
        La familia ahorra {formatCLP(summary.saving)}. Las{" "}
        {offer.installments} mensualidades de {offer.year} y la matrícula quedan
        pagadas.
      </p>
      <div>
        <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm text-white">
          <input
            id="prepayment-confirmation"
            type="checkbox"
            checked={confirmed}
            disabled={disabled}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "prepayment-confirmation-error" : undefined}
            onChange={(event) => onConfirm(event.target.checked)}
            className="mt-0.5 size-6 shrink-0 cursor-pointer accent-[var(--color-primary)]"
          />
          <span>
            Confirmo que {statements.join(" y que ")}. La promoción no aplica a
            funcionarios ni becados.
          </span>
        </label>
        <FieldError id="prepayment-confirmation-error">{error}</FieldError>
      </div>
    </section>
  );
}
