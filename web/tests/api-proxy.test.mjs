import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import {
  DELETE,
  GET,
  PATCH,
  POST,
  PUT,
} from "../app/api/v1/[...path]/route.ts";

const originalFetch = globalThis.fetch;
const originalApiInternalUrl = process.env.API_INTERNAL_URL;

function context(...path) {
  return { params: Promise.resolve({ path }) };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalApiInternalUrl === undefined) {
    delete process.env.API_INTERNAL_URL;
  } else {
    process.env.API_INTERNAL_URL = originalApiInternalUrl;
  }
});

test("GET proxy meneruskan query, Cookie, Accept, status, body, Content-Type, dan seluruh Set-Cookie dengan no-store", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), init };
    const headers = new Headers();
    headers.set("content-type", "application/json; charset=utf-8");
    headers.set("cache-control", "public, max-age=300");
    headers.append("set-cookie", "session=opaque; Path=/; HttpOnly; SameSite=Lax");
    headers.append("set-cookie", "prefs=dark; Path=/");
    return new Response(JSON.stringify({ data: { ok: true } }), {
      status: 200,
      headers,
    });
  };

  const request = new Request(
    "https://app.example/api/v1/auth/session?include=notes&tag=a&tag=b",
    {
      method: "GET",
      headers: {
        cookie: "session=opaque",
        accept: "application/json",
      },
    },
  );
  const response = await GET(request, context("auth", "session"));

  assert.equal(
    captured.url,
    "http://api.internal:8080/api/v1/auth/session?include=notes&tag=a&tag=b",
  );
  assert.equal(captured.init.method, "GET");
  assert.equal(captured.init.cache, "no-store");
  assert.equal(captured.init.redirect, "manual");
  assert.equal(captured.init.body, undefined);
  const upstreamHeaders = new Headers(captured.init.headers);
  assert.equal(upstreamHeaders.get("cookie"), "session=opaque");
  assert.equal(upstreamHeaders.get("accept"), "application/json");

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(response.headers.getSetCookie(), [
    "session=opaque; Path=/; HttpOnly; SameSite=Lax",
    "prefs=dark; Path=/",
  ]);
  assert.deepEqual(await response.json(), { data: { ok: true } });
});

test("POST/PUT/PATCH/DELETE proxy meneruskan method, body JSON, Content-Type, dan Cookie", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  const methods = [
    ["POST", POST],
    ["PUT", PUT],
    ["PATCH", PATCH],
    ["DELETE", DELETE],
  ];
  for (const [method, handler] of methods) {
    let captured;
    globalThis.fetch = async (url, init) => {
      captured = { url: String(url), init };
      return new Response(JSON.stringify({ data: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const payload = JSON.stringify({ email: "a@example.com", password: "rahasia123" });
    const request = new Request("https://app.example/api/v1/auth/login", {
      method,
      headers: {
        cookie: "session=opaque",
        "content-type": "application/json",
        accept: "application/json",
      },
      body: method === "DELETE" ? undefined : payload,
    });
    const response = await handler(request, context("auth", "login"));
    assert.equal(response.status, 200);
    assert.equal(captured.init.method, method);
    const headers = new Headers(captured.init.headers);
    assert.equal(headers.get("cookie"), "session=opaque");
    assert.equal(headers.get("content-type"), "application/json");
    assert.equal(headers.get("accept"), "application/json");
    if (method !== "DELETE") {
      assert.equal(
        Buffer.from(captured.init.body).toString("utf8"),
        payload,
      );
    }
  }
});

test("proxy menolak path di luar /api/v1 dan segmen traversal tanpa memanggil upstream", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return new Response("{}", { status: 200 });
  };

  const outside = await GET(
    new Request("https://app.example/evil"),
    context("evil"),
  );
  assert.equal(outside.status, 400);
  assert.equal(outside.headers.get("cache-control"), "no-store");

  const normalizedOutside = await GET(
    new Request("https://app.example/api/v1/../admin"),
    context("admin"),
  );
  assert.equal(normalizedOutside.status, 400);

  const traversal = await GET(
    new Request("https://app.example/api/v1/auth/login"),
    context("..", "admin"),
  );
  assert.equal(traversal.status, 400);

  const backslash = await GET(
    new Request("https://app.example/api/v1/auth/login"),
    context("auth", "..\\admin"),
  );
  assert.equal(backslash.status, 400);

  const mismatched = await GET(
    new Request("https://app.example/api/v1/auth/login"),
    context("auth", "register"),
  );
  assert.equal(mismatched.status, 400);

  assert.equal(fetchCalls, 0);
});

test("proxy tidak mengikuti redirect upstream", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  let fetchCalls = 0;
  let capturedInit;
  globalThis.fetch = async (_url, init) => {
    fetchCalls += 1;
    capturedInit = init;
    return new Response("redirect-body", {
      status: 302,
      headers: {
        location: "https://evil.example/phish",
        "content-type": "text/plain",
      },
    });
  };

  const request = new Request("https://app.example/api/v1/auth/session");
  const response = await GET(request, context("auth", "session"));

  assert.equal(fetchCalls, 1);
  assert.equal(capturedInit.redirect, "manual");
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), null);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(await response.text(), "redirect-body");
});

test("proxy memetakan kegagalan upstream ke error JSON generik tanpa detail internal", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed for http://secret.internal");
  };

  const response = await GET(
    new Request("https://app.example/api/v1/auth/session"),
    context("auth", "session"),
  );
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  const body = await response.json();
  assert.equal(body.error.code, "UPSTREAM_UNAVAILABLE");
  assert.ok(!JSON.stringify(body).includes("secret.internal"));
});
