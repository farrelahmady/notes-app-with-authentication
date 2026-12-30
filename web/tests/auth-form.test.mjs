import test from "node:test";
import assert from "node:assert/strict";

import {
  AUTH_MESSAGES,
  validateEmail,
  validatePassword,
  validateRegisterFields,
} from "../lib/auth/form-validation.ts";
import { mapRegisterError, submitRegistration } from "../lib/auth/register-flow.ts";
import { ERROR_MESSAGES } from "../lib/errors.ts";
import { createSubmitGuard } from "../lib/auth/submit-guard.ts";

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

test("validasi email wajib/berformat dasar dan password minimal 8 karakter", () => {
  assert.equal(validateEmail(""), AUTH_MESSAGES.emailRequired);
  assert.equal(validateEmail("   "), AUTH_MESSAGES.emailRequired);
  assert.equal(validateEmail("bukan-email"), AUTH_MESSAGES.emailInvalid);
  assert.equal(validateEmail("a@b"), AUTH_MESSAGES.emailInvalid);
  assert.equal(validateEmail("ada@example.com"), undefined);
  assert.equal(validateEmail("  ada@example.com  "), undefined);

  assert.equal(validatePassword(""), AUTH_MESSAGES.passwordRequired);
  assert.equal(validatePassword("1234567"), AUTH_MESSAGES.passwordTooShort);
  assert.equal(validatePassword("12345678"), undefined);
  // Password tidak di-trim: spasi dihitung sebagai karakter.
  assert.equal(validatePassword("        "), undefined);

  const errors = validateRegisterFields({ email: "salah", password: "pendek" });
  assert.deepEqual(errors, {
    email: AUTH_MESSAGES.emailInvalid,
    password: AUTH_MESSAGES.passwordTooShort,
  });
  assert.deepEqual(
    validateRegisterFields({ email: "ada@example.com", password: "rahasia123" }),
    {},
  );
});

test("submitRegistration menolak input invalid sebelum request dikirim", async () => {
  let fetchCalls = 0;
  let navigated = null;
  const result = await withFetch(
    async () => {
      fetchCalls += 1;
      return jsonResponse({ data: { id: "1", email: "a@example.com" } }, { status: 201 });
    },
    () =>
      submitRegistration({
        values: { email: "", password: "pendek" },
        next: "/notes",
        navigate: (destination) => {
          navigated = destination;
        },
      }),
  );

  assert.equal(fetchCalls, 0);
  assert.equal(navigated, null);
  assert.equal(result.kind, "validation-error");
  assert.equal(result.fieldErrors.email, AUTH_MESSAGES.emailRequired);
  assert.equal(result.fieldErrors.password, AUTH_MESSAGES.passwordTooShort);
});

test("registrasi 400 dipetakan ke pesan validasi tanpa redirect", async () => {
  let captured;
  let navigated = null;
  const result = await withFetch(
    async (url, init) => {
      captured = { url: String(url), init };
      return errorResponse(400, {
        code: "VALIDATION_ERROR",
        message: "Permintaan tidak valid.",
        details: {
          email: "Format email tidak valid.",
          password: "Kata sandi minimal 8 karakter.",
        },
        requestId: "req-400",
      });
    },
    () =>
      submitRegistration({
        values: { email: "ada@example.com", password: "rahasia123" },
        next: "/notes",
        navigate: (destination) => {
          navigated = destination;
        },
      }),
  );

  assert.equal(result.kind, "submit-error");
  assert.equal(result.formError, AUTH_MESSAGES.validationSummary);
  assert.equal(result.fieldErrors.email, AUTH_MESSAGES.emailInvalid);
  assert.equal(result.fieldErrors.password, AUTH_MESSAGES.passwordTooShort);
  assert.equal(navigated, null);
  assert.equal(captured.url, "/api/v1/auth/register");
  assert.equal(captured.init.method, "POST");
  assert.equal(captured.init.credentials, "include");
  assert.equal(captured.init.cache, "no-store");
});

test("registrasi 409 dipetakan ke pesan email sudah terdaftar", async () => {
  let calls = 0;
  let navigated = null;
  const result = await withFetch(
    async () => {
      calls += 1;
      return errorResponse(409, {
        code: "EMAIL_ALREADY_EXISTS",
        message: "Email sudah terdaftar.",
        requestId: "req-409",
      });
    },
    () =>
      submitRegistration({
        values: { email: "ada@example.com", password: "rahasia123" },
        next: "/notes",
        navigate: (destination) => {
          navigated = destination;
        },
      }),
  );

  assert.equal(calls, 1, "409 tidak boleh memicu pemeriksaan sesi");
  assert.equal(result.kind, "submit-error");
  assert.equal(result.formError, AUTH_MESSAGES.emailTaken);
  assert.equal(result.fieldErrors.email, AUTH_MESSAGES.emailTaken);
  assert.equal(navigated, null);
});

