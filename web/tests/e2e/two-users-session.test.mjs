import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { startE2eHarness } from "./harness.mjs";
import {
  cookieHeaderFromCapture,
  sha256Hex,
} from "./session-client.mjs";

const FORBIDDEN_BODY_KEYS = [
  "data",
  "details",
  "title",
  "content",
  "user_id",
  "created_at",
  "updated_at",
];

function parseJson(response, context) {
  assert.ok(
    response.json && typeof response.json === "object" && !Array.isArray(response.json),
    `${context}: body harus berupa objek JSON (status=${response.status}, body=${response.body.slice(0, 300)})`,
  );
  return response.json;
}

function assertJsonResponse(response, context) {
  assert.match(
    response.headers.get("content-type") ?? "",
    /^application\/json(?:;|\s|$)/i,
    `${context}: Content-Type harus application/json`,
  );
}

function assertNoLeak(text, forbiddenValues, context) {
  for (const value of forbiddenValues) {
    if (typeof value !== "string" || value.length === 0) {
      continue;
    }
    assert.ok(
      !text.includes(value),
      `${context}: respons memuat data catatan/pengguna yang tidak boleh bocor`,
    );
  }
}

function assertNoUnexpectedErrorFields(errorObject, context) {
  assert.equal(typeof errorObject.code, "string", `${context}: error.code`);
  assert.equal(typeof errorObject.message, "string", `${context}: error.message`);
  assert.ok(
    typeof errorObject.requestId === "string" && errorObject.requestId.length > 0,
    `${context}: error.requestId wajib ada`,
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(errorObject, "details"),
    false,
    `${context}: error.details tidak boleh muncul pada 401/404`,
  );
}

function assert401Envelope(
  response,
  context,
  { forbidden = [], directApi = false } = {},
) {
  assert.equal(response.status, 401, `${context}: status harus 401`);
  assert.equal(
    response.headers.get("cache-control"),
    "no-store",
    `${context}: Cache-Control harus no-store`,
  );
  assertJsonResponse(response, context);
  const envelope = parseJson(response, context);
  assert.deepEqual(
    Object.keys(envelope),
    ["error"],
    `${context}: envelope harus hanya memiliki properti error`,
  );
  const error = envelope.error;
  assertNoUnexpectedErrorFields(error, context);
  assert.deepEqual(
    Object.keys(error).sort(),
    ["code", "message", "requestId"],
    `${context}: field error 401 harus konsisten`,
  );
  assert.equal(error.code, "UNAUTHENTICATED", `${context}: error.code`);
  assert.equal(
    error.message,
    "Sesi tidak valid atau telah berakhir.",
    `${context}: error.message`,
  );
  if (directApi) {
    assert.equal(
      error.requestId,
      response.headers.get("x-request-id"),
      `${context}: requestId body harus sama dengan X-Request-ID`,
    );
  }
  assertNoLeak(response.body, forbidden, context);
  assertNoLeak(
    response.body,
    FORBIDDEN_BODY_KEYS.map((key) => `"${key}"`),
    context,
  );
  return error;
}

function assert404Envelope(
  response,
  context,
  { forbidden = [], directApi = false } = {},
) {
  assert.equal(response.status, 404, `${context}: status harus 404`);
  assert.equal(
    response.headers.get("cache-control"),
    "no-store",
    `${context}: Cache-Control harus no-store`,
  );
  assertJsonResponse(response, context);
  const envelope = parseJson(response, context);
  assert.deepEqual(
    Object.keys(envelope),
    ["error"],
    `${context}: envelope harus hanya memiliki properti error`,
  );
  const error = envelope.error;
  assertNoUnexpectedErrorFields(error, context);
  assert.deepEqual(
    Object.keys(error).sort(),
    ["code", "message", "requestId"],
    `${context}: field error 404 harus konsisten`,
  );
  assert.equal(error.code, "NOT_FOUND", `${context}: error.code`);
  assert.equal(
    error.message,
    "Data tidak ditemukan.",
    `${context}: error.message`,
  );
  if (directApi) {
    assert.equal(
      error.requestId,
      response.headers.get("x-request-id"),
      `${context}: requestId body harus sama dengan X-Request-ID`,
    );
  }
  assertNoLeak(response.body, forbidden, context);
  assertNoLeak(
    response.body,
    FORBIDDEN_BODY_KEYS.map((key) => `"${key}"`),
    context,
  );
  return error;
}

