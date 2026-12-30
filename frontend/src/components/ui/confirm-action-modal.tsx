"use client";

import { useId, useState, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Textarea } from "@/components/ui/textarea";

/** Largo mínimo que exige el servidor para un motivo. */
const MIN_REASON = 5;

export type ConfirmActionModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  variant: "default" | "destructive";
  onConfirm: (reason: string) => void | Promise<void>;
  /** Pregunta que se debe responder para confirmar; queda en el registro. */
  reasonLabel?: string;
  reasonPlaceholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  isLoading?: boolean;
};

export function ConfirmActionModal({
  open,
  onOpenChange,
  title,
  description,
  variant,
  onConfirm,
  confirmLabel = "Confirmar",
  cancelLabel = "Cancelar",
  isLoading = false,
  reasonLabel,
  reasonPlaceholder,
}: ConfirmActionModalProps) {
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const missingReason =
    Boolean(reasonLabel) && reason.trim().length < MIN_REASON;

  // Cada apertura empieza con el motivo en blanco.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) setReason("");
  }

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-[var(--color-text-secondary)]">
            {description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {reasonLabel && (
          <div className="space-y-1.5">
            <label
              htmlFor={reasonId}
              className="block text-sm font-medium text-white"
            >
              {reasonLabel}
            </label>
            <Textarea
              id={reasonId}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={reasonPlaceholder}
              maxLength={500}
              rows={3}
              required
              aria-describedby={`${reasonId}-help`}
              className="text-white"
            />
            <p
              id={`${reasonId}-help`}
              className="text-xs text-[var(--color-text-secondary)]"
            >
              Obligatorio, al menos {MIN_REASON} letras. Queda guardado con tu
              nombre y la fecha.
            </p>
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel
            disabled={isLoading}
            className="border-[var(--color-border)] bg-transparent text-white hover:bg-[var(--color-surface-hover)]"
          >
            {cancelLabel}
          </AlertDialogCancel>
          <AlertDialogAction
            type="button"
            variant={variant}
            disabled={isLoading || missingReason}
            onClick={() => void onConfirm(reason.trim())}
            className={
              variant === "destructive"
                ? "border-0 bg-red-600 text-white hover:bg-red-700"
                : "bg-[var(--color-primary)] text-white hover:bg-[var(--color-primary-hover)]"
            }
          >
            {isLoading ? "Procesando..." : confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
