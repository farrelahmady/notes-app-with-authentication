import type { SessionCheckResult } from "../api/types.ts";
import { DEFAULT_PROTECTED_PATH, sanitizeNextPath } from "./redirect.ts";

export interface AuthPageAccessDecision {
  redirectTo: string | null;
  next: string;
  sessionUnavailable: boolean;
}

/**
 * Keputusan halaman auth (Server Component): sesi authenticated langsung
 * diarahkan ke next aman atau /notes; unauthenticated/unavailable tetap
 * menampilkan form dan tidak pernah dianggap login.
 */
export function decideAuthPageAccess(
  result: SessionCheckResult,
  nextParam?: unknown,
): AuthPageAccessDecision {
  const safeNext = sanitizeNextPath(nextParam, DEFAULT_PROTECTED_PATH);
  if (result.status === "authenticated") {
    return {
      redirectTo: safeNext,
      next: safeNext,
      sessionUnavailable: false,
    };
  }
  return {
    redirectTo: null,
    next: safeNext,
    sessionUnavailable: result.status === "unavailable",
  };
}

export function firstSearchParam(
  value: string | string[] | undefined,
): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}
