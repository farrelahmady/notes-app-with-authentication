import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { default: middleware } = await import("../middleware.ts");
const { submitRegistration } = await import("../lib/auth/register-flow.ts");
const { submitLogin } = await import("../lib/auth/login-flow.ts");
const { submitLogout } = await import("../lib/auth/logout-flow.ts");
const { createSubmitGuard } = await import("../lib/auth/submit-guard.ts");
const { createSessionExpiryController } = await import(
  "../lib/auth/session-expiry.ts"
);
const { subscribeSessionExpired } = await import(
  "../lib/auth/session-events.ts"
);
const { apiRequest } = await import("../lib/api/client.ts");
const { ApiError } = await import("../lib/api/errors.ts");
const { default: LoginPage } = await import("../app/(auth)/login/page.tsx");
const { default: ProtectedLayout } = await import(
  "../app/(protected)/layout.tsx"
);
const { default: NotesPage } = await import(
  "../app/(protected)/notes/page.tsx"
);
const { POST: proxyPost } = await import(
  "../app/api/v1/[...path]/route.ts"
);
const { FormError } = await import("../components/auth/FormError.tsx");

const originalFetch = globalThis.fetch;
const originalApiInternalUrl = process.env.API_INTERNAL_URL;

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete globalThis.__authTestRequestHeaders;
  delete globalThis.__authTestNavigations;
  delete globalThis.__authTestPathname;
  delete globalThis.__authTestSearch;
  globalThis.__authTestRefreshes = 0;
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

function errorResponse(status, error, headers = {}) {
  return jsonResponse({ error }, { status, headers });
}

async function withFetch(handler, callback) {
  globalThis.fetch = handler;
  try {
    return await callback();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function render(Component, props) {
  return renderToStaticMarkup(React.createElement(Component, props));
}

function loginLocation(response, base = "https://app.example") {
  const location = response.headers.get("location");
  assert.ok(location, "redirect harus memiliki header Location");
  return new URL(location, base);
}

test("AC-12 integrasi registrasi -> cek sesi -> redirect aman dan notice login", async () => {
  const secret = "rahasia-registrasi-123";
  const calls = [];
  let navigated = null;
  const result = await withFetch(
    async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url) === "/api/v1/auth/register") {
        return jsonResponse(
          {
            data: { id: "u-1", email: "baru@example.com" },
            meta: { requestId: "req-reg" },
          },
          { status: 201 },
        );
      }
      if (String(url) === "/api/v1/auth/me") {
        return jsonResponse(
          {
            data: { id: "u-1", email: "baru@example.com" },
            meta: { requestId: "req-session" },
          },
          { status: 200 },
        );
      }
      assert.fail(`URL tidak terduga: ${url}`);
    },
    () =>
      submitRegistration({
        values: { email: "  baru@example.com ", password: secret },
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
  for (const call of calls) {
    assert.equal(call.init.credentials, "include");
    assert.equal(call.init.cache, "no-store");
    assert.ok(!call.url.includes(secret));
    assert.ok(!call.url.includes("baru@example.com"));
  }
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    email: "baru@example.com",
    password: secret,
  });
  assert.ok(!result.destination.includes(secret));
  assert.ok(!result.destination.includes("baru@example.com"));

  delete globalThis.__authTestRequestHeaders;
  globalThis.fetch = async () => {
    assert.fail("tanpa cookie /login tidak boleh memanggil backend");
  };
  const markup = renderToStaticMarkup(
    await LoginPage({
      searchParams: Promise.resolve({
        reason: "registered",
        next: result.destination,
      }),
    }),
  );
  assert.match(markup, /role="status"/);
  assert.match(markup, /Registrasi berhasil/);
  assert.match(markup, /href="\/register\?next=%2Fnotes%2F42%3Ftab%3Dall"/);
  assert.ok(!markup.includes(secret));
});

