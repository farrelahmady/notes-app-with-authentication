import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { default: LoginPage } = await import(
  "../app/(auth)/login/page.tsx"
);
const { SessionTransition } = await import(
  "../components/auth/SessionTransition.tsx"
);
const { SessionGuardPlaceholder } = await import(
  "../components/auth/SessionGuardPlaceholder.tsx"
);
const { NoteNotFoundState } = await import(
  "../components/notes/NoteNotFoundState.tsx"
);
const { apiRequest } = await import("../lib/api/client.ts");
const {
  currentBrowserRelativePath,
  fullNavigate,
} = await import("../lib/auth/browser-navigation.ts");
const { submitLogout } = await import("../lib/auth/logout-flow.ts");
const {
  buildSessionExpiredUrl,
} = await import("../lib/auth/session-expiry.ts");
const { decideProtectedAccess } = await import("../lib/auth/server.ts");
const { subscribeSessionExpired } = await import("../lib/auth/session-events.ts");

const originalFetch = globalThis.fetch;
const originalApiInternalUrl = process.env.API_INTERNAL_URL;
const originalWindowDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "window",
);

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete globalThis.__authTestRequestHeaders;
  if (originalApiInternalUrl === undefined) {
    delete process.env.API_INTERNAL_URL;
  } else {
    process.env.API_INTERNAL_URL = originalApiInternalUrl;
  }
  if (originalWindowDescriptor) {
    Object.defineProperty(globalThis, "window", originalWindowDescriptor);
  } else {
    delete globalThis.window;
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

test("login reason=expired menampilkan banner role=alert dengan copy tetap dan form tetap tersedia", async () => {
  delete globalThis.__authTestRequestHeaders;
  globalThis.fetch = async () => {
    assert.fail("tanpa cookie sesi tidak boleh memanggil backend");
  };

  const markup = renderToStaticMarkup(
    await LoginPage({
      searchParams: Promise.resolve({ reason: "expired", next: "/notes/7" }),
    }),
  );
  assert.match(
    markup,
    /role="alert"[^>]*>Sesi Anda telah berakhir\. Silakan masuk kembali\./,
  );
  assert.match(markup, /tabindex="-1"/);
  assert.match(markup, /<form[^>]*novalidate/i);
  assert.match(markup, /<button[^>]*type="submit"[^>]*>Masuk<\/button>/);
  assert.ok(!markup.includes("catatan rahasia"));

  const source = await readFile(
    new URL("../components/auth/LoginNoticeRegion.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /bannerRef\.current\?\.focus\(\)/);
  assert.match(source, /tabIndex=\{autoFocus \? -1 : undefined\}/);
});

test("guard placeholder dan transisi sesi berakhir non-data serta aksesibel", async () => {
  const placeholder = render(SessionGuardPlaceholder, {});
  assert.match(placeholder, /role="status"/);
  assert.match(placeholder, /aria-busy="true"/);
  assert.match(placeholder, /Memeriksa sesi\.\.\./);
  assert.doesNotMatch(placeholder, /<h1|<form|<input|judul|isi catatan/i);

  const transition = render(SessionTransition, {});
  assert.match(transition, /role="alert"/);
  assert.match(transition, /aria-busy="true"/);
  assert.match(
    transition,
    /Sesi tidak valid atau telah berakhir\. Silakan masuk kembali\. Mengarahkan ke halaman masuk\.\.\./,
  );
  assert.doesNotMatch(transition, /<h1|<form|<input|judul|isi catatan/i);

  const loadingSource = await readFile(
    new URL("../app/(protected)/loading.tsx", import.meta.url),
    "utf8",
  );
  assert.match(loadingSource, /SessionGuardPlaceholder/);
});

test("state 404 generik memakai heading, deskripsi, dan CTA persis tanpa data catatan", () => {
  const markup = render(NoteNotFoundState, { backHref: "/notes?q=cari" });
  assert.match(markup, />Catatan tidak ditemukan<\/h2>/);
  assert.match(markup, /Catatan yang Anda cari tidak tersedia\./);
  assert.match(
    markup,
    /href="\/notes\?q=cari"[^>]*>Kembali ke daftar catatan<\/a>/,
  );
  assert.doesNotMatch(markup, /<button|<form|<input|<textarea|<time/);
  assert.doesNotMatch(markup, /role="alert"|owner|pemilik|timestamp/i);
});

test("navigasi penuh memakai location.replace dan fallback assign tanpa menyimpan state", () => {
  const calls = [];
  globalThis.window = {
    location: {
      pathname: "/notes/42",
      search: "?q=halo",
      replace: (destination) => calls.push(["replace", destination]),
      assign: (destination) => calls.push(["assign", destination]),
    },
  };

  assert.equal(currentBrowserRelativePath(), "/notes/42?q=halo");
  assert.equal(fullNavigate("/login?reason=expired"), true);
  assert.deepEqual(calls, [["replace", "/login?reason=expired"]]);

  const assignCalls = [];
  globalThis.window = {
    location: {
      assign: (destination) => assignCalls.push(destination),
    },
  };
  assert.equal(fullNavigate("/login"), true);
  assert.deepEqual(assignCalls, ["/login"]);
});

test("401 API mode session tanpa listener tetap memicu full navigation ke /login?reason=session", async () => {
  const navigations = [];
  globalThis.window = {
    location: {
      pathname: "/notes/42",
      search: "?q=halo",
      replace: (destination) => navigations.push(destination),
    },
  };

  await assert.rejects(
    () =>
      apiRequest("/notes/42", {
        method: "GET",
        authMode: "session",
        fetchImpl: async () =>
          jsonResponse(
            {
              error: {
                code: "UNAUTHENTICATED",
                message: "Authentication required",
              },
            },
            { status: 401 },
          ),
      }),
    (error) => error.status === 401,
  );

  assert.equal(navigations.length, 1);
  const destination = new URL(navigations[0], "https://app.example");
  assert.equal(destination.pathname, "/login");
  assert.equal(destination.searchParams.get("reason"), "session");
  assert.equal(destination.searchParams.get("next"), "/notes/42?q=halo");
  assert.ok(!navigations[0].includes("session="));
});

test("401 non-envelope maupun kode asing dari API session tetap dianggap sesi berakhir", async () => {
  let expiredEvents = 0;
  const unsubscribe = subscribeSessionExpired(() => {
    expiredEvents += 1;
  });
  const navigations = [];
  globalThis.window = {
    location: {
      pathname: "/notes/42",
      search: "?q=halo",
      replace: (destination) => navigations.push(destination),
    },
  };

  try {
    for (const response of [
      new Response("<html>gateway unauthorized</html>", {
        status: 401,
        headers: { "content-type": "text/html" },
      }),
      jsonResponse(
        {
          error: {
            code: "SESSION_EXPIRED",
            message: "Sesi berakhir",
          },
        },
        { status: 401 },
      ),
    ]) {
      await assert.rejects(
        () =>
          apiRequest("/notes/42", {
            method: "GET",
            authMode: "session",
            fetchImpl: async () => response,
          }),
        (error) => error.status === 401,
      );
    }
  } finally {
    unsubscribe();
  }

  assert.equal(expiredEvents, 2, "semua 401 mode session memicu session-expired");
  assert.deepEqual(navigations, [], "listener menangani transisi tanpa navigasi ganda");
});

test("logout sukses default memakai full navigation ke /login dan 401 dianggap sesi tidak valid", async () => {
  const navigations = [];
  const events = [];
  globalThis.window = {
    location: {
      replace: (destination) => navigations.push(destination),
    },
  };

  for (const status of [204, 401]) {
    const result = await (async () => {
      const original = globalThis.fetch;
      globalThis.fetch = async () =>
        status === 204
          ? new Response(null, { status: 204 })
          : jsonResponse(
              {
                error: {
                  code: "UNAUTHENTICATED",
                  message: "Authentication required",
                },
              },
              { status: 401 },
            );
      try {
        return await submitLogout({
          clearSession: () => events.push("clear"),
        });
      } finally {
        globalThis.fetch = original;
      }
    })();
    assert.equal(result.kind, "logged-out");
    assert.equal(result.destination, "/login");
    assert.equal(events.at(-1), "clear");
  }
  assert.deepEqual(navigations, ["/login", "/login"]);
});

test("guard 401 memakai endpoint auth/me, cache no-store, cookie diteruskan, dan reason expired", async () => {
  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), init };
    return jsonResponse(
      {
        error: {
          code: "UNAUTHENTICATED",
          message: "Authentication required",
        },
      },
      { status: 401 },
    );
  };

  const decision = await decideProtectedAccess(
    await (async () => {
      const { verifySession } = await import("../lib/auth/server.ts");
      return verifySession("session=opaque", {
        fetchImpl: globalThis.fetch,
      });
    })(),
    "/notes/42",
  );

  assert.equal(captured.url, "http://api.internal:8080/api/v1/auth/me");
  assert.equal(captured.init.cache, "no-store");
  assert.equal(new Headers(captured.init.headers).get("cookie"), "session=opaque");
  assert.equal(decision.allowed, false);
  const destination = new URL(decision.redirectTo, "https://app.example");
  assert.equal(destination.pathname, "/login");
  assert.equal(destination.searchParams.get("reason"), "expired");
  assert.equal(destination.searchParams.get("next"), "/notes/42");
  assert.equal(
    new URL(buildSessionExpiredUrl("/notes/42"), "https://app.example").searchParams.get(
      "reason",
    ),
    "session",
  );
});
