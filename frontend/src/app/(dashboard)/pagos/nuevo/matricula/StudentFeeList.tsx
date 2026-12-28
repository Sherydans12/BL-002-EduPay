import Link from "next/link";
import { formatCLP } from "@/lib/currency-utils";
import { todayInChile } from "@/lib/enrollment-fee";
import { formatPaymentDate } from "@/lib/format-payment-date";
import { METHOD_LABELS } from "@/lib/payment-method-labels";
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

/** Alumnos de la familia con su curso, estado y monto. */
export function StudentFeeList({
  rows,
  yearLabel,
  selected,
  disabled,
  onToggle,
}: {
  rows: FamilyRow[];
  yearLabel: string;
  selected: ReadonlySet<number>;
  disabled: boolean;
  onToggle: (studentId: number) => void;
}) {
  return (
    <ul className="divide-y divide-[var(--color-border)]">
      {rows.map((row) => {
        const { student, fee, otherDebt } = row;
        const payable = fee.state === "PAYABLE";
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
                {(fee.state === "PAYABLE" || fee.state === "PAID") && (
                  <span
                    className={`tabular-nums ${payable ? "font-semibold text-white" : "text-[var(--color-text-secondary)]"}`}
                  >
                    {formatCLP(payable ? fee.balance : fee.charge.amount)}
                  </span>
                )}
              </div>
              <FeeStatus row={row} yearLabel={yearLabel} />
              {otherDebt.amount > 0 && (
                <p className="text-sm text-[var(--color-text-secondary)]">
                  Tiene {formatCLP(otherDebt.amount)} por pagar de{" "}
                  {otherDebt.labels.join(" y ")}. No impide cobrar la matrícula aquí.
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