function normalisedError(error) {
  return {
    keys: Object.keys(error).sort(),
    code: error.code,
    message: error.message,
    hasDetails: Object.prototype.hasOwnProperty.call(error, "details"),
  };
}

function assertLoginRedirect(
  response,
  webBaseUrl,
  context,
  expectedNext,
  expectedReason = "expired",
) {
  assert.equal(response.status, 307, `${context}: status redirect harus 307`);
  const locationHeader = response.headers.get("location");
  assert.ok(locationHeader, `${context}: Location header wajib ada`);
  const base = new URL(webBaseUrl);
  const location = new URL(locationHeader, webBaseUrl);
  assert.equal(location.protocol, base.protocol, `${context}: protokol redirect`);
  assert.equal(location.port, base.port, `${context}: port redirect harus sama dengan server UI`);
  assert.ok(
    location.hostname === "127.0.0.1" || location.hostname === "localhost",
    `${context}: redirect harus tetap ke origin loopback lokal`,
  );
  assert.equal(location.pathname, "/login", `${context}: path redirect`);
  assert.equal(
    location.searchParams.get("reason"),
    expectedReason,
    `${context}: reason`,
  );
  if (expectedNext !== undefined) {
    assert.equal(location.searchParams.get("next"), expectedNext, `${context}: next`);
  }
  assert.ok(
    !location.toString().includes("session="),
    `${context}: URL redirect tidak boleh memuat cookie sesi`,
  );
  return location;
}

