import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import middleware, { config } from "../middleware.ts";

const originalFetch = globalThis.fetch;
const originalApiInternalUrl = process.env.API_INTERNAL_URL;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalApiInternalUrl === undefined) {
    delete process.env.API_INTERNAL_URL;
  } else {
    process.env.API_INTERNAL_URL = originalApiInternalUrl;
  }
});

function loginLocation(response, base = "https://app.example") {
  const location = response.headers.get("location");
  assert.ok(location, "redirect harus memiliki header Location");
  return new URL(location, base);
}

test("middleware matcher hanya mencakup halaman /notes dan tidak pernah mencakup /api/v1", () => {
  assert.ok(config.matcher.includes("/notes"));
  assert.ok(config.matcher.includes("/notes/:path*"));
  for (const pattern of config.matcher) {
    assert.ok(
      !pattern.startsWith("/api/v1"),
      `matcher tidak boleh mencakup API: ${pattern}`,
    );
  }
});

test("middleware fast-path redirect tanpa cookie sesi memakai reason session_required tanpa memanggil backend", async () => {
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("middleware tidak boleh memvalidasi sesi ke backend");
  };

  for (const request of [
    new Request("https://app.example/notes/123?tab=all"),
    new Request("https://app.example/notes"),
    new Request("https://app.example/notes/123?tab=all", {
      headers: { cookie: "theme=dark" },
    }),
    new Request("https://app.example/notes/123", {
      headers: { cookie: "session=" },
    }),
  ]) {
    const response = await middleware(request);
    assert.equal(response.status, 307);
    const location = loginLocation(response);
    assert.equal(location.origin, "https://app.example");
    assert.equal(location.pathname, "/login");
    assert.equal(location.searchParams.get("reason"), "session_required");
    assert.equal(
      response.headers.get("cache-control"),
      "private, no-store",
    );
    assert.equal(await response.text(), "");
  }

  const withNext = await middleware(
    new Request("https://app.example/notes/123?tab=all"),
  );
  assert.equal(
    loginLocation(withNext).searchParams.get("next"),
    "/notes/123?tab=all",
  );
  assert.equal(fetchCalls, 0);
});

test("middleware meneruskan cookie ke protected layout tanpa menganggap keberadaan cookie sebagai sesi valid", async () => {
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("middleware tidak boleh memanggil endpoint status sesi");
  };

  const request = new Request("https://app.example/notes/abc?tab=all", {
    headers: {
      cookie: "session=opaque-value; theme=dark",
      accept: "text/html",
    },
  });
  const response = await middleware(request);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("location"), null);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("x-middleware-next"), "1");
  assert.equal(
    response.headers.get("x-middleware-request-x-protected-next-path"),
    "/notes/abc?tab=all",
  );
  assert.equal(
    response.headers.get("x-middleware-request-cookie"),
    "session=opaque-value; theme=dark",
  );
  assert.equal(fetchCalls, 0);
});

test("middleware tidak pernah me-redirect endpoint /api/v1 meskipun tanpa cookie sesi", async () => {
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return new Response("{}", { status: 200 });
  };

  for (const path of [
    "/api/v1/auth/me",
    "/api/v1/auth/logout",
    "/api/v1/notes",
    "/api/v1/notes?q=rahasia",
  ]) {
    const response = await middleware(
      new Request(`https://app.example${path}`, { method: "GET" }),
    );
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("location"), null, path);
  }
  assert.equal(fetchCalls, 0);
});

test("middleware tidak menahan path non-terproteksi dan menyaring header next tidak aman", async () => {
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return new Response("{}", { status: 200 });
  };

  const unprotected = await middleware(
    new Request("https://app.example/login?next=/notes"),
  );
  assert.equal(unprotected.status, 200);
  assert.equal(unprotected.headers.get("location"), null);

  const unsafePath = await middleware(
    new Request("https://app.example/notes/%5Cevil.example?x=1", {
      headers: { cookie: "session=opaque" },
    }),
  );
  assert.equal(unsafePath.status, 200);
  assert.equal(unsafePath.headers.get("location"), null);
  assert.equal(
    unsafePath.headers.get("x-middleware-request-x-protected-next-path"),
    "/notes",
  );
  assert.equal(fetchCalls, 0);
});
