import { normalizeSearchQuery } from "./search.ts";

export const NOTES_LIST_PATH = "/notes";

/**
 * Membangun href daftar catatan dengan mempertahankan parameter q aktif.
 * q di-trim dengan aturan yang sama seperti pencarian server-side; q kosong
 * tidak menghasilkan query string.
 */
export function buildNotesListHref(query?: unknown): string {
  const normalized = normalizeSearchQuery(query);
  if (normalized.length === 0) {
    return NOTES_LIST_PATH;
  }
  const params = new URLSearchParams();
  params.set("q", normalized);
  return `${NOTES_LIST_PATH}?${params.toString()}`;
}

/**
 * Mengambil hanya parameter q dari query string/URLSearchParams saat ini lalu
 * menyusun href daftar yang aman. Parameter lain tidak diteruskan.
 */
export function notesListHrefFromSearch(
  search?: string | URLSearchParams | null,
): string {
  let rawQuery: string | null = null;
  if (search instanceof URLSearchParams) {
    rawQuery = search.get("q");
  } else if (typeof search === "string" && search.length > 0) {
    const raw = search.startsWith("?") ? search.slice(1) : search;
    try {
      rawQuery = new URLSearchParams(raw).get("q");
    } catch {
      rawQuery = null;
    }
  }
  return buildNotesListHref(rawQuery);
}

export type NotesListInvalidatedListener = (query: string | null) => void;

const invalidationListeners = new Set<NotesListInvalidatedListener>();

/**
 * Event in-process untuk memberi tahu halaman daftar yang sedang ter-mount
 * bahwa data catatan berubah. Tidak memakai storage atau global browser.
 */
export function subscribeNotesListInvalidated(
  listener: NotesListInvalidatedListener,
): () => void {
  invalidationListeners.add(listener);
  return () => {
    invalidationListeners.delete(listener);
  };
}

export function notifyNotesListInvalidated(query?: unknown): void {
  const normalized = normalizeSearchQuery(query);
  const activeQuery = normalized.length > 0 ? normalized : null;
  for (const listener of Array.from(invalidationListeners)) {
    listener(activeQuery);
  }
}

export interface RefreshTarget {
  refresh: () => void;
}

export interface RevalidateNotesListOptions {
  q?: unknown;
  refresh?: () => void;
  router?: RefreshTarget;
}

/**
 * Helper revalidasi setelah create/update/delete. Memanggil router.refresh()
 * (bila tersedia) agar Server Component memuat data terbaru, memberi sinyal
 * ke controller daftar yang ter-mount untuk memuat ulang dengan q aktif, dan
 * mengembalikan href /notes?q=... untuk navigasi yang mempertahankan filter.
 */
export function revalidateNotesList(
  options: RevalidateNotesListOptions = {},
): string {
  const href = buildNotesListHref(options.q);
  if (options.refresh) {
    options.refresh();
  } else if (options.router) {
    options.router.refresh();
  }
  notifyNotesListInvalidated(options.q);
  return href;
}

export const revalidateNotesListAfterMutation = revalidateNotesList;
