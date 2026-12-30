import { NextResponse, type NextRequest } from "next/server.js";
import { sanitizeNextPath } from "./lib/auth/redirect.ts";
import {
  PROTECTED_CACHE_CONTROL,
  PROTECTED_NEXT_HEADER,
  guardProtectedRequest,
} from "./lib/auth/server.ts";

export const config = {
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
 * Guard lapis pertama untuk area terproteksi /notes. Middleware hanya
 * memverifikasi sesi ke backend dan tidak pernah merender konten terproteksi.
 * Semua keputusan selain authenticated adalah fail-closed ke /login.
 */
export async function middleware(request: NextRequest): Promise<NextResponse> {
  const requestUrl = requestUrlOf(request);
  if (!isProtectedPath(requestUrl.pathname)) {
    return NextResponse.next();
  }

  const currentPath = sanitizeNextPath(
    `${requestUrl.pathname}${requestUrl.search}`,
  );
  const decision = await guardProtectedRequest(
    request.headers.get("cookie"),
    currentPath,
  );

  if (!decision.allowed) {
    return redirectToLogin(requestUrl, decision.redirectTo);
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(PROTECTED_NEXT_HEADER, currentPath);
  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });
  response.headers.set("Cache-Control", PROTECTED_CACHE_CONTROL);
  return response;
}

export default middleware;
