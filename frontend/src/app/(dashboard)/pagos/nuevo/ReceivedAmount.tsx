import { MoneyInput } from "@/components/amount-inputs";
import { formatCLP } from "@/lib/currency-utils";

export const RECEIVED_ID = "received-amount";

/**
 * Lo que entregó el apoderado. Se reparte desde la cuota más antigua; el pago
 * no se registra mientras lo repartido sea distinto de lo recibido.
 */
export function ReceivedAmount({
  value,
  allocated,
  debt,
  covered,
  partial,
  disabled,
  onChange,
}: {
  value: number | null;
  /** Suma de lo asignado ahora a las cuotas. */
  allocated: number;
  /** Deuda de todos los alumnos del pago. */
  debt: number;
  /** Cuotas que quedan pagadas completas. */
  covered: number;
  /** Cuotas que quedan con saldo. */
  partial: Array<{ id: number; text: string; balance: number }>;
  disabled: boolean;
  /** Reparte el monto; null deja de comparar. */
  onChange: (value: number | null) => void;
}) {
  const difference = value === null ? 0 : value - allocated;
  const help = `${RECEIVED_ID}-help`;
  return (
    <div className="space-y-2">
      <label
        htmlFor={RECEIVED_ID}
        className="block text-sm font-medium text-white"
      >
        Monto recibido (para abonos)
      </label>
      <div className="flex items-center gap-2">
        <MoneyInput
          id={RECEIVED_ID}
          onLeave
          prefix="$"
          placeholder="Ej.: 100.000"
          value={value}
          disabled={disabled}
          aria-invalid={difference !== 0}
          aria-describedby={help}
          onCommit={(amount) => onChange(amount || null)}
        />
        {value !== null && (
          <button
            type="button"
            onClick={() => onChange(null)}
            className="min-h-11 shrink-0 rounded-lg px-3 text-sm text-blue-300 underline underline-offset-2 hover:text-white"
          >
            Quitar
          </button>
        )}
      </div>
      <div id={help} aria-live="polite" className="space-y-1 text-sm">
        {value === null ? (
          <p className="text-[var(--color-text-secondary)]">
            Escríbelo si el apoderado paga una parte: se reparte desde la cuota
            más antigua.
          </p>
        ) : difference === 0 ? (
          <>
            <p className="text-emerald-300">
              {covered > 0
                ? `Paga ${covered} ${covered === 1 ? "cuota completa" : "cuotas completas"}.`
                : "No alcanza a completar una cuota."}
            </p>
            {partial.map(({ id, text, balance }) => (
              <p key={id} className="text-amber-200">
                {text} queda con saldo de {formatCLP(balance)}.
              </p>
            ))}
          </>
        ) : (
          <div role="alert" className="text-red-300">
            <p>
              {difference > 0
                ? `Faltan ${formatCLP(difference)} por repartir.`
                : `Las cuotas marcadas suman ${formatCLP(-difference)} más que lo recibido.`}{" "}
              {value > debt &&
                `La deuda es de ${formatCLP(debt)}: si está adelantando, crea primero la cuota.`}
            </p>
            {value <= debt && (
              <button
                type="button"
                onClick={() => onChange(value)}
                className="min-h-11 text-blue-300 underline underline-offset-2 hover:text-white"
              >
                Repartir de nuevo
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
