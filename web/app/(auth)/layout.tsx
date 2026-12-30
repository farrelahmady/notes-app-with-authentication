import type { ReactNode } from "react";

/**
 * Shell visual untuk route auth (/register, /login): kartu terpusat max-width
 * ~28rem, padding fluid, latar netral, dan scroll aman tanpa horizontal
 * overflow pada viewport 320px maupun layar pendek.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh w-full flex-col items-center justify-center overflow-x-hidden overflow-y-auto bg-slate-50 px-4 py-6 sm:px-6 sm:py-10">
      <main className="w-full min-w-0 max-w-md rounded-2xl border border-slate-200 bg-white px-5 py-6 shadow-sm sm:px-8 sm:py-8">
        {children}
      </main>
    </div>
  );
}
