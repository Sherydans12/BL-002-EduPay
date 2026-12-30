import type { PrepaymentOffer } from "@/lib/api";
import { civilDate, PREPAYMENT_NAME } from "@/lib/annual-prepayment";

/** Qué paga la familia: solo la matrícula o la promoción del año completo. */
export function PaymentTypeChoice({
  offer,
  prepayment,
  disabled,
  onChange,
}: {
  offer: PrepaymentOffer;
  prepayment: boolean;
  disabled: boolean;
  onChange: (prepayment: boolean) => void;
}) {
  const deadline = civilDate(offer.deadline);
  const choices = [
    {
      value: false,
      label: `Solo matrícula ${offer.year}`,
      detail: "Las mensualidades se pagan durante el año.",
    },
    {
      value: true,
      label: PREPAYMENT_NAME,
      detail: offer.expired
        ? `Terminó el ${deadline}. Solo admite pagos recibidos hasta ese día.`
        : `${offer.discountPercent}% de descuento y matrícula sin costo, hasta el ${deadline}. Los hermanos pueden tener otro descuento.`,
    },
  ];
  return (
    <fieldset className="mt-4">
      <legend className="mb-2 text-sm font-medium text-[var(--color-text-secondary)]">
        Qué paga la familia
      </legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {choices.map(({ value, label, detail }) => (
          <label
            key={label}
            className="flex min-h-11 cursor-pointer flex-col justify-center rounded-lg border border-[var(--color-border)] px-4 py-3 text-sm text-[var(--color-text-secondary)] has-checked:border-[var(--color-primary)] has-checked:bg-[var(--color-primary)]/15 has-focus-visible:outline-2 has-focus-visible:outline-[var(--color-primary)]"
          >
            <input
              type="radio"
              name="payment-type"
              checked={prepayment === value}
              disabled={disabled}
              onChange={() => onChange(value)}
              className="sr-only"
            />
            <span className="font-medium text-white">{label}</span>
            <span>{detail}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
