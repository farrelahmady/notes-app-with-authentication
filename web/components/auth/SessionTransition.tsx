import { ERROR_MESSAGES } from "../../lib/errors.ts";

/**
 * State transisi non-data saat 401 terdeteksi. Overlay sengaja tidak menerima
 * atau menampilkan data catatan/pengguna sehingga konten lama langsung
 * tertutup sebelum navigasi penuh ke halaman login.
 */
export function SessionTransition() {
  return (
    <div
      role="alert"
      aria-live="assertive"
      aria-atomic="true"
      aria-busy="true"
      className="fixed inset-0 z-50 flex min-h-dvh w-full min-w-0 items-center justify-center overflow-y-auto bg-white p-4"
    >
      <div className="flex w-full max-w-sm min-w-0 flex-col items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-5 text-center sm:px-6">
        <span
          aria-hidden="true"
          className="h-6 w-6 shrink-0 animate-spin rounded-full border-2 border-amber-300 border-t-amber-800"
        />
        <p className="min-w-0 break-words text-sm font-medium text-amber-900">
          {ERROR_MESSAGES.sessionExpired} Mengarahkan ke halaman masuk...
        </p>
      </div>
    </div>
  );
}

export default SessionTransition;
