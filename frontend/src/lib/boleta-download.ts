import {
  ApiRequestError,
  downloadBlob,
  isExternalBoletaUrl,
  paymentsApi,
  type BlobDownloadResult,
} from "@/lib/api";

export type BoletaDownloadTarget = {
  paymentId?: number | null;
  groupId?: number | null;
  boletaFileUrl?: string | null;
  boletaNumber?: string | null;
};

export type BoletaOpenResult = "external" | "opened" | "downloaded";

export type PreviewWindowLike = {
  opener: unknown;
  closed: boolean;
  location: {
    replace: (url: string) => void;
    href: string;
  };
  close: () => void;
};

export type BoletaDownloadDeps = {
  fetchPaymentBoleta?: (paymentId: number) => Promise<BlobDownloadResult>;
  fetchGroupBoleta?: (groupId: number) => Promise<BlobDownloadResult>;
  openWindow?: (
    url: string,
    target?: string,
    features?: string,
  ) => PreviewWindowLike | null;
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  downloadFile?: (blob: Blob, filename: string) => void;
  scheduleRevoke?: (fn: () => void, ms: number) => void;
  revokeDelayMs?: number;
};

const DEFAULT_REVOKE_DELAY_MS = 60_000;

export function buildFallbackBoletaFilename(
  boletaNumber?: string | null,
  fallbackId?: number | null,
): string {
  const cleaned = (boletaNumber ?? "")
    .trim()
    .replace(/\.pdf$/i, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 64);

  if (cleaned) return `boleta-${cleaned}.pdf`;
  return fallbackId != null ? `boleta-${fallbackId}.pdf` : "boleta.pdf";
}

export function getBoletaErrorMessage(error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (error.status === 401) {
      return "Tu sesión expiró. Vuelve a iniciar sesión para abrir la boleta.";
    }
    if (error.status === 403) {
      return "No tienes permisos para ver esta boleta.";
    }
    if (error.status === 404) {
      return "No se encontró el archivo de la boleta.";
    }
    if (error.message.trim()) {
      return error.message;
    }
  }

  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }

  return "No fue posible descargar la boleta. Inténtalo nuevamente.";
}

/**
 * Abre o descarga una boleta PDF.
 * - Si `boletaFileUrl` es una URL externa HTTP(S), conserva el comportamiento de enlace externo.
 * - Si es un archivo almacenado en el backend, lo obtiene con autenticación JWT como Blob y lo abre
 *   en una nueva pestaña (con respaldo de descarga directa si el navegador bloquea ventanas emergentes).
 */
export async function openBoletaDocument(
  target: BoletaDownloadTarget,
  deps: BoletaDownloadDeps = {},
): Promise<BoletaOpenResult> {
  const openWindow =
    deps.openWindow ??
    ((url: string, name?: string, features?: string) =>
      typeof window !== "undefined"
        ? (window.open(url, name, features) as PreviewWindowLike | null)
        : null);

  if (isExternalBoletaUrl(target.boletaFileUrl)) {
    openWindow(target.boletaFileUrl!.trim(), "_blank", "noopener,noreferrer");
    return "external";
  }

  const fetchPaymentBoleta =
    deps.fetchPaymentBoleta ?? paymentsApi.downloadBoleta;
  const fetchGroupBoleta =
    deps.fetchGroupBoleta ?? paymentsApi.downloadGroupBoleta;
  const createObjectURL =
    deps.createObjectURL ?? ((blob: Blob) => URL.createObjectURL(blob));
  const revokeObjectURL =
    deps.revokeObjectURL ?? ((url: string) => URL.revokeObjectURL(url));
  const downloadFile = deps.downloadFile ?? downloadBlob;
  const scheduleRevoke =
    deps.scheduleRevoke ?? ((fn: () => void, ms: number) => void setTimeout(fn, ms));
  const revokeDelayMs = deps.revokeDelayMs ?? DEFAULT_REVOKE_DELAY_MS;

  if (target.paymentId == null && target.groupId == null) {
    throw new Error("No hay un pago asociado para descargar esta boleta.");
  }

  // Abrir la pestaña antes del await evita bloqueos de ventanas emergentes.
  const previewTab = openWindow("", "_blank");
  if (previewTab) {
    try {
      previewTab.opener = null;
    } catch {
      // Algunos navegadores restringen la reasignación de opener.
    }
  }

  try {
    const result =
      target.paymentId != null
        ? await fetchPaymentBoleta(target.paymentId)
        : await fetchGroupBoleta(target.groupId!);

    const pdfBlob =
      result.blob.type === "application/pdf"
        ? result.blob
        : new Blob([result.blob], { type: "application/pdf" });

    if (previewTab && !previewTab.closed) {
      const objectUrl = createObjectURL(pdfBlob);
      previewTab.location.replace(objectUrl);
      scheduleRevoke(() => revokeObjectURL(objectUrl), revokeDelayMs);
      return "opened";
    }

    const fallbackFilename = buildFallbackBoletaFilename(
      target.boletaNumber,
      target.groupId ?? target.paymentId,
    );
    downloadFile(pdfBlob, result.filename || fallbackFilename);
    return "downloaded";
  } catch (error) {
    if (previewTab && !previewTab.closed) {
      previewTab.close();
    }
    throw error;
  }
}
