import { isApiError } from "../api/errors.ts";
import { buildLoginUrl } from "../auth/redirect.ts";
import type { NoteFieldErrors } from "./note-form-validation.ts";

export const NOTE_UI_MESSAGES = {
  loadFailed: "Gagal memuat catatan. Silakan coba lagi.",
  saveFailed: "Gagal menyimpan catatan. Silakan coba lagi.",
  deleteFailed: "Gagal menghapus catatan. Silakan coba lagi.",
  validation: "Data catatan belum valid. Periksa kembali isian formulir.",
  validationTitle:
    "Judul tidak valid. Pastikan judul tidak kosong dan bukan karakter terlarang.",
  validationContent:
    "Isi catatan tidak valid. Pastikan isi berupa teks tanpa karakter NUL.",
  unauthorized: "Sesi Anda telah berakhir. Silakan masuk kembali.",
  notFound: "Catatan tidak ditemukan.",
  notFoundDescription: "Catatan ini tidak tersedia atau sudah dihapus.",
  server: "Terjadi kesalahan pada server. Silakan coba lagi.",
  network:
    "Tidak dapat terhubung ke server. Periksa koneksi Anda lalu coba lagi.",
  unknown: "Permintaan tidak dapat diproses. Silakan coba lagi.",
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

function validationFieldErrors(details: unknown): NoteFieldErrors {
  const fieldErrors: NoteFieldErrors = {};
  if (!Array.isArray(details)) {
    return fieldErrors;
  }
  for (const detail of details) {
    if (typeof detail !== "object" || detail === null) {
      continue;
    }
    const field = (detail as { field?: unknown }).field;
    if (field === "title" && !fieldErrors.title) {
      fieldErrors.title = NOTE_UI_MESSAGES.validationTitle;
    } else if (field === "content" && !fieldErrors.content) {
      fieldErrors.content = NOTE_UI_MESSAGES.validationContent;
    }
  }
  return fieldErrors;
}

/**
 * Memetakan error operasi catatan ke bentuk UI yang aman. Pesan, stack trace,
 * detail internal, dan field asing dari server tidak pernah diteruskan: setiap
 * kategori memakai pesan tetap dan hanya nama field yang dikenal (title,
 * content) yang dipetakan ke error field. 401 menyertakan URL login dengan
 * `next` tersanitasi dan reason session_expired.
 */
export function mapNoteError(
  error: unknown,
  options: MapNoteErrorOptions = {},
): MappedNoteError {
  if (!isApiError(error)) {
    if (error instanceof TypeError) {
      return {
        kind: "network",
        status: 0,
        code: "NETWORK_ERROR",
        message: NOTE_UI_MESSAGES.network,
        retryable: true,
      };
    }
    return {
      kind: "unknown",
      status: 0,
      code: "UNKNOWN_ERROR",
      message: NOTE_UI_MESSAGES.unknown,
      retryable: true,
    };
  }

  if (error.status === 401) {
    return {
      kind: "unauthorized",
      status: 401,
      code: error.code,
      message: NOTE_UI_MESSAGES.unauthorized,
      loginUrl: buildLoginUrl({
        reason: "session_expired",
        next: options.next,
      }),
      retryable: false,
    };
  }

  if (error.status === 404) {
    return {
      kind: "not-found",
      status: 404,
      code: error.code,
      message: NOTE_UI_MESSAGES.notFound,
      retryable: false,
    };
  }

  if (error.status === 400) {
    return {
      kind: "validation",
      status: 400,
      code: error.code,
      message: NOTE_UI_MESSAGES.validation,
      fieldErrors: validationFieldErrors(error.details),
      retryable: false,
    };
  }

  if (error.kind === "network" || error.status === 0) {
    return {
      kind: "network",
      status: 0,
      code: error.code,
      message: NOTE_UI_MESSAGES.network,
      retryable: true,
    };
  }

  if (error.status >= 500) {
    return {
      kind: "server",
      status: error.status,
      code: error.code,
      message: NOTE_UI_MESSAGES.server,
      retryable: true,
    };
  }

  return {
    kind: "unknown",
    status: error.status,
    code: error.code,
    message: NOTE_UI_MESSAGES.unknown,
    retryable: true,
  };
}
