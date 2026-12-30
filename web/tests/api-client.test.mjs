import test from "node:test";
import assert from "node:assert/strict";

import { apiRequest } from "../lib/api/client.ts";
import {
  checkSession,
  login,
  logout,
  register,
} from "../lib/api/auth.ts";
import { ApiError } from "../lib/api/errors.ts";
import { subscribeSessionExpired } from "../lib/auth/session-events.ts";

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

async function expectApiError(promise) {
  try {
    await promise;
    assert.fail("Expected promise to reject with ApiError");
  } catch (error) {
    assert.ok(
      error instanceof ApiError,
      `Expected ApiError, got ${String(error)}`,
    );
    return error;
  }
}

async function withGlobalFetch(handler, callback) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await callback();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("apiRequest memakai /api/v1 relatif, credentials include, dan membaca amplop sukses", async () => {
  let captured;
  const fetchImpl = async (url, init) => {
    captured = { url, init };
    return jsonResponse(
      {
        data: { id: "1", email: "user@example.com" },
        meta: { requestId: "req-123" },
      },
      { headers: { "x-request-id": "req-123" } },
    );
  };

  const result = await apiRequest("/auth/login", {
    method: "POST",
    body: { email: "user@example.com", password: "rahasia123" },
    query: { next: "/notes" },
    fetchImpl,
  });

  assert.deepEqual(result, {
    data: { id: "1", email: "user@example.com" },
    meta: { requestId: "req-123" },
  });
  assert.equal(captured.url, "/api/v1/auth/login?next=%2Fnotes");
  assert.equal(captured.init.credentials, "include");
  assert.equal(captured.init.cache, "no-store");
  assert.equal(captured.init.redirect, "manual");
  assert.equal(captured.init.method, "POST");
  assert.equal(
    captured.init.body,
    JSON.stringify({ email: "user@example.com", password: "rahasia123" }),
  );
  const headers = new Headers(captured.init.headers);
  assert.equal(headers.get("content-type"), "application/json");
  assert.equal(headers.get("accept"), "application/json");
});

test("apiRequest menormalisasi error 400, 401, 409, dan 5xx ke ApiError terstruktur", async () => {
  const details = { email: "Format email tidak valid." };
  const badRequest = await expectApiError(
    apiRequest("/auth/login", {
      method: "POST",
      body: {},
      fetchImpl: async () =>
        errorResponse(
          400,
          {
            code: "VALIDATION_ERROR",
            message: "Permintaan tidak valid.",
            details,
            requestId: "req-400",
          },
          { "x-request-id": "header-400" },
        ),
    }),
  );
  assert.equal(badRequest.status, 400);
  assert.equal(badRequest.code, "VALIDATION_ERROR");
  assert.deepEqual(badRequest.details, details);
  assert.equal(badRequest.requestId, "req-400");
  assert.equal(badRequest.kind, "api");

  const unauthorized = await expectApiError(
    apiRequest("/auth/login", {
      method: "POST",
      body: {},
      authMode: "none",
      fetchImpl: async () =>
        errorResponse(401, {
          code: "INVALID_CREDENTIALS",
          message: "Email atau password salah.",
          requestId: "req-401",
        }),
    }),
  );
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.code, "INVALID_CREDENTIALS");
  assert.equal(unauthorized.message, "Email atau password salah.");
  assert.equal(unauthorized.requestId, "req-401");

  const conflict = await expectApiError(
    apiRequest("/auth/register", {
      method: "POST",
      body: {},
      authMode: "none",
      fetchImpl: async () =>
        errorResponse(409, {
          code: "EMAIL_ALREADY_EXISTS",
          message: "Email sudah terdaftar.",
          requestId: "req-409",
        }),
    }),
  );
  assert.equal(conflict.status, 409);
  assert.equal(conflict.code, "EMAIL_ALREADY_EXISTS");
  assert.equal(conflict.requestId, "req-409");

  const serverError = await expectApiError(
    apiRequest("/auth/me", {
      authMode: "none",
      fetchImpl: async () =>
        errorResponse(
          500,
          {
            code: "INTERNAL_ERROR",
            message: "Terjadi kesalahan pada server.",
            requestId: "req-500",
          },
          { "x-request-id": "req-500" },
        ),
    }),
  );
  assert.equal(serverError.status, 500);
  assert.equal(serverError.code, "INTERNAL_ERROR");
  assert.equal(serverError.requestId, "req-500");
});

