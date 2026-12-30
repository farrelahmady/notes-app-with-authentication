/**
 * Sumber tunggal pemetaan error UI untuk seluruh halaman aplikasi.
 *
 * Modul ini sengaja tidak bergantung pada React, DOM, atau transport fetch.
 * Parser amplop error bersifat ketat: hanya objek dengan tepat satu key
 * top-level `error` dan key error yang dikenal yang diterima. Respons non-
 * envelope/rusak tidak pernah disimpan atau dirender mentah; pemanggil hanya
 * menerima pesan umum yang aman.
 */

export const ERROR_CODES = {
  validation: "VALIDATION_ERROR",
  unauthenticated: "UNAUTHENTICATED",
  invalidCredentials: "INVALID_CREDENTIALS",
  notFound: "NOT_FOUND",
  emailAlreadyExists: "EMAIL_ALREADY_EXISTS",
  internal: "INTERNAL_ERROR",
} as const;

export const ERROR_MESSAGES = {
  validation:
    "Data yang Anda masukkan belum valid. Periksa kembali isian formulir.",
  invalidCredentials: "Email atau password salah.",
  sessionExpired:
    "Sesi tidak valid atau telah berakhir. Silakan masuk kembali.",
  notFound: "Catatan tidak ditemukan.",
  notFoundDescription: "Catatan yang Anda cari tidak tersedia.",
  emailAlreadyExists: "Email sudah terdaftar.",
  invalidNoteLink: "Tautan catatan tidak valid.",
  network: "Tidak dapat terhubung ke server. Periksa koneksi Anda.",
  server: "Terjadi kesalahan pada server. Silakan coba lagi.",
  generic: "Permintaan tidak dapat diproses. Silakan coba lagi.",
  invalidResponse: "Respons server tidak valid. Silakan coba lagi.",
} as const;

export const ERROR_FIELD_FALLBACKS = {
  email: "Format email tidak valid.",
  password: "Kata sandi minimal 8 karakter.",
  title:
    "Judul tidak valid. Pastikan judul tidak kosong dan bukan karakter terlarang.",
  content:
    "Isi catatan tidak valid. Pastikan isi berupa teks tanpa karakter NUL.",
  q: "Kata kunci pencarian tidak valid.",
  id: ERROR_MESSAGES.invalidNoteLink,
} as const;

export interface ParsedErrorBody {
  code: string;
  message: string;
  details?: Record<string, string>;
  requestId?: string;
}

export interface ParsedErrorEnvelope {
  error: ParsedErrorBody;
}

export type ErrorContext =
  | "login"
  | "register"
  | "notes"
  | "note-detail"
  | "note-editor"
  | "note-create"
  | "protected"
  | "generic";

export interface ErrorContextOptions {
  context?: ErrorContext;
  next?: string | null;
}

export type MapErrorContext = ErrorContext | ErrorContextOptions | undefined;

export type MappedErrorKind =
  | "validation"
  | "unauthorized"
  | "not-found"
  | "conflict"
  | "server"
  | "network"
  | "unknown";

export interface MappedError {
  status: number;
  code: string;
  kind: MappedErrorKind;
  message: string;
  fieldErrors: Record<string, string>;
  formError: string;
  requiresRedirect: boolean;
  redirectToLogin: boolean;
  redirectReason: "session" | null;
  retryable: boolean;
}

