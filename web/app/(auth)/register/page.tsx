import Link from "next/link";
import { unstable_noStore } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { RegisterForm } from "../../../components/auth/RegisterForm.tsx";
import { NoticeBanner } from "../../../components/auth/NoticeBanner.tsx";
import {
  decideAuthPageAccess,
  firstSearchParam,
} from "../../../lib/auth/auth-page.ts";
import { buildLoginUrl } from "../../../lib/auth/redirect.ts";
import { verifySession } from "../../../lib/auth/server.ts";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type RegisterPageProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * Halaman /register adalah Server Component yang memeriksa sesi sebelum
 * form dirender. Sesi authenticated diarahkan ke next aman atau /notes;
 * unauthenticated/unavailable tetap melihat form dan tidak dianggap login.
 */
export default async function RegisterPage({
  searchParams,
}: RegisterPageProps) {
  unstable_noStore();
  const requestHeaders = await headers();
  const resolvedParams = searchParams ? await searchParams : {};
  const nextParam = firstSearchParam(resolvedParams.next);
  const session = await verifySession(requestHeaders.get("cookie"));
  const access = decideAuthPageAccess(session, nextParam);

  if (access.redirectTo) {
    redirect(access.redirectTo);
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-5">
      <header className="flex flex-col gap-1.5">
        <h1 className="break-words text-2xl font-semibold tracking-tight text-slate-900">
          Buat akun
        </h1>
        <p className="break-words text-sm text-slate-600">
          Daftar untuk mulai menyimpan catatan Anda dengan aman.
        </p>
      </header>
      {access.sessionUnavailable ? (
        <NoticeBanner role="alert" tone="warning">
          Status sesi belum dapat diverifikasi saat ini. Anda tetap dapat
          mendaftar.
        </NoticeBanner>
      ) : null}
      <RegisterForm next={access.next} />
      <p className="break-words text-sm text-slate-600">
        Sudah punya akun?{" "}
        <Link
          href={buildLoginUrl({ next: access.next })}
          className="inline-flex min-h-[44px] min-w-0 items-center break-words rounded-sm font-medium text-slate-900 underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2"
        >
          Masuk
        </Link>
      </p>
    </div>
  );
}
