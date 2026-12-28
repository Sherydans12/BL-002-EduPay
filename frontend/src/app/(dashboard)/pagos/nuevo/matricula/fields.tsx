import type { ReactNode } from "react";

export function fieldClass(invalid: boolean) {
  return `min-h-11 w-full rounded-lg border bg-[var(--color-bg)] px-3 text-base text-white outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] disabled:opacity-60 sm:text-sm ${
    invalid ? "border-red-400" : "border-[var(--color-border)]"
  }`;
}

export function FieldError({
  id,
  children,
}: {
  id: string;
  children?: ReactNode;
}) {
  if (!children) return null;
  return (
    <p id={id} className="mt-1 text-sm text-red-300">
      {children}
    </p>
  );
}
