/**
 * Placeholder netral tanpa data selama pemeriksaan sesi server-side. Tidak
 * menerima props data dan tidak merender navigasi atau isi catatan.
 */
export function SessionGuardPlaceholder() {
  return (
    <div className="flex min-h-dvh w-full min-w-0 flex-col overflow-x-hidden bg-slate-50">
      <main className="mx-auto flex w-full max-w-5xl min-w-0 flex-1 flex-col gap-4 px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          aria-busy="true"
          className="flex w-full min-w-0 flex-col gap-4 rounded-lg border border-slate-200 bg-white px-4 py-5 sm:px-6 sm:py-6"
        >
          <p className="min-w-0 break-words text-sm text-slate-700">
            Memeriksa sesi...
          </p>
          <div aria-hidden="true" className="flex w-full min-w-0 flex-col gap-3">
            <div className="h-7 w-2/3 max-w-full rounded bg-slate-200" />
            <div className="h-4 w-full rounded bg-slate-200" />
            <div className="h-4 w-5/6 max-w-full rounded bg-slate-200" />
          </div>
        </div>
      </main>
    </div>
  );
}

export default SessionGuardPlaceholder;
