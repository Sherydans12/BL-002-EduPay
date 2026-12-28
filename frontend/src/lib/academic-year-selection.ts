import { getActiveTenantId } from "@/lib/tenant-store";

function academicYearUser() {
  if (typeof document === "undefined") return undefined;
  try {
    const token = document.cookie.match(/(?:^|;\s*)auth_token=([^;]+)/)?.[1];
    const payload = token?.split(".")[1]?.replace(/-/g, "+").replace(/_/g, "/");
    if (!payload) return undefined;
    return JSON.parse(atob(payload)) as {
      sub?: string;
      role?: string;
      tenantId?: string;
      permissions?: string[];
    };
  } catch {
    return undefined;
  }
}

export function academicYearSelectionKey(
  activeTenant = getActiveTenantId(),
): string | null {
  const user = academicYearUser();
  const tenant = user?.role === "SUPER_ADMIN" ? activeTenant : user?.tenantId;
  return user?.sub && tenant
    ? `edupay.academicYear:${user.sub}:${tenant}`
    : null;
}

/** Permiso informado por la sesión. El BACK vuelve a comprobarlo siempre. */
export function sessionHasPermission(action: string) {
  return academicYearUser()?.permissions?.includes(action) ?? false;
}

export function canSyncAcademicYears() {
  return sessionHasPermission("manage:courses");
}

const selections = new Map<string, number | undefined>();

export function saveAcademicYear(key: string, id?: number) {
  selections.set(key, id);
  try {
    if (id === undefined) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, String(id));
  } catch {
    // Keep the selection for this session if browser storage is disabled.
  }
}

export function readAcademicYear(key: string | null): number | undefined {
  if (!key || typeof window === "undefined") return;
  if (selections.has(key)) return selections.get(key);
  try {
    const id = Number(window.localStorage.getItem(key));
    if (Number.isSafeInteger(id) && id > 0) return id;
  } catch {
    return undefined;
  }
}

export function selectedAcademicYearId(): number | undefined {
  return readAcademicYear(academicYearSelectionKey());
}
