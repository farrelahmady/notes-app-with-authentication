import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { SessionProvider } = await import(
  "../components/auth/SessionProvider.tsx"
);
const { ProtectedShell } = await import(
  "../components/auth/ProtectedShell.tsx"
);
const { default: ProtectedLayout } = await import(
  "../app/(protected)/layout.tsx"
);
const notesPageModule = await import("../app/(protected)/notes/page.tsx");
const NotesPage = notesPageModule.default;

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

function render(Component, props) {
  return renderToStaticMarkup(React.createElement(Component, props));
}

const AUTHENTICATED_USER = {
  id: "user-1",
  email: "ada@example.com",
};

test("SessionProvider hanya merender konten terproteksi saat authenticated dan menampilkan email pengguna", () => {
  const authenticated = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: AUTHENTICATED_USER },
      React.createElement(ProtectedShell),
    ),
  );
  assert.match(authenticated, /<header/);
  assert.match(authenticated, /<main/);
  assert.match(authenticated, /ada@example\.com/);
  assert.match(authenticated, /Catatan Anda/);
  assert.match(authenticated, /Area catatan akan tersedia di sini\./);
  assert.match(authenticated, />Keluar</);
  assert.doesNotMatch(authenticated, /password/i);

  const unauthenticated = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: null },
      React.createElement(ProtectedShell),
    ),
  );
  assert.equal(unauthenticated, "");
  assert.ok(!unauthenticated.includes("ada@example.com"));
  assert.ok(!unauthenticated.includes("Catatan Anda"));
});

test("ProtectedShell responsif: header dapat ditumpuk, email membungkus, dan kontrol logout tetap terjangkau", () => {
  const markup = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: AUTHENTICATED_USER },
      React.createElement(ProtectedShell),
    ),
  );

  assert.match(markup, /overflow-x-hidden/);
  assert.match(markup, /min-w-0/);
  assert.match(markup, /flex-col[^"]*sm:flex-row/);
  assert.match(markup, /break-all/);
  assert.match(markup, /max-w-5xl/);
  assert.match(markup, /px-4[^"]*sm:px-6/);
  assert.match(markup, /min-h-\[44px\]/);
  assert.match(markup, /focus-visible:ring-2/);
  assert.match(markup, /<h1[^>]*id="notes-placeholder-heading"/);
});

test("halaman /notes merender shell terproteksi dan tidak merender konten saat user kosong", () => {
  const markup = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: AUTHENTICATED_USER },
      React.createElement(NotesPage),
    ),
  );
  assert.match(markup, /ada@example\.com/);
  assert.match(markup, />Keluar</);
  assert.match(markup, /Catatan Saya/);

  const empty = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: null },
      React.createElement(NotesPage),
    ),
  );
  assert.equal(empty, "");
});

test("protected layout menjalankan verifySession server-side sebelum merender SessionProvider", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  globalThis.__authTestRequestHeaders = { cookie: "session=opaque" };
  const captured = [];
  globalThis.fetch = async (url, init) => {
    captured.push({ url: String(url), init });
    return jsonResponse({
      data: { id: "user-1", email: "ada@example.com" },
      meta: { requestId: "req-session" },
    });
  };

  const element = await ProtectedLayout({
    children: React.createElement("p", null, "Konten rahasia"),
  });
  const markup = renderToStaticMarkup(element);
  assert.match(markup, /Konten rahasia/);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].url, "http://api.internal:8080/api/v1/auth/me");
  assert.equal(
    new Headers(captured[0].init.headers).get("cookie"),
    "session=opaque",
  );
  assert.equal(captured[0].init.cache, "no-store");

  globalThis.fetch = async () =>
    jsonResponse(
      {
        error: {
          code: "UNAUTHENTICATED",
          message: "Authentication required",
          requestId: "req-401",
        },
      },
      { status: 401 },
    );
  await assert.rejects(
    () =>
      ProtectedLayout({
        children: React.createElement("p", null, "Konten rahasia"),
      }),
    (error) => {
      assert.match(error.destination, /^\/login\?/);
      const url = new URL(error.destination, "https://app.example");
      assert.equal(url.searchParams.get("reason"), "expired");
      assert.equal(url.searchParams.get("next"), "/notes");
      return true;
    },
  );

  delete globalThis.__authTestRequestHeaders;
  globalThis.fetch = async () => {
    assert.fail("tanpa cookie sesi tidak boleh memanggil backend");
  };
  await assert.rejects(
    () =>
      ProtectedLayout({
        children: React.createElement("p", null, "Konten rahasia"),
      }),
    (error) => {
      const url = new URL(error.destination, "https://app.example");
      assert.equal(url.pathname, "/login");
      assert.equal(url.searchParams.get("reason"), "session_required");
      return true;
    },
  );
});

test("source SessionProvider, ProtectedShell, dan /notes memenuhi wiring sesi serta tidak memakai storage/cookie/log", async () => {
  const providerSource = await readFile(
    new URL("../components/auth/SessionProvider.tsx", import.meta.url),
    "utf8",
  );
  assert.match(providerSource, /initialUser/);
  assert.match(providerSource, /useState<SessionUser \| null>/);
  assert.match(providerSource, /clearSession/);
  assert.match(providerSource, /subscribeSessionExpired/);
  assert.match(providerSource, /createSessionExpiryController/);
  assert.match(providerSource, /\.abort\(\)/);
  assert.match(providerSource, /getSignal/);
  assert.match(providerSource, /\{user \? children : status === "redirecting" \? <SessionTransition \/> : null\}/);
  assert.match(providerSource, /fullNavigate/);
  assert.match(providerSource, /SessionTransition/);
  assert.match(providerSource, /buildCurrentRelativePath/);

  const shellSource = await readFile(
    new URL("../components/auth/ProtectedShell.tsx", import.meta.url),
    "utf8",
  );
  assert.match(shellSource, /useSession\(\)/);
  assert.match(shellSource, /user\.email/);
  assert.match(shellSource, /LogoutButton/);

  const pageSource = await readFile(
    new URL("../app/(protected)/notes/page.tsx", import.meta.url),
    "utf8",
  );
  assert.match(pageSource, /export const dynamic = "force-dynamic"/);
  assert.match(pageSource, /export const revalidate = 0/);
  assert.match(pageSource, /unstable_noStore\(\)/);
  assert.match(pageSource, /ProtectedShell/);
  assert.equal(typeof notesPageModule.dynamic, "string");

  const files = [
    "../components/auth/SessionProvider.tsx",
    "../components/auth/ProtectedShell.tsx",
    "../components/auth/LogoutButton.tsx",
    "../lib/auth/session-expiry.ts",
    "../lib/auth/session-events.ts",
    "../lib/auth/logout-flow.ts",
    "../app/(protected)/notes/page.tsx",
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
