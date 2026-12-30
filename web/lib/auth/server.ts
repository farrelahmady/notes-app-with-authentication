import { isApiError } from "../api/errors.ts";
import { serverApiRequest } from "../api/server.ts";
import type { SessionCheckResult, SessionUser } from "../api/types.ts";

export const SESSION_ENDPOINT = "/auth/session";

export interface VerifySessionOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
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
  if (!cookieHeader || cookieHeader.trim().length === 0) {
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
    if (error.status === 400 || error.status === 401) {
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
