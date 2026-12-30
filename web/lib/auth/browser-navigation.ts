interface BrowserLocationLike {
  pathname?: string;
  search?: string;
  replace?: (destination: string) => void;
  assign?: (destination: string) => void;
}

function browserLocation(): BrowserLocationLike | undefined {
  if (typeof globalThis.window !== "undefined") {
    const location = globalThis.window.location;
    if (location) {
      return location as unknown as BrowserLocationLike;
    }
  }
  const fallback = (globalThis as { location?: BrowserLocationLike }).location;
  return fallback;
}

/**
 * Path relatif same-origin dari browser aktif. Nilai hanya dipakai untuk
 * menyusun parameter `next` yang kemudian disanitasi oleh helper redirect.
 */
export function currentBrowserRelativePath(): string {
  const location = browserLocation();
  return `${location?.pathname ?? ""}${location?.search ?? ""}`;
}

/**
 * Navigasi penuh (bukan client transition) untuk membersihkan state/cache
 * React di memori. Replace dipilih agar tombol back tidak kembali ke halaman
 * terproteksi yang datanya sudah tidak valid. Mengembalikan false saat tidak
 * ada browser (mis. SSR) atau location tidak mendukung navigasi.
 */
export function fullNavigate(destination: string): boolean {
  const location = browserLocation();
  if (!location) {
    return false;
  }
  if (typeof location.replace === "function") {
    location.replace(destination);
    return true;
  }
  if (typeof location.assign === "function") {
    location.assign(destination);
    return true;
  }
  return false;
}
