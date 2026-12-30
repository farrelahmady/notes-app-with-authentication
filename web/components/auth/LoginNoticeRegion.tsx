"use client";

import { useEffect, useRef } from "react";
import { NoticeBanner, type NoticeTone } from "./NoticeBanner.tsx";

export interface LoginNoticeRegionProps {
  id?: string;
  message: string;
  tone?: NoticeTone;
  role?: "status" | "alert";
  autoFocus?: boolean;
}

/**
 * Banner notice login. Notice peringatan (mis. reason=expired) memindahkan
 * fokus ke banner yang dapat difokuskan agar pembaca layar dan pengguna
 * keyboard langsung menerima konteks sesi berakhir; form tetap dapat dipakai.
 */
export function LoginNoticeRegion({
  id,
  message,
  tone = "info",
  role,
  autoFocus = false,
}: LoginNoticeRegionProps) {
  const bannerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (autoFocus) {
      bannerRef.current?.focus();
    }
  }, [autoFocus, message]);

  return (
    <NoticeBanner
      id={id}
      bannerRef={bannerRef}
      tabIndex={autoFocus ? -1 : undefined}
      tone={tone}
      role={role}
      className={
        autoFocus
          ? "focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2"
          : undefined
      }
    >
      {message}
    </NoticeBanner>
  );
}

export default LoginNoticeRegion;
