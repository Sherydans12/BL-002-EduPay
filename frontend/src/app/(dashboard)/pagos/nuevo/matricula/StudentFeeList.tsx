import Link from "next/link";
import type { PrepaymentOffer } from "@/lib/api";
import {
  formatPercent,
  isCoveredFee,
  discountError,
  PREPAYMENT_NAME,
  type DiscountChoice,
} from "@/lib/annual-prepayment";
import { formatCLP } from "@/lib/currency-utils";
import { todayInChile } from "@/lib/enrollment-fee";
import { formatPaymentDate } from "@/lib/format-payment-date";
import { METHOD_LABELS } from "@/lib/payment-method-labels";
import { SiblingDiscount } from "./SiblingDiscount";
import type { FamilyRow } from "./use-family-fees";

function paidDetail({ payment }: Extract<FamilyRow["fee"], { state: "PAID" }>) {
  if (!payment) return "";
  const method = METHOD_LABELS[payment.method] ?? payment.method;
  const { boletaNumber, isBoletaPending } = payment.paymentGroup ?? {};
  const boleta = isBoletaPending
    ? " · boleta pendiente"
    : boletaNumber
      ? ` · boleta ${boletaNumber}`
      : "";
  return ` el ${formatPaymentDate(payment.paymentDate)} · ${method}${boleta}`;
}

function FeeStatus({ row, yearLabel }: { row: FamilyRow; yearLabel: string }) {
  const { fee } = row;
  switch (fee.state) {
    case "PAID":
      if (isCoveredFee(fee.charge))
        return (
          <p className="text-sm text-emerald-300">
            Matrícula cubierta por la promoción {PREPAYMENT_NAME}. No se cobra.
          </p>
        );
      return (
        <p className="text-sm text-emerald-300">
          Matrícula pagada{paidDetail(fee)}. No se puede cobrar de nuevo.
        </p>
      );
    case "PAYABLE":
      return (
        <p className="text-sm text-amber-200">
          {fee.charge.paidAmount > 0
            ? `Abonó ${formatCLP(fee.charge.paidAmount)} de ${formatCLP(fee.charge.amount)}`
            : "Matrícula por pagar"}
          {" · "}
          {fee.charge.dueDate.slice(0, 10) < todayInChile() ? "venció" : "vence"} el{" "}
          {formatPaymentDate(fee.charge.dueDate)}
        </p>
      );
    case "INACTIVE":
      return (
        <p className="text-sm text-[var(--color-text-secondary)]">
          Matrícula {yearLabel} dada de baja en Académico.
        </p>
      );
    case "MISSING":
      return (
        <p className="text-sm text-[var(--color-text-secondary)]">
          Sin cargo de matrícula {yearLabel}. Emítelo en{" "}
          <Link href="/cobranzas/setup" className="text-blue-300 underline">
            Setup Financiero
          </Link>
          .
        </p>
      );
    case "DUPLICATED":
      return (
        <p className="text-sm text-red-300">
          Tiene más de un cargo de matrícula {yearLabel}. Revisa su{" "}
          <Link
            href={`/alumnos/${row.student.id}/finanzas`}
            className="underline"
          >
            ficha financiera
          </Link>{" "}
          antes de cobrar.
        </p>
      );
  }
}

function PrepaymentStatus({ row, yearLabel }: { row: FamilyRow; yearLabel: string }) {
  const { prepayment, previousMonthly } = row;
  if (!prepayment?.quote)
    return (
      <p className="text-sm text-[var(--color-text-secondary)]">
        No puede usar la promoción. {prepayment?.reason ?? ""}
      </p>
    );
  return (
    <>
      <p className="text-sm text-emerald-300">
        {prepayment.quote.enrollmentFeeCredited
          ? `Matrícula ${yearLabel} ya pagada: se descuenta del total.`
          : `Matrícula ${yearLabel} sin costo.`}
      </p>
      {prepayment.replacedInstallments > 0 && (
        <p className="text-sm text-amber-200">
          Reemplaza {prepayment.replacedInstallments}{" "}
          {prepayment.replacedInstallments === 1
            ? "mensualidad pendiente"
            : "mensualidades pendientes"}{" "}
          de su plan
          {prepayment.replacedDiscount &&
            `, que tenían ${prepayment.replacedDiscount.name} ${formatPercent(prepayment.replacedDiscount.percent)}`}
          . Si anulas el pago, vuelven.
        </p>
      )}
      {previousMonthly && (
        <p className="text-sm text-[var(--color-text-secondary)]">
          Su mensualidad {previousMonthly.label} fue de{" "}
          {formatCLP(previousMonthly.amount)}.
        </p>
      )}
    </>
  );
}

