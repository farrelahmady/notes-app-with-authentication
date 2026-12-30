import { apiRequest } from "./client.ts";
import { ApiError, invalidResponseError } from "./errors.ts";
import type { Note } from "./types.ts";

/**
 * Pemetaan operationId OpenAPI ke method/path untuk endpoint catatan.
 * Pencarian selalu dilakukan server-side lewat query q; frontend tidak pernah
 * memfilter daftar hasil secara lokal.
 */
export const NOTES_OPERATIONS = {
  listNotes: { method: "GET", path: "/notes" },
  getNote: { method: "GET", path: "/notes/{id}" },
  deleteNote: { method: "DELETE", path: "/notes/{id}" },
} as const;

export const NOTE_ID_PATTERN = /^[0-9]+$/;

export function isValidNoteId(value: unknown): value is string {
  return typeof value === "string" && NOTE_ID_PATTERN.test(value);
}

function notePath(
  operation: { path: string },
  noteId: string,
): string {
  if (!isValidNoteId(noteId)) {
    // Kontrak OpenAPI mendefinisikan id selain ^[0-9]+$ sebagai 404 NOT_FOUND
    // yang identik. Tolak sebelum transport agar path traversal/karakter
    // kontrol tidak pernah sampai ke API.
    throw new ApiError({
      status: 404,
      code: "NOT_FOUND",
      message: "Note not found",
      kind: "api",
    });
  }
  return operation.path.replace("{id}", encodeURIComponent(noteId));
}

export interface ListNotesOptions {
  q?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export interface GetNoteOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export interface DeleteNoteOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

function toNote(value: unknown): Note | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.id !== "string" ||
    candidate.id.trim().length === 0 ||
    typeof candidate.user_id !== "string" ||
    candidate.user_id.trim().length === 0 ||
    typeof candidate.title !== "string" ||
    typeof candidate.content !== "string" ||
    typeof candidate.created_at !== "string" ||
    typeof candidate.updated_at !== "string"
  ) {
    return null;
  }
  return {
    id: candidate.id,
    user_id: candidate.user_id,
    title: candidate.title,
    content: candidate.content,
    created_at: candidate.created_at,
    updated_at: candidate.updated_at,
  };
}

export function parseNotePayload(payload: unknown): Note | null {
  return toNote(payload);
}

export function parseNoteListPayload(payload: unknown): Note[] | null {
  if (!Array.isArray(payload)) {
    return null;
  }
  const notes: Note[] = [];
  for (const item of payload) {
    const note = toNote(item);
    if (!note) {
      return null;
    }
    notes.push(note);
  }
  return notes;
}

export function parseNoteDeletePayload(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return null;
  }
  const candidate = payload as Record<string, unknown>;
  if (typeof candidate.id !== "string" || candidate.id.trim().length === 0) {
    return null;
  }
  return candidate.id;
}

/**
 * Mengambil daftar catatan pengguna aktif lewat klien terpusat. q kosong atau
 * hanya spasi tidak dikirim sebagai parameter; q non-kosong dikirim setelah
 * trim. Respons diparse ketat agar payload rusak tidak pernah dirender.
 */
export async function listNotes(options: ListNotesOptions = {}): Promise<Note[]> {
  const normalizedQuery =
    typeof options.q === "string" ? options.q.trim() : "";
  const response = await apiRequest<unknown>(NOTES_OPERATIONS.listNotes.path, {
    method: NOTES_OPERATIONS.listNotes.method,
    authMode: "session",
    query: normalizedQuery.length > 0 ? { q: normalizedQuery } : undefined,
    signal: options.signal,
    fetchImpl: options.fetchImpl,
  });

  const notes = parseNoteListPayload(response.data);
  if (!notes) {
    throw invalidResponseError(200);
  }
  return notes;
}

/**
 * Mengambil satu catatan milik pengguna aktif lewat GET /notes/{id}. Respons
 * diparse ketat sebagai Note; payload rusak menjadi error aman 502.
 */
export async function getNote(
  noteId: string,
  options: GetNoteOptions = {},
): Promise<Note> {
  const response = await apiRequest<unknown>(
    notePath(NOTES_OPERATIONS.getNote, noteId),
    {
      method: NOTES_OPERATIONS.getNote.method,
      authMode: "session",
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    },
  );

  const note = parseNotePayload(response.data);
  if (!note) {
    throw invalidResponseError(200);
  }
  return note;
}

/**
 * Menghapus catatan milik pengguna aktif lewat DELETE /notes/{id}. Respons
 * sukses hanya boleh berisi data.id yang sama dengan id yang diminta.
 */
export async function deleteNote(
  noteId: string,
  options: DeleteNoteOptions = {},
): Promise<{ id: string }> {
  const response = await apiRequest<unknown>(
    notePath(NOTES_OPERATIONS.deleteNote, noteId),
    {
      method: NOTES_OPERATIONS.deleteNote.method,
      authMode: "session",
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    },
  );

  const deletedId = parseNoteDeletePayload(response.data);
  if (!deletedId || deletedId !== noteId) {
    throw invalidResponseError(200);
  }
  return { id: deletedId };
}