test("AC-12 integrasi login redirect aman dan penolakan open redirect lintas lapisan", async () => {
  const secret = "rahasia-login-123";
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
        values: { email: "ada@example.com", password: secret },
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
  assert.equal(captured[0].init.credentials, "include");
  assert.ok(!captured[0].url.includes(secret));
  assert.ok(!captured[0].url.includes("ada@example.com"));

  for (const unsafeNext of [
    "https://evil.example/steal",
    "//evil.example/steal",
    "/notes\\evil.example",
    "/login?next=/notes",
    "/register?next=/notes",
  ]) {
    let fallbackDestination = null;
    const fallback = await withFetch(
      async () =>
        jsonResponse({
          data: { id: "u-1", email: "ada@example.com" },
          meta: { requestId: "req-login" },
        }),
      () =>
        submitLogin({
          values: { email: "ada@example.com", password: secret },
          next: unsafeNext,
          navigate: (destination) => {
            fallbackDestination = destination;
          },
        }),
    );
    assert.equal(fallback.kind, "redirect");
    assert.equal(fallback.destination, "/notes");
    assert.equal(fallbackDestination, "/notes");
  }

  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  let middlewareFetches = 0;
  globalThis.fetch = async () => {
    middlewareFetches += 1;
    throw new Error("middleware fast-path tidak boleh memanggil backend");
  };
  const response = await middleware(
    new Request("https://app.example/notes/%5Cevil.example?x=1", {
      headers: { cookie: "session=opaque" },
    }),
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("location"), null);
  assert.equal(
    response.headers.get("x-middleware-request-x-protected-next-path"),
    "/notes",
  );
  assert.equal(middlewareFetches, 0);

  globalThis.fetch = async () =>
    jsonResponse({ data: { id: "u-1", email: "ada@example.com" } });
  globalThis.__authTestRequestHeaders = { cookie: "session=opaque" };
  await assert.rejects(
    () =>
      LoginPage({
        searchParams: Promise.resolve({ next: "https://evil.example/steal" }),
      }),
    (error) => error.destination === "/notes",
  );
});

