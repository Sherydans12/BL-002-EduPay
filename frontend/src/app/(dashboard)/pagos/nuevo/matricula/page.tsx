"use client";

import type { ReactNode } from "react";
import { useAcademicYears } from "@/components/academic-year-context";
import { sessionHasPermission } from "@/lib/academic-year-selection";
import { enrollmentYear } from "@/lib/enrollment-fee";
import { PaymentModeNav } from "../PaymentModeNav";
import { EnrollmentPayment } from "./EnrollmentPayment";

function Notice({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 text-sm text-[var(--color-text-secondary)]">
      {children}
    </p>
  );
}

export default function EnrollmentPaymentPage() {
  const years = useAcademicYears();
  const year = enrollmentYear(years ?? []);

  return (
    <div className="mx-auto max-w-5xl space-y-5 pb-16">
      <div>
        <h1 className="text-2xl font-bold text-white">
          {year ? `Matrícula ${year.label}` : "Matrícula"}
        </h1>
        <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
          {year
            ? `Registra pagos recibidos en el colegio. Aquí siempre se cobra ${year.label}, sin importar el año de trabajo.`
            : "Registra pagos de matrícula recibidos en el colegio."}
        </p>
      </div>
      <PaymentModeNav current="enrollment" />
      {!years ? (
        <Notice>Selecciona un colegio para cobrar sus matrículas.</Notice>
      ) : !sessionHasPermission("create:payment") ? (
        <Notice>
          Tu cuenta no tiene permiso para registrar pagos. Pídelo a quien
          administra los usuarios del colegio.
        </Notice>
      ) : !year ? (
        <Notice>
          El colegio no tiene un año abierto para matrícula. Usa Sincronizar con
          Académico o revisa sus años allí.
        </Notice>
      ) : (
        <EnrollmentPayment key={year.id} year={year} />
      )}
    </div>
  );
}