test("apiRequest tidak pernah memakai HTML mentah atau stack trace sebagai pesan UI", async () => {
  const htmlError = await expectApiError(
    apiRequest("/auth/me", {
      authMode: "none",
      fetchImpl: async () =>
        new Response(
          "<html><body><pre>Error: boom\n    at handler (/app/server.js:1:1)</pre></body></html>",
          {
            status: 502,
            headers: {
              "content-type": "text/html",
              "x-request-id": "req-html",
            },
          },
        ),
    }),
  );
  assert.equal(htmlError.status, 502);
  assert.equal(htmlError.code, "REQUEST_FAILED");
  assert.equal(htmlError.hasEnvelope, false);
  assert.equal(htmlError.details, undefined);
  assert.equal(htmlError.message, "Permintaan tidak dapat diproses. Silakan coba lagi.");
  assert.equal(htmlError.requestId, "req-html");
  assert.ok(!/<[a-z]/i.test(htmlError.message));
  assert.ok(!htmlError.message.includes("boom"));
  assert.ok(!htmlError.message.includes("at handler"));

  const unsafeEnvelope = await expectApiError(
    apiRequest("/auth/me", {
      authMode: "none",
      fetchImpl: async () =>
        errorResponse(500, {
          code: "INTERNAL_ERROR",
          message: "<script>alert(1)</script>",
          requestId: "req-unsafe",
        }),
    }),
  );
  assert.ok(!unsafeEnvelope.message.includes("<script>"));
  assert.equal(unsafeEnvelope.details, undefined);
  assert.equal(unsafeEnvelope.requestId, "req-unsafe");

  const invalidSuccess = await expectApiError(
    apiRequest("/auth/me", {
      authMode: "none",
      fetchImpl: async () =>
        jsonResponse({ unexpected: true }, { headers: { "x-request-id": "req-bad-envelope" } }),
    }),
  );
  assert.equal(invalidSuccess.code, "INVALID_RESPONSE");
  assert.equal(invalidSuccess.kind, "upstream");
  assert.equal(invalidSuccess.requestId, "req-bad-envelope");
});

