"use client";

import { useCallback, useRef, useState } from "react";
import {
  chargesApi,
  paymentsApi,
  type PrepaymentOffer,
  type PrepaymentPreview,
  type Student,
} from "@/lib/api";
import { sessionHasPermission } from "@/lib/academic-year-selection";
import {
  discountError,
  previousMonthly,
  standardDiscount,
  type DiscountChoice,
} from "@/lib/annual-prepayment";
import {
  enrollmentFee,
  otherYearsDebt,
  type EnrollmentFee,
} from "@/lib/enrollment-fee";
import { fetchGuardianStudents } from "@/lib/person-search";

export interface FamilyRow {
  student: Student;
  fee: EnrollmentFee | { state: "INACTIVE" };
  otherDebt: { labels: string[]; amount: number };
  /** Promoción anual para este alumno; ausente si no está disponible. */
  prepayment?: PrepaymentPreview["students"][number];
  previousMonthly: { label: string; amount: number } | null;
}

export interface FamilyRequest {
  guardianId: number;
  guardianName: string;
  /** Alumno buscado; sin él se eligen todos los que se pueden cobrar. */
  studentId?: number;
}

type Loaded = {
  request: FamilyRequest;
  rows: FamilyRow[];
  offer: PrepaymentOffer | null;
  offerFailed: boolean;
};

type Discounts = ReadonlyMap<number, DiscountChoice>;

const NO_OFFER: PrepaymentPreview = { offer: null, students: [] };

/** Descuentos en el orden de los alumnos; uno sin completar usa el normal. */
function discountsFor(
  ids: number[],
  offer: PrepaymentOffer,
  discounts: Discounts,
) {
  return ids.map((id) => {
    const amount = discounts.get(id)?.amount;
    return amount !== undefined && !discountError(offer, amount)
      ? amount
      : standardDiscount(offer);
  });
}

/** Familia elegida, con el estado de matrícula de cada alumno en el año. */
export function useFamilyFees(academicYearId: number, yearLabel: string) {
  const [request, setRequest] = useState<FamilyRequest | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [discounts, setDiscounts] = useState<Discounts>(new Map());
  /** Recalculando montos: lo que se ve todavía es del descuento anterior. */
  const [quoting, setQuoting] = useState(false);
  const [quoteFailed, setQuoteFailed] = useState(false);
  const sequence = useRef(0);

  const load = useCallback(
    async (
      next: FamilyRequest,
      keep?: {
        selected: ReadonlySet<number>;
        discounts: Discounts;
        offer: PrepaymentOffer | null;
      },
    ) => {
      const current = ++sequence.current;
      setRequest(next);
      setDiscounts(keep?.discounts ?? new Map());
      setQuoting(false);
      setQuoteFailed(false);
      setLoading(true);
      setError(false);
      try {
        const students = await fetchGuardianStudents(
          next.guardianId,
          academicYearId,
        );
        // Una falla de la promoción no impide cobrar la matrícula.
        const previewRequest =
          students.length && sessionHasPermission("manage:payments")
            ? paymentsApi
                .previewAnnualPrepayment(
                  academicYearId,
                  students.map(({ id }) => id),
                  keep?.offer && keep.discounts.size
                    ? discountsFor(
                        students.map(({ id }) => id),
                        keep.offer,
                        keep.discounts,
                      )
                    : undefined,
                )
                .catch(() => null)
            : Promise.resolve(NO_OFFER);
        const [preview, ...rows] = await Promise.all([
          previewRequest,
          ...students.map(async (student): Promise<FamilyRow> => {
            // Todos los años: además de la matrícula, avisa saldos anteriores.
            const statement = await chargesApi.getAccountStatement(
              student.id,
              null,
            );
            return {
              student,
              fee:
                student.enrollmentStatus === "INACTIVE"
                  ? { state: "INACTIVE" }
                  : enrollmentFee(statement, academicYearId),
              otherDebt: otherYearsDebt(statement.charges, academicYearId),
              previousMonthly: previousMonthly(statement.charges, yearLabel),
            };
          }),
        ]);
        if (current !== sequence.current) return;
        const promotions = new Map(
          preview?.students.map((item) => [item.studentId, item]),
        );
        setLoaded({
          request: next,
          rows: rows.map((row) => ({
            ...row,
            prepayment: promotions.get(row.student.id),
          })),
          offer: preview?.offer ?? null,
          offerFailed: preview === null,
        });
        setSelected(
          keep?.selected ??
            new Set(
              rows
                .filter(({ fee }) => fee.state === "PAYABLE")
                .map(({ student }) => student.id)
                .filter((id) => !next.studentId || next.studentId === id),
            ),
        );
      } catch {
        if (current !== sequence.current) return;
        setLoaded(null);
        setError(true);
      } finally {
        if (current === sequence.current) setLoading(false);
      }
    },
    [academicYearId, yearLabel],
  );

  const clear = useCallback(() => {
    sequence.current += 1;
    setRequest(null);
    setLoaded(null);
    setLoading(false);
    setError(false);
    setSelected(new Set());
    setDiscounts(new Map());
    setQuoting(false);
    setQuoteFailed(false);
  }, []);

  /** Los montos los calcula el servidor: cada cambio vuelve a pedirlos. */
  async function quote(next: Discounts) {
    if (!loaded?.offer) return;
    const current = ++sequence.current;
    const ids = loaded.rows.map(({ student }) => student.id);
    setQuoting(true);
    setQuoteFailed(false);
    try {
      const preview = await paymentsApi.previewAnnualPrepayment(
        academicYearId,
        ids,
        discountsFor(ids, loaded.offer, next),
      );
      if (current !== sequence.current) return;
      const promotions = new Map(
        preview.students.map((item) => [item.studentId, item]),
      );
      setLoaded({
        ...loaded,
        offer: preview.offer,
        rows: loaded.rows.map((row) => ({
          ...row,
          prepayment: promotions.get(row.student.id),
        })),
      });
    } catch {
      if (current === sequence.current) setQuoteFailed(true);
    } finally {
      if (current === sequence.current) setQuoting(false);
    }
  }

  function setDiscount(studentId: number, choice: DiscountChoice) {
    const next = new Map(discounts).set(studentId, choice);
    setDiscounts(next);
    void quote(next);
  }

  const toggle = useCallback((studentId: number) => {
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(studentId)) next.add(studentId);
      return next;
    });
  }, []);

  return {
    request,
    rows: loaded?.rows ?? [],
    offer: loaded?.offer ?? null,
    offerFailed: loaded?.offerFailed ?? false,
    loading,
    error,
    selected,
    load,
    /**
     * Vuelve a consultar la familia sin perder lo elegido. Si nunca llegó a
     * cargar, no había elección que conservar y se aplica la inicial.
     */
    reload: () =>
      request
        ? load(
            request,
            loaded ? { selected, discounts, offer: loaded.offer } : undefined,
          )
        : Promise.resolve(),
    discounts,
    quoting,
    quoteFailed,
    setDiscount,
    retryQuote: () => void quote(discounts),
    clear,
    toggle,
    select: (ids: number[]) => setSelected(new Set(ids)),
  };
}
