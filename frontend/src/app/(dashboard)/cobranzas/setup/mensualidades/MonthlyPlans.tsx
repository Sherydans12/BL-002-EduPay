"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  chargesApi,
  conceptsApi,
  discountsApi,
  type AcademicYear,
  type Discount,
  type PaymentConcept,
  type YearPlanSummary,
} from "@/lib/api";
import { monthlyConcepts, type Price } from "@/lib/monthly-plan";
import { CourseList } from "./CourseList";
import { CoursePlanEditor } from "./CoursePlanEditor";
import { PlanDefaults, type PlanSettings } from "./PlanDefaults";

export function MonthlyPlans({
  year,
  writable,
}: {
  year: AcademicYear;
  writable: boolean;
}) {
  const [summary, setSummary] = useState<YearPlanSummary>();
  const [concepts, setConcepts] = useState<PaymentConcept[]>([]);
  const [discounts, setDiscounts] = useState<Discount[]>([]);
  const [settings, setSettings] = useState<PlanSettings>();
  const [courseId, setCourseId] = useState<number>();
  // Por matrícula: cambiar de curso no pierde lo que ya se marcó.
  const [prices, setPrices] = useState<ReadonlyMap<number, Price>>(new Map());
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let current = true;
    void Promise.all([
      chargesApi.getMonthlyPlans(year.id),
      conceptsApi.getAll(),
      discountsApi.getAll(),
    ])
      .then(([plans, allConcepts, allDiscounts]) => {
        if (!current) return;
        const allowed = monthlyConcepts(allConcepts, year.label);
        const [concept] = allowed;
        setSummary(plans);
        setConcepts(allowed);
        setDiscounts(allDiscounts);
        if (concept)
          setSettings({
            conceptId: concept.id,
            listAmount: concept.defaultAmount,
            firstMonth: Number(year.startDate.slice(5, 7)) || 3,
            installments: 10,
            dueDay: 5,
          });
        setCourseId(
          (plans.courses.find(({ pending }) => pending > 0) ?? plans.courses[0])
            ?.courseId,
        );
      })
      .catch((cause: unknown) => {
        if (current)
          setError(
            cause instanceof Error
              ? cause.message
              : "No se pudieron cargar las mensualidades.",
          );
      });
    return () => {
      current = false;
    };
  }, [year, retry]);

  if (error)
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-red-300">
          {error}
        </p>
        <Button
          variant="outline"
          className="min-h-11"
          onClick={() => {
            setError("");
            setRetry((value) => value + 1);
          }}
        >
          Reintentar
        </Button>
      </div>
    );
  if (!summary)
    return (
      <p role="status" className="text-sm text-[var(--color-text-secondary)]">
        Cargando cursos…
      </p>
    );
  if (!summary.courses.length)
    return (
      <p className="text-sm text-[var(--color-text-secondary)]">
        {year.label} aún no tiene cursos en Pagos. Se incorporan desde Académico.
      </p>
    );

  const { courses } = summary;
  const course = courses.find((item) => item.courseId === courseId);
  const position = courses.findIndex((item) => item.courseId === courseId);
  // El próximo con alumnos pendientes, dando la vuelta a la lista.
  const next = [
    ...courses.slice(position + 1),
    ...courses.slice(0, Math.max(position, 0)),
  ].find(({ pending }) => pending > 0);

  return (
    <div className="space-y-6">
      {!writable ? (
        <p className="text-sm text-[var(--color-text-secondary)]">
          {year.label} está cerrado: sus mensualidades quedan para consulta.
        </p>
      ) : settings ? (
        <PlanDefaults
          concepts={concepts}
          settings={settings}
          onChange={(value) => {
            setSettings(value);
            // Otro valor normal cambia el cálculo de lo ya marcado.
            if (value.listAmount !== settings.listAmount) setPrices(new Map());
          }}
          marked={prices.size}
        />
      ) : (
        <p role="alert" className="text-sm text-amber-200">
          Crea o activa un concepto de mensualidad en Conceptos de Pago, por
          ejemplo «Mensualidad {year.label}», para continuar.
        </p>
      )}
      <div className="grid gap-6 lg:grid-cols-[17rem_minmax(0,1fr)] lg:items-start">
        <CourseList
          summary={summary}
          selected={courseId}
          onSelect={setCourseId}
        />
        {course && (
          <CoursePlanEditor
            key={course.courseId}
            year={year}
            course={course}
            settings={writable ? settings : undefined}
            discounts={discounts}
            onDiscountCreated={(discount) =>
              setDiscounts((items) => [...items, discount])
            }
            prices={prices}
            onPrices={setPrices}
            next={next}
            onNext={(id) => {
              setCourseId(id);
              window.scrollTo({ top: 0 });
            }}
            onIssued={async () =>
              setSummary(await chargesApi.getMonthlyPlans(year.id))
            }
          />
        )}
      </div>
    </div>
  );
}
