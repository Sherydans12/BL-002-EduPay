"use client";

import Link from "next/link";
import { useAcademicYears } from "@/components/academic-year-context";
import { enrollmentYear } from "@/lib/enrollment-fee";

/** Cambia entre el cobro general y el cobro rápido de matrícula. */
export function PaymentModeNav({
  current,
}: {
  current: "general" | "enrollment";
}) {
  const year = enrollmentYear(useAcademicYears() ?? []);
  const modes = [
    { key: "general", href: "/pagos/nuevo", label: "Pago general" },
    {
      key: "enrollment",
      href: "/pagos/nuevo/matricula",
      label: year ? `Matrícula ${year.label}` : "Matrícula",
    },
  ];
  return (
    <nav
      aria-label="Tipo de pago"
      className="flex w-full gap-1 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-1 sm:w-fit"
    >
      {modes.map(({ key, href, label }) => (
        <Link
          key={key}
          href={href}
          aria-current={key === current ? "page" : undefined}
          className={`flex min-h-11 flex-1 items-center justify-center rounded-lg px-5 text-sm font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[var(--color-primary)] ${
            key === current
              ? "bg-[var(--color-primary)] text-white"
              : "text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-white"
          }`}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
