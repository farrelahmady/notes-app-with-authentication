export type LoadingStateVariant = "detail" | "form";

export interface LoadingStateProps {
  label?: string;
  variant?: LoadingStateVariant;
  headingId?: string;
  className?: string;
}

function Slice({ className }: { className: string }) {
  return <div className={`rounded bg-slate-200 ${className}`} />;
}

/**
 * Skeleton loading untuk halaman detail dan form ubah. Label loading terlihat
 * dan diumumkan lewat role="status"/aria-live, sementara placeholder visual
 * disembunyikan dari pembaca layar dengan aria-hidden.
 */
export function LoadingState({
  label = "Memuat catatan...",
  variant = "detail",
  headingId = "note-loading-heading",
  className,
}: LoadingStateProps) {
  const isForm = variant === "form";
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      aria-busy="true"
      className={`flex w-full min-w-0 flex-col gap-4 rounded-lg border border-slate-200 bg-white px-4 py-5 sm:px-6 sm:py-6${
        className ? ` ${className}` : ""
      }`}
    >
      <p id={headingId} className="min-w-0 break-words text-sm text-slate-700">
        {label}
      </p>
      <div
        aria-hidden="true"
        className="flex w-full min-w-0 flex-col gap-4"
      >
        <div className="flex w-full min-w-0 flex-col gap-2">
          <Slice className="h-4 w-24 max-w-full" />
          {isForm ? (
            <Slice className="h-11 w-full" />
          ) : (
            <Slice className="h-8 w-3/4 max-w-full" />
          )}
        </div>
        <div className="flex w-full min-w-0 flex-col gap-2">
          <Slice className="h-4 w-16 max-w-full" />
          {isForm ? (
            <Slice className="h-40 w-full" />
          ) : (
            <>
              <Slice className="h-4 w-full" />
              <Slice className="h-4 w-11/12 max-w-full" />
              <Slice className="h-4 w-5/6 max-w-full" />
              <Slice className="h-4 w-2/3 max-w-full" />
            </>
          )}
        </div>
        <div className="flex w-full min-w-0 flex-col gap-2 sm:flex-row">
          <Slice className="h-11 w-full sm:w-32" />
          {isForm ? <Slice className="h-11 w-full sm:w-24" /> : null}
        </div>
      </div>
    </div>
  );
}

export default LoadingState;
