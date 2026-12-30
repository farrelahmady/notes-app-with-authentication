import { apiRequest } from "./client.ts";
import { ApiError, isApiError } from "./errors.ts";
import type {
  LoginRequest,
  RegisterRequest,
  SessionCheckResult,
  SessionUser,
} from "./types.ts";

/**
 * Pemetaan operationId OpenAPI ke method/path diisolasi di modul ini.
 * Password hanya dikirim di body JSON, tidak pernah di URL, storage, atau log.
 */
export const AUTH_OPERATIONS = {
  registerUser: { method: "POST", path: "/auth/register" },
  loginUser: { method: "POST", path: "/auth/login" },
  logoutUser: { method: "POST", path: "/auth/logout" },
  getCurrentUser: { method: "GET", path: "/auth/me" },
  getSession: { method: "GET", path: "/auth/me" },
} as const;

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

function invalidSessionPayloadError(): ApiError {
  return new ApiError({
    status: 502,
    code: "INVALID_RESPONSE",
    message: "Respons autentikasi tidak valid. Silakan coba lagi.",
    kind: "upstream",
  });
}

export async function register(input: RegisterRequest): Promise<SessionUser> {
  const response = await apiRequest<unknown>(
    AUTH_OPERATIONS.registerUser.path,
    {
      method: AUTH_OPERATIONS.registerUser.method,
      body: { email: input.email, password: input.password },
      authMode: "none",
    },
  );
  const user = toSessionUser(response.data);
  if (!user) {
    throw invalidSessionPayloadError();
  }
  return user;
}

export async function login(input: LoginRequest): Promise<SessionUser> {
  const response = await apiRequest<unknown>(AUTH_OPERATIONS.loginUser.path, {
    method: AUTH_OPERATIONS.loginUser.method,
    body: { email: input.email, password: input.password },
    authMode: "none",
  });
  const user = toSessionUser(response.data);
  if (!user) {
    throw invalidSessionPayloadError();
  }
  return user;
}

export async function logout(): Promise<void> {
  await apiRequest<null>(AUTH_OPERATIONS.logoutUser.path, {
    method: AUTH_OPERATIONS.logoutUser.method,
    authMode: "logout",
  });
}

export async function getSession(): Promise<SessionUser> {
  const response = await apiRequest<unknown>(
    AUTH_OPERATIONS.getSession.path,
    {
      method: AUTH_OPERATIONS.getSession.method,
      authMode: "none",
    },
  );
  const user = toSessionUser(response.data);
  if (!user) {
    throw invalidSessionPayloadError();
  }
  return user;
}

/**
 * Status sesi browser dinormalisasi tri-state agar pemanggil tidak perlu
 * menangani status HTTP mentah.
 */
export async function checkSession(): Promise<SessionCheckResult> {
  try {
    const response = await apiRequest<unknown>(
      AUTH_OPERATIONS.getSession.path,
      {
        method: AUTH_OPERATIONS.getSession.method,
        authMode: "none",
      },
    );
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
