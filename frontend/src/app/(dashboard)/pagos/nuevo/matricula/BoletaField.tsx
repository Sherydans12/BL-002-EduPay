"use client";

import { useDropzone } from "react-dropzone";
import { FileText, UploadCloud } from "lucide-react";
import type {
  BoletaChoice,
  DraftField,
  EnrollmentPaymentDraft,
} from "@/lib/enrollment-fee";
import { FieldError, fieldClass } from "./fields";

const CHOICES: Array<{ value: BoletaChoice; label: string }> = [
  { value: "ATTACHED", label: "Adjuntar ahora" },
  { value: "PENDING", label: "Dejar pendiente" },
];

/** Boleta con número y PDF, o pendiente. Un cobro lleva una sola boleta. */
export function BoletaField({
  draft,
  errors,
  studentCount,
  guardianEmail,
  disabled,
  onChange,
}: {
  draft: EnrollmentPaymentDraft;
  errors: Partial<Record<DraftField, string>>;
  studentCount: number;
  guardianEmail: string | null;
  disabled: boolean;
  onChange: (change: Partial<EnrollmentPaymentDraft>) => void;
}) {
  const { getRootProps, getInputProps, isDragActive, fileRejections } =
    useDropzone({
      accept: { "application/pdf": [".pdf"] },
      maxSize: 10 * 1024 * 1024,
      maxFiles: 1,
      disabled,
      onDrop: ([file]) => onChange({ boletaFile: file ?? null }),
    });
  const fileError = fileRejections.length
    ? "Usa un solo PDF de hasta 10 MB."
    : errors.boletaFile;

  return (
    <fieldset className="space-y-3">
      <legend className="mb-2 text-sm font-medium text-[var(--color-text-secondary)]">
        Boleta
      </legend>
      <div className="grid grid-cols-2 gap-2">
        {CHOICES.map(({ value, label }) => (
          <label
            key={value}
            className="flex min-h-11 cursor-pointer items-center justify-center rounded-lg border border-[var(--color-border)] px-3 text-center text-sm text-[var(--color-text-secondary)] has-checked:border-[var(--color-primary)] has-checked:bg-[var(--color-primary)]/15 has-checked:text-white has-focus-visible:outline-2 has-focus-visible:outline-[var(--color-primary)]"
          >
            <input
              type="radio"
              name="boleta-choice"
              value={value}
              checked={draft.boleta === value}
              disabled={disabled}
              onChange={() => onChange({ boleta: value })}
              className="sr-only"
            />
            {label}
          </label>
        ))}
      </div>

      {draft.boleta === "PENDING" ? (
        <p className="text-sm text-[var(--color-text-secondary)]">
          El pago queda registrado. Adjunta la boleta después en Historial Pagos
          → Bandeja de Pendientes.
        </p>
      ) : (
        <>
          <div>
            <label
              htmlFor="enrollment-boleta-number"
              className="mb-1 block text-sm font-medium text-[var(--color-text-secondary)]"
            >
              Número de boleta
            </label>
            <input
              id="enrollment-boleta-number"
              type="text"
              autoComplete="off"
              value={draft.boletaNumber}
              disabled={disabled}
              aria-invalid={Boolean(errors.boletaNumber)}
              aria-describedby={
                errors.boletaNumber ? "enrollment-boleta-number-error" : undefined
              }
              onChange={(event) => onChange({ boletaNumber: event.target.value })}
              className={fieldClass(Boolean(errors.boletaNumber))}
            />
            <FieldError id="enrollment-boleta-number-error">
              {errors.boletaNumber}
            </FieldError>
          </div>
          <div>
            <div
              {...getRootProps({
                role: "button",
                "aria-label": draft.boletaFile
                  ? `Cambiar PDF de la boleta: ${draft.boletaFile.name}`
                  : "Elegir PDF de la boleta",
                "aria-describedby": fileError
                  ? "enrollment-boleta-file-error"
                  : undefined,
              })}
              className={`flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border border-dashed px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-[var(--color-primary)] ${
                fileError
                  ? "border-red-400"
                  : isDragActive
                    ? "border-[var(--color-primary)] bg-[var(--color-primary)]/10"
                    : "border-[var(--color-border)] hover:bg-[var(--color-surface-hover)]"
              }`}
            >
              <input {...getInputProps()} />
              {draft.boletaFile ? (
                <>
                  <FileText aria-hidden className="size-5 shrink-0 text-emerald-300" />
                  <span className="min-w-0 flex-1 truncate text-white">
                    {draft.boletaFile.name}
                  </span>
                  <span className="shrink-0 text-blue-300">Cambiar</span>
                </>
              ) : (
                <>
                  <UploadCloud
                    aria-hidden
                    className="size-5 shrink-0 text-[var(--color-text-secondary)]"
                  />
                  <span className="text-[var(--color-text-secondary)]">
                    Elige o arrastra el PDF (hasta 10 MB)
                  </span>
                </>
              )}
            </div>
            <FieldError id="enrollment-boleta-file-error">{fileError}</FieldError>
          </div>
          <p className="text-sm text-[var(--color-text-secondary)]">
            {studentCount > 1 &&
              `Es una sola boleta para los ${studentCount} alumnos. `}
            {guardianEmail
              ? `Se enviará a ${guardianEmail} al registrar el pago.`
              : "El apoderado no tiene correo: la boleta queda guardada sin enviarse."}
          </p>
        </>
      )}
    </fieldset>
  );
}
