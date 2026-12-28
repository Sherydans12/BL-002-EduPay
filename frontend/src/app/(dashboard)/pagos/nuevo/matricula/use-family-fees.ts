"use client";

import { useCallback, useRef, useState } from "react";
import { chargesApi, type Student } from "@/lib/api";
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
}

export interface FamilyRequest {
  guardianId: number;
  guardianName: string;
  /** Alumno buscado; sin él se eligen todos los que se pueden cobrar. */
  studentId?: number;
}

type Loaded = { request: FamilyRequest; rows: FamilyRow[] };

/** Familia elegida, con el estado de matrícula de cada alumno en el año. */
export function useFamilyFees(academicYearId: number) {
  const [request, setRequest] = useState<FamilyRequest | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const sequence = useRef(0);

  const load = useCallback(
    async (next: FamilyRequest, keep?: ReadonlySet<number>) => {
      const current = ++sequence.current;
      setRequest(next);
      setLoading(true);
      setError(false);
      try {
        const students = await fetchGuardianStudents(
          next.guardianId,
          academicYearId,
        );
        const rows = await Promise.all(
          students.map(async (student): Promise<FamilyRow> => {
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
            };
          }),
        );
        if (current !== sequence.current) return;
        setLoaded({ request: next, rows });
        setSelected(
          new Set(
            rows
              .filter(({ fee }) => fee.state === "PAYABLE")
              .map(({ student }) => student.id)
              .filter((id) =>
                keep ? keep.has(id) : !next.studentId || next.studentId === id,
              ),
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
    [academicYearId],
  );

  const clear = useCallback(() => {
    sequence.current += 1;
    setRequest(null);
    setLoaded(null);
    setLoading(false);
    setError(false);
    setSelected(new Set());
  }, []);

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
        ? load(request, loaded ? selected : undefined)
        : Promise.resolve(),
    clear,
    toggle,
  };
}
