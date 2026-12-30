import {
  abortedApiError,
  apiErrorFromResponse,
  invalidPathApiError,
  invalidResponseError,
  networkApiError,
  parseSuccessEnvelope,
  safeJsonParse,
  timeoutApiError,
} from "./errors.ts";
import {
  API_V1_PREFIX,
  ApiPathError,
  appendQuery,
  type QueryInput,
} from "./path.ts";
import type { ApiSuccess } from "./types.ts";

export const DEFAULT_API_INTERNAL_URL = "http://127.0.0.1:8080";
export const DEFAULT_SERVER_API_TIMEOUT_MS = 10_000;

export function getApiInternalUrl(): string {
  const configured = process.env.API_INTERNAL_URL?.trim();
  const base =
    configured && configured.length > 0 ? configured : DEFAULT_API_INTERNAL_URL;
  return base.replace(/\/+$/, "");
}

export interface ServerApiOptions {
  method?: string;
  cookieHeader?: string | null;
  headers?: HeadersInit;
  body?: unknown;
  rawBody?: BodyInit | null;
  query?: QueryInput;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

function buildServerApiUrl(path: string, query?: QueryInput): string {
  let relativePath: string;
  try {
    relativePath = appendQuery(path, query);
  } catch (error) {
    if (error instanceof ApiPathError) {
      throw invalidPathApiError();
    }
    throw error;
  }
  return `${getApiInternalUrl()}${API_V1_PREFIX}${relativePath}`;
}

/**
 * Fetch server-side mentah ke backend: meneruskan Cookie, no-store, redirect
 * manual, timeout, dan tidak pernah mencatat cookie atau body ke log.
 */
export async function serverApiFetch(
  path: string,
  options: ServerApiOptions = {},
): Promise<Response> {
  const url = buildServerApiUrl(path, options.query);
  const method = (options.method ?? "GET").toUpperCase();
  const headers = new Headers(options.headers);

  if (options.cookieHeader && options.cookieHeader.trim().length > 0) {
    headers.set("Cookie", options.cookieHeader);
  }

  let body: BodyInit | undefined;
  if (options.rawBody !== undefined) {
    body = options.rawBody === null ? undefined : options.rawBody;
  } else if (options.body !== undefined) {
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const serialized = JSON.stringify(options.body);
    if (serialized === undefined) {
      throw invalidPathApiError();
    }
    body = serialized;
  }
  if (method === "GET" || method === "HEAD") {
    body = undefined;
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw networkApiError();
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_SERVER_API_TIMEOUT_MS;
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

  try {
    return await fetchImpl(url, {
      method,
      headers,
      body,
      cache: "no-store",
      redirect: "manual",
      signal: controller.signal,
    });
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
}

export async function serverApiRequest<T>(
  path: string,
  options: ServerApiOptions = {},
): Promise<ApiSuccess<T>> {
  const headers = new Headers(options.headers);
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }

  const response = await serverApiFetch(path, { ...options, headers });
  let bodyText: string;
  try {
    bodyText = await response.text();
  } catch {
    throw networkApiError();
  }

  const requestIdHeader = response.headers.get("x-request-id");
  if (response.ok) {
    const payload = safeJsonParse(bodyText);
    const success = parseSuccessEnvelope<T>(payload);
    if (!success) {
      throw invalidResponseError(response.status, requestIdHeader);
    }
    return success;
  }

  throw apiErrorFromResponse({
    status: response.status,
    bodyText,
    requestIdHeader,
  });
}
