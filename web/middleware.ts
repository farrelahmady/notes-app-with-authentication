import { NextResponse, type NextRequest } from "next/server.js";
import {
  buildLoginUrl,
  sanitizeNextPath,
} from "./lib/auth/redirect.ts";
import {
  PROTECTED_CACHE_CONTROL,
  PROTECTED_NEXT_HEADER,
  hasSessionCookie,
} from "./lib/auth/server.ts";

export const config = {
  // Hanya halaman terproteksi. Endpoint /api/v1 tidak pernah masuk matcher
  // dan selalu diteruskan apa adanya ke route handler/backend.
  matcher: ["/notes", "/notes/:path*"],
};

function requestUrlOf(request: NextRequest | Request): URL {
  const nextUrl = (request as NextRequest).nextUrl;
  if (nextUrl) {
    return new URL(nextUrl.toString());
  }
  return new URL(request.url);
}

function isProtectedPath(pathname: string): boolean {
  return pathname === "/notes" || pathname.startsWith("/notes/");
}

function redirectToLogin(url: URL, location: string): NextResponse {
  const response = NextResponse.redirect(new URL(location, url.origin));
  response.headers.set("Cache-Control", PROTECTED_CACHE_CONTROL);
  return response;
}

/**
 * Fast-path guard untuk area terproteksi /notes. Middleware hanya memeriksa
 * keberadaan cookie sesi untuk redirect cepat ke /login bila cookie tidak ada;
 * keberadaan cookie tidak pernah dianggap sebagai sesi valid dan middleware
 * tidak memanggil backend. Validitas sesi tetap diverifikasi oleh ProtectedLayout
 * (server-side GET /auth/me dengan cache no-store) dan penanganan 401 terpusat
 * di klien API. Request /api/v1 tidak pernah di-redirect oleh middleware.
 */
export async function middleware(request: NextRequest): Promise<NextResponse> {
  const requestUrl = requestUrlOf(request);
  if (!isProtectedPath(requestUrl.pathname)) {
    return NextResponse.next();
  }

  const currentPath = sanitizeNextPath(
    `${requestUrl.pathname}${requestUrl.search}`,
  );

  if (!hasSessionCookie(request.headers.get("cookie"))) {
    return redirectToLogin(
      requestUrl,
      buildLoginUrl({ next: currentPath, reason: "session_required" }),
    );
  }

  // Lolos fast-path bukan berarti authenticated: layout server tetap
  // memverifikasi sesi ke API sebelum merender konten terproteksi.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(PROTECTED_NEXT_HEADER, currentPath);
  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });
  response.headers.set("Cache-Control", PROTECTED_CACHE_CONTROL);
  return response;
}

export default middleware;
