import {
  DEFAULT_PROTECTED_PATH,
  buildLoginUrl,
  sanitizeNextPath,
} from "./redirect.ts";

/**
 * Menyusun path relatif saat ini (pathname + query) yang aman dipakai sebagai
 * tujuan `next`. Nilai query tidak pernah berisi token/session id dari kode
 * frontend; hanya path yang sudah ada di browser yang diteruskan.
 */
export function buildCurrentRelativePath(
  pathname: string | null | undefined,
  search: string | null | undefined,
): string {
  const base =
    typeof pathname === "string" && pathname.length > 0
      ? pathname
      : DEFAULT_PROTECTED_PATH;
  const rawSearch = typeof search === "string" ? search : "";
  if (rawSearch.length === 0) {
    return base;
  }
  const normalizedSearch = rawSearch.startsWith("?")
    ? rawSearch
    : `?${rawSearch}`;
  return `${base}${normalizedSearch}`;
}

/**
 * URL login untuk sesi kedaluwarsa: reason tetap session_expired dan next
 * selalu melalui sanitasi terpusat sehingga tidak pernah menjadi open redirect.
 */
export function buildSessionExpiredUrl(
  currentPath: string | null | undefined,
): string {
  const safeNext = sanitizeNextPath(currentPath ?? DEFAULT_PROTECTED_PATH);
  return buildLoginUrl({ next: safeNext, reason: "session_expired" });
}

export interface SessionExpiryControllerOptions {
  getCurrentPath: () => string;
  clearSession: () => void;
  redirect: (destination: string) => void;
}

export interface SessionExpiryController {
  readonly redirecting: boolean;
  /**
   * Menangani sesi kedaluwarsa tepat satu kali: membersihkan state lebih dulu
   * (meng-unmount konten terproteksi dan membatalkan data yang masih dimuat),
   * lalu redirect terdeduplikasi ke login. Panggilan berikutnya diabaikan.
   */
  expire: () => boolean;
}

export function createSessionExpiryController(
  options: SessionExpiryControllerOptions,
): SessionExpiryController {
  let redirecting = false;

  return {
    get redirecting() {
      return redirecting;
    },
    expire() {
      if (redirecting) {
        return false;
      }
      redirecting = true;
      const destination = buildSessionExpiredUrl(options.getCurrentPath());
      options.clearSession();
      options.redirect(destination);
      return true;
    },
  };
}
