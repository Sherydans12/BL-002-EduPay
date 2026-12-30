import { conceptWithYear } from "@/lib/charge-state";
import { UserMinus } from "lucide-react";

import type { StudentWithdrawal } from "@/lib/api";
import { formatCLP } from "@/lib/currency-utils";
import { formatCivilDate } from "@/lib/withdrawal";

/** Retiros registrados: quién, cuándo, por qué y qué deuda se anuló. */
export function WithdrawalHistory({
  withdrawals,
}: {
  withdrawals: StudentWithdrawal[];
}) {
  if (withdrawals.length === 0) return null;
  return (
    <section aria-label="Retiros registrados" className="space-y-3">
      {withdrawals.map((withdrawal) => (
        <div
          key={withdrawal.id}
          className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100"
        >
          <div className="flex items-start gap-3">
            <UserMinus className="mt-0.5 size-4 shrink-0 text-amber-300" aria-hidden />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-semibold text-white">
                Retiro del {formatCivilDate(withdrawal.withdrawalDate)} · deuda
                anulada {formatCLP(withdrawal.cancelledAmount)}
              </p>
              <p className="whitespace-pre-line break-words">{withdrawal.reason}</p>
              <p className="text-xs text-amber-100/80">
                Registrado por {withdrawal.createdByName} el{" "}
                {new Date(withdrawal.createdAt).toLocaleDateString("es-CL")}
              </p>
              {withdrawal.items.length > 0 && (
                <details className="pt-1 text-xs">
                  <summary className="min-h-8 cursor-pointer py-1 font-medium text-white">
                    Ver las cuotas afectadas ({withdrawal.items.length})
                  </summary>
                  <ul className="space-y-1 pt-1">
                    {withdrawal.items.map((item) => (
                      <li key={item.chargeId}>
                        {conceptWithYear(item.conceptName, item.academicYearLabel)} · vence{" "}
                        {formatCivilDate(item.dueDate)} · anulado{" "}
                        {formatCLP(item.cancelledAmount)}
                        {item.paidAmount > 0 &&
                          ` · se conservó el abono de ${formatCLP(item.paidAmount)}`}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          </div>
        </div>
      ))}
    </section>
  );
}
