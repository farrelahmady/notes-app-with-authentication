import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";
import { resolveLoginNotice } from "../lib/auth/login-notice.ts";
import { buildRegisterUrl } from "../lib/auth/redirect.ts";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { default: LoginPage } = await import("../app/(auth)/login/page.tsx");

const originalFetch = globalThis.fetch;
const originalApiInternalUrl = process.env.API_INTERNAL_URL;

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete globalThis.__authTestRequestHeaders;
  delete globalThis.__authTestNavigations;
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

test("buildRegisterUrl mempertahankan next aman dan menyaring next berbahaya", () => {
  assert.equal(
    buildRegisterUrl({ next: "/notes/42?tab=all" }),
    "/register?next=%2Fnotes%2F42%3Ftab%3Dall",
  );
  assert.equal(buildRegisterUrl({ next: "https://evil.example" }), "/register?next=%2Fnotes");
  assert.equal(buildRegisterUrl(), "/register");
});

test("resolveLoginNotice memetakan reason/status/flag ke teks tetap dan mengabaikan nilai asing", () => {
  const registered = resolveLoginNotice({ reason: "registered" });
  assert.equal(registered.kind, "registered");
  assert.equal(registered.role, "status");
  assert.match(registered.message, /Registrasi berhasil/);

  const loggedOut = resolveLoginNotice({ logged_out: "1" });
  assert.equal(loggedOut.kind, "logged_out");
  assert.equal(loggedOut.role, "status");

  const fromStatus = resolveLoginNotice({ status: "session_expired" });
  assert.equal(fromStatus.kind, "session_expired");
  assert.equal(fromStatus.role, "alert");

  assert.equal(resolveLoginNotice({ reason: "unknown" }), null);
  assert.equal(resolveLoginNotice({ reason: "<script>alert(1)</script>" }), null);
  assert.equal(resolveLoginNotice({}), null);
  assert.equal(resolveLoginNotice(undefined), null);
});

test("Server Component /login redirect sesi authenticated ke next aman atau /notes", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  globalThis.__authTestRequestHeaders = { cookie: "session=opaque" };
  const captured = [];
  globalThis.fetch = async (url, init) => {
    captured.push({ url: String(url), init });
    return jsonResponse({
      data: { id: "u-1", email: "ada@example.com" },
      meta: { requestId: "req-session" },
    });
  };

  await assert.rejects(
    () =>
      LoginPage({
        searchParams: Promise.resolve({ next: "/notes/7?tab=all" }),
      }),
    (error) => error.destination === "/notes/7?tab=all",
  );
  assert.equal(captured.length, 1);
  assert.equal(captured[0].url, "http://api.internal:8080/api/v1/auth/session");
  assert.equal(
    new Headers(captured[0].init.headers).get("cookie"),
    "session=opaque",
  );
  assert.equal(captured[0].init.cache, "no-store");

  await assert.rejects(
    () =>
      LoginPage({
        searchParams: Promise.resolve({ next: "https://evil.example/steal" }),
      }),
    (error) => error.destination === "/notes",
  );
});

test("Server Component /login menampilkan form dan tautan registrasi untuk sesi unauthenticated", async () => {
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return jsonResponse({ data: { id: "u-1", email: "ada@example.com" } });
  };
  delete globalThis.__authTestRequestHeaders;
  globalThis.__authTestNavigations = [];

  const element = await LoginPage({
    searchParams: Promise.resolve({ next: "/notes/42" }),
  });
  const markup = renderToStaticMarkup(element);

  assert.equal(fetchCalls, 0, "tanpa cookie sesi tidak perlu memanggil backend");
  assert.match(markup, /<h1[^>]*>Masuk<\/h1>/);
  assert.match(markup, /<label[^>]*for="login-email"[^>]*>Email<\/label>/);
  assert.match(markup, /type="email"/);
  assert.match(markup, /<label[^>]*for="login-password"[^>]*>Kata sandi<\/label>/);
  assert.match(markup, /type="password"/);
  assert.match(markup, /autocomplete="current-password"/i);
  assert.match(markup, /<button[^>]*type="submit"[^>]*>Masuk<\/button>/);
  assert.match(markup, /href="\/register\?next=%2Fnotes%2F42"/);
  assert.doesNotMatch(markup, /role="alert"/);
});

