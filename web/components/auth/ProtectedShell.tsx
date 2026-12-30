"use client";

import type { ReactNode } from "react";
import { LogoutButton } from "./LogoutButton.tsx";
import { useSession } from "./SessionProvider.tsx";

export interface ProtectedShellProps {
  children?: ReactNode;
}

/**
 * Shell area terproteksi responsif: header berisi identitas aplikasi, email
 * pengguna yang dapat membungkus tanpa overflow, dan kontrol logout; main
 * berisi placeholder area catatan (CRUD belum termasuk cakupan). Konten hanya
 * dirender saat user tersedia di SessionProvider.
 */
export function ProtectedShell({ children }: ProtectedShellProps) {
  const { user } = useSession();
  if (!user) {
    return null;
  }

  return (
    <div className="flex min-h-dvh w-full min-w-0 flex-col overflow-x-hidden bg-slate-50">
      <header className="w-full min-w-0 border-b border-slate-200 bg-white">
        <div className="mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="break-words text-base font-semibold tracking-tight text-slate-900">
              Catatan
            </span>
            <p className="min-w-0 break-all text-sm text-slate-600">
              {user.email}
            </p>
          </div>
          <LogoutButton className="sm:w-auto" />
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-5xl min-w-0 flex-1 flex-col gap-4 px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
        {children ?? (
          <section
            aria-labelledby="notes-placeholder-heading"
            className="flex w-full min-w-0 flex-col gap-2 rounded-lg border border-slate-200 bg-white px-4 py-5 sm:px-6 sm:py-6"
          >
            <h1
              id="notes-placeholder-heading"
              className="break-words text-xl font-semibold tracking-tight text-slate-900"
            >
              Catatan Anda
            </h1>
            <p className="break-words text-sm text-slate-600">
              Area catatan akan tersedia di sini.
            </p>
          </section>
        )}
      </main>
    </div>
  );
}

export default ProtectedShell;