test("registrasi 2xx memicu cek sesi; sesi valid redirect ke next aman", async () => {
  const calls = [];
  let navigated = null;
  const result = await withFetch(
    async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url) === "/api/v1/auth/register") {
        return jsonResponse(
          { data: { id: "u-1", email: "ada@example.com" }, meta: { requestId: "req-reg" } },
          { status: 201 },
        );
      }
      if (String(url) === "/api/v1/auth/me") {
        return jsonResponse({
          data: { id: "u-1", email: "ada@example.com" },
          meta: { requestId: "req-session" },
        });
      }
      assert.fail(`Unexpected URL ${url}`);
    },
    () =>
      submitRegistration({
        values: { email: "  ada@example.com ", password: "rahasia123" },
        next: "/notes/42?tab=all",
        navigate: (destination) => {
          navigated = destination;
        },
      }),
  );

  assert.equal(result.kind, "redirect");
  assert.equal(result.destination, "/notes/42?tab=all");
  assert.equal(navigated, "/notes/42?tab=all");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "/api/v1/auth/register");
  assert.equal(calls[1].url, "/api/v1/auth/me");
  assert.equal(calls[1].init.method, "GET");
  for (const call of calls) {
    assert.equal(call.init.credentials, "include");
    assert.equal(call.init.cache, "no-store");
    assert.ok(!call.url.includes("rahasia123"));
    assert.ok(!call.url.includes("ada@example.com"));
  }
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    email: "ada@example.com",
    password: "rahasia123",
  });
});

test("registrasi 2xx dengan sesi belum valid redirect ke /login notice registered dan next aman", async () => {
  for (const sessionResponse of [
    () =>
      errorResponse(401, {
        code: "UNAUTHENTICATED",
        message: "Authentication required",
        requestId: "req-session-401",
      }),
    () =>
      errorResponse(503, {
        code: "INTERNAL_ERROR",
        message: "Terjadi kesalahan pada server.",
        requestId: "req-session-503",
      }),
    async () => {
      throw new TypeError("fetch failed");
    },
  ]) {
    let calls = 0;
    let navigated = null;
    const result = await withFetch(
      async (url) => {
        calls += 1;
        if (String(url) === "/api/v1/auth/register") {
          return jsonResponse(
            { data: { id: "u-1", email: "ada@example.com" }, meta: { requestId: "req" } },
            { status: 201 },
          );
        }
        return sessionResponse();
      },
      () =>
        submitRegistration({
          values: { email: "ada@example.com", password: "rahasia123" },
          next: "/notes?tab=all",
          navigate: (destination) => {
            navigated = destination;
          },
        }),
    );

    assert.equal(calls, 2, "2xx harus selalu memicu pemeriksaan sesi");
    assert.equal(result.kind, "redirect");
    const login = new URL(result.destination, "https://app.example");
    assert.equal(login.pathname, "/login");
    assert.equal(login.searchParams.get("reason"), "registered");
    assert.equal(login.searchParams.get("next"), "/notes?tab=all");
    assert.equal(navigated, result.destination);
    assert.ok(!result.destination.includes("rahasia123"));
    assert.ok(!result.destination.includes("ada@example.com"));
  }
});

test("next tidak aman diabaikan dan fallback ke /notes setelah registrasi sukses", async () => {
  for (const unsafeNext of [
    "https://evil.example/steal",
    "//evil.example",
    "/login",
    "/register",
  ]) {
    let navigated = null;
    const result = await withFetch(
      async (url) => {
        if (String(url) === "/api/v1/auth/register") {
          return jsonResponse(
            { data: { id: "u-1", email: "ada@example.com" }, meta: { requestId: "req" } },
            { status: 201 },
          );
        }
        return errorResponse(401, {
          code: "UNAUTHENTICATED",
          message: "Authentication required",
          requestId: "req-session",
        });
      },
      () =>
        submitRegistration({
          values: { email: "ada@example.com", password: "rahasia123" },
          next: unsafeNext,
          navigate: (destination) => {
            navigated = destination;
          },
        }),
    );

    assert.equal(result.kind, "redirect");
    const login = new URL(result.destination, "https://app.example");
    assert.equal(login.origin, "https://app.example");
    assert.equal(login.searchParams.get("next"), "/notes");
    assert.equal(login.searchParams.get("reason"), "registered");
    assert.equal(navigated, result.destination);
  }
});

