import { isApiError, isUnsafeDisplayMessage } from "../api/errors.ts";
import type { NotesUiError } from "./notes-state.ts";
import { NOTES_MESSAGES } from "./search.ts";

export type NotesErrorMapping =
  | { kind: "unauthorized" }
  | { kind: "ignored" }
  | { kind: "error"; error: NotesUiError };

function safeApiMessage(
  message: string,
  status: number,
  fallback: string,
): string {
  const trimmed = message.trim();
  if (trimmed.length === 0 || isUnsafeDisplayMessage(trimmed)) {
    return fallback;
  }
  if (status >= 500 && /<\/?[a-z!]/i.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

/**
 * Memetakan kegagalan permintaan catatan ke state UI yang aman. 401 bukan
 * error generik: pemanggil harus membersihkan state dan membiarkan session
 * guard mengarahkan pengguna ke login. Detail internal tidak pernah diteruskan.
 */
export function mapNotesError(error: unknown): NotesErrorMapping {
  if (!isApiError(error)) {
    return {
      kind: "error",
      error: {
        status: 0,
        code: "UNKNOWN_ERROR",
        message: NOTES_MESSAGES.loadFailed,
        refocusSearch: false,
      },
    };
  }

  if (error.status === 401) {
    return { kind: "unauthorized" };
  }
  if (error.code === "ABORTED") {
    return { kind: "ignored" };
  }

  const fallback =
    error.status === 400
      ? NOTES_MESSAGES.searchInvalid
      : NOTES_MESSAGES.loadFailed;
  return {
    kind: "error",
    error: {
      status: error.status,
      code: error.code,
      message: safeApiMessage(error.message, error.status, fallback),
      refocusSearch: error.status === 400,
    },
  };
}