/** Alumnos de la familia con su curso, estado y monto. */
export function StudentFeeList({
  rows,
  yearLabel,
  selected,
  prepayment,
  offer,
  discounts,
  disabled,
  onToggle,
  onDiscount,
}: {
  rows: FamilyRow[];
  yearLabel: string;
  selected: ReadonlySet<number>;
  /** Muestra lo que cada alumno paga con la promoción anual. */
  prepayment: boolean;
  offer: PrepaymentOffer | null;
  discounts: ReadonlyMap<number, DiscountChoice>;
  disabled: boolean;
  onToggle: (studentId: number) => void;
  onDiscount: (studentId: number, choice: DiscountChoice) => void;
}) {
  return (
    <ul className="divide-y divide-[var(--color-border)]">
      {rows.map((row) => {
        const { student, fee, otherDebt } = row;
        const quote = prepayment ? row.prepayment?.quote : null;
        const payable = prepayment ? Boolean(quote) : fee.state === "PAYABLE";
        const choice = discounts.get(student.id);
        // Sin un descuento válido no hay monto que mostrar.
        const incomplete =
          offer && choice && Boolean(discountError(offer, choice.amount));
        const amount = prepayment
          ? incomplete
            ? undefined
            : quote?.totalAmount
          : fee.state === "PAYABLE"
            ? fee.balance
            : fee.state === "PAID"
              ? fee.charge.amount
              : undefined;
        const inputId = `enrollment-fee-${student.id}`;
        return (
          <li key={student.id} className="flex items-start gap-3 py-4">
            {payable ? (
              <input
                id={inputId}
                type="checkbox"
                checked={selected.has(student.id)}
                disabled={disabled}
                onChange={() => onToggle(student.id)}
                className="mt-0.5 size-6 shrink-0 cursor-pointer accent-[var(--color-primary)]"
              />
            ) : (
              <span aria-hidden className="size-6 shrink-0" />
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                <label
                  htmlFor={payable ? inputId : undefined}
                  className={`font-medium text-white ${payable ? "-my-2.5 cursor-pointer py-2.5" : ""}`}
                >
                  {student.name}
                  <span className="ml-2 text-sm font-normal text-[var(--color-text-secondary)]">
                    {student.course.name}
                  </span>
                </label>
                {amount !== undefined && (
                  <span
                    className={`tabular-nums ${payable ? "font-semibold text-white" : "text-[var(--color-text-secondary)]"}`}
                  >
                    {formatCLP(amount)}
                  </span>
                )}
              </div>
              {prepayment ? (
                <>
                  <PrepaymentStatus row={row} yearLabel={yearLabel} />
                  {offer &&
                    (choice || (quote && row.prepayment?.hasSibling)) && (
                      <SiblingDiscount
                        studentId={student.id}
                        studentName={student.name}
                        offer={offer}
                        choice={choice}
                        credited={quote?.enrollmentFeeCredited ?? 0}
                        isNew={!row.previousMonthly}
                        disabled={disabled}
                        onChange={(next) => onDiscount(student.id, next)}
                      />
                    )}
                </>
              ) : (
                <FeeStatus row={row} yearLabel={yearLabel} />
              )}
              {otherDebt.amount > 0 && (
                <p className="text-sm text-[var(--color-text-secondary)]">
                  Tiene {formatCLP(otherDebt.amount)} por pagar de{" "}
                  {otherDebt.labels.join(" y ")}. No impide registrar este pago.
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
