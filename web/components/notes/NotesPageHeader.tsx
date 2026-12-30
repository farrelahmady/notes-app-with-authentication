import Link from "next/link";

export function NotesPageHeader() {
  return (
    <div className="flex w-full min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <h1 className="min-w-0 break-words text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">
        Catatan Saya
      </h1>
      <Link
        href="/notes/new"
        className="inline-flex min-h-[44px] w-full min-w-0 items-center justify-center rounded-md bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 sm:w-auto"
      >
        Buat catatan
      </Link>
    </div>
  );
}

export default NotesPageHeader;
