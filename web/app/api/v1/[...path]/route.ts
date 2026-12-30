import { ApiError } from "../../../../lib/api/errors.ts";
import { serverApiFetch } from "../../../../lib/api/server.ts";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F]/;
const PROXY_TIMEOUT_MS = 15_000;

type RouteContext = {
  params: Promise<{ path: string[] }>;
};

function jsonError(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function resolvePathSegments(rawPath: unknown): string[] | null {
  if (!Array.isArray(rawPath) || rawPath.length === 0) {
    return null;
  }
  const segments: string[] = [];
  for (const rawSegment of rawPath) {
    if (typeof rawSegment !== "string" || rawSegment.length === 0) {
      return null;
    }
    if (
      rawSegment === "." ||
      rawSegment === ".." ||
      rawSegment.includes("/") ||
      rawSegment.includes("\\") ||
      CONTROL_CHARACTERS.test(rawSegment)
    ) {
      return null;
    }
    segments.push(rawSegment);
  }
  return segments;
}

function requestMatchesPath(request: Request, segments: string[]): boolean {
  const pathname = new URL(request.url).pathname;
  if (pathname === "/api/v1" || !pathname.startsWith("/api/v1/")) {
    return false;
  }
  if (pathname.includes("\\") || CONTROL_CHARACTERS.test(pathname)) {
    return false;
  }

  const rawSegments = pathname.slice("/api/v1/".length).split("/");
  if (rawSegments.length !== segments.length) {
    return false;
  }
  try {
    return rawSegments.every(
      (rawSegment, index) =>
        decodeURIComponent(rawSegment) === segments[index],
    );
  } catch {
    return false;
  }
}

async function forward(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  let params: { path?: unknown };
  try {
    params = (await context.params) as { path?: unknown };
  } catch {
    return jsonError(400, "INVALID_PATH", "Path API tidak valid.");
  }

  const segments = resolvePathSegments(params.path);
  if (!segments || !requestMatchesPath(request, segments)) {
    return jsonError(400, "INVALID_PATH", "Path API tidak valid.");
  }

  const requestUrl = new URL(request.url);
  const apiPath = `/${segments
    .map((segment) => encodeURIComponent(segment))
    .join("/")}${requestUrl.search}`;

  const headers = new Headers();
  const cookie = request.headers.get("cookie");
  if (cookie) {
    headers.set("Cookie", cookie);
  }
  const contentType = request.headers.get("content-type");
  if (contentType) {
    headers.set("Content-Type", contentType);
  }
  const accept = request.headers.get("accept");
  if (accept) {
    headers.set("Accept", accept);
  }

  let rawBody: ArrayBuffer | undefined;
  if (request.method !== "GET" && request.method !== "HEAD") {
    const buffer = await request.arrayBuffer();
    if (buffer.byteLength > 0) {
      rawBody = buffer;
    }
  }

  let upstream: Response;
  try {
    upstream = await serverApiFetch(apiPath, {
      method: request.method,
      headers,
      rawBody,
      timeoutMs: PROXY_TIMEOUT_MS,
    });
  } catch (error) {
    if (error instanceof ApiError && error.code === "TIMEOUT") {
      return jsonError(
        504,
        "UPSTREAM_TIMEOUT",
        "Layanan tidak merespons tepat waktu. Silakan coba lagi.",
      );
    }
    return jsonError(
      502,
      "UPSTREAM_UNAVAILABLE",
      "Layanan tidak dapat dihubungi. Silakan coba lagi.",
    );
  }

  const responseHeaders = new Headers();
  const upstreamContentType = upstream.headers.get("content-type");
  if (upstreamContentType) {
    responseHeaders.set("Content-Type", upstreamContentType);
  }
  responseHeaders.set("Cache-Control", "no-store");
  for (const setCookie of upstream.headers.getSetCookie()) {
    responseHeaders.append("Set-Cookie", setCookie);
  }

  const nullBodyStatus =
    upstream.status === 204 ||
    upstream.status === 205 ||
    upstream.status === 304;
  if (nullBodyStatus) {
    return new Response(null, {
      status: upstream.status,
      headers: responseHeaders,
    });
  }

  let responseBody: ArrayBuffer;
  try {
    responseBody = await upstream.arrayBuffer();
  } catch {
    return jsonError(
      502,
      "UPSTREAM_UNAVAILABLE",
      "Layanan tidak dapat dihubungi. Silakan coba lagi.",
    );
  }

  return new Response(responseBody, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

export function GET(request: Request, context: RouteContext): Promise<Response> {
  return forward(request, context);
}

export function POST(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  return forward(request, context);
}

export function PUT(request: Request, context: RouteContext): Promise<Response> {
  return forward(request, context);
}

export function PATCH(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  return forward(request, context);
}

export function DELETE(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  return forward(request, context);
}
