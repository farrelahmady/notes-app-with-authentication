export const DEFAULT_PROTECTED_PATH = "/notes";
export const LOGIN_PATH = "/login";
export const REGISTER_PATH = "/register";

export const LOGIN_REASONS = [
  "session_required",
  "session",
  "expired",
  "session_expired",
  "session_unavailable",
  "registered",
  "logged_out",
] as const;

export type LoginReason = (typeof LOGIN_REASONS)[number];

const SAME_ORIGIN_BASE = "https://same-origin.invalid";
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F]/;

function hasUnsafeCharacters(value: string): boolean {
  return value.includes("\\") || CONTROL_CHARACTERS.test(value);
}

function hasUnsafeEncodedVariant(value: string): boolean {
  let current = value;
  for (let pass = 0; pass < 2; pass += 1) {
    if (hasUnsafeCharacters(current) || current.startsWith("//")) {
      return true;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return true;
    }
    if (decoded === current) {
      break;
    }
    current = decoded;
  }
  return hasUnsafeCharacters(current) || current.startsWith("//");
}

function decodePathVariants(value: string): string[] {
  const variants = [value];
  let current = value;
  for (let pass = 0; pass < 2; pass += 1) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      break;
    }
    if (decoded === current) {
      break;
    }
    variants.push(decoded);
    current = decoded;
  }
  return variants;
}

function isAuthRoute(pathname: string): boolean {
  return decodePathVariants(pathname).some((candidate) => {
    const normalized = candidate.replace(/\/+$/, "") || "/";
    return (
      normalized === LOGIN_PATH ||
      normalized.startsWith(`${LOGIN_PATH}/`) ||
      normalized === REGISTER_PATH ||
      normalized.startsWith(`${REGISTER_PATH}/`)
    );
  });
}

/**
 * Hanya path relatif same-origin yang diawali satu garis miring dan bukan
 * halaman auth yang dianggap aman sebagai tujuan redirect.
 */
export function isSafeRedirectPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) {
    return false;
  }
  if (!value.startsWith("/") || value.startsWith("//")) {
    return false;
  }
  if (hasUnsafeCharacters(value) || hasUnsafeEncodedVariant(value)) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(value, SAME_ORIGIN_BASE);
  } catch {
    return false;
  }
  if (parsed.origin !== SAME_ORIGIN_BASE) {
    return false;
  }
  if (isAuthRoute(parsed.pathname)) {
    return false;
  }
  return true;
}

export function sanitizeNextPath(
  value: unknown,
  fallback: string = DEFAULT_PROTECTED_PATH,
): string {
  if (isSafeRedirectPath(value)) {
    return value;
  }
  return isSafeRedirectPath(fallback) ? fallback : DEFAULT_PROTECTED_PATH;
}

export const sanitizeRedirectPath = sanitizeNextPath;
export const sanitizeNext = sanitizeNextPath;

export function resolvePostLoginDestination(value: unknown): string {
  return sanitizeNextPath(value, DEFAULT_PROTECTED_PATH);
}

export function buildLoginUrl(
  options: {
    next?: string | null;
    reason?: LoginReason | string | null;
  } = {},
): string {
  const params = new URLSearchParams();
  if (
    options.next !== undefined &&
    options.next !== null &&
    options.next.length > 0
  ) {
    params.set("next", sanitizeNextPath(options.next));
  }
  if (
    typeof options.reason === "string" &&
    (LOGIN_REASONS as readonly string[]).includes(options.reason)
  ) {
    params.set("reason", options.reason);
  }
  const query = params.toString();
  return query ? `${LOGIN_PATH}?${query}` : LOGIN_PATH;
}

export function buildRegisterUrl(
  options: {
    next?: string | null;
  } = {},
): string {
  const params = new URLSearchParams();
  if (
    options.next !== undefined &&
    options.next !== null &&
    options.next.length > 0
  ) {
    params.set("next", sanitizeNextPath(options.next));
  }
  const query = params.toString();
  return query ? `${REGISTER_PATH}?${query}` : REGISTER_PATH;
}