async function loadNoteRow(harness, noteId) {
  const result = await harness.db.query(
    `SELECT id::text AS id, user_id::text AS user_id, title, content,
            created_at, updated_at
     FROM notes WHERE id = $1`,
    [noteId],
  );
  if (result.rowCount !== 1) {
    return null;
  }
  const row = result.rows[0];
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    content: row.content,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

async function loadSessionByTokenHash(harness, tokenHash) {
  const result = await harness.db.query(
    `SELECT id::text AS id, user_id::text AS user_id,
            revoked_at IS NOT NULL AS revoked,
            expires_at <= now() AS expired
     FROM sessions WHERE token_hash = $1`,
    [tokenHash],
  );
  return result.rowCount === 1 ? result.rows[0] : null;
}

let harness;

before(async () => {
  harness = await startE2eHarness();
});

after(async () => {
  if (!harness) {
    return;
  }
  const summary = await harness.cleanup();
  process.stdout.write(
    `[e2e] cleanup: removed notes=${summary.removed.notes} sessions=${summary.removed.sessions} users=${summary.removed.users}; remaining users=${summary.remaining.users} sessions=${summary.remaining.sessions} notes=${summary.remaining.notes}; baseline=${JSON.stringify(summary.after)}\n`,
  );
});

test("E2E lintas-layer dua pengguna, logout, dan sesi kedaluwarsa", async (t) => {
  const a = harness.userA;
  const b = harness.userB;
  const anonymous = harness.anonymous;
  const noteA = a.note;
  const noteB = b.note;
  const noteAData = [noteA.title, noteA.content];
  const noteBData = [noteB.title, noteB.content];
  const forbiddenA = [...noteAData, a.email];
  const forbiddenB = [...noteBData, b.email];

  await t.test(
    "dua sesi terisolasi, cookie jar terpisah, dan catatan seed di PostgreSQL",
    async () => {
      assert.ok(a.id && b.id && a.id !== b.id, "user A dan B harus berbeda");
      assert.ok(a.email.startsWith(`e2e-${harness.runId}`));
      assert.ok(b.email.startsWith(`e2e-${harness.runId}`));
      assert.equal(anonymous.hasSessionCookie(), false);

      const cookieA = a.client.captureSessionCookie();
      const cookieB = b.client.captureSessionCookie();
      assert.equal(cookieA.name, "session");
      assert.equal(cookieB.name, "session");
      assert.notEqual(cookieA.value, cookieB.value);
      assert.deepEqual(a.client.cookieNames(), ["session"]);
      assert.deepEqual(b.client.cookieNames(), ["session"]);

      const hashA = sha256Hex(cookieA.value);
      const hashB = sha256Hex(cookieB.value);
      const sessionA = await loadSessionByTokenHash(harness, hashA);
      const sessionB = await loadSessionByTokenHash(harness, hashB);
      assert.ok(sessionA, "sesi A harus tersimpan di PostgreSQL");
      assert.ok(sessionB, "sesi B harus tersimpan di PostgreSQL");
      assert.equal(sessionA.user_id, a.id);
      assert.equal(sessionB.user_id, b.id);
      assert.equal(sessionA.revoked, false);
      assert.equal(sessionB.revoked, false);
      assert.equal(sessionA.expired, false);
      assert.equal(sessionB.expired, false);

      const storedA = await loadNoteRow(harness, noteA.id);
      const storedB = await loadNoteRow(harness, noteB.id);
      assert.ok(storedA, "catatan seed A harus ada di PostgreSQL");
      assert.ok(storedB, "catatan seed B harus ada di PostgreSQL");
      assert.equal(storedA.userId, a.id);
      assert.equal(storedB.userId, b.id);
      assert.equal(storedA.title, noteA.title);
      assert.equal(storedB.title, noteB.title);

      const meA = await a.client.requestApi("/api/v1/auth/me");
      const meB = await b.client.requestApi("/api/v1/auth/me");
      assert.equal(meA.status, 200);
      assert.equal(meB.status, 200);
      assert.equal(parseJson(meA, "me A").data.id, a.id);
      assert.equal(parseJson(meB, "me B").data.id, b.id);
      assertNoLeak(meA.body, forbiddenB, "me A");
      assertNoLeak(meB.body, forbiddenA, "me B");
    },
  );

  await t.test(
    "list dan search hanya mengembalikan catatan milik sesi pengguna",
    async () => {
      const scenarios = [
        {
          label: "direct API",
          call: (client, path) => client.requestApi(path),
        },
        {
          label: "UI proxy",
          call: (client, path) => client.request(path),
        },
      ];
      const runIdQuery = encodeURIComponent(harness.runId);
      const markerAQuery = encodeURIComponent(noteA.marker);
      const markerBQuery = encodeURIComponent(noteB.marker);

      for (const scenario of scenarios) {
        const listA = await scenario.call(a.client, "/api/v1/notes");
        assert.equal(listA.status, 200, `${scenario.label}: list A`);
        const dataA = parseJson(listA, `${scenario.label} list A`).data;
        assert.equal(Array.isArray(dataA), true);
        assert.deepEqual(
          dataA.map((note) => [note.id, note.user_id]),
          [[noteA.id, a.id]],
          `${scenario.label}: list A hanya catatan A`,
        );
        assertNoLeak(listA.body, forbiddenB, `${scenario.label} list A`);

        const listB = await scenario.call(b.client, "/api/v1/notes");
        assert.equal(listB.status, 200, `${scenario.label}: list B`);
        const dataB = parseJson(listB, `${scenario.label} list B`).data;
        assert.deepEqual(
          dataB.map((note) => [note.id, note.user_id]),
          [[noteB.id, b.id]],
          `${scenario.label}: list B hanya catatan B`,
        );
        assertNoLeak(listB.body, forbiddenA, `${scenario.label} list B`);

        const searchA = await scenario.call(
          a.client,
          `/api/v1/notes?q=${runIdQuery}`,
        );
        assert.equal(searchA.status, 200, `${scenario.label}: search A`);
        assert.deepEqual(
          parseJson(searchA, `${scenario.label} search A`).data.map((note) => note.id),
          [noteA.id],
          `${scenario.label}: search A hanya catatan A`,
        );
        assertNoLeak(searchA.body, forbiddenB, `${scenario.label} search A`);

        const searchB = await scenario.call(
          b.client,
          `/api/v1/notes?q=${runIdQuery}`,
        );
        assert.equal(searchB.status, 200, `${scenario.label}: search B`);
        assert.deepEqual(
          parseJson(searchB, `${scenario.label} search B`).data.map((note) => note.id),
          [noteB.id],
          `${scenario.label}: search B hanya catatan B`,
        );
        assertNoLeak(searchB.body, forbiddenA, `${scenario.label} search B`);

        const crossSearchA = await scenario.call(
          a.client,
          `/api/v1/notes?q=${markerBQuery}`,
        );
        assert.equal(crossSearchA.status, 200, `${scenario.label}: search silang A`);
        assert.deepEqual(
          parseJson(crossSearchA, `${scenario.label} search silang A`).data,
          [],
          `${scenario.label}: search A atas penanda B harus kosong`,
        );
        assertNoLeak(crossSearchA.body, forbiddenB, `${scenario.label} search silang A`);

        const crossSearchB = await scenario.call(
          b.client,
          `/api/v1/notes?q=${markerAQuery}`,
        );
        assert.equal(crossSearchB.status, 200, `${scenario.label}: search silang B`);
        assert.deepEqual(
          parseJson(crossSearchB, `${scenario.label} search silang B`).data,
          [],
          `${scenario.label}: search B atas penanda A harus kosong`,
        );
        assertNoLeak(crossSearchB.body, forbiddenA, `${scenario.label} search silang B`);
      }
    },
  );

  await t.test(
    "A tidak dapat melihat, mengubah, atau menghapus catatan B via API maupun UI",
    async () => {
      const noteBBefore = await loadNoteRow(harness, noteB.id);
      const noteABefore = await loadNoteRow(harness, noteA.id);
      assert.ok(noteBBefore && noteABefore);
      const missingIdRow = await harness.db.query(
        `SELECT (COALESCE(MAX(id), 0) + 1000000)::text AS id FROM notes`,
      );
      const missingId = missingIdRow.rows[0].id;
      assert.notEqual(missingId, noteB.id);
      assert.equal(await loadNoteRow(harness, missingId), null);

      const attackBody = {
        title: `Attack ${harness.runId}`,
        content: `Attack content ${harness.runId}`,
      };
      const operations = [
        { name: "GET", method: "GET", body: undefined },
        { name: "PUT", method: "PUT", body: attackBody },
        { name: "PATCH", method: "PATCH", body: attackBody },
        { name: "DELETE", method: "DELETE", body: undefined },
      ];
      const transports = [
        { label: "direct API", directApi: true },
        { label: "UI proxy", directApi: false },
      ];

      for (const operation of operations) {
        for (const transport of transports) {
          const context = `${transport.label} ${operation.name}`;
          const send = (path) =>
            transport.directApi
              ? a.client.requestApi(path, {
                  method: operation.method,
                  body: operation.body,
                })
              : a.client.request(path, {
                  method: operation.method,
                  body: operation.body,
                });

          const foreign = await send(`/api/v1/notes/${noteB.id}`);
          const foreignError = assert404Envelope(
            foreign,
            `${context} catatan B`,
            { forbidden: forbiddenB, directApi: transport.directApi },
          );
          const missing = await send(`/api/v1/notes/${missingId}`);
          const missingError = assert404Envelope(
            missing,
            `${context} catatan tidak ada`,
            { forbidden: forbiddenB, directApi: transport.directApi },
          );
          assert.deepEqual(
            normalisedError(foreignError),
            normalisedError(missingError),
            `${context}: 404 catatan B harus identik dengan catatan tidak ada`,
          );
          assertNoLeak(foreign.body, forbiddenA, `${context} catatan B`);
        }
      }

      for (const uiPath of [
        `/notes/${noteB.id}`,
        `/notes/${noteB.id}/edit`,
        "/notes",
      ]) {
        const page = await a.client.requestUi(uiPath);
        assert.equal(page.status, 200, `UI ${uiPath}: guard sesi A valid`);
        assert.match(
          page.headers.get("content-type") ?? "",
          /^text\/html\b/i,
          `UI ${uiPath}: harus merespons HTML`,
        );
        assertNoLeak(page.body, forbiddenB, `UI ${uiPath}`);
        assertNoLeak(page.body, noteAData, `UI ${uiPath}`);
        assert.ok(
          !page.body.includes("Attack content"),
          `UI ${uiPath}: tidak boleh merender payload serangan`,
        );
      }

      const noteBAfter = await loadNoteRow(harness, noteB.id);
      const noteAAfter = await loadNoteRow(harness, noteA.id);
      assert.deepEqual(noteBAfter, noteBBefore, "data catatan B di PostgreSQL harus utuh");
      assert.deepEqual(noteAAfter, noteABefore, "data catatan A di PostgreSQL harus utuh");

      const listB = await b.client.listNotes();
      assert.equal(listB.status, 200);
      assert.deepEqual(
        parseJson(listB, "list B setelah percobaan A").data.map((note) => note.id),
        [noteB.id],
        "B tetap dapat membaca catatannya sendiri",
      );
    },
  );

  await t.test(
    "logout via UI mencabut sesi, replay cookie lama 401, dan UI kembali ke login tanpa data",
    async () => {
      const cookieA = a.client.captureSessionCookie();
      const oldCookieA = cookieHeaderFromCapture(cookieA);
      const hashA = sha256Hex(cookieA.value);
      const sessionABefore = await loadSessionByTokenHash(harness, hashA);
      assert.ok(sessionABefore && sessionABefore.revoked === false);

      const logoutResponse = await a.client.logout();
      assert.equal(logoutResponse.status, 204, "logout via proxy UI harus 204");
      assert.equal(logoutResponse.body, "", "logout 204 tidak boleh memiliki body");
      const setCookieHeader = logoutResponse.headers.getSetCookie().join("\n");
      assert.match(setCookieHeader, /(?:^|\n)session=;/i, "logout harus menghapus cookie sesi");
      assert.match(setCookieHeader, /Path=\//i);
      assert.match(setCookieHeader, /HttpOnly/i);
      assert.match(setCookieHeader, /SameSite=Lax/i);
      assert.match(setCookieHeader, /Max-Age=0/i);
      assert.equal(a.client.hasSessionCookie(), false, "cookie jar A harus kosong setelah logout");

      const sessionAAfter = await loadSessionByTokenHash(harness, hashA);
      assert.ok(sessionAAfter, "baris sesi A tetap ada untuk audit");
      assert.equal(sessionAAfter.revoked, true, "logout harus mencabut sesi server-side");
      const sessionB = await loadSessionByTokenHash(
        harness,
        sha256Hex(b.client.captureSessionCookie().value),
      );
      assert.ok(sessionB && sessionB.revoked === false, "logout A tidak boleh mencabut sesi B");

      const replayDirect = await a.client.requestApi("/api/v1/notes", {
        method: "GET",
        cookieHeader: oldCookieA,
        useJar: false,
      });
      assert401Envelope(replayDirect, "replay cookie A direct API", {
        forbidden: forbiddenA,
        directApi: true,
      });
      const replayCreate = await a.client.requestApi("/api/v1/notes", {
        method: "POST",
        body: { title: "Replay attack", content: "tidak boleh dibuat" },
        cookieHeader: oldCookieA,
        useJar: false,
      });
      assert401Envelope(replayCreate, "replay cookie A POST notes", {
        forbidden: forbiddenA,
        directApi: true,
      });
      const replayProxy = await a.client.request("/api/v1/auth/me", {
        method: "GET",
        cookieHeader: oldCookieA,
        useJar: false,
      });
      assert401Envelope(replayProxy, "replay cookie A via UI proxy", {
        forbidden: forbiddenA,
      });

      const uiGuarded = await a.client.requestUi("/notes", {
        cookieHeader: oldCookieA,
        useJar: false,
      });
      assertLoginRedirect(uiGuarded, harness.webBaseUrl, "UI /notes cookie lama", "/notes");
      assertNoLeak(uiGuarded.body, forbiddenA, "UI /notes cookie lama");
      assertNoLeak(uiGuarded.body, forbiddenB, "UI /notes cookie lama");

      const loginPage = await a.client.requestUi(
        "/login?reason=expired&next=%2Fnotes",
        { useJar: false },
      );
      assert.equal(loginPage.status, 200);
      assert.match(
        loginPage.headers.get("cache-control") ?? "",
        /\bno-store\b/,
        "halaman login harus no-store saat guard",
      );
      assert.match(
        loginPage.body,
        /Sesi Anda telah berakhir\. Silakan masuk kembali\./,
        "halaman login harus menampilkan banner sesi berakhir",
      );
      assert.match(loginPage.body, /role="alert"/);
      assertNoLeak(loginPage.body, forbiddenA, "halaman login");
      assertNoLeak(loginPage.body, forbiddenB, "halaman login");

      const loginWithoutCookie = await a.client.requestUi("/login");
      assert.equal(loginWithoutCookie.status, 200, "setelah logout UI berada di halaman login");
      assert.match(loginWithoutCookie.body, /<form[^>]*novalidate/i);
      assertNoLeak(loginWithoutCookie.body, forbiddenA, "halaman login setelah logout");
      assertNoLeak(loginWithoutCookie.body, forbiddenB, "halaman login setelah logout");
      const guardedWithoutCookie = await a.client.requestUi("/notes");
      assertLoginRedirect(
        guardedWithoutCookie,
        harness.webBaseUrl,
        "UI /notes setelah logout",
        "/notes",
        "session_required",
      );
      assertNoLeak(guardedWithoutCookie.body, forbiddenA, "UI /notes setelah logout");
      assertNoLeak(guardedWithoutCookie.body, forbiddenB, "UI /notes setelah logout");

      const bMe = await b.client.me();
      assert.equal(bMe.status, 200, "sesi B harus tetap aktif setelah logout A");
      const bList = await b.client.listNotes();
      assert.equal(bList.status, 200);
      assert.deepEqual(
        parseJson(bList, "list B setelah logout A").data.map((note) => note.id),
        [noteB.id],
      );
    },
  );

  await t.test(
    "sesi kedaluwarsa via PostgreSQL menghasilkan 401 envelope dan UI redirect login tanpa data",
    async () => {
      const noteBBefore = await loadNoteRow(harness, noteB.id);
      const noteABefore = await loadNoteRow(harness, noteA.id);
      assert.ok(noteBBefore && noteABefore);

      const cookieB = b.client.captureSessionCookie();
      const cookieBHeader = cookieHeaderFromCapture(cookieB);
      const hashB = sha256Hex(cookieB.value);
      const sessionB = await loadSessionByTokenHash(harness, hashB);
      assert.ok(sessionB && sessionB.revoked === false && sessionB.expired === false);

      const updated = await harness.db.query(
        `UPDATE sessions
         SET expires_at = now() - interval '1 minute'
         WHERE id = $1 AND revoked_at IS NULL
         RETURNING id::text AS id`,
        [sessionB.id],
      );
      assert.equal(updated.rowCount, 1, "UPDATE expires_at harus mengenai satu sesi test");
      const expiredSession = await loadSessionByTokenHash(harness, hashB);
      assert.ok(expiredSession);
      assert.equal(expiredSession.expired, true, "expires_at harus di masa lalu");
      assert.equal(expiredSession.revoked, false, "expiry bukan revoke");

      for (const path of ["/api/v1/auth/me", "/api/v1/notes"]) {
        const direct = await b.client.requestApi(path);
        assert401Envelope(direct, `sesi B kedaluwarsa direct ${path}`, {
          forbidden: forbiddenB,
          directApi: true,
        });
      }
      const proxy = await b.client.request(`/api/v1/notes/${noteB.id}`);
      assert401Envelope(proxy, "sesi B kedaluwarsa via UI proxy", {
        forbidden: forbiddenB,
      });

      const uiList = await b.client.requestUi("/notes");
      assertLoginRedirect(uiList, harness.webBaseUrl, "UI /notes sesi kedaluwarsa", "/notes");
      assertNoLeak(uiList.body, forbiddenB, "UI /notes sesi kedaluwarsa");
      const uiDetail = await b.client.requestUi(`/notes/${noteB.id}`);
      assertLoginRedirect(
        uiDetail,
        harness.webBaseUrl,
        "UI detail sesi kedaluwarsa",
        `/notes/${noteB.id}`,
      );
      assertNoLeak(uiDetail.body, forbiddenB, "UI detail sesi kedaluwarsa");

      const loginPage = await b.client.requestUi(
        "/login?reason=expired&next=%2Fnotes",
        { cookieHeader: cookieBHeader, useJar: false },
      );
      assert.equal(loginPage.status, 200);
      assert.match(
        loginPage.body,
        /Sesi Anda telah berakhir\. Silakan masuk kembali\./,
      );
      assert.match(loginPage.body, /<form[^>]*novalidate/i);
      assertNoLeak(loginPage.body, forbiddenB, "halaman login sesi kedaluwarsa");
      assertNoLeak(loginPage.body, forbiddenA, "halaman login sesi kedaluwarsa");

      assert.deepEqual(
        await loadNoteRow(harness, noteB.id),
        noteBBefore,
        "expiry tidak boleh mengubah catatan B",
      );
      assert.deepEqual(
        await loadNoteRow(harness, noteA.id),
        noteABefore,
        "expiry tidak boleh mengubah catatan A",
      );
    },
  );

  await t.test(
    "bentuk error envelope 401 konsisten untuk tanpa cookie, cookie dicabut, dan cookie kedaluwarsa",
    async () => {
      const noCookieDirect = await anonymous.requestApi("/api/v1/notes");
      const noCookieError = assert401Envelope(
        noCookieDirect,
        "tanpa cookie direct API",
        { directApi: true },
      );
      const noCookieProxy = await anonymous.request("/api/v1/auth/me");
      const noCookieProxyError = assert401Envelope(
        noCookieProxy,
        "tanpa cookie UI proxy",
      );

      const oldCookieA = cookieHeaderFromCapture({
        name: "session",
        value: "replayed-invalid-token",
      });
      const invalidDirect = await anonymous.requestApi("/api/v1/auth/me", {
        cookieHeader: oldCookieA,
        useJar: false,
      });
      const invalidError = assert401Envelope(
        invalidDirect,
        "cookie tidak valid direct API",
        { directApi: true },
      );

      assert.deepEqual(normalisedError(noCookieError), normalisedError(noCookieProxyError));
      assert.deepEqual(normalisedError(noCookieError), normalisedError(invalidError));
    },
  );
});
