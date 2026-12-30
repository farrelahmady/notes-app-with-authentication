import {
  ERROR_CODES,
  ERROR_MESSAGES,
  isUnsafeDisplayMessage,
  mapError,
  parseErrorEnvelope,
} from "../errors.ts";
import type { ApiErrorBody, ApiErrorEnvelope, ApiSuccess } from "./types.ts";

export { isUnsafeDisplayMessage, parseErrorEnvelope };

export type ApiErrorKind = "api" | "network" | "upstream";

export interface ApiErrorInit {
  status: number;
  code: string;
  message: string;
  details?: Record<string, string>;
  requestId?: string;
  kind: ApiErrorKind;
  /**
   * true hanya bila error berasal dari amplop error ketat yang valid. Respons
   * non-envelope selalu false dan tidak pernah menyimpan body mentah.
   */
  hasEnvelope?: boolean;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, string>;
  readonly requestId?: string;
  readonly kind: ApiErrorKind;
  readonly hasEnvelope: boolean;

  constructor(init: ApiErrorInit) {
    super(init.message);
    this.name = "ApiError";
    this.status = init.status;
    this.code = init.code;
    this.details = init.details;
    this.requestId = init.requestId;
    this.kind = init.kind;
    this.hasEnvelope =
      init.hasEnvelope ??
      [
        ERROR_CODES.validation,
        ERROR_CODES.unauthenticated,
        ERROR_CODES.invalidCredentials,
        ERROR_CODES.notFound,
        ERROR_CODES.emailAlreadyExists,
        ERROR_CODES.internal,
      ].includes(init.code as (typeof ERROR_CODES)[keyof typeof ERROR_CODES]);
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function fallbackErrorForStatus(status: number): {
  code: string;
  message: string;
} {
  switch (status) {
    case 400:
      return {
        code: ERROR_CODES.validation,
        message: ERROR_MESSAGES.validation,
      };
    case 401:
      return {
        code: ERROR_CODES.unauthenticated,
        message: ERROR_MESSAGES.sessionExpired,
      };
    case 404:
      return { code: ERROR_CODES.notFound, message: ERROR_MESSAGES.notFound };
    case 409:
      return {
        code: ERROR_CODES.emailAlreadyExists,
        message: ERROR_MESSAGES.emailAlreadyExists,
      };
    default:
      if (status >= 500) {
        return {
          code: "REQUEST_FAILED",
          message: ERROR_MESSAGES.generic,
        };
      }
      return {
        code: "REQUEST_FAILED",
        message: ERROR_MESSAGES.generic,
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
  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload) ||
    !Object.prototype.hasOwnProperty.call(payload, "data")
  ) {
    return null;
  }
  const record = payload as Record<string, unknown>;
  const result: ApiSuccess<T> = { data: record.data as T };
  if (
    typeof record.meta === "object" &&
    record.meta !== null &&
    !Array.isArray(record.meta)
  ) {
    const meta = record.meta as Record<string, unknown>;
    const requestId = nonEmptyString(meta.requestId);
    if (requestId) {
      result.meta = { requestId };
    }
  }
  return result;
}

function copyDetails(
  details: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!details) {
    return undefined;
  }
  const copy: Record<string, string> = {};
  for (const [key, value] of Object.entries(details)) {
    copy[key] = value;
  }
  return copy;
}

export function apiErrorFromResponse(params: {
  status: number;
  bodyText: string;
  requestIdHeader?: string | null;
}): ApiError {
  const { status, bodyText } = params;
  const headerRequestId = nonEmptyString(params.requestIdHeader ?? undefined);
  const parsed = safeJsonParse(bodyText);
  const envelope = parsed !== undefined ? parseErrorEnvelope(parsed) : null;

  if (!envelope) {
    // Non-envelope (HTML/teks/JSON rusak/status tanpa amplop) tidak pernah
    // disimpan mentah: hanya kode netral + pesan umum yang dibawa ke UI.
    const init: ApiErrorInit = {
      status,
      code: "REQUEST_FAILED",
      message: ERROR_MESSAGES.generic,
      kind: status >= 500 ? "upstream" : "api",
      hasEnvelope: false,
    };
    if (headerRequestId) {
      init.requestId = headerRequestId;
    }
    return new ApiError(init);
  }

  const error = envelope.error;
  const code = error.code;
  const rawMessage = error.message.trim();
  const mapped = mapError(status, code, undefined, "generic");
  const message = isUnsafeDisplayMessage(rawMessage)
    ? mapped.message
    : rawMessage;
  const requestId = error.requestId ?? headerRequestId;
  const init: ApiErrorInit = {
    status,
    code,
    message,
    kind: "api",
    hasEnvelope: true,
  };
  if (status === 400 && code === ERROR_CODES.validation) {
    const details = copyDetails(error.details);
    if (details !== undefined) {
      init.details = details;
    }
  }
  if (requestId) {
    init.requestId = requestId;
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
    message: ERROR_MESSAGES.invalidResponse,
    kind: "upstream",
    hasEnvelope: false,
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
    hasEnvelope: false,
  });
}

export function networkApiError(): ApiError {
  return new ApiError({
    status: 0,
    code: "NETWORK_ERROR",
    message: ERROR_MESSAGES.network,
    kind: "network",
    hasEnvelope: false,
  });
}

export function abortedApiError(): ApiError {
  return new ApiError({
    status: 0,
    code: "ABORTED",
    message: "Permintaan dibatalkan.",
    kind: "network",
    hasEnvelope: false,
  });
}

export function invalidPathApiError(): ApiError {
  return new ApiError({
    status: 0,
    code: "INVALID_PATH",
    message: "Path API tidak valid.",
    kind: "api",
    hasEnvelope: false,
  });
}

export type { ApiErrorBody, ApiErrorEnvelope };
