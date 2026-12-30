import { Suspense, type ReactNode } from "react";
import { unstable_noStore } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { SessionGuardPlaceholder } from "../../components/auth/SessionGuardPlaceholder.tsx";
import { SessionProvider } from "../../components/auth/SessionProvider.tsx";
import {
  PROTECTED_NEXT_HEADER,
  decideProtectedAccess,
  verifySession,
} from "../../lib/auth/server.ts";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Defense-in-depth untuk area terproteksi: verifikasi ulang sesi di server
 * sebelum children dirender. unauthenticated/unavailable selalu redirect dan
 * children tidak pernah dirender tanpa sesi valid. Selama konten anak dimuat,
 * fallback netral tanpa data dipakai. SessionProvider menerima user hasil
 * verifikasi server dan hanya menyimpannya di React state.
 */
export default async function ProtectedLayout({
  children,
}: {
  children: ReactNode;
}) {
  unstable_noStore();
  const requestHeaders = await headers();
  const result = await verifySession(requestHeaders.get("cookie"));
  const decision = decideProtectedAccess(
    result,
    requestHeaders.get(PROTECTED_NEXT_HEADER),
  );

  if (!decision.allowed) {
    redirect(decision.redirectTo);
  }

  return (
    <SessionProvider initialUser={decision.user}>
      <Suspense fallback={<SessionGuardPlaceholder />}>{children}</Suspense>
    </SessionProvider>
  );
}
