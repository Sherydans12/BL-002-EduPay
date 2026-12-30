"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  DiscountDialog,
  type DiscountDraft,
} from "@/components/discount-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  chargesApi,
  discountsApi,
  type AcademicYear,
  type Discount,
  type YearPlanSummary,
} from "@/lib/api";
import { sessionHasPermission } from "@/lib/academic-year-selection";
import { formatPercent } from "@/lib/annual-prepayment";
import { formatCLP } from "@/lib/currency-utils";

/** Descuentos del colegio y cuánto suman en el año de trabajo. */
export function DiscountCatalog({
  year,
  listAmount,
}: {
  year?: AcademicYear;
  /** Mensualidad normal, para escribir la rebaja en pesos. */
  listAmount?: number;
}) {
  const yearId = year?.id;
  const [discounts, setDiscounts] = useState<Discount[]>();
  const [summary, setSummary] = useState<YearPlanSummary>();
  const [draft, setDraft] = useState<DiscountDraft | null>(null);
  const [saving, setSaving] = useState<number>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const canManage = sessionHasPermission("manage:payment-concepts");

  useEffect(() => {
    let current = true;
    void Promise.all([
      discountsApi.getAll(),
      yearId !== undefined && sessionHasPermission("manage:payments")
        ? chargesApi.getMonthlyPlans(yearId)
        : undefined,
    ])
      .then(([items, plans]) => {
        if (!current) return;
        setDiscounts(items);
        setSummary(plans);
        setError("");
      })
      .catch((cause: unknown) => {
        if (current)
          setError(
            cause instanceof Error
              ? cause.message
              : "No se pudieron cargar los descuentos.",
          );
      });
    return () => {
      current = false;
    };
  }, [yearId, reload]);

  async function toggle({ id, isActive }: Discount) {
    setSaving(id);
    try {
      await discountsApi.update(id, { isActive: !isActive });
      setReload((value) => value + 1);
    } catch (cause) {
      toast.error(
        cause instanceof Error
          ? cause.message
          : "No se pudo cambiar el descuento.",
      );
    } finally {
      setSaving(undefined);
    }
  }

  const usage = (id: number) =>
    summary?.discounts.find(({ discountId }) => discountId === id);
  const promotion = summary?.discounts.find(({ isPromotion }) => isPromotion);

  return (
    <section
      aria-labelledby="discount-catalog-title"
      className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 p-5">
        <div className="max-w-2xl">
          <h2
            id="discount-catalog-title"
            className="text-lg font-semibold text-white"
          >
            Descuentos
          </h2>
          <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
            El motivo por el que un alumno paga menos que lo normal. El concepto
            es el mismo para todos: no necesitas crear uno por cada descuento.
          </p>
          {summary && (
            <p className="mt-2 text-sm text-white">
              Alumnos activos {year?.label}: valor normal{" "}
              {formatCLP(summary.amounts.list)}, descuentos{" "}
              {formatCLP(summary.amounts.discount)}, a cobrar{" "}
              {formatCLP(summary.amounts.billed)}.
            </p>
          )}
        </div>
        {canManage && (
          <Button
            variant="outline"
            className="min-h-11"
            onClick={() => setDraft({ name: "", percent: null, listAmount })}
          >
            Nuevo descuento
          </Button>
        )}
      </div>
      {error ? (
        <div className="space-y-3 px-5 pb-5">
          <p role="alert" className="text-sm text-red-300">
            {error}
          </p>
          <Button
            variant="outline"
            className="min-h-11"
            onClick={() => setReload((value) => value + 1)}
          >
            Reintentar
          </Button>
        </div>
      ) : !discounts ? (
        <p role="status" className="px-5 pb-5 text-sm">
          Cargando descuentos…
        </p>
      ) : !discounts.length && !promotion ? (
        <p className="px-5 pb-5 text-sm text-[var(--color-text-secondary)]">
          Aún no hay descuentos. Crea, por ejemplo, «Segundo hijo»,
          «Funcionario» o «Beca» y elígelos al configurar las mensualidades.
        </p>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <thead className="border-y border-[var(--color-border)] text-[var(--color-text-secondary)]">
              <tr>
                <th className="px-5 py-3 font-medium">Descuento</th>
                <th className="px-5 py-3 text-right font-medium">Sugerido</th>
                <th className="px-5 py-3 text-right font-medium">
                  Alumnos {year?.label}
                </th>
                <th className="px-5 py-3 text-right font-medium">Rebajado</th>
                <th className="px-5 py-3 font-medium">
                  <span className="sr-only">Acciones</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-border)]">
              {promotion && (
                <tr>
                  <td className="px-5 py-3 text-white">{promotion.name}</td>
                  <td className="px-5 py-3 text-right text-[var(--color-text-secondary)]">
                    En caja
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums">
                    {promotion.students}
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums">
                    {formatCLP(promotion.amount)}
                  </td>
                  <td />
                </tr>
              )}
              {discounts.map((discount) => (
                <tr key={discount.id}>
                  <td className="px-5 py-3 text-white">
                    {discount.name}
                    {!discount.isActive && (
                      <Badge variant="secondary" className="ml-2">
                        Desactivado
                      </Badge>
                    )}
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums">
                    {discount.percent === null
                      ? "Por alumno"
                      : formatPercent(discount.percent)}
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums">
                    {summary ? (usage(discount.id)?.students ?? 0) : "—"}
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums">
                    {summary ? formatCLP(usage(discount.id)?.amount ?? 0) : "—"}
                  </td>
                  <td className="px-5 py-1.5">
                    {canManage && (
                      <div className="flex justify-end gap-1">
                        <Button
                          variant="ghost"
                          className="min-h-11"
                          onClick={() => setDraft({ ...discount, listAmount })}
                        >
                          Editar
                          <span className="sr-only"> {discount.name}</span>
                        </Button>
                        <Button
                          variant="ghost"
                          className="min-h-11"
                          disabled={saving === discount.id}
                          onClick={() => void toggle(discount)}
                        >
                          {discount.isActive ? "Desactivar" : "Activar"}
                          <span className="sr-only"> {discount.name}</span>
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <DiscountDialog
        draft={draft}
        onClose={() => setDraft(null)}
        onSaved={() => {
          setDraft(null);
          setReload((value) => value + 1);
        }}
      />
    </section>
  );
}
