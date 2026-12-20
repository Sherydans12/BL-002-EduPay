"use client";

import { useState, type MouseEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { isExternalBoletaUrl } from "@/lib/api";
import {
  getBoletaErrorMessage,
  openBoletaDocument,
  type BoletaDownloadTarget,
  type BoletaOpenResult,
} from "@/lib/boleta-download";

export type BoletaButtonRenderState = {
  loading: boolean;
  error: string | null;
};

export type BoletaDownloadButtonProps = {
  paymentId?: number | null;
  groupId?: number | null;
  boletaFileUrl?: string | null;
  boletaNumber?: string | null;
  className?: string;
  title?: string;
  ariaLabel?: string;
  stopPropagation?: boolean;
  children?: ReactNode | ((state: BoletaButtonRenderState) => ReactNode);
  onSuccess?: (result: BoletaOpenResult) => void;
  onError?: (message: string) => void;
  openBoleta?: typeof openBoletaDocument;
};

export type BoletaClickLifecycle = {
  isLoading: () => boolean;
  setLoading: (value: boolean) => void;
  setError: (value: string | null) => void;
  notifyError?: (message: string) => void;
  onSuccess?: (result: BoletaOpenResult) => void;
  onError?: (message: string) => void;
  openBoleta?: typeof openBoletaDocument;
};

export async function executeBoletaButtonAction(
  target: BoletaDownloadTarget,
  lifecycle: BoletaClickLifecycle,
): Promise<boolean> {
  if (lifecycle.isLoading()) return false;

  const openBoleta = lifecycle.openBoleta ?? openBoletaDocument;
  const notifyError = lifecycle.notifyError ?? ((msg: string) => toast.error(msg));

  lifecycle.setLoading(true);
  lifecycle.setError(null);

  try {
    const result = await openBoleta(target);
    lifecycle.onSuccess?.(result);
    return true;
  } catch (err) {
    const message = getBoletaErrorMessage(err);
    lifecycle.setError(message);
    notifyError(message);
    lifecycle.onError?.(message);
    return false;
  } finally {
    lifecycle.setLoading(false);
  }
}

export function BoletaDownloadButton({
  paymentId,
  groupId,
  boletaFileUrl,
  boletaNumber,
  className,
  title,
  ariaLabel,
  stopPropagation = false,
  children,
  onSuccess,
  onError,
  openBoleta = openBoletaDocument,
}: BoletaDownloadButtonProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const renderContent = () =>
    typeof children === "function" ? children({ loading, error }) : children;

  if (isExternalBoletaUrl(boletaFileUrl)) {
    return (
      <a
        href={boletaFileUrl!.trim()}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => {
          if (stopPropagation) e.stopPropagation();
        }}
        className={className}
        title={title}
        aria-label={ariaLabel}
      >
        {renderContent()}
      </a>
    );
  }

  const handleClick = async (e: MouseEvent<HTMLButtonElement>) => {
    if (stopPropagation) e.stopPropagation();

    await executeBoletaButtonAction(
      { paymentId, groupId, boletaFileUrl, boletaNumber },
      {
        isLoading: () => loading,
        setLoading,
        setError,
        onSuccess,
        onError,
        openBoleta,
      },
    );
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={loading}
      aria-busy={loading || undefined}
      aria-label={ariaLabel}
      title={error ?? title}
      className={className}
    >
      {renderContent()}
    </button>
  );
}
