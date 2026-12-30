import type { ApiErrorBody, ApiErrorEnvelope, ApiSuccess } from "./types.ts";

export type ApiErrorKind = "api" | "network" | "upstream";

export interface ApiErrorInit {
  status: number;
  code: string;
  message: string;
  details?: unknown;
  requestId?: string;
  kind: ApiErrorKind;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly requestId?: string;
  readonly kind: ApiErrorKind;

  constructor(init: ApiErrorInit) {
    super(init.message);
    this.name = "ApiError";
    this.status = init.status;
    this.code = init.code;
    this.details = init.details;
    this.requestId = init.requestId;
    this.kind = init.kind;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

const UNSAFE_CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Pesan dari server hanya dipakai jika berbentuk teks UI biasa. HTML mentah,
 * stack trace, dan control character selalu diganti pesan generik.
 */
export function isUnsafeDisplayMessage(message: string): boolean {
  if (message.length === 0 || message.length > 500) {
    return true;
  }
  if (UNSAFE_CONTROL_CHARACTERS.test(message)) {
    return true;
  }
  if (/<\/?[a-z!][^>]*>/i.test(message)) {
    return true;
  }
  if (/(?:^|\n)\s*at\s+\S+/.test(message)) {
    return true;
  }
  if (/\b(?:[A-Z][A-Za-z0-9]*Error|Error):/.test(message)) {
    return true;
  }
  return false;
}

export function fallbackErrorForStatus(status: number): {
  code: string;
  message: string;
} {
  switch (status) {
    case 400:
      return { code: "VALIDATION_ERROR", message: "Permintaan tidak valid." };
    case 401:
      return { code: "UNAUTHENTICATED", message: "Autentikasi diperlukan." };
    case 403:
      return { code: "FORBIDDEN", message: "Akses ditolak." };
    case 404:
      return { code: "NOT_FOUND", message: "Data tidak ditemukan." };
    case 405:
      return { code: "METHOD_NOT_ALLOWED", message: "Metode tidak diizinkan." };
    case 409:
      return {
        code: "EMAIL_ALREADY_EXISTS",
        message: "Email sudah terdaftar.",
      };
    case 429:
      return {
        code: "RATE_LIMITED",
        message: "Terlalu banyak permintaan. Silakan coba lagi.",
      };
    default:
      if (status >= 500) {
        return {
          code: "INTERNAL_ERROR",
          message: "Terjadi kesalahan pada server. Silakan coba lagi.",
        };
      }
      return {
        code: "REQUEST_FAILED",
        message: "Permintaan tidak dapat diproses. Silakan coba lagi.",
      };
  }
}

export function safeJsonParse(text: string): unknown {
  if (text.trim().length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export function parseSuccessEnvelope<T>(payload: unknown): ApiSuccess<T> | null {
  if (!isRecord(payload) || !Object.prototype.hasOwnProperty.call(payload, "data")) {
    return null;
  }

  const result: ApiSuccess<T> = { data: payload.data as T };
  if (isRecord(payload.meta)) {
    const requestId = nonEmptyString(payload.meta.requestId);
    if (requestId) {
      result.meta = { requestId };
    }
  }
  return result;
}

export function parseErrorEnvelope(payload: unknown): ApiErrorEnvelope | null {
  if (!isRecord(payload) || !isRecord(payload.error)) {
    return null;
  }
  const error = payload.error;
  if (typeof error.code !== "string" || typeof error.message !== "string") {
    return null;
  }

  const body: ApiErrorBody = {
    code: error.code,
    message: error.message,
  };
  if (error.details !== undefined) {
    body.details = error.details;
  }
  const requestId = nonEmptyString(error.requestId);
  if (requestId) {
    body.requestId = requestId;
  }
  return { error: body };
}

export function apiErrorFromResponse(params: {
  status: number;
  bodyText: string;
  requestIdHeader?: string | null;
}): ApiError {
  const { status, bodyText } = params;
  const headerRequestId = nonEmptyString(params.requestIdHeader ?? undefined);
  const parsed = safeJsonParse(bodyText);
  const envelope =
    parsed !== undefined ? parseErrorEnvelope(parsed) : null;
  const fallback = fallbackErrorForStatus(status);

  if (envelope) {
    const code = nonEmptyString(envelope.error.code) ?? fallback.code;
    const rawMessage = envelope.error.message.trim();
    const message = isUnsafeDisplayMessage(rawMessage)
      ? fallback.message
      : rawMessage;
    const requestId = nonEmptyString(envelope.error.requestId) ?? headerRequestId;
    const init: ApiErrorInit = {
      status,
      code,
      message,
      kind: "api",
    };
    if (envelope.error.details !== undefined) {
      init.details = envelope.error.details;
    }
    if (requestId) {
      init.requestId = requestId;
    }
    return new ApiError(init);
  }

  const init: ApiErrorInit = {
    status,
    code: fallback.code,
    message: fallback.message,
    kind: status >= 500 ? "upstream" : "api",
  };
  if (headerRequestId) {
    init.requestId = headerRequestId;
  }
  return new ApiError(init);
}

export function invalidResponseError(
  status: number,
  requestIdHeader?: string | null,
): ApiError {
  const safeStatus = status >= 200 && status < 300 ? 502 : status;
  const init: ApiErrorInit = {
    status: safeStatus,
    code: "INVALID_RESPONSE",
    message: "Respons server tidak valid. Silakan coba lagi.",
    kind: "upstream",
  };
  const requestId = nonEmptyString(requestIdHeader ?? undefined);
  if (requestId) {
    init.requestId = requestId;
  }
  return new ApiError(init);
}

export function timeoutApiError(): ApiError {
  return new ApiError({
    status: 0,
    code: "TIMEOUT",
    message: "Permintaan melebihi batas waktu. Silakan coba lagi.",
    kind: "network",
  });
}

export function networkApiError(): ApiError {
  return new ApiError({
    status: 0,
    code: "NETWORK_ERROR",
    message: "Tidak dapat terhubung ke server. Periksa koneksi Anda.",
    kind: "network",
  });
}

export function abortedApiError(): ApiError {
  return new ApiError({
    status: 0,
    code: "ABORTED",
    message: "Permintaan dibatalkan.",
    kind: "network",
  });
}

export function invalidPathApiError(): ApiError {
  return new ApiError({
    status: 0,
    code: "INVALID_PATH",
    message: "Path API tidak valid.",
    kind: "api",
  });
}
