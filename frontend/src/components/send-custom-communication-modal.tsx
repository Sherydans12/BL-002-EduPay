"use client";

import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelectField } from "@/components/ui/dropdown-chevron";
import {
  academicYearsApi,
  ApiRequestError,
  communicationsApi,
  type AcademicYear,
  type AcademicYearCommunicationAudience,
  type Course,
  type Student,
} from "@/lib/api";
import { useActiveTenantId } from "@/lib/tenant-store";
import { fetchAllCourses } from "@/lib/fetch-all-pages";
import { fetchStudentsForCourse, searchStudents } from "@/lib/person-search";
import { PersonSearchPicker } from "@/components/person-search-picker";
import { toast } from "sonner";
import { CalendarDays, Mail, Send, Sparkles, User, Users } from "lucide-react";

interface SendCustomCommunicationModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSent?: () => void;
  onViewHistory?: (subject: string) => void;
}

function emailCount(count: number) {
  return `${count} ${count === 1 ? "correo" : "correos"}`;
}

const annualSendErrors: Readonly<Record<string, string>> = {
  ACADEMIC_YEAR_MAIL_DISABLED:
    "El envío de correos está desactivado. Revisa la configuración de Comunicaciones.",
  ACADEMIC_YEAR_MAIL_QUOTA:
    "El proveedor alcanzó su cuota de correos. Puedes continuar este envío cuando vuelva a tener capacidad.",
  ACADEMIC_YEAR_MAIL_REJECTED:
    "Resend rechazó este lote. Revisa la configuración y el estado del proveedor antes de reintentar.",
  ACADEMIC_YEAR_MAIL_UNCONFIRMED:
    "El proveedor todavía no confirmó el último lote. Puedes reintentar desde aquí.",
};

