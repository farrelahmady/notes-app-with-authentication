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

const SAFE_NOTE_ID = /^[0-9]+$/;

function noteRouteHref(
  noteId: string,
  suffix: string,
  query?: unknown,
): string {
  const safeId = SAFE_NOTE_ID.test(noteId) ? noteId : encodeURIComponent(noteId);
  const base = `${NOTES_LIST_PATH}/${safeId}${suffix}`;
  const normalized = normalizeSearchQuery(query);
  if (normalized.length === 0) {
    return base;
  }
  const params = new URLSearchParams();
  params.set("q", normalized);
  return `${base}?${params.toString()}`;
}

export function buildNoteDetailHref(
  noteId: string,
  query?: unknown,
): string {
  return noteRouteHref(noteId, "", query);
}

export function buildNoteEditHref(
  noteId: string,
  query?: unknown,
): string {
  return noteRouteHref(noteId, "/edit", query);
}

export function buildNoteCreateHref(query?: unknown): string {
  const base = `${NOTES_LIST_PATH}/new`;
  const normalized = normalizeSearchQuery(query);
  if (normalized.length === 0) {
    return base;
  }
  const params = new URLSearchParams();
  params.set("q", normalized);
  return `${base}?${params.toString()}`;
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

export interface CompleteNoteDeleteNavigationOptions extends RevalidateNotesListOptions {
  replace: (href: string) => void;
}

/**
 * Menyelesaikan alur setelah delete sukses: revalidasi daftar dengan q aktif,
 * lalu arahkan pengguna ke href daftar yang mempertahankan filter tersebut.
 */
export function completeNoteDeleteNavigation(
  options: CompleteNoteDeleteNavigationOptions,
): string {
  const href = revalidateNotesList({
    q: options.q,
    refresh: options.refresh,
    router: options.router,
  });
  options.replace(href);
  return href;
}

export interface CompleteNoteEditorNavigationOptions extends RevalidateNotesListOptions {
  noteId: string;
  navigate: (href: string) => void;
}

/**
 * Menyelesaikan alur setelah create/update sukses: revalidasi daftar/pencarian
 * dengan q aktif tanpa menghapus filter, lalu arahkan pengguna ke detail
 * catatan memakai id dari respons server.
 */
export function completeNoteEditorNavigation(
  options: CompleteNoteEditorNavigationOptions,
): string {
  const detailHref = buildNoteDetailHref(options.noteId, options.q);
  revalidateNotesList({
    q: options.q,
    refresh: options.refresh,
    router: options.router,
  });
  options.navigate(detailHref);
  return detailHref;
}
