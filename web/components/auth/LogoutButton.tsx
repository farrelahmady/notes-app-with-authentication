"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  LOGOUT_ERROR_MESSAGE,
  submitLogout,
} from "../../lib/auth/logout-flow.ts";
import { createSubmitGuard } from "../../lib/auth/submit-guard.ts";
import { FormError } from "./FormError.tsx";
import { useSession } from "./SessionProvider.tsx";

export interface LogoutButtonProps {
  className?: string;
}

/**
 * Tombol logout area terproteksi. Selama request kontrol dinonaktifkan dan
 * memakai aria-busy. 2xx atau 401 membersihkan state sesi (konten terproteksi
 * langsung unmount) lalu redirect ke login dengan notice logout berhasil;
 * 5xx/network mempertahankan state dan menampilkan error yang dapat dicoba lagi.
 */
export function LogoutButton({ className }: LogoutButtonProps) {
  const router = useRouter();
  const { clearSession } = useSession();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const guardRef = useRef(createSubmitGuard());

  async function handleLogout() {
    if (loading || guardRef.current.locked) {
      return;
    }
    setError(null);

    await guardRef.current.run(async () => {
      setLoading(true);
      let unmountingAfterSuccess = false;
      try {
        const result = await submitLogout({
          clearSession,
          navigate: (destination) => {
            router.replace(destination);
            router.refresh();
          },
        });
        if (result.kind === "error") {
          setError(result.message);
        } else {
          // Konten terproteksi sudah di-unmount oleh clearSession; biarkan
          // status loading tetap aktif sampai provider melepas komponen ini.
          unmountingAfterSuccess = true;
        }
      } catch {
        setError(LOGOUT_ERROR_MESSAGE);
      } finally {
        if (!unmountingAfterSuccess) {
          setLoading(false);
        }
      }
    });
  }

  return (
    <div
      className={`flex w-full min-w-0 flex-col items-stretch gap-2 sm:w-auto sm:items-end${className ? ` ${className}` : ""}`}
    >
      <button
        type="button"
        onClick={handleLogout}
        disabled={loading}
        aria-busy={loading ? "true" : undefined}
        aria-describedby={error ? "logout-error" : undefined}
        className="inline-flex min-h-[44px] w-full min-w-0 items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
      >
        {loading ? "Keluar…" : "Keluar"}
      </button>
      <FormError
        id="logout-error"
        message={error}
        className="w-full break-words rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 sm:max-w-xs"
      />
    </div>
  );
}

export default LogoutButton;
