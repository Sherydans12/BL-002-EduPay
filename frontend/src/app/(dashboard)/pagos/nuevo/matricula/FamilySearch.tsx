"use client";

import { useState, type RefObject } from "react";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import type { AcademicYear, Guardian, Student } from "@/lib/api";
import { searchGuardians, searchStudents } from "@/lib/person-search";
import { usePersonSearch } from "@/lib/use-person-search";
import type { FamilyRequest } from "./use-family-fees";

/** Un solo campo que busca alumnos del año y apoderados a la vez. */
export function FamilySearch({
  year,
  inputRef,
  onSelect,
}: {
  year: AcademicYear;
  inputRef: RefObject<HTMLInputElement | null>;
  onSelect: (request: FamilyRequest) => void;
}) {
  const [text, setText] = useState("");
  const students = usePersonSearch<Student>(text, (query) =>
    searchStudents(query, { academicYearId: year.id }),
  );
  const guardians = usePersonSearch<Guardian>(text, (query) =>
    searchGuardians(query),
  );
  const loading = students.loading || guardians.loading;
  const error = students.error ?? guardians.error;
  const shown = students.items.length + guardians.items.length;
  const total = students.total + guardians.total;

  let status = "Escribe al menos 2 caracteres. Usa las flechas y Enter para elegir.";
  if (students.query !== null) {
    if (loading) status = "Buscando…";
    else if (error) status = error;
    else if (total === 0)
      status = `Sin resultados con matrícula ${year.label}. Si es un alumno nuevo, revisa Alumnos → Nuevos desde Académico.`;
    else if (total > shown)
      status = `Mostrando ${shown} de ${total}. Escribe más para acotar.`;
    else status = total === 1 ? "1 resultado." : `${total} resultados.`;
  }

  function select(request: FamilyRequest) {
    setText("");
    onSelect(request);
  }

  return (
    <Command
      shouldFilter={false}
      label="Buscar alumno o apoderado"
      className="h-auto rounded-2xl! border border-[var(--color-border)] p-3"
    >
      <CommandInput
        ref={inputRef}
        autoFocus
        value={text}
        onValueChange={setText}
        aria-label={`Buscar alumno o apoderado para matrícula ${year.label}`}
        placeholder="Alumno, apoderado o RUN"
        className="h-11 text-base sm:text-sm"
      />
      <div className="flex items-center justify-between gap-3 px-2 pt-3 text-sm text-[var(--color-text-secondary)]">
        <p role="status">{status}</p>
        {error && !loading ? (
          <button
            type="button"
            onClick={() => {
              students.retry();
              guardians.retry();
            }}
            className="min-h-11 shrink-0 rounded-lg border border-[var(--color-border)] px-3 text-white hover:bg-[var(--color-surface-hover)]"
          >
            Reintentar
          </button>
        ) : null}
      </div>
      <CommandList className={shown ? "mt-1 max-h-80" : undefined}>
        {students.items.length > 0 && (
          <CommandGroup heading="Alumnos">
            {students.items.map((student) => (
              <CommandItem
                key={student.id}
                value={`student-${student.id}`}
                onSelect={() =>
                  select({
                    guardianId: student.guardianId,
                    guardianName: student.guardian.name,
                    studentId: student.id,
                  })
                }
                className="min-h-11 cursor-pointer"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-white">{student.name}</span>
                  <span className="block truncate text-xs text-[var(--color-text-secondary)]">
                    {student.course.name} · {student.rut}
                  </span>
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {guardians.items.length > 0 && (
          <CommandGroup heading="Apoderados (incluye hermanos)">
            {guardians.items.map((guardian) => (
              <CommandItem
                key={guardian.id}
                value={`guardian-${guardian.id}`}
                onSelect={() =>
                  select({ guardianId: guardian.id, guardianName: guardian.name })
                }
                className="min-h-11 cursor-pointer"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-white">{guardian.name}</span>
                  <span className="block truncate text-xs text-[var(--color-text-secondary)]">
                    {guardian.rut ?? "Sin RUN registrado"}
                  </span>
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  );
}
