import {
  currentBrowserRelativePath,
  fullNavigate,
} from "../auth/browser-navigation.ts";
import { notifySessionExpired } from "../auth/session-events.ts";
import { buildSessionExpiredUrl } from "../auth/session-expiry.ts";
import {
  ApiError,
  abortedApiError,
  apiErrorFromResponse,
  invalidPathApiError,
  invalidResponseError,
  networkApiError,
  parseSuccessEnvelope,
  safeJsonParse,
  timeoutApiError,
} from "./errors.ts";
import { ApiPathError, appendQuery, type QueryInput } from "./path.ts";
import type { ApiSuccess, AuthMode } from "./types.ts";

export const DEFAULT_API_TIMEOUT_MS = 10_000;

export interface ApiRequestOptions {
  method?: string;
  headers?: HeadersInit;
  body?: unknown;
  authMode?: AuthMode;
  query?: QueryInput;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

/**
 * Satu-satunya transport browser ke backend aplikasi. Selalu memakai path
 * relatif /api/v1, credentials include, dan tidak pernah menyimpan token di
 * storage/URL/log. Amplop sukses {data, meta?} dan error {error:{...}} dibaca
 * secara terpusat.
 */
export function buildApiUrl(path: string, query?: QueryInput): string {
  try {
    return `/api/v1${appendQuery(path, query)}`;
  } catch (error) {
    if (error instanceof ApiPathError) {
      throw invalidPathApiError();
    }
    throw error;
  }
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<ApiSuccess<T>> {
  const url = buildApiUrl(path, options.query);

  const method = (
    options.method ?? (options.body !== undefined ? "POST" : "GET")
  ).toUpperCase();
  const authMode: AuthMode = options.authMode ?? "session";

  const headers = new Headers(options.headers);
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }

  let serializedBody: string | undefined;
  if (options.body !== undefined) {
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    try {
      serializedBody = JSON.stringify(options.body);
    } catch {
      throw invalidPathApiError();
    }
    if (serializedBody === undefined) {
      throw invalidPathApiError();
    }
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw networkApiError();
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  const externalSignal = options.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  let response: Response;
  let bodyText: string;
  try {
    response = await fetchImpl(url, {
      method,
      headers,
      body: serializedBody,
      credentials: "include",
      cache: "no-store",
      redirect: "manual",
      signal: controller.signal,
    });
    bodyText = await response.text();
  } catch {
    if (timedOut) {
      throw timeoutApiError();
    }
    if (externalSignal?.aborted) {
      throw abortedApiError();
    }
    throw networkApiError();
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }

  const requestIdHeader = response.headers.get("x-request-id");

  if (response.ok) {
    if (response.status === 204) {
      if (authMode === "logout") {
        return { data: null as T };
      }
      throw invalidResponseError(response.status, requestIdHeader);
    }
    const payload = safeJsonParse(bodyText);
    const success = parseSuccessEnvelope<T>(payload);
    if (!success) {
      throw invalidResponseError(response.status, requestIdHeader);
    }
    return success;
  }

  if (response.status === 401 && authMode === "logout") {
    const requestId = requestIdHeader?.trim();
    return requestId
      ? { data: null as T, meta: { requestId } }
      : { data: null as T };
  }

  const apiError = apiErrorFromResponse({
    status: response.status,
    bodyText,
    requestIdHeader,
  });

  // Hanya amplop kanonik 401 UNAUTHENTICATED pada endpoint terproteksi yang
  // memicu transisi sesi. Respons non-envelope/status lain tetap dipetakan
  // sebagai error umum tanpa redirect.
  if (
    response.status === 401 &&
    authMode === "session" &&
    apiError.hasEnvelope &&
    apiError.code === "UNAUTHENTICATED"
  ) {
    const handled = notifySessionExpired();
    if (!handled) {
      // Fallback bila event bus belum terpasang (mis. halaman di luar
      // provider): tetap clear-render lewat navigasi penuh non-data.
      fullNavigate(
        buildSessionExpiredUrl(currentBrowserRelativePath() || undefined),
      );
    }
  }

  throw apiError;
}

export { ApiError };
