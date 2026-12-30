import { BadgePercent } from "lucide-react";

import type { AnnualPrepayment } from "@/lib/api";
import {
  appliedPercent,
  formatPercent,
  PREPAYMENT_NAME,
} from "@/lib/annual-prepayment";
import { formatCLP } from "@/lib/currency-utils";

const date = (value: string) => new Date(value).toLocaleDateString("es-CL");

/** Promociones aplicadas: quién, cuándo, montos normales y beneficio. */
export function PrepaymentHistory({
  prepayments,
}: {
  prepayments: AnnualPrepayment[];
}) {
  if (prepayments.length === 0) return null;
  return (
    <section aria-label="Promociones aplicadas" className="space-y-3">
      {prepayments.map((item) => (
        <div
          key={item.id}
          className={`rounded-2xl border p-4 text-sm ${
            item.revokedAt
              ? "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)]"
              : "border-emerald-500/30 bg-emerald-500/10 text-emerald-100"
          }`}
        >
          <div className="flex items-start gap-3">
            <BadgePercent className="mt-0.5 size-4 shrink-0" aria-hidden />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-semibold text-white">
                {PREPAYMENT_NAME} {item.enrollment.academicYear.label} · pagó{" "}
                {formatCLP(item.paidAmount)}
                {item.revokedAt && " · anulada"}
              </p>
              <p>
                Normal: {item.installments} mensualidades de{" "}
                {formatCLP(item.monthlyAmount)} y matrícula de{" "}
                {formatCLP(item.enrollmentFeeAmount)}. Descuento:{" "}
                {formatCLP(item.discountAmount)} ({formatPercent(appliedPercent(item))}
                ).{" "}
                {item.enrollmentFeeCredited
                  ? `La matrícula ya estaba pagada y se descontó del total.`
                  : `La matrícula quedó sin costo.`}
              </p>
              <p className="text-xs">
                Aplicada por {item.createdByName} el {date(item.createdAt)}
                {item.revokedAt &&
                  `. Anulada por ${item.revokedByName} el ${date(item.revokedAt)}`}
              </p>
            </div>
          </div>
        </div>
      ))}
    </section>
  );
}
