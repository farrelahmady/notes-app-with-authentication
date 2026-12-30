import type { ReactNode, Ref } from "react";

export type NoticeTone = "info" | "success" | "warning" | "error";

export interface NoticeBannerProps {
  children: ReactNode;
  tone?: NoticeTone;
  role?: "status" | "alert";
  className?: string;
  id?: string;
  tabIndex?: number;
  bannerRef?: Ref<HTMLDivElement>;
}

const TONE_CLASSES: Record<NoticeTone, string> = {
  info: "border-slate-200 bg-slate-50 text-slate-800",
  success: "border-emerald-200 bg-emerald-50 text-emerald-900",
  warning: "border-amber-200 bg-amber-50 text-amber-900",
  error: "border-red-200 bg-red-50 text-red-900",
};

/**
 * Banner notice/informasi auth. Informasi netral memakai role="status",
 * peringatan/kegagalan sesi memakai role="alert".
 */
export function NoticeBanner({
  children,
  tone = "info",
  role,
  className,
  id,
  tabIndex,
  bannerRef,
}: NoticeBannerProps) {
  const resolvedRole =
    role ?? (tone === "warning" || tone === "error" ? "alert" : "status");
  return (
    <div
      ref={bannerRef}
      id={id}
      role={resolvedRole}
      aria-live={resolvedRole === "alert" ? "assertive" : "polite"}
      aria-atomic="true"
      tabIndex={tabIndex}
      className={`w-full min-w-0 break-words rounded-md border px-3 py-2 text-sm ${TONE_CLASSES[tone]}${className ? ` ${className}` : ""}`}
    >
      {children}
    </div>
  );
}

export default NoticeBanner;