test("Server Component /login tetap menampilkan form dan notice saat sesi unavailable", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  globalThis.__authTestRequestHeaders = { cookie: "session=opaque" };
  globalThis.fetch = async () =>
    jsonResponse(
      { error: { code: "INTERNAL_ERROR", message: "Gagal" } },
      { status: 503 },
    );
  globalThis.__authTestNavigations = [];

  const element = await LoginPage({
    searchParams: Promise.resolve({ next: "https://evil.example/steal" }),
  });
  const markup = renderToStaticMarkup(element);

  assert.match(markup, /Status sesi belum dapat diverifikasi/);
  assert.match(markup, /role="alert"/);
  assert.match(markup, /<form[^>]*novalidate/i);
  assert.match(markup, /<button[^>]*type="submit"[^>]*>Masuk<\/button>/);
  assert.match(markup, /href="\/register\?next=%2Fnotes"/);
  assert.ok(!markup.includes("evil.example"));
});

test("Server Component /login memetakan semua notice reason ke teks tetap yang aman", async () => {
  delete globalThis.__authTestRequestHeaders;
  globalThis.fetch = async () => {
    assert.fail("tanpa cookie tidak boleh memanggil fetch");
  };

  const expectations = [
    { reason: "registered", role: "status", pattern: /Registrasi berhasil\. Silakan masuk/ },
    { reason: "logged_out", role: "status", pattern: /Anda telah keluar\./ },
    { reason: "session_expired", role: "alert", pattern: /Sesi Anda telah berakhir\./ },
    { reason: "session_required", role: "status", pattern: /Silakan masuk untuk mengakses/ },
    { reason: "session_unavailable", role: "alert", pattern: /Status sesi belum dapat diverifikasi/ },
  ];

  for (const expectation of expectations) {
    const element = await LoginPage({
      searchParams: Promise.resolve({ reason: expectation.reason, next: "/notes" }),
    });
    const markup = renderToStaticMarkup(element);
    assert.match(markup, expectation.pattern, `notice for ${expectation.reason}`);
    assert.match(markup, new RegExp(`role="${expectation.role}"`), `role for ${expectation.reason}`);
    assert.match(markup, /<form[^>]*novalidate/i);
  }

  const loggedOutFlag = renderToStaticMarkup(
    await LoginPage({ searchParams: Promise.resolve({ logged_out: "1" }) }),
  );
  assert.match(loggedOutFlag, /Anda telah keluar\./);

  const unknownReason = renderToStaticMarkup(
    await LoginPage({
      searchParams: Promise.resolve({
        reason: "<img src=x onerror=alert(1)>",
        next: "//evil.example/steal",
      }),
    }),
  );
  assert.doesNotMatch(unknownReason, /<img/);
  assert.ok(!unknownReason.includes("onerror"));
  assert.ok(!unknownReason.includes("evil.example"));
  assert.match(unknownReason, /href="\/register\?next=%2Fnotes"/);
});

test("Server Component /login menolak sesi 401 sebagai unauthenticated dan tetap menampilkan form", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  globalThis.__authTestRequestHeaders = { cookie: "session=expired" };
  globalThis.fetch = async () =>
    jsonResponse(
      {
        error: {
          code: "UNAUTHORIZED",
          message: "Authentication required",
          requestId: "req-401",
        },
      },
      { status: 401 },
    );
  globalThis.__authTestNavigations = [];

  const element = await LoginPage({
    searchParams: Promise.resolve({ reason: "session_expired" }),
  });
  const markup = renderToStaticMarkup(element);
  assert.match(markup, /<form[^>]*novalidate/i);
  assert.match(markup, /Sesi Anda telah berakhir\./);
  assert.doesNotMatch(markup, /Status sesi belum dapat diverifikasi/);
});

test("source /login memakai dynamic/no-store dan verifySession sebelum render form", async () => {
  const pageSource = await readFile(
    new URL("../app/(auth)/login/page.tsx", import.meta.url),
    "utf8",
  );
  assert.match(pageSource, /export const dynamic = "force-dynamic"/);
  assert.match(pageSource, /export const revalidate = 0/);
  assert.match(pageSource, /unstable_noStore\(\)/);
  assert.match(pageSource, /await verifySession\(requestHeaders\.get\("cookie"\)\)/);
  assert.match(pageSource, /const access = decideAuthPageAccess/);
  assert.match(pageSource, /if \(access\.redirectTo\)\s*{\s*redirect\(access\.redirectTo\);/s);
  const sessionCallIndex = pageSource.indexOf("await verifySession");
  const formRenderIndex = pageSource.indexOf("<LoginForm");
  assert.ok(sessionCallIndex !== -1 && formRenderIndex !== -1);
  assert.ok(sessionCallIndex < formRenderIndex);
});
