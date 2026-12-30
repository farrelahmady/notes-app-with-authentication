import test from "node:test";
import assert from "node:assert/strict";

import { ApiError } from "../lib/api/errors.ts";
import {
  getApiInternalUrl,
  serverApiFetch,
  serverApiRequest,
} from "../lib/api/server.ts";
import { verifySession } from "../lib/auth/server.ts";

function jsonResponse(body, options = {}) {
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers: {
      "content-type": "application/json",
      ...(options.headers ?? {}),
    },
  });
}

async function expectApiError(promise) {
  try {
    await promise;
    assert.fail("Expected promise to reject with ApiError");
  } catch (error) {
    assert.ok(error instanceof ApiError, `Expected ApiError, got ${String(error)}`);
    return error;
  }
}

test("getApiInternalUrl memakai default aman dan env runtime", () => {
  const original = process.env.API_INTERNAL_URL;
  try {
    delete process.env.API_INTERNAL_URL;
    assert.equal(getApiInternalUrl(), "http://127.0.0.1:8080");
    process.env.API_INTERNAL_URL = "http://api:8080/";
    assert.equal(getApiInternalUrl(), "http://api:8080");
  } finally {
    if (original === undefined) {
      delete process.env.API_INTERNAL_URL;
    } else {
      process.env.API_INTERNAL_URL = original;
    }
  }
});

test("serverApiRequest meneruskan Cookie, no-store, redirect manual, dan membaca amplop", async () => {
  const original = process.env.API_INTERNAL_URL;
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  let captured;
  try {
    const result = await serverApiRequest("/auth/me", {
      method: "GET",
      cookieHeader: "session=opaque-value; theme=dark",
      fetchImpl: async (url, init) => {
        captured = { url: String(url), init };
        return jsonResponse(
          {
            data: { id: "1", email: "user@example.com" },
            meta: { requestId: "req-server" },
          },
          { headers: { "x-request-id": "req-server" } },
        );
      },
    });
    assert.deepEqual(result, {
      data: { id: "1", email: "user@example.com" },
      meta: { requestId: "req-server" },
    });
  } finally {
    if (original === undefined) {
      delete process.env.API_INTERNAL_URL;
    } else {
      process.env.API_INTERNAL_URL = original;
    }
  }

  assert.equal(captured.url, "http://api.internal:8080/api/v1/auth/me");
  assert.equal(captured.init.method, "GET");
  assert.equal(captured.init.cache, "no-store");
  assert.equal(captured.init.redirect, "manual");
  assert.equal(captured.init.body, undefined);
  const headers = new Headers(captured.init.headers);
  assert.equal(headers.get("cookie"), "session=opaque-value; theme=dark");
  assert.equal(headers.get("accept"), "application/json");
});

test("serverApiRequest membaca error envelope dan memetakan timeout/network", async () => {
  const unauthorized = await expectApiError(
    serverApiRequest("/auth/me", {
      cookieHeader: "session=opaque",
      fetchImpl: async () =>
        jsonResponse(
          {
            error: {
              code: "UNAUTHENTICATED",
              message: "Sesi tidak valid atau telah berakhir.",
              requestId: "req-401",
            },
          },
          { status: 401, headers: { "x-request-id": "req-401" } },
        ),
    }),
  );
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.code, "UNAUTHENTICATED");
  assert.equal(unauthorized.requestId, "req-401");

  const timeout = await expectApiError(
    serverApiRequest("/auth/me", {
      cookieHeader: "session=opaque",
      timeoutMs: 20,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        }),
    }),
  );
  assert.equal(timeout.status, 0);
  assert.equal(timeout.code, "TIMEOUT");
  assert.equal(timeout.kind, "network");

  const network = await expectApiError(
    serverApiRequest("/auth/me", {
      cookieHeader: "session=opaque",
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    }),
  );
  assert.equal(network.status, 0);
  assert.equal(network.code, "NETWORK_ERROR");
  assert.equal(network.kind, "network");
});

test("serverApiFetch tidak mengikuti redirect upstream", async () => {
  let capturedInit;
  const response = await serverApiFetch("/auth/me", {
    cookieHeader: "session=opaque",
    fetchImpl: async (_url, init) => {
      capturedInit = init;
      return new Response(null, {
        status: 302,
        headers: { location: "https://evil.example" },
      });
    },
  });
  assert.equal(capturedInit.redirect, "manual");
  assert.equal(capturedInit.cache, "no-store");
  assert.equal(response.status, 302);
});

test("verifySession mengembalikan hasil tri-state tanpa melempar error mentah", async () => {
  const missing = await verifySession(null, {
    fetchImpl: async () => {
      assert.fail("fetch should not be called without cookie");
    },
  });
  assert.deepEqual(missing, {
    status: "unauthenticated",
    reason: "missing_cookie",
  });

  const authenticated = await verifySession("session=opaque", {
    fetchImpl: async (_url, init) => {
      assert.equal(new Headers(init.headers).get("cookie"), "session=opaque");
      return jsonResponse({
        data: { id: "3", email: "guard@example.com" },
        meta: { requestId: "req-auth" },
      });
    },
  });
  assert.deepEqual(authenticated, {
    status: "authenticated",
    user: { id: "3", email: "guard@example.com" },
  });

  const invalidPayload = await verifySession("session=opaque", {
    fetchImpl: async () => jsonResponse({ data: { id: "" } }),
  });
  assert.deepEqual(invalidPayload, {
    status: "unauthenticated",
    reason: "invalid",
  });

  const unauthorized = await verifySession("session=opaque", {
    fetchImpl: async () =>
      jsonResponse(
        {
          error: {
            code: "UNAUTHENTICATED",
            message: "Sesi tidak valid atau telah berakhir.",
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

  const upstream = await verifySession("session=opaque", {
    fetchImpl: async () =>
      jsonResponse(
        {
          error: {
            code: "INTERNAL_ERROR",
            message: "Terjadi kesalahan pada server.",
            requestId: "req-500",
          },
        },
        { status: 500 },
      ),
  });
  assert.deepEqual(upstream, {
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