test("registrasi 5xx dan kegagalan jaringan menjadi pesan umum tanpa klaim sukses", async () => {
  const scenarios = [
    {
      expected: ERROR_MESSAGES.server,
      handler: async () =>
        errorResponse(500, {
          code: "INTERNAL_ERROR",
          message: "Terjadi kesalahan pada server.",
          requestId: "req-500",
        }),
    },
    {
      expected: ERROR_MESSAGES.network,
      handler: async () => {
        throw new TypeError("fetch failed");
      },
    },
  ];

  for (const scenario of scenarios) {
    let calls = 0;
    let navigated = null;
    const result = await withFetch(
      async () => {
        calls += 1;
        return scenario.handler();
      },
      () =>
        submitRegistration({
          values: { email: "ada@example.com", password: "rahasia123" },
          next: "/notes",
          navigate: (destination) => {
            navigated = destination;
          },
        }),
    );

    assert.equal(calls, 1, "5xx/network tidak boleh memicu cek sesi");
    assert.equal(result.kind, "submit-error");
    assert.equal(result.formError, scenario.expected);
    assert.deepEqual(result.fieldErrors, {});
    assert.equal(navigated, null);
    assert.ok(!result.formError.toLowerCase().includes("berhasil"));
  }
});

test("mapRegisterError tidak pernah membocorkan pesan HTML server", () => {
  const mapped = mapRegisterError({
    status: 400,
    name: "ApiError",
  });
  assert.equal(mapped.formError, AUTH_MESSAGES.registrationFailed);
});

test("submit guard mencegah submit ganda selama request pertama berjalan", async () => {
  const guard = createSubmitGuard();
  let resolveFirst;
  let runs = 0;
  const firstTask = () => {
    runs += 1;
    return new Promise((resolve) => {
      resolveFirst = resolve;
    });
  };

  const first = guard.run(firstTask);
  assert.equal(guard.locked, true);
  const second = await guard.run(async () => {
    runs += 1;
    return "should-not-run";
  });
  assert.deepEqual(second, { status: "skipped" });
  assert.equal(runs, 1);

  resolveFirst("ok");
  assert.deepEqual(await first, { status: "completed", value: "ok" });
  assert.equal(guard.locked, false);

  const third = await guard.run(async () => {
    runs += 1;
    return "third";
  });
  assert.deepEqual(third, { status: "completed", value: "third" });
  assert.equal(runs, 2);
});

test("password tidak bocor ke URL, log, atau storage selama alur registrasi", async () => {
  const secret = "sangat-rahasia-123";
  let logged = false;
  const originalConsole = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
  };
  const storageReads = [];
  const originalLocalStorage = globalThis.localStorage;
  const originalSessionStorage = globalThis.sessionStorage;
  globalThis.localStorage = new Proxy(
    {},
    {
      get(_target, prop) {
        storageReads.push(`localStorage.${String(prop)}`);
        return () => undefined;
      },
    },
  );
  globalThis.sessionStorage = new Proxy(
    {},
    {
      get(_target, prop) {
        storageReads.push(`sessionStorage.${String(prop)}`);
        return () => undefined;
      },
    },
  );
  console.log = console.info = console.warn = console.error = () => {
    logged = true;
  };

  try {
    const result = await withFetch(
      async (url) => {
        assert.ok(!String(url).includes(secret));
        if (String(url) === "/api/v1/auth/register") {
          return jsonResponse(
            { data: { id: "u-1", email: "ada@example.com" }, meta: { requestId: "req" } },
            { status: 201 },
          );
        }
        return jsonResponse({ data: { id: "u-1", email: "ada@example.com" } });
      },
      () =>
        submitRegistration({
          values: { email: "ada@example.com", password: secret },
          next: "/notes",
        }),
    );
    assert.equal(result.destination, "/notes");
  } finally {
    Object.assign(console, originalConsole);
    if (originalLocalStorage === undefined) {
      delete globalThis.localStorage;
    } else {
      globalThis.localStorage = originalLocalStorage;
    }
    if (originalSessionStorage === undefined) {
      delete globalThis.sessionStorage;
    } else {
      globalThis.sessionStorage = originalSessionStorage;
    }
  }

  assert.equal(logged, false);
  assert.deepEqual(storageReads, []);
});
