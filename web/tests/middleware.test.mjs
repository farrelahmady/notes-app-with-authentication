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

function jsonResponse(body, options = {}) {
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers: {
      "content-type": "application/json",
      ...(options.headers ?? {}),
    },
  });
}

function loginLocation(response, base = "https://app.example") {
  const location = response.headers.get("location");
  assert.ok(location, "redirect harus memiliki header Location");
  return new URL(location, base);
}

test("middleware matcher mencakup /notes dan seluruh subpath", () => {
  assert.ok(config.matcher.includes("/notes"));
  assert.ok(config.matcher.includes("/notes/:path*"));
});

test("middleware redirect fail-closed tanpa cookie sesi dengan next tersanitasi dan reason session_required", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return jsonResponse({ data: { id: "1", email: "a@example.com" } });
  };

  for (const request of [
    new Request("https://app.example/notes/123?tab=all"),
    new Request("https://app.example/notes/123?tab=all", {
      headers: { cookie: "theme=dark" },
    }),
  ]) {
    const response = await middleware(request);
    assert.equal(response.status, 307);
    const location = loginLocation(response);
    assert.equal(location.origin, "https://app.example");
    assert.equal(location.pathname, "/login");
    assert.equal(location.searchParams.get("next"), "/notes/123?tab=all");
    assert.equal(location.searchParams.get("reason"), "session_required");
    assert.equal(
      response.headers.get("cache-control"),
      "private, no-store",
    );
    assert.equal(await response.text(), "");
  }
  assert.equal(fetchCalls, 0);
});

test("middleware meneruskan cookie request ke endpoint status sesi dan redirect 401 dengan reason session_expired", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), init };
    return jsonResponse(
      {
        error: {
          code: "UNAUTHORIZED",
          message: "Authentication required",
          requestId: "req-401",
        },
      },
      { status: 401 },
    );
  };

  const request = new Request("https://app.example/notes/abc?tab=all", {
    headers: {
      cookie: "session=opaque-value; theme=dark",
      accept: "text/html",
    },
  });
  const response = await middleware(request);

  assert.equal(captured.url, "http://api.internal:8080/api/v1/auth/session");
  assert.equal(captured.init.method, "GET");
  assert.equal(captured.init.cache, "no-store");
  assert.equal(captured.init.redirect, "manual");
  const upstreamHeaders = new Headers(captured.init.headers);
  assert.equal(
    upstreamHeaders.get("cookie"),
    "session=opaque-value; theme=dark",
  );

  assert.equal(response.status, 307);
  const location = loginLocation(response);
  assert.equal(location.pathname, "/login");
  assert.equal(location.searchParams.get("next"), "/notes/abc?tab=all");
  assert.equal(location.searchParams.get("reason"), "session_expired");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(await response.text(), "");
});

test("middleware fail-closed untuk payload 200 tanpa sesi valid dan backend unavailable", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";

  const scenarios = [
    {
      expectedReason: "session_expired",
      fetchImpl: async () => jsonResponse({ data: { id: "1" } }),
    },
    {
      expectedReason: "session_expired",
      fetchImpl: async () =>
        jsonResponse({ data: { id: "1", email: "" } }),
    },
    {
      expectedReason: "session_unavailable",
      fetchImpl: async () =>
        jsonResponse(
          { error: { code: "INTERNAL_ERROR", message: "Gagal" } },
          { status: 500 },
        ),
    },
    {
      expectedReason: "session_unavailable",
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    },
  ];

  for (const scenario of scenarios) {
    globalThis.fetch = scenario.fetchImpl;
    const response = await middleware(
      new Request("https://app.example/notes", {
        headers: { cookie: "session=opaque" },
      }),
    );
    assert.equal(response.status, 307);
    const location = loginLocation(response);
    assert.equal(location.pathname, "/login");
    assert.equal(location.searchParams.get("next"), "/notes");
    assert.equal(
      location.searchParams.get("reason"),
      scenario.expectedReason,
    );
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("x-middleware-next"), null);
    assert.equal(await response.text(), "");
  }
});

test("middleware authenticated meneruskan request dengan Cache-Control private, no-store", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), init };
    return jsonResponse({
      data: { id: "user-1", email: "user@example.com" },
      meta: { requestId: "req-ok" },
    });
  };

  const response = await middleware(
    new Request("https://app.example/notes/42?tab=all", {
      headers: { cookie: "session=opaque-value" },
    }),
  );

  assert.equal(captured.url, "http://api.internal:8080/api/v1/auth/session");
  assert.equal(
    new Headers(captured.init.headers).get("cookie"),
    "session=opaque-value",
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("location"), null);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(await response.text(), "");
});

test("middleware tidak menahan path non-terproteksi dan menyaring path tidak aman", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return jsonResponse(
      { error: { code: "UNAUTHORIZED", message: "Authentication required" } },
      { status: 401 },
    );
  };

  const unprotected = await middleware(
    new Request("https://app.example/login?next=/notes"),
  );
  assert.equal(unprotected.status, 200);
  assert.equal(unprotected.headers.get("location"), null);
  assert.equal(fetchCalls, 0);

  const unsafePath = await middleware(
    new Request("https://app.example/notes/%5Cevil.example?x=1", {
      headers: { cookie: "session=opaque" },
    }),
  );
  assert.equal(unsafePath.status, 307);
  const location = loginLocation(unsafePath);
  assert.equal(location.origin, "https://app.example");
  assert.equal(location.searchParams.get("next"), "/notes");
  assert.equal(location.searchParams.get("reason"), "session_expired");
  assert.equal(await unsafePath.text(), "");
});