const UNSAFE_CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const ERROR_ENVELOPE_KEYS = new Set(["code", "message", "details", "requestId"]);
const INTERNAL_DETAIL_MARKERS = [
  /<\/?[a-z!][^>]*>/i,
  /(?:^|\n)\s*at\s+\S+/,
  /\b(?:[A-Z][A-Za-z0-9]*Error|Error):/,
  /\b(?:goroutine|panic|stack\s*trace|sqlstate|postgres(?:ql)?|internal|secret\.internal)\b/i,
  /\b(?:select|insert|update|delete)\b[\s\S]*\b(?:from|into|set|where)\b/i,
  /(?:^|[\s"'(])(?:\/|[A-Za-z]:\\)[^\s"')]+/,
  /\b(?:api|web|lib|src|app)\/[A-Za-z0-9_./-]+/,
  /\.(?:go|ts|tsx|js|jsx|mjs|cjs|sql|json|ya?ml|env)\b/i,
  /\.(?:go|ts|tsx|js|mjs|sql):\d+/i,
  /https?:\/\//i,
];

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
 * Pesan dari server hanya aman ditampilkan jika berupa teks UI biasa. HTML,
 * stack trace, SQL, path file, URL, dan penanda internal selalu ditolak.
 */
export function isUnsafeDisplayMessage(message: string): boolean {
  if (typeof message !== "string" || message.length === 0 || message.length > 500) {
    return true;
  }
  if (UNSAFE_CONTROL_CHARACTERS.test(message)) {
    return true;
  }
  return INTERNAL_DETAIL_MARKERS.some((pattern) => pattern.test(message));
}

function isSafeDetailMessage(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 200) {
    return false;
  }
  if (isUnsafeDisplayMessage(trimmed)) {
    return false;
  }
  // Dump JSON/array atau key-value mentah tidak boleh menjadi pesan field.
  if (/[{}[\]]/.test(trimmed)) {
    return false;
  }
  return true;
}

/**
 * Parser ketat amplop error Core Standard. Menolak key top-level tambahan,
 * key error asing, tipe details selain map string->string, serta requestId
 * kosong/non-string. Nilai tidak dikenal dikembalikan null (tanpa menyimpan
 * body mentah).
 */
export function parseErrorEnvelope(payload: unknown): ParsedErrorEnvelope | null {
  if (!isRecord(payload)) {
    return null;
  }
  const topLevelKeys = Object.keys(payload);
  if (topLevelKeys.length !== 1 || topLevelKeys[0] !== "error") {
    return null;
  }
  if (!isRecord(payload.error)) {
    return null;
  }
  const rawError = payload.error;
  for (const key of Object.keys(rawError)) {
    if (!ERROR_ENVELOPE_KEYS.has(key)) {
      return null;
    }
  }

  const code = nonEmptyString(rawError.code);
  const message = nonEmptyString(rawError.message);
  if (!code || !message) {
    return null;
  }

  let details: Record<string, string> | undefined;
  if (rawError.details !== undefined) {
    if (!isRecord(rawError.details)) {
      return null;
    }
    const parsedDetails: Record<string, string> = {};
    for (const [field, rawValue] of Object.entries(rawError.details)) {
      if (field.trim().length === 0 || typeof rawValue !== "string") {
        return null;
      }
      const value = rawValue.trim();
      if (value.length === 0) {
        return null;
      }
      parsedDetails[field] = value;
    }
    details = parsedDetails;
  }

  let requestId: string | undefined;
  if (rawError.requestId !== undefined) {
    requestId = nonEmptyString(rawError.requestId);
    if (!requestId) {
      return null;
    }
  }

  const body: ParsedErrorBody = { code, message };
  if (details !== undefined) {
    body.details = details;
  }
  if (requestId !== undefined) {
    body.requestId = requestId;
  }
  return { error: body };
}

export const parseErrorEnvelopeStrict = parseErrorEnvelope;

const AUTH_CONTEXTS = new Set<ErrorContext>(["login", "register"]);
const NOTE_CONTEXTS = new Set<ErrorContext>([
  "notes",
  "note-detail",
  "note-editor",
  "note-create",
]);
const KNOWN_FIELDS = new Set([
  "email",
  "password",
  "title",
  "content",
  "q",
  "id",
]);
const FORM_LEVEL_FIELDS = new Set(["body", "contentType"]);

function resolveContext(context: MapErrorContext): {
  name: ErrorContext;
  next: string | null;
} {
  if (typeof context === "string") {
    return { name: context, next: null };
  }
  if (isRecord(context)) {
    const candidate = context.context;
    const name =
      typeof candidate === "string" ? (candidate as ErrorContext) : "generic";
    const next =
      typeof context.next === "string" && context.next.trim().length > 0
        ? context.next
        : null;
    return { name, next };
  }
  return { name: "generic", next: null };
}

function fieldAllowedInContext(field: string, context: ErrorContext): boolean {
  if (field === "email" || field === "password") {
    return AUTH_CONTEXTS.has(context) || context === "generic";
  }
  if (field === "q") {
    return context === "notes" || context === "generic";
  }
  if (field === "title" || field === "content") {
    return NOTE_CONTEXTS.has(context) || context === "generic";
  }
  if (field === "id") {
    return NOTE_CONTEXTS.has(context) || context === "generic";
  }
  return false;
}

function safeDetailValue(
  rawValue: unknown,
  field: keyof typeof ERROR_FIELD_FALLBACKS,
): string {
  const fallback = ERROR_FIELD_FALLBACKS[field];
  if (typeof rawValue !== "string") {
    return fallback;
  }
  const trimmed = rawValue.trim();
  if (!isSafeDetailMessage(trimmed)) {
    return fallback;
  }
  return trimmed;
}

function buildMappedError(
  init: Partial<MappedError> & {
    status: number;
    code: string;
    kind: MappedErrorKind;
    message: string;
  },
): MappedError {
  const requiresRedirect = Boolean(init.requiresRedirect);
  return {
    status: init.status,
    code: init.code,
    kind: init.kind,
    message: init.message,
    fieldErrors: init.fieldErrors ?? {},
    formError: init.formError ?? init.message,
    requiresRedirect,
    redirectToLogin: requiresRedirect,
    redirectReason: init.redirectReason ?? (requiresRedirect ? "session" : null),
    retryable: init.retryable ?? false,
  };
}

function mapValidationDetails(
  rawDetails: unknown,
  context: ErrorContext,
): {
  fieldErrors: Record<string, string>;
  formError: string | null;
} {
  if (!isRecord(rawDetails)) {
    return { fieldErrors: {}, formError: null };
  }

  const fieldErrors: Record<string, string> = {};
  let formError: string | null = null;

  for (const [field, rawValue] of Object.entries(rawDetails)) {
    if (typeof rawValue !== "string") {
      continue;
    }
    if (field === "id" && fieldAllowedInContext(field, context)) {
      // ID catatan yang rusak selalu dipetakan ke pesan form-level tautan yang
      // netral, bukan detail server mentah.
      formError = ERROR_MESSAGES.invalidNoteLink;
      continue;
    }
    if (FORM_LEVEL_FIELDS.has(field)) {
      const candidate = rawValue.trim();
      if (candidate.length > 0 && isSafeDetailMessage(candidate)) {
        formError = formError ?? candidate;
      }
      continue;
    }
    if (
      KNOWN_FIELDS.has(field) &&
      fieldAllowedInContext(field, context) &&
      field in ERROR_FIELD_FALLBACKS
    ) {
      const key = field as keyof typeof ERROR_FIELD_FALLBACKS;
      fieldErrors[field] = safeDetailValue(rawValue, key);
    }
  }

  return { fieldErrors, formError };
}

/**
 * Satu-satunya pemetaan (status, code, details, context) -> pesan UI.
 * `message` dari server tidak pernah dipakai di sini. Details hanya dibaca
 * untuk 400 VALIDATION_ERROR dan hanya field yang dikenal.
 */
export function mapError(
  status: number,
  code: string,
  details?: unknown,
  context?: MapErrorContext,
): MappedError {
  const resolved = resolveContext(context);
  const contextName = resolved.name;
  const normalizedCode = typeof code === "string" ? code.trim() : "";

  if (status === 400 && normalizedCode === ERROR_CODES.validation) {
    const { fieldErrors, formError } = mapValidationDetails(
      details,
      contextName,
    );
    const message = formError ?? ERROR_MESSAGES.validation;
    return buildMappedError({
      status,
      code: normalizedCode,
      kind: "validation",
      message,
      fieldErrors,
      formError: message,
    });
  }

  if (status === 401 && normalizedCode === ERROR_CODES.invalidCredentials) {
    return buildMappedError({
      status,
      code: normalizedCode,
      kind: "unauthorized",
      message: ERROR_MESSAGES.invalidCredentials,
      retryable: false,
    });
  }

  if (status === 401) {
    const isAuthPage = AUTH_CONTEXTS.has(contextName);
    // Respons 401 apa pun pada konteks terproteksi adalah sesi berakhir,
    // termasuk body non-envelope dengan kode fallback REQUEST_FAILED.
    if (normalizedCode === ERROR_CODES.unauthenticated || !isAuthPage) {
      return buildMappedError({
        status,
        code: normalizedCode || ERROR_CODES.unauthenticated,
        kind: "unauthorized",
        message: ERROR_MESSAGES.sessionExpired,
        requiresRedirect: !isAuthPage,
        redirectReason: isAuthPage ? null : "session",
        retryable: false,
      });
    }
  }

  if (status === 404 && normalizedCode === ERROR_CODES.notFound) {
    return buildMappedError({
      status,
      code: normalizedCode,
      kind: "not-found",
      message: ERROR_MESSAGES.notFound,
      retryable: false,
    });
  }

  if (status === 409 && normalizedCode === ERROR_CODES.emailAlreadyExists) {
    return buildMappedError({
      status,
      code: normalizedCode,
      kind: "conflict",
      message: ERROR_MESSAGES.emailAlreadyExists,
      fieldErrors: { email: ERROR_MESSAGES.emailAlreadyExists },
      retryable: false,
    });
  }

  if (normalizedCode === "NETWORK_ERROR" || normalizedCode === "TIMEOUT") {
    return buildMappedError({
      status: 0,
      code: normalizedCode,
      kind: "network",
      message: ERROR_MESSAGES.network,
      retryable: true,
    });
  }

  if (status >= 500 && normalizedCode === ERROR_CODES.internal) {
    return buildMappedError({
      status,
      code: normalizedCode,
      kind: "server",
      message: ERROR_MESSAGES.server,
      retryable: true,
    });
  }

  // Respons non-envelope (REQUEST_FAILED/UNKNOWN_ERROR), status tak dikenal,
  // atau kombinasi status/kode di luar kontrak selalu memakai pesan umum.
  return buildMappedError({
    status,
    code: normalizedCode || "REQUEST_FAILED",
    kind: "unknown",
    message: ERROR_MESSAGES.generic,
    retryable: true,
  });
}

export const isAuthContext = (context: ErrorContext): boolean =>
  AUTH_CONTEXTS.has(context);
