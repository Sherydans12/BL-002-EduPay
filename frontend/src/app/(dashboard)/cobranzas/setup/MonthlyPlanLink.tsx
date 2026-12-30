import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Entrada a las mensualidades por curso, con lo que falta. */
export function MonthlyPlanLink({
  yearLabel,
  pending,
  total,
}: {
  yearLabel: string;
  pending: number;
  total: number;
}) {
  return (
    <section
      aria-labelledby="monthly-plan-link-title"
      className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-blue-500/40 bg-blue-500/10 p-5"
    >
      <div>
        <h2 id="monthly-plan-link-title" className="font-semibold text-white">
          Mensualidades {yearLabel} por curso
        </h2>
        <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
          {pending
            ? `Faltan ${pending} de ${total} alumnos. Configura el curso completo y marca solo a quienes pagan otro monto.`
            : `Los ${total} alumnos activos ya tienen mensualidades.`}
        </p>
      </div>
      <Link
        href="/cobranzas/setup/mensualidades"
        className={cn(
          buttonVariants({ variant: pending ? "default" : "outline" }),
          "min-h-11 px-4",
        )}
      >
        {pending ? "Configurar por curso" : "Ver por curso"}
      </Link>
    </section>
  );
}
