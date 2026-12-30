import { apiRequest } from "./client.ts";
import { invalidResponseError } from "./errors.ts";
import type { Note } from "./types.ts";

/**
 * Pemetaan operationId OpenAPI ke method/path untuk endpoint catatan.
 * Pencarian selalu dilakukan server-side lewat query q; frontend tidak pernah
 * memfilter daftar hasil secara lokal.
 */
export const NOTES_OPERATIONS = {
  listNotes: { method: "GET", path: "/notes" },
} as const;

export interface ListNotesOptions {
  q?: string;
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
