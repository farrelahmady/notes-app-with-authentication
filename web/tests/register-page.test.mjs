import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";
import { decideAuthPageAccess, firstSearchParam } from "../lib/auth/auth-page.ts";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { default: RegisterPage } = await import("../app/(auth)/register/page.tsx");
const { default: AuthLayout } = await import("../app/(auth)/layout.tsx");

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

test("decideAuthPageAccess mengarahkan sesi valid ke next aman dan mempertahankan form untuk lainnya", () => {
  const authenticated = {
    status: "authenticated",
    user: { id: "u-1", email: "ada@example.com" },
  };
  assert.deepEqual(decideAuthPageAccess(authenticated, "/notes/42?tab=all"), {
    redirectTo: "/notes/42?tab=all",
    next: "/notes/42?tab=all",
    sessionUnavailable: false,
  });
  assert.equal(
    decideAuthPageAccess(authenticated, "https://evil.example/steal").redirectTo,
    "/notes",
  );
  assert.equal(decideAuthPageAccess(authenticated, "/login").redirectTo, "/notes");
  assert.equal(decideAuthPageAccess(authenticated, undefined).redirectTo, "/notes");

  const unauthenticated = {
    status: "unauthenticated",
    reason: "missing_cookie",
  };
  assert.deepEqual(decideAuthPageAccess(unauthenticated, "/notes/9"), {
    redirectTo: null,
    next: "/notes/9",
    sessionUnavailable: false,
  });

  const unavailable = { status: "unavailable", reason: "upstream" };
  assert.deepEqual(decideAuthPageAccess(unavailable, "//evil.example"), {
    redirectTo: null,
    next: "/notes",
    sessionUnavailable: true,
  });
  assert.equal(firstSearchParam(["a", "b"]), "a");
  assert.equal(firstSearchParam("a"), "a");
  assert.equal(firstSearchParam(undefined), undefined);
});

test("Server Component /register redirect sesi authenticated ke next aman atau /notes sebelum form dirender", async () => {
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
      RegisterPage({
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
      RegisterPage({
        searchParams: Promise.resolve({ next: "https://evil.example/steal" }),
      }),
    (error) => error.destination === "/notes",
  );
});

test("Server Component /register menampilkan form untuk sesi unauthenticated tanpa cookie", async () => {
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return jsonResponse({ data: { id: "u-1", email: "ada@example.com" } });
  };
  delete globalThis.__authTestRequestHeaders;
  globalThis.__authTestNavigations = [];

  const element = await RegisterPage({
    searchParams: Promise.resolve({ next: "/notes/42" }),
  });
  const markup = renderToStaticMarkup(element);

  assert.equal(fetchCalls, 0, "tanpa cookie sesi tidak perlu memanggil backend");
  assert.match(markup, /<h1[^>]*>Buat akun<\/h1>/);
  assert.match(markup, /<label[^>]*for="register-email"[^>]*>Email<\/label>/);
  assert.match(markup, /type="email"/);
  assert.match(markup, /<label[^>]*for="register-password"[^>]*>Kata sandi<\/label>/);
  assert.match(markup, /type="password"/);
  assert.match(markup, /<button[^>]*type="submit"[^>]*>Daftar<\/button>/);
  assert.match(markup, /href="\/login\?next=%2Fnotes%2F42"/);
  assert.doesNotMatch(markup, /Status sesi belum dapat diverifikasi/);
});

test("Server Component /register tetap menampilkan form dan notice saat verifikasi sesi unavailable", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  globalThis.__authTestRequestHeaders = { cookie: "session=opaque" };
  globalThis.fetch = async () =>
    jsonResponse(
      { error: { code: "INTERNAL_ERROR", message: "Gagal" } },
      { status: 503 },
    );
  globalThis.__authTestNavigations = [];

  const element = await RegisterPage({
    searchParams: Promise.resolve({ next: "https://evil.example/steal" }),
  });
  const markup = renderToStaticMarkup(element);

  assert.match(markup, /Status sesi belum dapat diverifikasi/);
  assert.match(markup, /role="alert"/);
  assert.match(markup, /<form[^>]*novalidate/i);
  assert.match(markup, /<button[^>]*type="submit"[^>]*>Daftar<\/button>/);
  assert.match(markup, /href="\/login\?next=%2Fnotes"/);
});

test("Server Component /register menolak sesi 401 sebagai unauthenticated dan tetap menampilkan form", async () => {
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

  const element = await RegisterPage({});
  const markup = renderToStaticMarkup(element);
  assert.match(markup, /<form[^>]*novalidate/i);
  assert.doesNotMatch(markup, /Status sesi belum dapat diverifikasi/);
});

test("layout auth adalah kartu terpusat max-width 28rem, padding fluid, dan scroll aman", async () => {
  const markup = renderToStaticMarkup(
    React.createElement(AuthLayout, null, React.createElement("p", null, "Isi")),
  );
  assert.match(markup, /min-h-dvh/);
  assert.match(markup, /overflow-x-hidden/);
  assert.match(markup, /overflow-y-auto/);
  assert.match(markup, /max-w-md/);
  assert.match(markup, /px-4/);
  assert.match(markup, /sm:px-6/);
  assert.match(markup, /rounded-2xl/);
  assert.match(markup, /<main[^>]*>.*Isi.*<\/main>/s);
});

test("source /register memakai dynamic/no-store dan verifySession sebelum render form", async () => {
  const pageSource = await readFile(
    new URL("../app/(auth)/register/page.tsx", import.meta.url),
    "utf8",
  );
  assert.match(pageSource, /export const dynamic = "force-dynamic"/);
  assert.match(pageSource, /export const revalidate = 0/);
  assert.match(pageSource, /unstable_noStore\(\)/);
  assert.match(pageSource, /await verifySession\(requestHeaders\.get\("cookie"\)\)/);
  assert.match(pageSource, /const access = decideAuthPageAccess/);
  assert.match(pageSource, /if \(access\.redirectTo\)\s*{\s*redirect\(access\.redirectTo\);/s);
  const sessionCallIndex = pageSource.indexOf("await verifySession");
  const formRenderIndex = pageSource.indexOf("<RegisterForm");
  assert.ok(sessionCallIndex !== -1 && formRenderIndex !== -1);
  assert.ok(sessionCallIndex < formRenderIndex);
});
