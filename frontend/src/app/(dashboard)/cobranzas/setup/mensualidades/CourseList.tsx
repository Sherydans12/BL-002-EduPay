import { CheckCircle2 } from "lucide-react";
import { NativeSelectField } from "@/components/ui/dropdown-chevron";
import { priceFieldClass } from "@/components/amount-inputs";
import type { YearPlanSummary } from "@/lib/api";

const progress = ({ withPlan, students }: YearPlanSummary["coverage"]) =>
  students ? Math.round((withPlan / students) * 100) : 0;

export function CourseList({
  summary,
  selected,
  onSelect,
}: {
  summary: YearPlanSummary;
  selected?: number;
  onSelect: (courseId: number) => void;
}) {
  const { coverage, courses } = summary;
  return (
    <nav
      aria-label="Cursos"
      className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4"
    >
      <p className="text-sm text-white">
        <strong className="tabular-nums">{coverage.withPlan}</strong> de{" "}
        <span className="tabular-nums">{coverage.students}</span> alumnos con
        mensualidades
      </p>
      <div
        aria-hidden
        className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--color-bg)]"
      >
        <div
          className="h-full rounded-full bg-[var(--color-success)]"
          style={{ width: `${progress(coverage)}%` }}
        />
      </div>

      <div className="mt-4 lg:hidden">
        <label htmlFor="plan-course" className="mb-1 block text-sm">
          Curso
        </label>
        <NativeSelectField>
          <select
            id="plan-course"
            value={selected ?? ""}
            onChange={({ target }) => onSelect(Number(target.value))}
            className={priceFieldClass}
          >
            {courses.map(({ courseId, name, pending }) => (
              <option key={courseId} value={courseId}>
                {name} · {pending ? `faltan ${pending}` : "listo"}
              </option>
            ))}
          </select>
        </NativeSelectField>
      </div>

      <ul className="mt-4 hidden space-y-1 lg:block">
        {courses.map(({ courseId, name, students, pending }) => (
          <li key={courseId}>
            <button
              type="button"
              aria-current={courseId === selected ? "true" : undefined}
              onClick={() => onSelect(courseId)}
              className={`flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-3 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] ${
                courseId === selected
                  ? "bg-[var(--color-primary)]/20 font-semibold text-white"
                  : "text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]"
              }`}
            >
              <span>{name}</span>
              {students === 0 ? (
                <span className="text-xs text-[var(--color-text-secondary)]">
                  Sin alumnos
                </span>
              ) : pending ? (
                <span className="text-xs tabular-nums text-amber-200">
                  Faltan {pending}
                </span>
              ) : (
                <span className="flex items-center gap-1 text-xs text-emerald-300">
                  <CheckCircle2 className="size-4" aria-hidden /> Listo
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
