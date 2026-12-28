"use client";

import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { NativeSelectField } from "@/components/ui/dropdown-chevron";
import { academicYearsApi, type AcademicYear } from "@/lib/api";
import {
  academicYearSelectionKey,
  canSyncAcademicYears,
  readAcademicYear,
  saveAcademicYear,
} from "@/lib/academic-year-selection";
import { subscribeToActiveTenant } from "@/lib/tenant-store";

const YearContext = createContext<AcademicYear | undefined>(undefined);

const YearCatalogContext = createContext<AcademicYear[] | undefined>(undefined);

/** Todos los años del colegio; `undefined` si no hay un colegio seleccionado. */
export function useAcademicYears() {
  return useContext(YearCatalogContext);
}

export function useSelectedAcademicYear() {
  return useContext(YearContext);
}

const labels = {
  DRAFT: "En preparación",
  ACTIVE: "Activo",
  CLOSED: "Cerrado",
  ARCHIVED: "Archivado",
};

export function AcademicYearContext({ children }: { children: ReactNode }) {
  const key = useSyncExternalStore(
    subscribeToActiveTenant,
    academicYearSelectionKey,
    () => undefined,
  );
  return (
    <AcademicYearWorkspace
      key={key ?? (key === null ? "platform" : "loading")}
      storageKey={key}
    >
      {children}
    </AcademicYearWorkspace>
  );
}

function AcademicYearWorkspace({
  storageKey,
  children,
}: {
  storageKey: string | null | undefined;
  children: ReactNode;
}) {
  const [catalog, setCatalog] = useState<AcademicYear[]>();
  const [yearId, setYearId] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  function choose(id?: number) {
    if (storageKey) saveAcademicYear(storageKey, id);
    setYearId(id);
  }

  useEffect(() => {
    if (!storageKey) return;
    let active = true;
    void academicYearsApi
      .getAll()
      .then((years) => {
        if (!active) return;
        const saved = readAcademicYear(storageKey);
        const id =
          years.find((year) => year.id === saved)?.id ??
          years.find((year) => year.isInstitutional)?.id ??
          years.find((year) => year.status === "ACTIVE")?.id ??
          years[0]?.id;
        saveAcademicYear(storageKey, id);
        setYearId(id);
        setCatalog(years);
      })
      .catch(() => {
        if (active) setError("No se pudieron cargar los años del colegio.");
      });
    return () => {
      active = false;
    };
  }, [storageKey, retry]);

  async function sync() {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await academicYearsApi.sync();
      setRetry((current) => current + 1);
      setMessage("Años actualizados desde Académico.");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "No se pudieron sincronizar los años.",
      );
    } finally {
      setBusy(false);
    }
  }

  const selected = catalog?.find(({ id }) => id === yearId);
  const institution = catalog?.find(({ isInstitutional }) => isInstitutional);
  return (
    <YearContext.Provider value={selected}>
      <header className="sticky top-16 z-30 mb-6 print:hidden md:top-0 grid gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-x-5 gap-y-2">
            <div>
              <label
                htmlFor="academic-year-workspace"
                className="mb-1 block text-xs font-medium text-[var(--color-text-secondary)]"
              >
                Año de trabajo
              </label>
              <NativeSelectField>
                <select
                  id="academic-year-workspace"
                  className="min-h-11 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 text-sm text-[var(--color-text)] focus-visible:outline-2"
                  value={yearId ?? ""}
                  disabled={!catalog?.length || busy}
                  onChange={(event) => choose(Number(event.target.value))}
                >
                  <option value="" disabled>
                    {storageKey === null
                      ? "Selecciona un colegio"
                      : catalog
                        ? "Sin años"
                        : error
                          ? "Años no disponibles"
                          : "Cargando…"}
                  </option>
                  {catalog?.map((year) => (
                    <option key={year.id} value={year.id}>
                      {year.label} · {labels[year.status]}
                    </option>
                  ))}
                </select>
              </NativeSelectField>
            </div>
            {storageKey && (
              <p className="pb-2 text-sm text-[var(--color-text-secondary)]">
                Vigente institucional · {institution?.label ?? "Sin confirmar"}
              </p>
            )}
          </div>
          {storageKey && canSyncAcademicYears() && (
            <button
              type="button"
              onClick={() => void sync()}
              disabled={busy}
              className="min-h-11 rounded-lg border border-[var(--color-border)] px-3 text-sm font-medium text-[var(--color-text)] hover:bg-[var(--color-surface-hover)] focus-visible:outline-2 disabled:opacity-60"
            >
              {busy ? "Sincronizando…" : "Sincronizar con Académico"}
            </button>
          )}
        </div>
        {error && (
          <div role="alert" className="text-sm text-red-300">
            {error}{" "}
            {!catalog && (
              <button
                type="button"
                className="underline"
                onClick={() => {
                  setError("");
                  setRetry((current) => current + 1);
                }}
              >
                Reintentar
              </button>
            )}
          </div>
        )}
        {message && (
          <p
            role="status"
            className="text-sm text-[var(--color-text-secondary)]"
          >
            {message}
          </p>
        )}
      </header>
      {(storageKey === null || catalog) && (
        <YearCatalogContext.Provider value={catalog}>
          <div key={yearId ?? "unselected"}>{children}</div>
        </YearCatalogContext.Provider>
      )}
    </YearContext.Provider>
  );
}