export function SendCustomCommunicationModal({
  open,
  onOpenChange,
  onSent,
  onViewHistory,
}: SendCustomCommunicationModalProps) {
  const [courses, setCourses] = useState<Course[]>([]);
  // Individual mode searches the server; course mode loads that course
  // only when sending.
  const [selectedStudent, setSelectedStudent] = useState<Student | null>(null);
  const [targetType, setTargetType] = useState<
    "individual" | "course" | "year"
  >("individual");
  const [selectedCourseId, setSelectedCourseId] = useState<string>("");
  const [selectedStudentId, setSelectedStudentId] = useState<string>("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [loadingData, setLoadingData] = useState(false);
  const tenantId = useActiveTenantId();
  const [years, setYears] = useState<AcademicYear[]>([]);
  const [yearId, setYearId] = useState("");
  const [audience, setAudience] =
    useState<AcademicYearCommunicationAudience | null>(null);
  const [loadingAudience, setLoadingAudience] = useState(false);
  const [audienceError, setAudienceError] = useState("");
  const [reloadAudience, setReloadAudience] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const [batchStarted, setBatchStarted] = useState(false);
  const [batchError, setBatchError] = useState("");
  const [confirmedCount, setConfirmedCount] = useState<number>();
  const [batchProgress, setBatchProgress] = useState({
    offset: 0,
    sent: 0,
    previous: 0,
  });

  useEffect(() => {
    if (!open || targetType !== "year") return;

    let cancelled = false;
    async function loadYears() {
      try {
        const data = await academicYearsApi.getAll();
        if (cancelled) return;
        setYears(data);
        if (!data.length)
          setAudienceError("No hay años académicos disponibles.");
      } catch {
        if (!cancelled)
          setAudienceError("No se pudieron cargar los años académicos.");
      }
    }

    void loadYears();
    return () => {
      cancelled = true;
    };
  }, [open, targetType, tenantId]);

  useEffect(() => {
    if (!open || targetType !== "year" || !yearId) return;

    let cancelled = false;
    communicationsApi
      .getAcademicYearAudience(Number(yearId))
      .then((data) => {
        if (!cancelled) setAudience(data);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setAudienceError(
            error instanceof Error
              ? error.message
              : "No se pudieron consultar los destinatarios.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingAudience(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, targetType, yearId, reloadAudience, tenantId]);

  useEffect(() => {
    if (!open || targetType !== "course") return;

    let cancelled = false;
    setLoadingData(true);

    fetchAllCourses()
      .then((coursesData) => {
        if (!cancelled) setCourses(coursesData);
      })
      .catch(() => {
        if (!cancelled) toast.error("Error al cargar la lista de cursos");
      })
      .finally(() => {
        if (!cancelled) setLoadingData(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, targetType]);

  function clearYearReview() {
    setAudience(null);
    setLoadingAudience(false);
    setAudienceError("");
    setReviewing(false);
    setBatchStarted(false);
    setBatchError("");
    setConfirmedCount(undefined);
    setBatchProgress({ offset: 0, sent: 0, previous: 0 });
  }

  function changeTarget(target: typeof targetType) {
    if (target === targetType) return;
    clearYearReview();
    setYears([]);
    setYearId("");
    setTargetType(target);
  }

  function closeComposer() {
    if (sending) return;
    clearYearReview();
    setYears([]);
    setYearId("");
    onOpenChange(false);
  }

  // When student selection changes in individual mode
  const handleStudentSelect = (student: Student) => {
    setSelectedStudent(student);
    setSelectedStudentId(String(student.id));
    const guardian = student.guardian;
    if (guardian?.email) {
      setRecipientEmail(guardian.email);
      setRecipientName(guardian.name);
    } else {
      setRecipientEmail("");
      setRecipientName(student.name);
    }
  };

  const handleSend = async () => {
    if (!subject.trim() || !message.trim()) {
      toast.error("Por favor completa el asunto y el mensaje");
      return;
    }

    if (targetType === "year" && (!audience?.deliverable || !yearId)) return;
    if (targetType === "year" && !reviewing) {
      setReviewing(true);
      return;
    }

    setSending(true);
    try {
      if (targetType === "individual") {
        if (!recipientEmail.trim()) {
          toast.error("El destinatario no tiene un correo válido");
          setSending(false);
          return;
        }

        await communicationsApi.sendCustom({
          recipientEmail: recipientEmail.trim(),
          recipientName: recipientName.trim() || undefined,
          subject: subject.trim(),
          message: message.trim(),
          studentId: selectedStudentId ? Number(selectedStudentId) : undefined,
        });

        toast.success("Comunicación enviada exitosamente");
      } else if (targetType === "year" && audience) {
        setBatchStarted(true);
        setBatchError("");
        setConfirmedCount(undefined);
        let progress = batchProgress;
        while (progress.offset < audience.deliverable) {
          const batch = await communicationsApi.sendAcademicYearBatch(
            Number(yearId),
            {
              subject: subject.trim(),
              message: message.trim(),
              audienceVersion: audience.version,
              offset: progress.offset,
            },
          );
          if (batch.blocked) {
            setConfirmedCount(progress.offset + batch.previouslySent);
            setBatchError(
              `Pendientes en el último lote · ${emailCount(batch.blocked.count)}. ${annualSendErrors[batch.blocked.code] ?? "El proveedor detuvo el envío."}`,
            );
            onSent?.();
            return;
          }
          progress = {
            offset: batch.nextOffset,
            sent: progress.sent + batch.sent,
            previous: progress.previous + batch.previouslySent,
          };
          setBatchProgress(progress);
        }
        toast.success(
          `Envío completado · Enviados ahora ${progress.sent}${progress.previous ? ` · Ya registrados ${progress.previous}` : ""}`,
        );
      } else {
        // Broadcast to course
        let targetStudents: Student[];
        try {
          targetStudents = await fetchStudentsForCourse(
            Number(selectedCourseId),
          );
        } catch {
          toast.error("No se pudo cargar la lista de alumnos del curso");
          setSending(false);
          return;
        }
        const validRecipients = targetStudents.filter(
          (s) => s.guardian?.email && s.guardian.email.trim().length > 0,
        );

        if (validRecipients.length === 0) {
          toast.error(
            "No se encontraron apoderados con correo en el curso seleccionado",
          );
          setSending(false);
          return;
        }

        let sentCount = 0;
        for (const student of validRecipients) {
          try {
            await communicationsApi.sendCustom({
              recipientEmail: student.guardian!.email!.trim(),
              recipientName: student.guardian!.name,
              subject: subject.trim(),
              message: message.trim(),
              studentId: student.id,
              courseId: student.courseId ?? undefined,
            });
            sentCount++;
          } catch {
            // continue loop
          }
        }

        toast.success(`Comunicado enviado a ${sentCount} apoderados`);
      }

      onOpenChange(false);
      clearYearReview();
      setYearId("");
      // Reset form
      setSubject("");
      setMessage("");
      setSelectedStudentId("");
      setSelectedStudent(null);
      setSelectedCourseId("");
      setRecipientEmail("");
      setRecipientName("");
      onSent?.();
    } catch (error: unknown) {
      const explanation =
        error instanceof Error
          ? error.message
          : "Error al enviar la comunicación";
      if (targetType === "year") {
        const code = error instanceof ApiRequestError ? error.code : undefined;
        if (error instanceof ApiRequestError && error.status === 409) {
          setAudience(null);
          setBatchError(explanation);
        } else {
          setBatchError(
            (code && annualSendErrors[code]) ||
              "Se interrumpió la confirmación del envío. Puedes consultar el historial y reintentar este mismo comunicado.",
          );
          if (audience) {
            try {
              const result = await communicationsApi.getAcademicYearProgress(
                Number(yearId),
                {
                  subject: subject.trim(),
                  message: message.trim(),
                  audienceVersion: audience.version,
                },
              );
              setConfirmedCount(result.confirmed);
            } catch {
              // Keep the last confirmed progress when the API is unavailable.
            }
          }
        }
        onSent?.();
      } else {
        toast.error(explanation);
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : closeComposer())}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <span className="flex size-9 items-center justify-center rounded-xl bg-blue-500/15 text-blue-400">
              <Mail className="size-5" />
            </span>
            <div>
              <DialogTitle className="text-xl font-bold text-white">
                Redactar Nueva Comunicación
              </DialogTitle>
              <DialogDescription className="text-xs text-[var(--color-text-secondary)]">
                Envía un aviso oficial a un apoderado, un curso o un año
                académico completo.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <fieldset
          disabled={sending || reviewing}
          hidden={reviewing}
          className="min-w-0 space-y-4 pt-2"
        >
          {/* Target type selection */}
          <div
            className="grid gap-2 sm:grid-cols-3"
            role="group"
            aria-label="Destinatarios"
          >
            <button
              type="button"
              aria-pressed={targetType === "individual"}
              onClick={() => changeTarget("individual")}
              className={`flex items-center justify-center gap-2 rounded-xl border p-3 text-sm font-medium transition-all ${
                targetType === "individual"
                  ? "border-[var(--color-primary)] bg-[var(--color-primary)]/15 text-white"
                  : "border-[var(--color-border)] bg-[var(--color-bg)]/40 text-[var(--color-text-muted)] hover:text-white"
              }`}
            >
              <User className="size-4 text-[var(--color-primary)]" />
              Individual
            </button>
            <button
              type="button"
              aria-pressed={targetType === "course"}
              onClick={() => changeTarget("course")}
              className={`flex items-center justify-center gap-2 rounded-xl border p-3 text-sm font-medium transition-all ${
                targetType === "course"
                  ? "border-[var(--color-primary)] bg-[var(--color-primary)]/15 text-white"
                  : "border-[var(--color-border)] bg-[var(--color-bg)]/40 text-[var(--color-text-muted)] hover:text-white"
              }`}
            >
              <Users className="size-4 text-violet-400" />
              Por curso
            </button>
            <button
              type="button"
              aria-pressed={targetType === "year"}
              onClick={() => changeTarget("year")}
              className={`flex items-center justify-center gap-2 rounded-xl border p-3 text-sm font-medium transition-colors ${
                targetType === "year"
                  ? "border-[var(--color-primary)] bg-[var(--color-primary)]/15 text-white"
                  : "border-[var(--color-border)] bg-[var(--color-bg)]/40 text-[var(--color-text-muted)] hover:text-white"
              }`}
            >
              <CalendarDays className="size-4 text-[var(--color-primary)]" />
              Año completo
            </button>
          </div>

          {targetType === "individual" ? (
            <div className="space-y-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)]/60 p-4">
              <div>
                <label
                  htmlFor="communication-student"
                  className="block text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]"
                >
                  Seleccionar Alumno
                </label>
                <div className="mt-1.5">
                  <PersonSearchPicker
                    id="communication-student"
                    selectedLabel={
                      selectedStudent
                        ? `${selectedStudent.name}${selectedStudent.course?.name ? ` (${selectedStudent.course.name})` : ""}`
                        : null
                    }
                    placeholder="Selecciona un alumno..."
                    searchPlaceholder="Buscar alumno por nombre o RUT..."
                    searchAriaLabel="Buscar alumno por nombre o RUT"
                    search={searchStudents}
                    renderItem={(s) => (
                      <div className="flex flex-col">
                        <span>{s.name}</span>
                        <span className="text-xs text-[var(--color-text-muted)]">
                          {s.course?.name ?? "Sin curso"}
                          {s.guardian?.name
                            ? ` · Apod: ${s.guardian.name}`
                            : ""}
                        </span>
                      </div>
                    )}
                    onSelect={handleStudentSelect}
                    triggerClassName="h-10 w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3 text-left text-sm text-white flex items-center gap-2"
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[var(--color-text-muted)]">
                    Nombre Destinatario
                  </label>
                  <Input
                    value={recipientName}
                    onChange={(e) => setRecipientName(e.target.value)}
                    placeholder="Nombre del apoderado"
                    className="mt-1 h-9 border-[var(--color-border)] bg-[var(--color-surface)] text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--color-text-muted)]">
                    Email Destinatario *
                  </label>
                  <Input
                    type="email"
                    value={recipientEmail}
                    onChange={(e) => setRecipientEmail(e.target.value)}
                    placeholder="correo@ejemplo.cl"
                    className="mt-1 h-9 border-[var(--color-border)] bg-[var(--color-surface)] text-white"
                  />
                </div>
              </div>
            </div>
          ) : targetType === "course" ? (
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)]/60 p-4">
              <label className="block text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
                Seleccionar Curso Destino
              </label>
              <NativeSelectField>
                <select
                  value={selectedCourseId}
                  onChange={(e) => setSelectedCourseId(e.target.value)}
                  disabled={loadingData}
                  className="mt-1.5 h-10 w-full rounded-xl border-[var(--color-border)] bg-[var(--color-surface)] text-sm text-white"
                >
                  <option value="">Selecciona un curso</option>
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </NativeSelectField>
              <p className="mt-2 text-xs text-[var(--color-text-muted)]">
                Se enviará una copia individual a los apoderados con correo del
                curso elegido.
              </p>
            </div>
          ) : (
            <div className="space-y-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)]/60 p-4">
              <label
                htmlFor="communication-year"
                className="block text-sm font-semibold text-white"
              >
                Año académico
              </label>
              <NativeSelectField>
                <select
                  id="communication-year"
                  value={yearId}
                  disabled={!years.length}
                  onChange={(event) => {
                    clearYearReview();
                    setLoadingAudience(Boolean(event.target.value));
                    setYearId(event.target.value);
                  }}
                  className="h-10 w-full rounded-xl border-[var(--color-border)] bg-[var(--color-surface)] text-sm text-white"
                >
                  <option value="">
                    {years.length || audienceError
                      ? "Selecciona el año de las matrículas"
                      : "Cargando años académicos…"}
                  </option>
                  {years.map((year) => (
                    <option key={year.id} value={year.id}>
                      {year.label}
                    </option>
                  ))}
                </select>
              </NativeSelectField>
              {loadingAudience && !audience && yearId && (
                <p
                  role="status"
                  className="text-sm text-[var(--color-text-muted)]"
                >
                  Consultando apoderados…
                </p>
              )}
              {audienceError && (
                <p role="alert" className="text-sm text-rose-300">
                  {audienceError}
                  {yearId && (
                    <button
                      type="button"
                      className="ml-2 underline"
                      onClick={() => {
                        setAudienceError("");
                        setLoadingAudience(true);
                        setReloadAudience((value) => value + 1);
                      }}
                    >
                      Reintentar
                    </button>
                  )}
                </p>
              )}
              {audience && (
                <div
                  aria-live="polite"
                  className="space-y-1 text-sm text-[var(--color-text-secondary)]"
                >
                  <p>
                    Correos únicos para enviar{" "}
                    <strong className="text-white">
                      · {audience.deliverable}
                    </strong>
                  </p>
                  <p>
                    Apoderados titulares del año {audience.label} ·{" "}
                    {audience.totalGuardians}
                  </p>
                  {audience.withoutEmail > 0 && (
                    <p className="text-amber-200">
                      Apoderados excluidos por correo ausente o inválido ·{" "}
                      {audience.withoutEmail}
                    </p>
                  )}
                  {audience.sharedEmail > 0 && (
                    <p>
                      Direcciones repetidas agrupadas · {audience.sharedEmail}
                    </p>
                  )}
                  <p>
                    Se envía una copia privada a cada correo, aunque esté
                    asociado a más de un estudiante.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Subject & Message */}
          <div className="space-y-3">
            <div>
              <label
                htmlFor="communication-subject"
                className="block text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]"
              >
                Asunto del Correo *
              </label>
              <Input
                id="communication-subject"
                maxLength={200}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Ej: Información sobre proceso de regularización..."
                className="mt-1.5 h-10 border-[var(--color-border)] bg-[var(--color-bg)] text-white"
              />
            </div>

            <div>
              <div className="flex items-center justify-between">
                <label
                  htmlFor="communication-message"
                  className="block text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]"
                >
                  Mensaje / Contenido *
                </label>
                <span className="text-[11px] text-[var(--color-text-muted)]">
                  Formato texto con saltos de línea
                </span>
              </div>
              <Textarea
                id="communication-message"
                rows={5}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Escribe el mensaje formal para el apoderado..."
                className="mt-1.5 resize-none border-[var(--color-border)] bg-[var(--color-bg)] text-white"
              />
            </div>
          </div>
        </fieldset>

        {/* Live Preview Box */}
        {reviewing && audience && (
          <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)]/60 p-4 text-sm">
            <p className="font-semibold text-white">
              Apoderados titulares del año {audience.label}
            </p>
            <p className="mt-1 text-[var(--color-text-secondary)]">
              Una copia individual para cada dirección ·{" "}
              {emailCount(audience.deliverable)}
            </p>
            {audience.withoutEmail > 0 && (
              <p className="mt-1 text-amber-200">
                Apoderados excluidos por correo ausente o inválido ·{" "}
                {audience.withoutEmail}
              </p>
            )}
          </div>
        )}
        {subject.trim() || message.trim() ? (
          <div className="rounded-xl border border-blue-500/20 bg-blue-500/5 p-4 text-sm text-blue-100">
            <p className="flex items-center gap-1.5 font-semibold text-blue-300">
              <Sparkles className="size-3.5" />
              {reviewing ? "Revisa el mensaje antes de enviar" : "Vista previa"}
            </p>
            <p className="mt-2 font-medium text-white">
              Asunto: {subject.trim() || "Sin asunto"}
            </p>
            <p
              className={`mt-1 whitespace-pre-wrap break-words text-[var(--color-text-secondary)] ${reviewing ? "max-h-[32dvh] overflow-y-auto" : "line-clamp-3"}`}
            >
              {message.trim() || "Escribe un mensaje para previsualizarlo..."}
            </p>
          </div>
        ) : null}
        {batchStarted && audience && (
          <p
            role="status"
            className="text-sm text-[var(--color-text-secondary)]"
          >
            Aceptados por Resend · {confirmedCount ?? batchProgress.offset} de{" "}
            {audience.deliverable}.
            {sending &&
              " Mantén esta ventana abierta mientras se completa el envío."}
          </p>
        )}
        {batchError && (
          <div className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
            <p role="alert" className="text-amber-100">
              {batchError}
            </p>
            {onViewHistory && (
              <button
                type="button"
                disabled={sending}
                onClick={() => {
                  closeComposer();
                  onViewHistory(subject.trim());
                }}
                className="font-semibold text-white underline underline-offset-2 disabled:opacity-50"
              >
                Ver historial de este comunicado
              </button>
            )}
          </div>
        )}

        <DialogFooter className="mt-4 gap-2">
          <button
            type="button"
            disabled={sending}
            onClick={() =>
              reviewing && !batchStarted ? setReviewing(false) : closeComposer()
            }
            className="rounded-xl border border-[var(--color-border)] px-4 py-2 text-sm text-[var(--color-text-secondary)] hover:text-white"
          >
            {reviewing && !batchStarted
              ? "Editar mensaje"
              : batchStarted
                ? "Cerrar"
                : "Cancelar"}
          </button>
          {batchStarted && !audience && !sending ? (
            <button
              type="button"
              onClick={() => {
                clearYearReview();
                setLoadingAudience(true);
                setReloadAudience((value) => value + 1);
              }}
              className="rounded-xl bg-[var(--color-primary)] px-5 py-2 text-sm font-semibold text-white"
            >
              Actualizar destinatarios
            </button>
          ) : (
            <button
              type="button"
              disabled={
                sending ||
                !subject.trim() ||
                !message.trim() ||
                (targetType === "year" && !audience?.deliverable) ||
                (targetType === "course" && !selectedCourseId)
              }
              onClick={handleSend}
              className="inline-flex items-center gap-2 rounded-xl bg-[var(--color-primary)] px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
            >
              <Send className="size-4" />
              {sending
                ? "Enviando…"
                : targetType !== "year"
                  ? "Enviar comunicación"
                  : batchError
                    ? "Reintentar envío"
                    : reviewing
                      ? "Enviar a todos"
                      : "Revisar envío"}
            </button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
