import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  decideProtectedAccess,
  guardProtectedRequest,
  hasSessionCookie,
  requireSession,
  sessionFailureReason,
  verifySession,
} from "../lib/auth/server.ts";

function jsonResponse(body, options = {}) {
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers: {
      "content-type": "application/json",
      ...(options.headers ?? {}),
    },
  });
}

test("hasSessionCookie hanya mengenali cookie sesi bernilai tidak kosong", () => {
  assert.equal(hasSessionCookie(null), false);
  assert.equal(hasSessionCookie(""), false);
  assert.equal(hasSessionCookie("theme=dark"), false);
  assert.equal(hasSessionCookie("session="), false);
  assert.equal(hasSessionCookie("session=opaque"), true);
  assert.equal(hasSessionCookie("theme=dark; session=opaque"), true);
});

test("verifySession tidak memanggil backend tanpa cookie sesi", async () => {
  const result = await verifySession("theme=dark", {
    fetchImpl: async () => {
      assert.fail("fetch tidak boleh dipanggil tanpa cookie sesi");
    },
  });
  assert.deepEqual(result, {
    status: "unauthenticated",
    reason: "missing_cookie",
  });
});

test("verifySession tri-state: authenticated, unauthenticated, unavailable", async () => {
  const authenticated = await verifySession("session=opaque", {
    fetchImpl: async (_url, init) => {
      assert.equal(
        new Headers(init.headers).get("cookie"),
        "session=opaque",
      );
      assert.equal(init.cache, "no-store");
      assert.equal(init.redirect, "manual");
      return jsonResponse({
        data: { id: "user-1", email: "user@example.com" },
        meta: { requestId: "req-1" },
      });
    },
  });
  assert.deepEqual(authenticated, {
    status: "authenticated",
    user: { id: "user-1", email: "user@example.com" },
  });

  const invalidPayload = await verifySession("session=opaque", {
    fetchImpl: async () => jsonResponse({ data: { id: "user-1" } }),
  });
  assert.deepEqual(invalidPayload, {
    status: "unauthenticated",
    reason: "invalid",
  });

  const missingEnvelopePayload = await verifySession("session=opaque", {
    fetchImpl: async () => jsonResponse({}),
  });
  assert.deepEqual(missingEnvelopePayload, {
    status: "unauthenticated",
    reason: "invalid",
  });

  const unauthorized = await verifySession("session=opaque", {
    fetchImpl: async () =>
      jsonResponse(
        {
          error: {
            code: "UNAUTHENTICATED",
            message: "Authentication required",
            requestId: "req-401",
          },
        },
        { status: 401 },
      ),
  });
  assert.deepEqual(unauthorized, {
    status: "unauthenticated",
    reason: "invalid",
  });

  const serverError = await verifySession("session=opaque", {
    fetchImpl: async () =>
      jsonResponse(
        { error: { code: "INTERNAL_ERROR", message: "Gagal" } },
        { status: 503 },
      ),
  });
  assert.deepEqual(serverError, {
    status: "unavailable",
    reason: "upstream",
  });

  const network = await verifySession("session=opaque", {
    fetchImpl: async () => {
      throw new TypeError("fetch failed");
    },
  });
  assert.deepEqual(network, {
    status: "unavailable",
    reason: "network",
  });

  const timeout = await verifySession("session=opaque", {
    timeoutMs: 20,
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      }),
  });
  assert.deepEqual(timeout, {
    status: "unavailable",
    reason: "timeout",
  });
});

test("requireSession fail-closed: hanya authenticated yang mengembalikan user", async () => {
  const authenticated = await requireSession("session=opaque", {
    fetchImpl: async () =>
      jsonResponse({ data: { id: "user-1", email: "user@example.com" } }),
  });
  assert.deepEqual(authenticated, {
    id: "user-1",
    email: "user@example.com",
  });

  for (const fetchImpl of [
    async () =>
      jsonResponse(
        { error: { code: "UNAUTHENTICATED", message: "Authentication required" } },
        { status: 401 },
      ),
    async () =>
      jsonResponse(
        { error: { code: "INTERNAL_ERROR", message: "Gagal" } },
        { status: 500 },
      ),
    async () => {
      throw new TypeError("fetch failed");
    },
  ]) {
    const user = await requireSession("session=opaque", { fetchImpl });
    assert.equal(user, null);
  }
  assert.equal(await requireSession(null), null);
});

