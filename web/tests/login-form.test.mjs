import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";
import {
  AUTH_MESSAGES,
  validateLoginFields,
} from "../lib/auth/form-validation.ts";
import { mapLoginError, submitLogin } from "../lib/auth/login-flow.ts";
import { ERROR_MESSAGES } from "../lib/errors.ts";
import { subscribeSessionExpired } from "../lib/auth/session-events.ts";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { LoginForm } = await import("../components/auth/LoginForm.tsx");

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

test("validasi login mewajibkan email berformat dasar dan password minimal 8 karakter", () => {
  assert.deepEqual(validateLoginFields({ email: "", password: "" }), {
    email: AUTH_MESSAGES.emailRequired,
    password: AUTH_MESSAGES.passwordRequired,
  });
  assert.deepEqual(validateLoginFields({ email: "bukan-email", password: "1234567" }), {
    email: AUTH_MESSAGES.emailInvalid,
    password: AUTH_MESSAGES.passwordTooShort,
  });
  assert.deepEqual(
    validateLoginFields({ email: "ada@example.com", password: "rahasia123" }),
    {},
  );
});

test("LoginForm SSR merender form aksesibel dengan autocomplete current-password", () => {
  const markup = renderToStaticMarkup(
    React.createElement(LoginForm, { next: "/notes/42?tab=all" }),
  );

  assert.match(markup, /<form[^>]*novalidate=""/i);
  assert.doesNotMatch(markup, /aria-busy/);
  assert.match(markup, /<label[^>]*for="login-email"[^>]*>Email<\/label>/);
  assert.match(markup, /id="login-email"[^>]*type="email"/);
  assert.match(markup, /autocomplete="email"/i);
  assert.match(markup, /inputmode="email"/i);
  assert.match(markup, /<label[^>]*for="login-password"[^>]*>Kata sandi<\/label>/);
  assert.match(markup, /id="login-password"[^>]*type="password"/);
  assert.match(markup, /autocomplete="current-password"/i);
  assert.match(markup, /minlength="8"/i);
  assert.match(markup, /<button[^>]*type="submit"[^>]*>Masuk<\/button>/);
  assert.match(markup, /value=""/);
  assert.doesNotMatch(markup, /href=/);

  const unsafe = renderToStaticMarkup(
    React.createElement(LoginForm, { next: "https://evil.example/steal" }),
  );
  assert.ok(!unsafe.includes("evil.example"));
});