test("AC-12 integrasi guard /notes: middleware dan protected layout untuk sesi valid, tidak valid, gagal diverifikasi", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  const user = { id: "user-1", email: "guard@example.com" };

  let captured;
  let middlewareFetchCalls = 0;
  globalThis.fetch = async (url, init) => {
    middlewareFetchCalls += 1;
    captured = { url: String(url), init };
    return jsonResponse({ data: user, meta: { requestId: "req-valid" } });
  };
  const allowed = await middleware(
    new Request("https://app.example/notes/42?tab=all", {
      headers: { cookie: "session=opaque; theme=dark" },
    }),
  );
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("location"), null);
  assert.equal(allowed.headers.get("cache-control"), "private, no-store");
  assert.equal(
    allowed.headers.get("x-middleware-request-x-protected-next-path"),
    "/notes/42?tab=all",
  );
  assert.equal(
    middlewareFetchCalls,
    0,
    "middleware hanya fast-path keberadaan cookie dan tidak memanggil backend",
  );

  globalThis.__authTestRequestHeaders = {
    cookie: "session=opaque; theme=dark",
    "x-protected-next-path": "/notes/42?tab=all",
  };
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), init };
    return jsonResponse({ data: user });
  };
  const layoutElement = await ProtectedLayout({
    children: React.createElement(NotesPage),
  });
  assert.equal(captured.url, "http://api.internal:8080/api/v1/auth/me");
  assert.equal(
    new Headers(captured.init.headers).get("cookie"),
    "session=opaque; theme=dark",
  );
  assert.equal(captured.init.cache, "no-store");
  assert.equal(captured.init.redirect, "manual");
  const markup = renderToStaticMarkup(layoutElement);
  assert.match(markup, /guard@example\.com/);
  assert.match(markup, /Catatan Saya/);
  assert.match(markup, />Keluar</);

  const scenarios = [
    {
      name: "401 invalid",
      cookie: "session=expired",
      expectedReason: "expired",
      fetchImpl: async () =>
        errorResponse(401, {
          code: "UNAUTHENTICATED",
          message: "Authentication required",
          requestId: "req-401",
        }),
    },
    {
      name: "payload tanpa sesi valid",
      cookie: "session=opaque",
      expectedReason: "expired",
      fetchImpl: async () => jsonResponse({ data: { id: "user-1" } }),
    },
    {
      name: "503 upstream",
      cookie: "session=opaque",
      expectedReason: "session_unavailable",
      fetchImpl: async () =>
        errorResponse(503, {
          code: "INTERNAL_ERROR",
          message: "Terjadi kesalahan pada server.",
          requestId: "req-503",
        }),
    },
    {
      name: "network error",
      cookie: "session=opaque",
      expectedReason: "session_unavailable",
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    },
  ];

  for (const scenario of scenarios) {
    let scenarioFetches = 0;
    globalThis.fetch = async (url, init) => {
      scenarioFetches += 1;
      return scenario.fetchImpl(url, init);
    };
    const response = await middleware(
      new Request("https://app.example/notes/42?tab=all", {
        headers: { cookie: scenario.cookie },
      }),
    );
    assert.equal(response.status, 200, scenario.name);
    assert.equal(response.headers.get("location"), null, scenario.name);
    assert.equal(
      scenarioFetches,
      0,
      `${scenario.name}: middleware tidak memvalidasi sesi ke backend`,
    );
    assert.equal(response.headers.get("cache-control"), "private, no-store");

    globalThis.__authTestRequestHeaders = {
      cookie: scenario.cookie,
      "x-protected-next-path": "/notes/42?tab=all",
    };
    await assert.rejects(
      () =>
        ProtectedLayout({
          children: React.createElement("p", null, "KONTEN_RAHASIA"),
        }),
      (error) => {
        const layoutLocation = new URL(
          error.destination,
          "https://app.example",
        );
        assert.equal(layoutLocation.pathname, "/login", scenario.name);
        assert.equal(
          layoutLocation.searchParams.get("reason"),
          scenario.expectedReason,
          scenario.name,
        );
        assert.ok(
          !error.destination.includes("KONTEN_RAHASIA"),
          scenario.name,
        );
        return true;
      },
    );
  }

  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return jsonResponse({ data: user });
  };
  const noCookie = await middleware(
    new Request("https://app.example/notes"),
  );
  assert.equal(noCookie.status, 307);
  assert.equal(loginLocation(noCookie).searchParams.get("reason"), "session_required");
  assert.equal(fetchCalls, 0);

  delete globalThis.__authTestRequestHeaders;
  await assert.rejects(
    () =>
      ProtectedLayout({
        children: React.createElement("p", null, "KONTEN_RAHASIA"),
      }),
    (error) => {
      const location = new URL(error.destination, "https://app.example");
      assert.equal(location.searchParams.get("reason"), "session_required");
      return true;
    },
  );
  assert.equal(fetchCalls, 0);
});

test("AC-12 integrasi logout sukses/401/gagal dan notice login", async () => {
  const events = [];
  let expiredEvents = 0;
  const unsubscribe = subscribeSessionExpired(() => {
    expiredEvents += 1;
  });

  try {
    const calls = [];
    const success = await withFetch(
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
    assert.equal(success.kind, "logged-out");
    assert.equal(success.destination, "/login");
    assert.deepEqual(events, ["clear", "navigate:/login"]);
    assert.equal(calls[0].url, "/api/v1/auth/logout");
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.credentials, "include");
    assert.equal(calls[0].init.cache, "no-store");

    delete globalThis.__authTestRequestHeaders;
    globalThis.fetch = async () => {
      assert.fail("tanpa cookie /login tidak boleh memanggil backend");
    };
    const loggedOutMarkup = renderToStaticMarkup(
      await LoginPage({
        searchParams: Promise.resolve({ logged_out: "1" }),
      }),
    );
    assert.match(loggedOutMarkup, /Anda telah keluar/);
    assert.match(loggedOutMarkup, /role="status"/);

    const unauthorizedEvents = [];
    const unauthorized = await withFetch(
      async () =>
        errorResponse(401, {
          code: "UNAUTHENTICATED",
          message: "Authentication required",
          requestId: "req-logout-401",
        }),
      () =>
        submitLogout({
          clearSession: () => unauthorizedEvents.push("clear"),
          navigate: (destination) =>
            unauthorizedEvents.push(`navigate:${destination}`),
        }),
    );
    assert.equal(unauthorized.kind, "logged-out");
    assert.deepEqual(unauthorizedEvents, [
      "clear",
      "navigate:/login",
    ]);
  } finally {
    unsubscribe();
  }
  assert.equal(expiredEvents, 0);

  for (const handler of [
    async () =>
      errorResponse(500, {
        code: "INTERNAL_ERROR",
        message: "<html><body>stack trace internal</body></html>",
        requestId: "req-logout-500",
      }),
    async () => {
      throw new TypeError("fetch failed for secret.internal");
    },
  ]) {
    const failedEvents = [];
    const failed = await withFetch(handler, () =>
      submitLogout({
        clearSession: () => failedEvents.push("clear"),
        navigate: (destination) =>
          failedEvents.push(`navigate:${destination}`),
      }),
    );
    assert.equal(failed.kind, "error");
    assert.ok(!failed.message.includes("<html>"));
    assert.ok(!failed.message.includes("secret.internal"));
    assert.deepEqual(failedEvents, []);
  }
});