test("decideProtectedAccess memetakan reason dan menyaring next", () => {
  const authenticated = decideProtectedAccess(
    {
      status: "authenticated",
      user: { id: "user-1", email: "user@example.com" },
    },
    "/notes/1",
  );
  assert.equal(authenticated.allowed, true);
  assert.deepEqual(authenticated.user, {
    id: "user-1",
    email: "user@example.com",
  });

  const missing = decideProtectedAccess(
    { status: "unauthenticated", reason: "missing_cookie" },
    "/notes/1?tab=all",
  );
  assert.equal(missing.allowed, false);
  assert.equal(missing.reason, "session_required");
  let missingUrl = new URL(missing.redirectTo, "https://app.example");
  assert.equal(missingUrl.pathname, "/login");
  assert.equal(missingUrl.searchParams.get("next"), "/notes/1?tab=all");
  assert.equal(missingUrl.searchParams.get("reason"), "session_required");

  const invalid = decideProtectedAccess(
    { status: "unauthenticated", reason: "invalid" },
    "/notes/1",
  );
  assert.equal(invalid.allowed, false);
  assert.equal(invalid.reason, "expired");
  let invalidUrl = new URL(invalid.redirectTo, "https://app.example");
  assert.equal(invalidUrl.searchParams.get("reason"), "expired");

  const unavailable = decideProtectedAccess(
    { status: "unavailable", reason: "timeout" },
    "https://evil.example/steal",
  );
  assert.equal(unavailable.allowed, false);
  assert.equal(unavailable.reason, "session_unavailable");
  const unavailableUrl = new URL(unavailable.redirectTo, "https://app.example");
  assert.equal(unavailableUrl.origin, "https://app.example");
  assert.equal(unavailableUrl.pathname, "/login");
  assert.equal(unavailableUrl.searchParams.get("next"), "/notes");
  assert.equal(
    unavailableUrl.searchParams.get("reason"),
    "session_unavailable",
  );

  assert.equal(
    sessionFailureReason({ status: "unavailable", reason: "network" }),
    "session_unavailable",
  );
  assert.equal(
    sessionFailureReason({
      status: "unauthenticated",
      reason: "missing_cookie",
    }),
    "session_required",
  );
  assert.equal(
    sessionFailureReason({ status: "unauthenticated", reason: "invalid" }),
    "expired",
  );
});

test("guardProtectedRequest fail-closed untuk unauthenticated dan unavailable", async () => {
  let capturedCookie;
  const authenticated = await guardProtectedRequest("session=opaque", "/notes", {
    fetchImpl: async (_url, init) => {
      capturedCookie = new Headers(init.headers).get("cookie");
      return jsonResponse({
        data: { id: "user-1", email: "user@example.com" },
      });
    },
  });
  assert.equal(capturedCookie, "session=opaque");
  assert.equal(authenticated.allowed, true);

  const unavailable = await guardProtectedRequest("session=opaque", "/notes", {
    fetchImpl: async () =>
      jsonResponse(
        { error: { code: "INTERNAL_ERROR", message: "Gagal" } },
        { status: 500 },
      ),
  });
  assert.equal(unavailable.allowed, false);
  assert.equal(unavailable.reason, "session_unavailable");
  assert.equal(
    new URL(unavailable.redirectTo, "https://app.example").searchParams.get(
      "reason",
    ),
    "session_unavailable",
  );

  const missing = await guardProtectedRequest(null, "/notes", {
    fetchImpl: async () => {
      assert.fail("fetch tidak boleh dipanggil tanpa cookie");
    },
  });
  assert.equal(missing.allowed, false);
  assert.equal(missing.reason, "session_required");
});

test("protected layout defense-in-depth dinamis, no-store, dan tidak merender children tanpa sesi", async () => {
  const layoutSource = await readFile(
    new URL("../app/(protected)/layout.tsx", import.meta.url),
    "utf8",
  );
  assert.match(layoutSource, /export const dynamic = "force-dynamic"/);
  assert.match(layoutSource, /export const revalidate = 0/);
  assert.match(layoutSource, /unstable_noStore\(\)/);
  assert.match(layoutSource, /verifySession\(/);
  assert.match(
    layoutSource,
    /if \(!decision\.allowed\)\s*{\s*redirect\(decision\.redirectTo\);/s,
  );
  assert.match(
    layoutSource,
    /import \{ SessionProvider \} from "\.\.\/\.\.\/components\/auth\/SessionProvider\.tsx"/,
  );
  assert.match(
    layoutSource,
    /return \(\s*<SessionProvider initialUser=\{decision\.user\}>\s*<Suspense fallback=\{<SessionGuardPlaceholder \/>\}>\{children\}<\/Suspense>\s*<\/SessionProvider>\s*\);/s,
  );
  const guardIndex = layoutSource.indexOf("if (!decision.allowed)");
  const providerIndex = layoutSource.indexOf("<SessionProvider");
  assert.ok(guardIndex !== -1 && providerIndex !== -1);
  assert.ok(guardIndex < providerIndex, "SessionProvider hanya dirender setelah guard lolos");

  const unauthenticated = decideProtectedAccess(
    { status: "unauthenticated", reason: "invalid" },
    "/notes",
  );
  assert.equal(unauthenticated.allowed, false);
  assert.match(unauthenticated.redirectTo, /^\/login\?/);

  const unavailable = decideProtectedAccess(
    { status: "unavailable", reason: "upstream" },
    "/notes",
  );
  assert.equal(unavailable.allowed, false);

  const authenticated = decideProtectedAccess(
    {
      status: "authenticated",
      user: { id: "user-1", email: "user@example.com" },
    },
    "/notes",
  );
  assert.equal(authenticated.allowed, true);
});
