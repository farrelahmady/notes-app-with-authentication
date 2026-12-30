import Link from "next/link";
import { ErrorMessage } from "../ErrorMessage.tsx";
import { StatePanel } from "./StatePanel.tsx";

export interface ErrorStateProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  onBack?: () => void;
  backHref?: string;
  backLabel?: string;
  headingId?: string;
  className?: string;
}

const PRIMARY_BUTTON_CLASS =
  "inline-flex min-h-[44px] w-full min-w-0 items-center justify-center rounded-md bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 sm:w-auto";

const SECONDARY_BUTTON_CLASS =
  "inline-flex min-h-[44px] w-full min-w-0 items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 sm:w-auto";

/**
 * State error aman untuk kegagalan 5xx/jaringan. Pesan berasal dari pemetaan
 * helper (bukan detail internal server). Operasi baca dapat menyediakan aksi
 * Coba lagi; operasi tulis cukup menyediakan Kembali tanpa retry otomatis.
 */
export function ErrorState({
  title = "Terjadi kesalahan",
  message,
  onRetry,
  retryLabel = "Coba lagi",
  onBack,
  backHref = "/notes",
  backLabel = "Kembali",
  headingId = "note-error-heading",
  className,
}: ErrorStateProps) {
  return (
    <div className={`w-full min-w-0${className ? ` ${className}` : ""}`}>
      <StatePanel
        tone="alert"
        title={title}
        headingId={headingId}
        actions={
          <>
            {onRetry ? (
              <button
                type="button"
                onClick={onRetry}
                className={PRIMARY_BUTTON_CLASS}
              >
                {retryLabel}
              </button>
            ) : null}
            {onBack ? (
              <button
                type="button"
                onClick={onBack}
                className={SECONDARY_BUTTON_CLASS}
              >
                {backLabel}
              </button>
            ) : (
              <Link href={backHref} className={SECONDARY_BUTTON_CLASS}>
                {backLabel}
              </Link>
            )}
          </>
        }
      >
        <ErrorMessage
          message={message}
          className="min-w-0 break-words text-sm text-red-800 [overflow-wrap:anywhere]"
        />
      </StatePanel>
    </div>
  );
}

export default ErrorState;
