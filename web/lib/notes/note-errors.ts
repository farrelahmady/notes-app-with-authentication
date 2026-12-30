import { isApiError } from "../api/errors.ts";
import { buildLoginUrl } from "../auth/redirect.ts";
import {
  ERROR_FIELD_FALLBACKS,
  ERROR_MESSAGES,
  mapError,
} from "../errors.ts";
import type { NoteFieldErrors } from "./note-form-validation.ts";

export const NOTE_UI_MESSAGES = {
  loadFailed: ERROR_MESSAGES.generic,
  saveFailed: ERROR_MESSAGES.generic,
  deleteFailed: ERROR_MESSAGES.generic,
  validation: ERROR_MESSAGES.validation,
  validationTitle: ERROR_FIELD_FALLBACKS.title,
  validationContent: ERROR_FIELD_FALLBACKS.content,
  unauthorized: ERROR_MESSAGES.sessionExpired,
  notFound: ERROR_MESSAGES.notFound,
  notFoundDescription: ERROR_MESSAGES.notFoundDescription,
  server: ERROR_MESSAGES.server,
  network: ERROR_MESSAGES.network,
  unknown: ERROR_MESSAGES.generic,
} as const;

interface NoteErrorBase {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
}

export interface NoteValidationError extends NoteErrorBase {
  kind: "validation";
  status: 400;
  fieldErrors: NoteFieldErrors;
  retryable: false;
}

export interface NoteUnauthorizedError extends NoteErrorBase {
  kind: "unauthorized";
  status: 401;
  loginUrl: string;
  retryable: false;
}

export interface NoteNotFoundError extends NoteErrorBase {
  kind: "not-found";
  status: 404;
  retryable: false;
}

export interface NoteServerError extends NoteErrorBase {
  kind: "server";
  retryable: true;
}

export interface NoteNetworkError extends NoteErrorBase {
  kind: "network";
  status: 0;
  retryable: true;
}

export interface NoteUnknownError extends NoteErrorBase {
  kind: "unknown";
  retryable: true;
}

export type MappedNoteError =
  | NoteValidationError
  | NoteUnauthorizedError
  | NoteNotFoundError
  | NoteServerError
  | NoteNetworkError
  | NoteUnknownError;

export interface MapNoteErrorOptions {
  /**
   * Path relatif same-origin yang dipakai sebagai tujuan `next` setelah login
   * ulang. Nilainya selalu disanitasi oleh buildLoginUrl/sanitizeNextPath.
   */
  next?: string | null;
}

function toNoteFieldErrors(
  fieldErrors: Record<string, string>,
): NoteFieldErrors {
  const result: NoteFieldErrors = {};
  if (fieldErrors.title) {
    result.title = fieldErrors.title;
  }
  if (fieldErrors.content) {
    result.content = fieldErrors.content;
  }
  return result;
}

/**
 * Memetakan error operasi catatan ke bentuk UI yang aman melalui satu modul
 * pemetaan (`lib/errors.ts`). Pesan/stack/detail mentah server tidak pernah
 * diteruskan; field yang dikenal dipetakan sebagai field error, sedangkan
 * detail form-level (`body`, `contentType`, `id`) menjadi pesan form. 401
 * menyertakan URL login dengan reason=session dan next tersanitasi.
 */
export function mapNoteError(
  error: unknown,
  options: MapNoteErrorOptions = {},
): MappedNoteError {
  if (!isApiError(error)) {
    const mapped = mapError(
      0,
      error instanceof TypeError ? "NETWORK_ERROR" : "UNKNOWN_ERROR",
      undefined,
      "note-editor",
    );
    if (mapped.kind === "network") {
      return {
        kind: "network",
        status: 0,
        code: mapped.code,
        message: mapped.message,
        retryable: true,
      };
    }
    return {
      kind: "unknown",
      status: 0,
      code: "UNKNOWN_ERROR",
      message: mapped.message,
      retryable: true,
    };
  }

  // Semua 401 pada operasi catatan diperlakukan sebagai sesi berakhir agar
  // state catatan dibersihkan dan pengguna diarahkan ke login.
  if (error.status === 401) {
    return {
      kind: "unauthorized",
      status: 401,
      code: error.code || "UNAUTHENTICATED",
      message: ERROR_MESSAGES.sessionExpired,
      loginUrl: buildLoginUrl({
        reason: "session",
        next: options.next,
      }),
      retryable: false,
    };
  }

  const mapped = mapError(
    error.status,
    error.code,
    error.details,
    "note-editor",
  );

  if (mapped.kind === "unauthorized" && mapped.requiresRedirect) {
    return {
      kind: "unauthorized",
      status: 401,
      code: mapped.code,
      message: mapped.message,
      loginUrl: buildLoginUrl({
        reason: "session",
        next: options.next,
      }),
      retryable: false,
    };
  }

  if (mapped.kind === "not-found") {
    return {
      kind: "not-found",
      status: 404,
      code: mapped.code,
      message: mapped.message,
      retryable: false,
    };
  }

  if (mapped.kind === "validation") {
    return {
      kind: "validation",
      status: 400,
      code: mapped.code,
      message: mapped.message,
      fieldErrors: toNoteFieldErrors(mapped.fieldErrors),
      retryable: false,
    };
  }

  if (mapped.kind === "network") {
    return {
      kind: "network",
      status: 0,
      code: mapped.code,
      message: mapped.message,
      retryable: true,
    };
  }

  if (mapped.kind === "server") {
    return {
      kind: "server",
      status: mapped.status,
      code: mapped.code,
      message: mapped.message,
      retryable: true,
    };
  }

  return {
    kind: "unknown",
    status: mapped.status,
    code: mapped.code,
    message: mapped.message,
    retryable: true,
  };
}