test("AC-12 integrasi sesi kedaluwarsa dari 401 API sampai notice login dan login ulang ke next aman", async () => {
  let activeUser = true;
  const events = [];
  const redirects = [];
  const controller = createSessionExpiryController({
    getCurrentPath: () => "/notes/42?tab=all",
    clearSession: () => {
      activeUser = false;
      events.push("clear");
    },
    redirect: (destination) => {
      events.push("redirect");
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
    const results = await Promise.allSettled([
      apiRequest("/notes", {
        method: "GET",
        authMode: "session",
        fetchImpl: async () =>
          errorResponse(401, {
            code: "UNAUTHENTICATED",
            message: "Authentication required",
            requestId: "req-expired-1",
          }),
      }),
      apiRequest("/notes/42", {
        method: "GET",
        authMode: "session",
        fetchImpl: async () =>
          errorResponse(401, {
            code: "UNAUTHENTICATED",
            message: "Authentication required",
            requestId: "req-expired-2",
          }),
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

  assert.deepEqual(events, ["clear", "redirect"]);
  assert.equal(redirects.length, 1);
  const expiredUrl = new URL(redirects[0], "https://app.example");
  assert.equal(expiredUrl.origin, "https://app.example");
  assert.equal(expiredUrl.pathname, "/login");
  assert.equal(expiredUrl.searchParams.get("reason"), "session");
  assert.equal(expiredUrl.searchParams.get("next"), "/notes/42?tab=all");

  delete globalThis.__authTestRequestHeaders;
  globalThis.fetch = async () => {
    assert.fail("tanpa cookie /login tidak boleh memanggil backend");
  };
  const loginMarkup = renderToStaticMarkup(
    await LoginPage({
      searchParams: Promise.resolve({
        reason: expiredUrl.searchParams.get("reason"),
        next: expiredUrl.searchParams.get("next"),
      }),
    }),
  );
  assert.match(loginMarkup, /Sesi tidak valid atau telah berakhir\. Silakan masuk kembali\./);
  assert.match(loginMarkup, /role="alert"/);
  assert.match(loginMarkup, /<form[^>]*novalidate/i);

  let navigated = null;
  const relogin = await withFetch(
    async () =>
      jsonResponse({
        data: { id: "user-1", email: "ada@example.com" },
        meta: { requestId: "req-relogin" },
      }),
    () =>
      submitLogin({
        values: { email: "ada@example.com", password: "rahasia123" },
        next: expiredUrl.searchParams.get("next"),
        navigate: (destination) => {
          navigated = destination;
        },
      }),
  );
  assert.equal(relogin.kind, "redirect");
  assert.equal(relogin.destination, "/notes/42?tab=all");
  assert.equal(navigated, "/notes/42?tab=all");
});

test("AC-12 integrasi cookie forwarding browser credentials -> BFF proxy -> middleware -> protected layout", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  const secret = "rahasia-cookie-123";
  const captured = [];
  globalThis.fetch = async (url, init) => {
    captured.push({ url: String(url), init });
    if (String(url).endsWith("/api/v1/auth/login")) {
      const headers = new Headers();
      headers.set("content-type", "application/json; charset=utf-8");
      headers.append(
        "set-cookie",
        "session=opaque-token; Path=/; HttpOnly; SameSite=Lax",
      );
      return new Response(
        JSON.stringify({
          data: { id: "user-1", email: "cookie@example.com" },
          meta: { requestId: "req-proxy-login" },
        }),
        { status: 200, headers },
      );
    }
    if (String(url).endsWith("/api/v1/auth/me")) {
      return jsonResponse({
        data: { id: "user-1", email: "cookie@example.com" },
        meta: { requestId: "req-proxy-session" },
      });
    }
    assert.fail(`URL tidak terduga: ${url}`);
  };

  const loginRequest = new Request("https://app.example/api/v1/auth/login", {
    method: "POST",
    headers: {
      cookie: "theme=dark",
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      email: "cookie@example.com",
      password: secret,
    }),
  });
  const loginResponse = await proxyPost(loginRequest, {
    params: Promise.resolve({ path: ["auth", "login"] }),
  });
  assert.equal(loginResponse.status, 200);
  assert.equal(loginResponse.headers.get("cache-control"), "no-store");
  const setCookie = loginResponse.headers.get("set-cookie");
  assert.match(setCookie, /^session=opaque-token; Path=\/; HttpOnly; SameSite=Lax/);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].url, "http://api.internal:8080/api/v1/auth/login");
  const proxyHeaders = new Headers(captured[0].init.headers);
  assert.equal(proxyHeaders.get("cookie"), "theme=dark");
  assert.equal(proxyHeaders.get("content-type"), "application/json");
  assert.equal(proxyHeaders.get("accept"), "application/json");
  assert.ok(!captured[0].url.includes(secret));
  assert.ok(!captured[0].url.includes("cookie@example.com"));
  assert.equal(
    Buffer.from(captured[0].init.body).toString("utf8"),
    JSON.stringify({ email: "cookie@example.com", password: secret }),
  );

  // Browser menyimpan Set-Cookie dari proxy dan mengirimkannya otomatis karena
  // credentials: 'include' pada klien terpusat (diasersi pada test API client).
  const browserCookie = setCookie.split(";")[0];
  const guarded = await middleware(
    new Request("https://app.example/notes", {
      headers: { cookie: browserCookie },
    }),
  );
  assert.equal(guarded.status, 200);
  assert.equal(guarded.headers.get("cache-control"), "private, no-store");
  assert.equal(
    captured.length,
    1,
    "middleware fast-path tidak memanggil backend",
  );

  globalThis.__authTestRequestHeaders = { cookie: browserCookie };
  const layoutElement = await ProtectedLayout({
    children: React.createElement(NotesPage),
  });
  const markup = renderToStaticMarkup(layoutElement);
  assert.match(markup, /cookie@example\.com/);
  assert.match(markup, /Catatan Saya/);
  assert.equal(captured.length, 2);
  assert.equal(
    new Headers(captured[1].init.headers).get("cookie"),
    browserCookie,
  );
});

test("AC-12 submit ganda terintegrasi dengan alur login dan registrasi hanya mengirim satu request", async () => {
  const loginRequests = [];
  globalThis.fetch = async (url, init) => {
    loginRequests.push({ url: String(url), init });
    return jsonResponse({
      data: { id: "u-1", email: "ada@example.com" },
      meta: { requestId: "req-1" },
    });
  };
  const loginGuard = createSubmitGuard();
  let loginNavigations = 0;
  const firstLogin = loginGuard.run(() =>
    submitLogin({
      values: { email: "ada@example.com", password: "rahasia123" },
      next: "/notes",
      navigate: () => {
        loginNavigations += 1;
      },
    }),
  );
  const secondLogin = await loginGuard.run(() =>
    submitLogin({
      values: { email: "ada@example.com", password: "rahasia123" },
      next: "/notes",
      navigate: () => {
        loginNavigations += 1;
      },
    }),
  );
  assert.deepEqual(secondLogin, { status: "skipped" });
  const firstLoginResult = await firstLogin;
  assert.equal(firstLoginResult.status, "completed");
  assert.equal(loginRequests.length, 1);
  assert.equal(loginNavigations, 1);

  const registerRequests = [];
  globalThis.fetch = async (url) => {
    registerRequests.push(String(url));
    if (String(url) === "/api/v1/auth/register") {
      return jsonResponse({ data: { id: "u-2", email: "b@example.com" } }, { status: 201 });
    }
    return errorResponse(401, {
      code: "UNAUTHENTICATED",
      message: "Authentication required",
      requestId: "req-session",
    });
  };
  const registerGuard = createSubmitGuard();
  const firstRegister = registerGuard.run(() =>
    submitRegistration({
      values: { email: "b@example.com", password: "rahasia123" },
      next: "/notes",
    }),
  );
  const secondRegister = await registerGuard.run(() =>
    submitRegistration({
      values: { email: "b@example.com", password: "rahasia123" },
      next: "/notes",
    }),
  );
  assert.deepEqual(secondRegister, { status: "skipped" });
  assert.equal((await firstRegister).status, "completed");
  assert.deepEqual(registerRequests, [
    "/api/v1/auth/register",
    "/api/v1/auth/me",
  ]);
});

test("AC-12 asersi keamanan: tidak ada token/password di storage, document.cookie, URL, DOM error, atau log", async () => {
  const secret = "sangat-rahasia-sekali-123";
  const email = "rahasia@example.com";
  const storageAccesses = [];
  const makeStorageSpy = (name) =>
    new Proxy(
      {},
      {
        get(target, prop) {
          if (typeof prop === "string") {
            storageAccesses.push(`${name}.get.${prop}`);
          }
          if (
            prop === "getItem" ||
            prop === "setItem" ||
            prop === "removeItem" ||
            prop === "clear" ||
            prop === "key"
          ) {
            return () => null;
          }
          return target[prop];
        },
        set(target, prop, value) {
          storageAccesses.push(`${name}.set.${String(prop)}`);
          target[prop] = value;
          return true;
        },
        deleteProperty(target, prop) {
          storageAccesses.push(`${name}.delete.${String(prop)}`);
          delete target[prop];
          return true;
        },
      },
    );

  const originalLocalStorage = globalThis.localStorage;
  const originalSessionStorage = globalThis.sessionStorage;
  const originalDocument = globalThis.document;
  const originalConsole = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
  };
  let cookieReads = 0;
  let cookieWrites = 0;
  const logCalls = [];
  globalThis.localStorage = makeStorageSpy("localStorage");
  globalThis.sessionStorage = makeStorageSpy("sessionStorage");
  globalThis.document = {
    get cookie() {
      cookieReads += 1;
      return "";
    },
    set cookie(_value) {
      cookieWrites += 1;
    },
  };
  for (const method of Object.keys(originalConsole)) {
    console[method] = (...args) => {
      logCalls.push({ method, args: args.map((arg) => String(arg)) });
    };
  }

  const urls = [];
  const destinations = [];
  const errorMessages = [];
  try {
    const fetchMock = async (url, init) => {
      urls.push(String(url));
      assert.ok(!String(url).includes(secret));
      assert.ok(!String(url).includes(email));
      if (String(url) === "/api/v1/auth/register") {
        assert.ok(init.body.includes(secret));
        return jsonResponse(
          { data: { id: "u-1", email }, meta: { requestId: "req-reg" } },
          { status: 201 },
        );
      }
      if (String(url) === "/api/v1/auth/me") {
        return jsonResponse({ data: { id: "u-1", email } });
      }
      if (String(url) === "/api/v1/auth/login") {
        return jsonResponse({ data: { id: "u-1", email } });
      }
      if (String(url) === "/api/v1/auth/logout") {
        return jsonResponse({ data: null });
      }
      assert.fail(`URL tidak terduga: ${url}`);
    };

    await withFetch(fetchMock, async () => {
      const registered = await submitRegistration({
        values: { email, password: secret },
        next: "/notes",
        navigate: (destination) => destinations.push(destination),
      });
      assert.equal(registered.kind, "redirect");

      const loggedIn = await submitLogin({
        values: { email, password: secret },
        next: "/notes",
        navigate: (destination) => destinations.push(destination),
      });
      assert.equal(loggedIn.kind, "redirect");

      const loggedOut = await submitLogout({
        clearSession: () => {},
        navigate: (destination) => destinations.push(destination),
      });
      assert.equal(loggedOut.kind, "logged-out");

      const failedLogin = await submitLogin({
        values: { email, password: secret },
        next: "/notes",
        loginFn: async () => {
          throw new Error(`<html>Error ${secret} ${email}</html>`);
        },
      });
      assert.equal(failedLogin.kind, "submit-error");
      errorMessages.push(failedLogin.formError);
      const domError = render(FormError, {
        id: "security-error",
        message: failedLogin.formError,
      });
      assert.match(domError, /role="alert"/);
      assert.match(domError, /aria-live="assertive"/);
      assert.ok(!domError.includes(secret));
      assert.ok(!domError.includes(email));
      assert.ok(!domError.includes("<html>"));
      assert.ok(!domError.includes("<script"));
    });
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
    if (originalDocument === undefined) {
      delete globalThis.document;
    } else {
      globalThis.document = originalDocument;
    }
  }

  assert.deepEqual(storageAccesses, []);
  assert.equal(cookieReads, 0);
  assert.equal(cookieWrites, 0);
  assert.deepEqual(logCalls, []);
  assert.ok(urls.length >= 4);
  for (const url of urls) {
    assert.ok(!url.includes(secret));
    assert.ok(!url.includes(email));
  }
  for (const destination of destinations) {
    assert.ok(!destination.includes(secret));
    assert.ok(!destination.includes(email));
    assert.ok(!destination.includes("session="));
  }
  for (const message of errorMessages) {
    assert.ok(!message.includes(secret));
    assert.ok(!message.includes(email));
    assert.ok(!/<[a-z]/i.test(message));
  }

  // Audit seluruh source frontend produksi: kode browser tidak boleh
  // membaca/menulis storage atau document.cookie, mengirim header Authorization,
  // memakai window.location, atau mencatat log berisi data sensitif.
  const webRoot = fileURLToPath(new URL("..", import.meta.url));
  const roots = [
    path.join(webRoot, "app"),
    path.join(webRoot, "components"),
    path.join(webRoot, "lib"),
  ];
  async function collectSourceFiles(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        files.push(...(await collectSourceFiles(entryPath)));
      } else if (/\.(tsx?|mjs)$/.test(entry.name)) {
        files.push(entryPath);
      }
    }
    return files;
  }
  const sourceFiles = [
    path.join(webRoot, "middleware.ts"),
    ...(await Promise.all(roots.map(collectSourceFiles))).flat(),
  ];
  for (const file of sourceFiles) {
    const source = await readFile(file, "utf8");
    const relative = path.relative(webRoot, file);
    assert.doesNotMatch(source, /localStorage/, `${relative} memakai localStorage`);
    assert.doesNotMatch(
      source,
      /sessionStorage/,
      `${relative} memakai sessionStorage`,
    );
    assert.doesNotMatch(
      source,
      /document\.cookie/,
      `${relative} memakai document.cookie`,
    );
    assert.doesNotMatch(
      source,
      /console\.(log|info|warn|error|debug|trace)\s*\(/,
      `${relative} memakai console log`,
    );
    if (relative !== path.join("lib", "auth", "browser-navigation.ts")) {
      assert.doesNotMatch(source, /window\.location/, `${relative} memakai window.location`);
    }
    assert.doesNotMatch(
      source,
      /(?:Authorization|Bearer)\s*[:=]/,
      `${relative} memakai header Authorization/Bearer`,
    );
  }
});
