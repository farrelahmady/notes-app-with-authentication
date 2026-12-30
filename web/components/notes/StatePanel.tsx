import type { ReactNode } from "react";

export interface StatePanelProps {
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  tone?: "neutral" | "alert";
  headingId?: string;
  className?: string;
}

/**
 * Panel state tunggal untuk kosong, hasil pencarian kosong, dan error.
 * Hanya satu panel yang dirender oleh region hasil sehingga state tidak
 * pernah bercampur dengan daftar catatan.
 */
export function StatePanel({
  title,
  children,
  actions,
  tone = "neutral",
  headingId,
  className,
}: StatePanelProps) {
  const isAlert = tone === "alert";
  return (
    <div
      role={isAlert ? "alert" : undefined}
      aria-live={isAlert ? "assertive" : undefined}
      className={`flex w-full min-w-0 flex-col gap-3 rounded-lg border px-4 py-5 sm:px-6 sm:py-6 ${
        isAlert
          ? "border-red-200 bg-red-50"
          : "border-slate-200 bg-white"
      }${className ? ` ${className}` : ""}`}
    >
      <h2
        id={headingId}
        className={`min-w-0 break-words text-lg font-semibold tracking-tight [overflow-wrap:anywhere] ${
          isAlert ? "text-red-900" : "text-slate-900"
        }`}
      >
        {title}
      </h2>
      {children ? (
        <div
          className={`min-w-0 break-words text-sm ${
            isAlert ? "text-red-800" : "text-slate-700"
          }`}
        >
          {children}
        </div>
      ) : null}
      {actions ? (
        <div className="flex w-full min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap">
          {actions}
        </div>
      ) : null}
    </div>
  );
}

export default StatePanel;
