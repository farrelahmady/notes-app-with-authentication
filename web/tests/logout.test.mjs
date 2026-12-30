import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { SessionProvider } = await import(
  "../components/auth/SessionProvider.tsx"
);
const { LogoutButton } = await import(
  "../components/auth/LogoutButton.tsx"
);
const {
  LOGOUT_ERROR_MESSAGE,
  LOGOUT_NOTICE_PATH,
  mapLogoutError,
  submitLogout,
} = await import("../lib/auth/logout-flow.ts");
const { AUTH_MESSAGES } = await import("../lib/auth/form-validation.ts");
const { subscribeSessionExpired } = await import(
  "../lib/auth/session-events.ts"
);

const AUTHENTICATED_USER = {
  id: "user-1",
  email: "ada@example.com",
};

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

async function withFetch(handler, callback) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await callback();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("LogoutButton SSR merender tombol aksesibel dan source memakai loading/disabled/aria-busy", async () => {
  const markup = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: AUTHENTICATED_USER },
      React.createElement(LogoutButton),
    ),
  );
  assert.match(markup, /<button[^>]*type="button"[^>]*>Keluar<\/button>/);
  assert.match(markup, /min-h-\[44px\]/);
  assert.match(markup, /focus-visible:ring-2/);
  assert.match(markup, /w-full/);
  assert.doesNotMatch(markup, /aria-busy/);
  assert.doesNotMatch(markup, /disabled=""/);
  assert.doesNotMatch(markup, /role="alert"/);

  const source = await readFile(
    new URL("../components/auth/LogoutButton.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /disabled=\{loading\}/);
  assert.match(source, /aria-busy=\{loading \? "true" : undefined\}/);
  assert.match(source, /\{loading \? "Keluar…" : "Keluar"\}/);
  assert.match(source, /createSubmitGuard\(\)/);
  assert.match(source, /submitLogout\(/);
  assert.match(source, /router\.replace\(destination\)/);
  assert.match(source, /router\.refresh\(\)/);
  assert.match(source, /clearSession/);
});

test("logout 2xx memanggil POST terpusat, membersihkan state lebih dulu, lalu redirect ke login notice logged_out", async () => {
  const calls = [];
  const events = [];
  let expiredEvents = 0;
  const unsubscribe = subscribeSessionExpired(() => {
    expiredEvents += 1;
  });

  try {
    const result = await withFetch(
      async (url, init) => {
        calls.push({ url: String(url), init });
        return jsonResponse({ data: null }, { status: 200 });
      },
      () =>
        submitLogout({
          clearSession: () => events.push("clear"),
          navigate: (destination) => events.push(`navigate:${destination}`),
        }),
    );

    assert.equal(result.kind, "logged-out");
    assert.equal(result.destination, LOGOUT_NOTICE_PATH);
    assert.equal(LOGOUT_NOTICE_PATH, "/login?logged_out=1");
    assert.deepEqual(events, ["clear", "navigate:/login?logged_out=1"]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "/api/v1/auth/logout");
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.credentials, "include");
    assert.equal(calls[0].init.cache, "no-store");
    assert.equal(calls[0].init.redirect, "manual");
  } finally {
    unsubscribe();
  }

  assert.equal(expiredEvents, 0, "logout tidak memicu session-expired");
});

test("logout 401 tetap dianggap sesi berakhir: state dibersihkan dan redirect tanpa session-expired", async () => {
  const events = [];
  let expiredEvents = 0;
  const unsubscribe = subscribeSessionExpired(() => {
    expiredEvents += 1;
  });

  try {
    const result = await withFetch(
      async () =>
        errorResponse(401, {
          code: "UNAUTHORIZED",
          message: "Authentication required",
          requestId: "req-logout-401",
        }),
      () =>
        submitLogout({
          clearSession: () => events.push("clear"),
          navigate: (destination) => events.push(`navigate:${destination}`),
        }),
    );

    assert.equal(result.kind, "logged-out");
    assert.equal(result.destination, "/login?logged_out=1");
    assert.deepEqual(events, ["clear", "navigate:/login?logged_out=1"]);
  } finally {
    unsubscribe();
  }

  assert.equal(expiredEvents, 0, "401 logout tidak memicu session-expired");
});

test("logout 5xx dan network error mempertahankan state, menampilkan error tetap, dan dapat dicoba lagi", async () => {
  const scenarios = [
    async () =>
      errorResponse(500, {
        code: "INTERNAL_ERROR",
        message: "<html><body>stack trace internal</body></html>",
        requestId: "req-logout-500",
      }),
    async () => {
      throw new TypeError("fetch failed for secret.internal");
    },
  ];

  for (const handler of scenarios) {
    const events = [];
    const result = await withFetch(handler, () =>
      submitLogout({
        clearSession: () => events.push("clear"),
        navigate: (destination) => events.push(`navigate:${destination}`),
      }),
    );

    assert.equal(result.kind, "error");
    assert.equal(result.message, LOGOUT_ERROR_MESSAGE);
    assert.equal(result.message, AUTH_MESSAGES.logoutFailed);
    assert.ok(!result.message.includes("<html>"));
    assert.ok(!result.message.includes("secret.internal"));
    assert.deepEqual(events, [], "state tidak boleh dibersihkan saat gagal");
    assert.equal(mapLogoutError(new Error("internal")), LOGOUT_ERROR_MESSAGE);
  }

  // Percobaan ulang setelah error dapat berhasil dan membersihkan state.
  const retryEvents = [];
  let attempts = 0;
  const retryResult = await withFetch(
    async () => {
      attempts += 1;
      if (attempts === 1) {
        return errorResponse(503, {
          code: "INTERNAL_ERROR",
          message: "Gagal sementara",
        });
      }
      return jsonResponse({ data: null });
    },
    async () => {
      const failed = await submitLogout({
        clearSession: () => retryEvents.push("clear"),
        navigate: (destination) => retryEvents.push(`navigate:${destination}`),
      });
      assert.equal(failed.kind, "error");
      return submitLogout({
        clearSession: () => retryEvents.push("clear"),
        navigate: (destination) => retryEvents.push(`navigate:${destination}`),
      });
    },
  );

  assert.equal(attempts, 2);
  assert.equal(retryResult.kind, "logged-out");
  assert.deepEqual(retryEvents, ["clear", "navigate:/login?logged_out=1"]);
});

test("source logout tidak memakai storage, cookie, log, atau window.location", async () => {
  const files = [
    "../components/auth/LogoutButton.tsx",
    "../lib/auth/logout-flow.ts",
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
