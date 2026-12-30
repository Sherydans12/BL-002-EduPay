"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useSelectedAcademicYear } from "@/components/academic-year-context";
import { sessionHasPermission } from "@/lib/academic-year-selection";
import { MonthlyPlans } from "./MonthlyPlans";

export default function MonthlyPlansPage() {
  const year = useSelectedAcademicYear();
  const writable = year?.status === "ACTIVE" || year?.status === "DRAFT";
  return (
    <div className="mx-auto max-w-7xl space-y-6 pb-16">
      <div>
        <Link
          href="/cobranzas/setup"
          className="inline-flex min-h-11 items-center gap-1.5 text-sm text-blue-300 hover:text-white"
        >
          <ArrowLeft className="size-4" aria-hidden />
          Setup Financiero
        </Link>
        <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
          Mensualidades por curso{year ? ` · ${year.label}` : ""}
        </h1>
        <p className="mt-1 max-w-3xl text-sm text-[var(--color-text-secondary)]">
          Todo el curso parte con la mensualidad normal. Marca solo a quienes
          pagan otro monto, crea las cuotas y sigue con el próximo curso.
        </p>
      </div>
      {!year ? null : !sessionHasPermission("manage:payments") ? (
        <p role="alert" className="text-sm text-red-300">
          Tu cuenta no tiene permiso para configurar mensualidades.
        </p>
      ) : (
        <MonthlyPlans key={year.id} year={year} writable={writable} />
      )}
    </div>
  );
}
