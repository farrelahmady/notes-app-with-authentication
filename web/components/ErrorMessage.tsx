import type { ReactNode, Ref } from "react";

export interface ErrorMessageProps {
  id?: string;
  message?: ReactNode;
  fieldErrors?: Record<string, string>;
  fieldLabels?: Record<string, string>;
  className?: string;
  elementRef?: Ref<HTMLDivElement>;
}

function hasMessageContent(message: ReactNode): boolean {
  return message !== null && message !== undefined && message !== "";
}

/**
 * Komponen presentasi tunggal untuk seluruh pesan error aplikasi. Selalu
 * memakai role="alert" + aria-live="assertive", membungkus teks panjang secara
 * responsif, dan hanya merender teks biasa (React meng-escape HTML). Pesan
 * berasal dari pemetaan aman `lib/errors.ts`; body respons mentah tidak pernah
 * diterima komponen ini.
 */
export function ErrorMessage({
  id,
  message,
  fieldErrors,
  fieldLabels,
  className,
  elementRef,
}: ErrorMessageProps) {
  const entries = fieldErrors
    ? Object.entries(fieldErrors).filter(
        ([field, value]) =>
          field.trim().length > 0 &&
          typeof value === "string" &&
          value.trim().length > 0,
      )
    : [];
  const showMessage = hasMessageContent(message);

  if (!showMessage && entries.length === 0) {
    return null;
  }

  const resolvedClassName =
    className ??
    "w-full min-w-0 break-words rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 [overflow-wrap:anywhere]";

  return (
    <div
      ref={elementRef}
      id={id}
      role="alert"
      aria-live="assertive"
      aria-atomic="true"
      tabIndex={elementRef ? -1 : undefined}
      className={resolvedClassName}
    >
      {showMessage ? (
        <p className="min-w-0 break-words [overflow-wrap:anywhere]">
          {message}
        </p>
      ) : null}
      {entries.length > 0 ? (
        <ul className="flex min-w-0 flex-col gap-1 break-words [overflow-wrap:anywhere]">
          {entries.map(([field, value]) => (
            <li key={field} className="min-w-0 break-words">
              {fieldLabels?.[field] ? (
                <span className="font-medium">{fieldLabels[field]}: </span>
              ) : null}
              <span>{value}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export default ErrorMessage;
