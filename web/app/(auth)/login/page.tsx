import Link from "next/link";
import { unstable_noStore } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { LoginForm } from "../../../components/auth/LoginForm.tsx";
import { LoginNoticeRegion } from "../../../components/auth/LoginNoticeRegion.tsx";
import {
  decideAuthPageAccess,
  firstSearchParam,
} from "../../../lib/auth/auth-page.ts";
import { getLoginNotice, resolveLoginNotice } from "../../../lib/auth/login-notice.ts";
import { buildRegisterUrl } from "../../../lib/auth/redirect.ts";
import { verifySession } from "../../../lib/auth/server.ts";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type LoginPageProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * Halaman /login adalah Server Component yang memeriksa sesi sebelum form
 * dirender. Sesi authenticated diarahkan ke next aman atau /notes;
 * unauthenticated/unavailable tetap melihat form dan notice teks tetap.
 * reason=expired menampilkan banner sesi berakhir role=alert dan memindahkan
 * fokus ke banner tanpa menghalangi form.
 */
export default async function LoginPage({
  searchParams,
}: LoginPageProps) {
  unstable_noStore();
  const requestHeaders = await headers();
  const resolvedParams = searchParams ? await searchParams : {};
  const nextParam = firstSearchParam(resolvedParams.next);
  const session = await verifySession(requestHeaders.get("cookie"));
  const access = decideAuthPageAccess(session, nextParam);

  if (access.redirectTo) {
    redirect(access.redirectTo);
  }

  const notice = resolveLoginNotice(resolvedParams);
  const unavailableNotice =
    access.sessionUnavailable && notice?.kind !== "session_unavailable"
      ? getLoginNotice("session_unavailable")
      : null;

  return (
    <div className="flex w-full min-w-0 flex-col gap-5">
      <header className="flex flex-col gap-1.5">
        <h1 className="break-words text-2xl font-semibold tracking-tight text-slate-900">
          Masuk
        </h1>
        <p className="break-words text-sm text-slate-600">
          Masuk untuk melanjutkan ke catatan Anda.
        </p>
      </header>
      {notice ? (
        <LoginNoticeRegion
          id="login-notice"
          message={notice.message}
          tone={notice.tone}
          role={notice.role}
          autoFocus={notice.role === "alert"}
        />
      ) : null}
      {unavailableNotice ? (
        <LoginNoticeRegion
          id="login-unavailable-notice"
          message={unavailableNotice.message}
          tone={unavailableNotice.tone}
          role={unavailableNotice.role}
          autoFocus={unavailableNotice.role === "alert"}
        />
      ) : null}
      <LoginForm next={access.next} />
      <p className="break-words text-sm text-slate-600">
        Belum punya akun?{" "}
        <Link
          href={buildRegisterUrl({ next: access.next })}
          className="inline-flex min-h-[44px] min-w-0 items-center break-words rounded-sm font-medium text-slate-900 underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2"
        >
          Daftar
        </Link>
      </p>
    </div>
  );
}