test("apiRequest memetakan timeout dan kegagalan jaringan ke ApiError status 0", async () => {
  const timeoutError = await expectApiError(
    apiRequest("/auth/me", {
      authMode: "none",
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
  assert.equal(timeoutError.status, 0);
  assert.equal(timeoutError.code, "TIMEOUT");
  assert.equal(timeoutError.kind, "network");
  assert.ok(!timeoutError.message.includes("AbortError"));

  const networkError = await expectApiError(
    apiRequest("/auth/me", {
      authMode: "none",
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    }),
  );
  assert.equal(networkError.status, 0);
  assert.equal(networkError.code, "NETWORK_ERROR");
  assert.equal(networkError.kind, "network");
  assert.ok(!networkError.message.includes("TypeError"));
});

test("mode auth none tidak memicu session-expired, session memicu event, logout memperlakukan 401 sebagai sukses", async () => {
  let expiredEvents = 0;
  const unsubscribe = subscribeSessionExpired(() => {
    expiredEvents += 1;
  });

  try {
    const unauthorized = (code = "UNAUTHENTICATED") =>
      errorResponse(401, {
        code,
        message: "Sesi tidak valid atau telah berakhir.",
        requestId: "req-mode",
      });

    await expectApiError(
      apiRequest("/auth/login", {
        method: "POST",
        body: {},
        authMode: "none",
        fetchImpl: async () => unauthorized("INVALID_CREDENTIALS"),
      }),
    );
    assert.equal(expiredEvents, 0);

    await expectApiError(
      apiRequest("/notes", {
        method: "GET",
        authMode: "session",
        fetchImpl: async () => unauthorized(),
      }),
    );
    assert.equal(expiredEvents, 1);

    const logoutResult = await apiRequest("/auth/logout", {
      method: "POST",
      authMode: "logout",
      fetchImpl: async () => unauthorized(),
    });
    assert.deepEqual(logoutResult, { data: null });
    assert.equal(expiredEvents, 1);
  } finally {
    unsubscribe();
  }
});

test("logout 204 No Content tanpa body JSON dianggap sukses", async () => {
  let captured;
  const result = await apiRequest("/auth/logout", {
    method: "POST",
    authMode: "logout",
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return new Response(null, { status: 204 });
    },
  });
  assert.deepEqual(result, { data: null });
  assert.equal(captured.url, "/api/v1/auth/logout");
  assert.equal(captured.init.method, "POST");
  assert.equal(captured.init.credentials, "include");
});

test("adapter auth memakai operationId/path OpenAPI dan tidak membocorkan password ke URL atau log", async () => {
  const capturedCalls = [];
  let logged = false;
  const originalConsole = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };
  console.log = console.info = console.warn = console.error = () => {
    logged = true;
  };

  try {
    await withGlobalFetch(
      async (url, init) => {
        capturedCalls.push({ url: String(url), init });
        const body = JSON.parse(String(init.body));
        return jsonResponse({
          data: { id: "7", email: body.email },
          meta: { requestId: "req-adapter" },
        });
      },
      async () => {
        const registered = await register({
          email: "ada@example.com",
          password: "rahasia-password-123",
        });
        assert.equal(registered.email, "ada@example.com");
        const loggedIn = await login({
          email: "ada@example.com",
          password: "rahasia-password-123",
        });
        assert.equal(loggedIn.id, "7");
      },
    );
  } finally {
    Object.assign(console, originalConsole);
  }

  assert.equal(logged, false);
  assert.equal(capturedCalls.length, 2);
  assert.equal(capturedCalls[0].url, "/api/v1/auth/register");
  assert.equal(capturedCalls[0].init.method, "POST");
  assert.equal(capturedCalls[1].url, "/api/v1/auth/login");
  assert.equal(capturedCalls[1].init.method, "POST");
  for (const call of capturedCalls) {
    assert.ok(!call.url.includes("rahasia-password-123"));
    assert.ok(!call.url.includes("@"));
    assert.equal(call.init.credentials, "include");
  }
});

test("logout 401 dianggap sukses dan tidak memicu session-expired", async () => {
  let expiredEvents = 0;
  const unsubscribe = subscribeSessionExpired(() => {
    expiredEvents += 1;
  });
  try {
    await withGlobalFetch(
      async () =>
        errorResponse(401, {
          code: "UNAUTHENTICATED",
          message: "Sesi tidak valid atau telah berakhir.",
          requestId: "req-logout",
        }),
      async () => {
        await logout();
      },
    );
  } finally {
    unsubscribe();
  }
  assert.equal(expiredEvents, 0);
});

test("checkSession memetakan authenticated, unauthenticated, dan unavailable", async () => {
  let expiredEvents = 0;
  const unsubscribe = subscribeSessionExpired(() => {
    expiredEvents += 1;
  });

  try {
    await withGlobalFetch(
      async () =>
        jsonResponse({
          data: { id: "9", email: "sesi@example.com" },
          meta: { requestId: "req-session" },
        }),
      async () => {
        const result = await checkSession();
        assert.deepEqual(result, {
          status: "authenticated",
          user: { id: "9", email: "sesi@example.com" },
        });
      },
    );

    await withGlobalFetch(
      async () =>
        errorResponse(401, {
          code: "UNAUTHENTICATED",
          message: "Sesi tidak valid atau telah berakhir.",
          requestId: "req-session-401",
        }),
      async () => {
        const result = await checkSession();
        assert.deepEqual(result, {
          status: "unauthenticated",
          reason: "invalid",
        });
      },
    );

    await withGlobalFetch(
      async () => jsonResponse({ data: { id: "", email: "" } }),
      async () => {
        const result = await checkSession();
        assert.deepEqual(result, {
          status: "unauthenticated",
          reason: "invalid",
        });
      },
    );

    await withGlobalFetch(
      async () =>
        errorResponse(503, {
          code: "INTERNAL_ERROR",
          message: "Terjadi kesalahan pada server.",
          requestId: "req-session-503",
        }),
      async () => {
        const result = await checkSession();
        assert.deepEqual(result, {
          status: "unavailable",
          reason: "upstream",
        });
      },
    );

    await withGlobalFetch(
      async () => {
        throw new TypeError("fetch failed");
      },
      async () => {
        const result = await checkSession();
        assert.deepEqual(result, {
          status: "unavailable",
          reason: "network",
        });
      },
    );
  } finally {
    unsubscribe();
  }

  assert.equal(expiredEvents, 0);
});
