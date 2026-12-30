import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  buildCurrentRelativePath,
  buildSessionExpiredUrl,
  createSessionExpiryController,
} from "../lib/auth/session-expiry.ts";
import {
  notifySessionExpired,
  subscribeSessionExpired,
} from "../lib/auth/session-events.ts";
import { apiRequest } from "../lib/api/client.ts";
import { ApiError } from "../lib/api/errors.ts";
import { submitLogin } from "../lib/auth/login-flow.ts";

function jsonResponse(body, options = {}) {
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers: {
      "content-type": "application/json",
      ...(options.headers ?? {}),
    },
  });
}

function errorResponse(status, error, headers = {}) {
  return jsonResponse({ error }, { status, headers });
}

test("event bus sesi kedaluwarsa memanggil subscriber tanpa payload dan mengisolasi listener error", () => {
  let firstCalls = 0;
  let secondCalls = 0;
  let receivedArgs = [];
  const unsubscribeFirst = subscribeSessionExpired(() => {
    firstCalls += 1;
    throw new Error("listener gagal");
  });
  const unsubscribeSecond = subscribeSessionExpired((...args) => {
    secondCalls += 1;
    receivedArgs = args;
  });

  try {
    notifySessionExpired();
    notifySessionExpired();
  } finally {
    unsubscribeFirst();
    unsubscribeSecond();
  }

  assert.equal(firstCalls, 2);
  assert.equal(secondCalls, 2);
  assert.deepEqual(receivedArgs, [], "event tidak membawa token/session id");

  notifySessionExpired();
  assert.equal(secondCalls, 2, "subscriber yang sudah unsubscribe tidak dipanggil lagi");
});

test("buildSessionExpiredUrl memakai reason session_expired dan next relatif tersanitasi", () => {
  assert.equal(
    buildCurrentRelativePath("/notes/42", "?tab=all"),
    "/notes/42?tab=all",
  );
  assert.equal(buildCurrentRelativePath("/notes", ""), "/notes");
  assert.equal(buildCurrentRelativePath("/notes", "?tab=all"), "/notes?tab=all");
  assert.equal(buildCurrentRelativePath("/notes", "tab=all"), "/notes?tab=all");
  assert.equal(buildCurrentRelativePath("", ""), "/notes");
  assert.equal(buildCurrentRelativePath(null, null), "/notes");

  const url = new URL(
    buildSessionExpiredUrl("/notes/42?tab=all"),
    "https://app.example",
  );
  assert.equal(url.origin, "https://app.example");
  assert.equal(url.pathname, "/login");
  assert.equal(url.searchParams.get("reason"), "session_expired");
  assert.equal(url.searchParams.get("next"), "/notes/42?tab=all");

  for (const unsafe of [
    "https://evil.example/steal",
    "//evil.example",
    "/login?next=/notes",
    "/notes\\evil",
    "/notes\r\nSet-Cookie: x=1",
  ]) {
    const safeUrl = new URL(buildSessionExpiredUrl(unsafe), "https://app.example");
    assert.equal(safeUrl.origin, "https://app.example");
    assert.equal(safeUrl.pathname, "/login");
    assert.equal(safeUrl.searchParams.get("reason"), "session_expired");
    assert.equal(safeUrl.searchParams.get("next"), "/notes");
  }
});

test("controller sesi kedaluwarsa membersihkan state lebih dulu dan mendedupe redirect ganda", () => {
  const events = [];
  const destinations = [];
  const controller = createSessionExpiryController({
    getCurrentPath: () => "/notes/42?tab=all",
    clearSession: () => events.push("clear"),
    redirect: (destination) => {
      events.push("redirect");
      destinations.push(destination);
    },
  });

  assert.equal(controller.redirecting, false);
  assert.equal(controller.expire(), true);
  assert.equal(controller.redirecting, true);
  assert.equal(controller.expire(), false);
  assert.equal(controller.expire(), false);

  assert.deepEqual(events, ["clear", "redirect"]);
  assert.equal(destinations.length, 1);
  const url = new URL(destinations[0], "https://app.example");
  assert.equal(url.pathname, "/login");
  assert.equal(url.searchParams.get("reason"), "session_expired");
  assert.equal(url.searchParams.get("next"), "/notes/42?tab=all");
});

test("401 API mode session memicu event, provider-equivalent membersihkan state dan redirect sekali tanpa loop", async () => {
  let activeUser = true;
  let clears = 0;
  const redirects = [];
  const controller = createSessionExpiryController({
    getCurrentPath: () => "/notes/42?tab=all",
    clearSession: () => {
      clears += 1;
      activeUser = false;
    },
    redirect: (destination) => {
      redirects.push(destination);
    },
  });

  const unsubscribe = subscribeSessionExpired(() => {
    if (!activeUser) {
      return;
    }
    controller.expire();
  });

  try {
    const unauthorized = () =>
      errorResponse(401, {
        code: "UNAUTHORIZED",
        message: "Authentication required",
        requestId: "req-session-expired",
      });

    const results = await Promise.allSettled([
      apiRequest("/notes", {
        method: "GET",
        authMode: "session",
        fetchImpl: async () => unauthorized(),
      }),
      apiRequest("/notes/42", {
        method: "GET",
        authMode: "session",
        fetchImpl: async () => unauthorized(),
      }),
    ]);

    for (const result of results) {
      assert.equal(result.status, "rejected");
      assert.ok(result.reason instanceof ApiError);
      assert.equal(result.reason.status, 401);
    }
  } finally {
    unsubscribe();
  }

  assert.equal(clears, 1, "state dibersihkan sekali");
  assert.equal(redirects.length, 1, "redirect hanya terjadi sekali");
  assert.equal(controller.redirecting, true);

  const expiredUrl = new URL(redirects[0], "https://app.example");
  assert.equal(expiredUrl.origin, "https://app.example");
  assert.equal(expiredUrl.pathname, "/login");
  assert.equal(expiredUrl.searchParams.get("reason"), "session_expired");
  assert.equal(expiredUrl.searchParams.get("next"), "/notes/42?tab=all");
  assert.ok(!redirects[0].includes("session=opaque"));

  // Setelah login ulang, next aman dari sesi kedaluwarsa dipakai kembali.
  let navigated = null;
  const loginResult = await submitLogin({
    values: { email: "ada@example.com", password: "rahasia123" },
    next: expiredUrl.searchParams.get("next"),
    navigate: (destination) => {
      navigated = destination;
    },
    loginFn: async () => ({ id: "user-1", email: "ada@example.com" }),
  });
  assert.equal(loginResult.kind, "redirect");
  assert.equal(loginResult.destination, "/notes/42?tab=all");
  assert.equal(navigated, "/notes/42?tab=all");
});

test("source alur sesi kedaluwarsa tidak menyimpan token/session id di storage, cookie, URL, atau log", async () => {
  const files = [
    "../lib/auth/session-expiry.ts",
    "../lib/auth/session-events.ts",
  ];
  for (const relative of files) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.doesNotMatch(source, /localStorage/);
    assert.doesNotMatch(source, /sessionStorage/);
    assert.doesNotMatch(source, /document\.cookie/);
    assert.doesNotMatch(source, /console\.(log|info|warn|error)/);
    assert.doesNotMatch(source, /window\.location/);
  }
});
