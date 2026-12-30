import { isApiError } from "../api/errors.ts";
import { serverApiRequest } from "../api/server.ts";
import type { SessionCheckResult, SessionUser } from "../api/types.ts";
import {
  DEFAULT_PROTECTED_PATH,
  buildLoginUrl,
  sanitizeNextPath,
  type LoginReason,
} from "./redirect.ts";

export const SESSION_ENDPOINT = "/auth/me";
export const SESSION_COOKIE_NAME = "session";
export const PROTECTED_NEXT_HEADER = "x-protected-next-path";
export const PROTECTED_CACHE_CONTROL = "private, no-store";

export interface VerifySessionOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

export function hasSessionCookie(
  cookieHeader: string | null | undefined,
): boolean {
  if (typeof cookieHeader !== "string" || cookieHeader.trim().length === 0) {
    return false;
  }
  return cookieHeader.split(";").some((part) => {
    const separator = part.indexOf("=");
    if (separator === -1) {
      return false;
    }
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    return name === SESSION_COOKIE_NAME && value.length > 0;
  });
}

function toSessionUser(value: unknown): SessionUser | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.id !== "string" ||
    candidate.id.trim().length === 0 ||
    typeof candidate.email !== "string" ||
    candidate.email.trim().length === 0
  ) {
    return null;
  }
  return { id: candidate.id, email: candidate.email };
}

/**
 * Verifikasi sesi server-side dengan hasil tri-state. unavailable tidak pernah
 * dianggap authenticated; helper tidak melempar error mentah ke UI.
 */
export async function verifySession(
  cookieHeader: string | null | undefined,
  options: VerifySessionOptions = {},
): Promise<SessionCheckResult> {
  if (!hasSessionCookie(cookieHeader)) {
    return { status: "unauthenticated", reason: "missing_cookie" };
  }

  try {
    const response = await serverApiRequest<unknown>(SESSION_ENDPOINT, {
      method: "GET",
      cookieHeader,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
    });
    const user = toSessionUser(response.data);
    if (!user) {
      return { status: "unauthenticated", reason: "invalid" };
    }
    return { status: "authenticated", user };
  } catch (error) {
    if (!isApiError(error)) {
      return { status: "unavailable", reason: "upstream" };
    }
    if (
      error.status === 400 ||
      error.status === 401 ||
      error.code === "INVALID_RESPONSE"
    ) {
      return { status: "unauthenticated", reason: "invalid" };
    }
    if (error.kind === "network") {
      return {
        status: "unavailable",
        reason: error.code === "TIMEOUT" ? "timeout" : "network",
      };
    }
    return { status: "unavailable", reason: "upstream" };
  }
}

export async function requireSession(
  cookieHeader: string | null | undefined,
  options: VerifySessionOptions = {},
): Promise<SessionUser | null> {
  const result = await verifySession(cookieHeader, options);
  return result.status === "authenticated" ? result.user : null;
}

type NonAuthenticatedSessionCheck = Exclude<
  SessionCheckResult,
  { status: "authenticated" }
>;

/**
 * Pemetaan hasil verifikasi ke reason login: tanpa sesi -> session_required,
 * sesi tidak valid/kedaluwarsa -> expired, backend bermasalah ->
 * session_unavailable. Tidak pernah dipakai untuk sesi authenticated.
 */
export function sessionFailureReason(
  result: NonAuthenticatedSessionCheck,
): LoginReason {
  if (result.status === "unavailable") {
    return "session_unavailable";
  }
  return result.reason === "missing_cookie" ? "session_required" : "expired";
}

export type ProtectedAccessDecision =
  | { allowed: true; user: SessionUser }
  | { allowed: false; redirectTo: string; reason: LoginReason };

/**
 * Keputusan guard default-deny yang dipakai protected layout (guard otoritatif)
 * dan helper pengujian. Middleware hanya fast-path keberadaan cookie. Hanya
 * status authenticated yang boleh merender konten terproteksi; unavailable dan
 * unauthenticated selalu menghasilkan redirect login dengan next yang sudah
 * disanitasi.
 */
export function decideProtectedAccess(
  result: SessionCheckResult,
  nextPath?: string | null,
): ProtectedAccessDecision {
  if (result.status === "authenticated") {
    return { allowed: true, user: result.user };
  }
  const reason = sessionFailureReason(result);
  const safeNext = sanitizeNextPath(nextPath ?? DEFAULT_PROTECTED_PATH);
  return {
    allowed: false,
    redirectTo: buildLoginUrl({ next: safeNext, reason }),
    reason,
  };
}

export async function guardProtectedRequest(
  cookieHeader: string | null | undefined,
  nextPath?: string | null,
  options: VerifySessionOptions = {},
): Promise<ProtectedAccessDecision> {
  const result = await verifySession(cookieHeader, options);
  return decideProtectedAccess(result, nextPath);
}
