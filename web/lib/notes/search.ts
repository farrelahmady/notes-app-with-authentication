export const NOTES_SEARCH_MAX_LENGTH = 100;
export const NOTES_SEARCH_COUNTER_THRESHOLD = 80;

export const NOTES_MESSAGES = {
  guardChecking: "Memeriksa sesi...",
  loadingNotes: "Memuat catatan...",
  loadingSearch: "Mencari catatan...",
  loadFailed: "Gagal memuat catatan. Silakan coba lagi.",
  searchInvalid: "Permintaan pencarian tidak valid. Periksa kata kunci Anda.",
  searchTooLong: `Kata kunci pencarian maksimal ${NOTES_SEARCH_MAX_LENGTH} karakter.`,
  emptyTitle: "Belum ada catatan",
  emptyDescription:
    "Catatan yang Anda buat akan muncul di sini. Mulai dengan menulis catatan pertama Anda.",
  emptyAction: "Buat catatan pertama",
  searchEmptyTitle: "Tidak ada catatan yang cocok",
  clearSearch: "Hapus pencarian",
  retry: "Coba lagi",
  editSearch: "Ubah pencarian",
  errorTitle: "Gagal memuat catatan",
} as const;

/**
 * Trim Unicode whitespace di kedua ujung. String kosong berarti tanpa filter q.
 * Panjang dihitung dalam Unicode code point agar selaras dengan kontrak API.
 */
export function normalizeSearchQuery(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function countSearchCharacters(value: string): number {
  return Array.from(typeof value === "string" ? value : "").length;
}

export function validateSearchQuery(value: string): string | null {
  const normalized = normalizeSearchQuery(value);
  if (countSearchCharacters(normalized) > NOTES_SEARCH_MAX_LENGTH) {
    return NOTES_MESSAGES.searchTooLong;
  }
  return null;
}
