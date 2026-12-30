import { isApiError } from "../api/errors.ts";
import { mapError } from "../errors.ts";
import type { NotesUiError } from "./notes-state.ts";

export type NotesErrorMapping =
  | { kind: "unauthorized" }
  | { kind: "ignored" }
  | { kind: "error"; error: NotesUiError };

/**
 * Memetakan kegagalan permintaan catatan ke state UI yang aman melalui modul
 * pemetaan tunggal. 401 UNAUTHENTICATED bukan error generik: pemanggil harus
 * membersihkan state dan membiarkan session guard mengarahkan ke login.
 * Respons non-envelope/status tak dikenal memakai pesan umum tanpa detail
 * mentah.
 */
export function mapNotesError(error: unknown): NotesErrorMapping {
  if (!isApiError(error)) {
    const mapped = mapError(0, "UNKNOWN_ERROR", undefined, "notes");
    return {
      kind: "error",
      error: {
        status: 0,
        code: "UNKNOWN_ERROR",
        message: mapped.message,
        refocusSearch: false,
      },
    };
  }

  if (error.code === "ABORTED") {
    return { kind: "ignored" };
  }

  // Semua 401 pada endpoint catatan berarti sesi berakhir, bukan error umum.
  if (error.status === 401) {
    return { kind: "unauthorized" };
  }

  const mapped = mapError(error.status, error.code, error.details, "notes");
  if (mapped.kind === "unauthorized" && mapped.requiresRedirect) {
    return { kind: "unauthorized" };
  }

  const uiError: NotesUiError = {
    status: mapped.status,
    code: mapped.code,
    message: mapped.message,
    refocusSearch: mapped.kind === "validation",
  };
  if (Object.keys(mapped.fieldErrors).length > 0) {
    uiError.fieldErrors = mapped.fieldErrors;
  }
  return { kind: "error", error: uiError };
}
