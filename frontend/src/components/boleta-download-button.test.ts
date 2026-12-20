import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError, paymentsApi } from "@/lib/api";
import {
  openBoletaDocument,
  type PreviewWindowLike,
} from "@/lib/boleta-download";
import {
  BoletaDownloadButton,
  executeBoletaButtonAction,
} from "./boleta-download-button";

function createPreviewWindow(): PreviewWindowLike & {
  replaceMock: ReturnType<typeof vi.fn>;
  closeMock: ReturnType<typeof vi.fn>;
} {
  const replaceMock = vi.fn();
  const closeMock = vi.fn();
  const preview: PreviewWindowLike & {
    replaceMock: ReturnType<typeof vi.fn>;
    closeMock: ReturnType<typeof vi.fn>;
  } = {
    opener: "parent",
    closed: false,
    location: {
      href: "",
      replace: replaceMock,
    },
    close: () => {
      preview.closed = true;
      closeMock();
    },
    replaceMock,
    closeMock,
  };
  return preview;
}

describe("descarga autenticada de boletas en frontend", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("paymentsApi.downloadBoleta envía Bearer JWT, cache no-store y lee Content-Disposition", async () => {
    const pdfBlob = new Blob(["%PDF-1.4\ndemo\n%%EOF"], {
      type: "application/pdf",
    });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({
        "content-type": "application/pdf",
        "content-disposition": 'inline; filename="boleta-BOL-123.pdf"',
      }),
      blob: async () => pdfBlob,
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("document", {
      cookie: "auth_token=header.eyJyb2xlIjoiQ09OVEFET1JBIn0.sig",
    });
    vi.stubGlobal("window", {
      localStorage: { getItem: () => null },
    });

    const result = await paymentsApi.downloadBoleta(42);

    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:3001/api/payments/42/boleta",
      expect.objectContaining({
        cache: "no-store",
        headers: {
          Authorization: "Bearer header.eyJyb2xlIjoiQ09OVEFET1JBIn0.sig",
        },
      }),
    );
    expect(result.filename).toBe("boleta-BOL-123.pdf");
    expect(result.blob).toBe(pdfBlob);
  });

  it("paymentsApi.downloadGroupBoleta incluye x-tenant-id cuando es SUPER_ADMIN", async () => {
    const pdfBlob = new Blob(["%PDF-1.4\ngroup\n%%EOF"], {
      type: "application/pdf",
    });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/pdf" }),
      blob: async () => pdfBlob,
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("document", {
      cookie: "auth_token=header.eyJyb2xlIjoiU1VQRVJfQURNSU4ifQ.sig",
    });
    vi.stubGlobal("window", {
      localStorage: { getItem: () => "colegio-conquistadores" },
    });

    await paymentsApi.downloadGroupBoleta(9);

    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:3001/api/payments/groups/9/boleta",
      expect.objectContaining({
        cache: "no-store",
        headers: {
          Authorization: "Bearer header.eyJyb2xlIjoiU1VQRVJfQURNSU4ifQ.sig",
          "x-tenant-id": "colegio-conquistadores",
        },
      }),
    );
  });

  it("openBoletaDocument abre el PDF como Blob en nueva pestaña y programa revokeObjectURL", async () => {
    const preview = createPreviewWindow();
    const pdfBlob = new Blob(["%PDF-1.4\nok\n%%EOF"], {
      type: "application/pdf",
    });
    const createObjectURL = vi.fn().mockReturnValue("blob:https://app/pdf-1");
    const revokeObjectURL = vi.fn();
    let scheduledFn: (() => void) | undefined;

    const mode = await openBoletaDocument(
      {
        paymentId: 15,
        boletaFileUrl: "/uploads/550e8400-e29b-41d4-a716-446655440000.pdf",
        boletaNumber: "BOL-015",
      },
      {
        fetchPaymentBoleta: vi
          .fn()
          .mockResolvedValue({ blob: pdfBlob, filename: "boleta-BOL-015.pdf" }),
        openWindow: vi.fn().mockReturnValue(preview),
        createObjectURL,
        revokeObjectURL,
        scheduleRevoke: (fn) => {
          scheduledFn = fn;
        },
      },
    );

    expect(mode).toBe("opened");
    expect(preview.opener).toBeNull();
    expect(preview.replaceMock).toHaveBeenCalledWith("blob:https://app/pdf-1");
    expect(preview.closeMock).not.toHaveBeenCalled();
    expect(scheduledFn).toBeDefined();
    scheduledFn?.();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:https://app/pdf-1");
  });

  it("openBoletaDocument usa descarga directa si el navegador bloquea ventanas emergentes", async () => {
    const pdfBlob = new Blob(["%PDF-1.4\nok\n%%EOF"], {
      type: "application/pdf",
    });
    const downloadFile = vi.fn();

    const mode = await openBoletaDocument(
      {
        groupId: 7,
        boletaFileUrl: "/uploads/boleta.pdf",
        boletaNumber: "BOL-007",
      },
      {
        fetchGroupBoleta: vi
          .fn()
          .mockResolvedValue({ blob: pdfBlob, filename: null }),
        openWindow: vi.fn().mockReturnValue(null),
        downloadFile,
      },
    );

    expect(mode).toBe("downloaded");
    expect(downloadFile).toHaveBeenCalledWith(pdfBlob, "boleta-BOL-007.pdf");
  });

  it("openBoletaDocument cierra la pestaña en blanco y propaga error cuando falla el backend", async () => {
    const preview = createPreviewWindow();

    await expect(
      openBoletaDocument(
        { paymentId: 99, boletaFileUrl: "/uploads/missing.pdf" },
        {
          fetchPaymentBoleta: vi
            .fn()
            .mockRejectedValue(new ApiRequestError("Boleta no encontrada", 404)),
          openWindow: vi.fn().mockReturnValue(preview),
        },
      ),
    ).rejects.toThrow("Boleta no encontrada");

    expect(preview.closeMock).toHaveBeenCalledTimes(1);
  });

  it("openBoletaDocument conserva el comportamiento directo para URLs externas http(s)", async () => {
    const openWindow = vi.fn().mockReturnValue(null);
    const fetchPaymentBoleta = vi.fn();

    const mode = await openBoletaDocument(
      {
        paymentId: 20,
        boletaFileUrl: "https://archivos.ejemplo.cl/boletas/BOL-020.pdf",
      },
      { openWindow, fetchPaymentBoleta },
    );

    expect(mode).toBe("external");
    expect(openWindow).toHaveBeenCalledWith(
      "https://archivos.ejemplo.cl/boletas/BOL-020.pdf",
      "_blank",
      "noopener,noreferrer",
    );
    expect(fetchPaymentBoleta).not.toHaveBeenCalled();
  });

  it("BoletaDownloadButton renderiza botón para archivos locales y enlace <a> para URLs externas", () => {
    const localHtml = renderToStaticMarkup(
      createElement(
        BoletaDownloadButton,
        {
          groupId: 12,
          boletaFileUrl: "/uploads/abc.pdf",
          title: "Boleta SII N° 100",
        },
        "PDF",
      ),
    );
    expect(localHtml).toContain("<button");
    expect(localHtml).toContain('type="button"');
    expect(localHtml).not.toContain("/uploads/abc.pdf");

    const externalHtml = renderToStaticMarkup(
      createElement(
        BoletaDownloadButton,
        {
          groupId: 12,
          boletaFileUrl: "https://archivos.ejemplo.cl/boletas/100.pdf",
        },
        "PDF",
      ),
    );
    expect(externalHtml).toContain("<a");
    expect(externalHtml).toContain(
      'href="https://archivos.ejemplo.cl/boletas/100.pdf"',
    );
    expect(externalHtml).toContain('rel="noopener noreferrer"');
  });

  it("botón de descarga: flujo de éxito transiciona carga y dispara onSuccess sin errores", async () => {
    const loadingStates: boolean[] = [];
    let currentLoading = false;
    let currentError: string | null = "previo";
    const notifyError = vi.fn();
    const onSuccess = vi.fn();
    const onError = vi.fn();

    const ok = await executeBoletaButtonAction(
      { paymentId: 10, boletaFileUrl: "/uploads/boleta.pdf" },
      {
        isLoading: () => currentLoading,
        setLoading: (value) => {
          currentLoading = value;
          loadingStates.push(value);
        },
        setError: (value) => {
          currentError = value;
        },
        notifyError,
        onSuccess,
        onError,
        openBoleta: vi.fn().mockResolvedValue("opened"),
      },
    );

    expect(ok).toBe(true);
    expect(loadingStates).toEqual([true, false]);
    expect(currentError).toBeNull();
    expect(onSuccess).toHaveBeenCalledWith("opened");
    expect(notifyError).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("botón de descarga: flujo de error muestra mensaje claro y restaura estado de carga", async () => {
    const loadingStates: boolean[] = [];
    let currentLoading = false;
    let currentError: string | null = null;
    const notifyError = vi.fn();
    const onSuccess = vi.fn();
    const onError = vi.fn();

    const ok = await executeBoletaButtonAction(
      { paymentId: 10, boletaFileUrl: "/uploads/boleta.pdf" },
      {
        isLoading: () => currentLoading,
        setLoading: (value) => {
          currentLoading = value;
          loadingStates.push(value);
        },
        setError: (value) => {
          currentError = value;
        },
        notifyError,
        onSuccess,
        onError,
        openBoleta: vi
          .fn()
          .mockRejectedValue(new ApiRequestError("No encontrado", 404)),
      },
    );

    expect(ok).toBe(false);
    expect(loadingStates).toEqual([true, false]);
    expect(currentError).toBe("No se encontró el archivo de la boleta.");
    expect(notifyError).toHaveBeenCalledWith(
      "No se encontró el archivo de la boleta.",
    );
    expect(onError).toHaveBeenCalledWith(
      "No se encontró el archivo de la boleta.",
    );
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("botón de descarga: ignora clics repetidos mientras la descarga está en curso", async () => {
    const openBoleta = vi.fn();
    const ok = await executeBoletaButtonAction(
      { groupId: 5, boletaFileUrl: "/uploads/boleta.pdf" },
      {
        isLoading: () => true,
        setLoading: vi.fn(),
        setError: vi.fn(),
        openBoleta,
      },
    );

    expect(ok).toBe(false);
    expect(openBoleta).not.toHaveBeenCalled();
  });
});