test("submitLogin menolak input invalid sebelum request dikirim", async () => {
  let fetchCalls = 0;
  let navigated = null;
  const result = await withFetch(
    async () => {
      fetchCalls += 1;
      return jsonResponse({ data: { id: "u-1", email: "ada@example.com" } });
    },
    () =>
      submitLogin({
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

test("login 400 dipetakan ke pesan validasi dengan credentials include", async () => {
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
      submitLogin({
        values: { email: "  ada@example.com ", password: "rahasia123" },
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
  assert.equal(captured.url, "/api/v1/auth/login");
  assert.equal(captured.init.method, "POST");
  assert.equal(captured.init.credentials, "include");
  assert.equal(captured.init.cache, "no-store");
  assert.deepEqual(JSON.parse(captured.init.body), {
    email: "ada@example.com",
    password: "rahasia123",
  });
});

test("login 401 selalu satu pesan generik tanpa membedakan penyebab dan tanpa session-expired", async () => {
  const serverResponses = [
    {
      code: "INVALID_CREDENTIALS",
      message: "Email tidak terdaftar.",
      requestId: "req-unknown-email",
    },
    {
      code: "INVALID_CREDENTIALS",
      message: "Password salah untuk akun ini.",
      requestId: "req-wrong-password",
    },
  ];
  let expiredEvents = 0;
  const unsubscribe = subscribeSessionExpired(() => {
    expiredEvents += 1;
  });

  try {
    const results = [];
    for (const serverError of serverResponses) {
      let navigated = null;
      let calls = 0;
      const result = await withFetch(
        async (url, init) => {
          calls += 1;
          assert.equal(String(url), "/api/v1/auth/login");
          assert.equal(init.credentials, "include");
          return errorResponse(401, serverError);
        },
        () =>
          submitLogin({
            values: { email: "ada@example.com", password: "rahasia123" },
            next: "/notes",
            navigate: (destination) => {
              navigated = destination;
            },
          }),
      );

      assert.equal(calls, 1);
      assert.equal(navigated, null);
      assert.equal(result.kind, "submit-error");
      assert.equal(result.formError, AUTH_MESSAGES.invalidCredentials);
      assert.deepEqual(result.fieldErrors, {});
      assert.ok(!result.formError.includes("tidak terdaftar"));
      assert.ok(!result.formError.includes("Password salah untuk akun ini"));
      results.push(result.formError);
    }
    assert.equal(results[0], results[1]);
  } finally {
    unsubscribe();
  }

  assert.equal(expiredEvents, 0, "401 login tidak boleh memicu session-expired");
});

test("login 5xx, network error, dan error tak dikenal menjadi pesan umum", async () => {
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
    {
      expected: ERROR_MESSAGES.network,
      handler: async () => {
        throw new Error("<html><body>stack trace internal</body></html>");
      },
    },
  ];

  for (const scenario of scenarios) {
    let navigated = null;
    let calls = 0;
    const result = await withFetch(
      async () => {
        calls += 1;
        return scenario.handler();
      },
      () =>
        submitLogin({
          values: { email: "ada@example.com", password: "rahasia123" },
          next: "/notes",
          navigate: (destination) => {
            navigated = destination;
          },
        }),
    );

    assert.equal(calls, 1);
    assert.equal(navigated, null);
    assert.equal(result.kind, "submit-error");
    assert.equal(result.formError, scenario.expected);
    assert.deepEqual(result.fieldErrors, {});
    assert.ok(!result.formError.toLowerCase().includes("berhasil"));
    assert.ok(!result.formError.includes("<html>"));
  }

  assert.equal(
    mapLoginError({ status: 500, name: "ApiError" }).formError,
    ERROR_MESSAGES.generic,
  );
  assert.equal(
    mapLoginError(new Error("<html>internal</html>")).formError,
    ERROR_MESSAGES.generic,
  );
});

test("login sukses melalui klien terpusat redirect ke next aman", async () => {
  const captured = [];
  let navigated = null;
  const result = await withFetch(
    async (url, init) => {
      captured.push({ url: String(url), init });
      return jsonResponse({
        data: { id: "u-1", email: "ada@example.com" },
        meta: { requestId: "req-login" },
      });
    },
    () =>
      submitLogin({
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
  assert.equal(captured.length, 1);
  assert.equal(captured[0].url, "/api/v1/auth/login");
  assert.equal(captured[0].init.method, "POST");
  assert.equal(captured[0].init.credentials, "include");
  assert.equal(captured[0].init.cache, "no-store");
  assert.deepEqual(JSON.parse(captured[0].init.body), {
    email: "ada@example.com",
    password: "rahasia123",
  });
  assert.ok(!captured[0].url.includes("rahasia123"));
  assert.ok(!captured[0].url.includes("ada@example.com"));
});

test("login sukses menolak next tidak aman dan fallback ke /notes", async () => {
  const unsafeNextPaths = [
    "https://evil.example/steal",
    "http://evil.example",
    "javascript:alert(1)",
    "//evil.example",
    "///evil.example/path",
    "/notes\\evil",
    "/\\evil.example",
    "/notes\nLocation: https://evil.example",
    "/notes\r\nSet-Cookie: x=1",
    "/notes\u0000",
    "/login",
    "/login?next=/notes",
    "/register",
    "/register?next=/notes",
  ];

  for (const unsafeNext of unsafeNextPaths) {
    let navigated = null;
    const result = await withFetch(
      async () =>
        jsonResponse({
          data: { id: "u-1", email: "ada@example.com" },
          meta: { requestId: "req-login" },
        }),
      () =>
        submitLogin({
          values: { email: "ada@example.com", password: "rahasia123" },
          next: unsafeNext,
          navigate: (destination) => {
            navigated = destination;
          },
        }),
    );

    assert.equal(result.kind, "redirect");
    assert.equal(
      result.destination,
      "/notes",
      `unsafe next must fallback: ${JSON.stringify(unsafeNext)}`,
    );
    assert.equal(navigated, "/notes");
  }
});

test("LoginForm mencegah submit ganda, menonaktifkan kontrol, dan memakai aria-busy", async () => {
  const source = await readFile(
    new URL("../components/auth/LoginForm.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /event\.preventDefault\(\)/);
  assert.match(source, /createSubmitGuard\(\)/);
  assert.match(source, /guardRef\.current\.locked/);
  assert.match(source, /guardRef\.current\.run/);
  assert.match(source, /router\.replace\(destination\)/);
  assert.match(source, /router\.refresh\(\)/);
  assert.match(source, /disabled=\{submitting\}/);
  assert.match(source, /loading=\{submitting\}/);
  assert.match(source, /aria-busy=\{submitting \? "true" : undefined\}/);
  assert.match(source, /autoComplete="current-password"/);
});

test("password dan token tidak bocor ke URL, log, storage, atau source selama login", async () => {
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
        assert.ok(!String(url).includes("ada@example.com"));
        return jsonResponse({
          data: { id: "u-1", email: "ada@example.com" },
          meta: { requestId: "req-login" },
        });
      },
      () =>
        submitLogin({
          values: { email: "ada@example.com", password: secret },
          next: "/notes",
        }),
    );
    assert.equal(result.destination, "/notes");
    assert.ok(!result.destination.includes(secret));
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

  const files = [
    "../components/auth/LoginForm.tsx",
    "../lib/auth/login-flow.ts",
    "../lib/auth/login-notice.ts",
    "../lib/auth/form-validation.ts",
    "../lib/auth/redirect.ts",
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
