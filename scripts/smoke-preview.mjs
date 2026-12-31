#!/usr/bin/env node
// Smoke test rilis preview untuk API /api/v1 (docs/api/openapi.yaml).
// Tanpa dependency eksternal, browser, daemon, atau kredensial tersimpan.
// Password, cookie, token, dan header sensitif tidak pernah dicetak/ditulis.

import { randomBytes } from "node:crypto";

const DEFAULT_TIMEOUT_MS = 15_000;
const SESSION_COOKIE_NAME = "session";
const POSITIVE_ID_RE = /^[1-9][0-9]*$/;
const REQUEST_ID_RE = /^[0-9a-f]{32}$/;
const RFC3339_UTC_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

const MESSAGE_UNAUTHENTICATED = "Sesi tidak valid atau telah berakhir.";
const MESSAGE_NOT_FOUND = "Data tidak ditemukan.";

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function assertKeys(value, expectedKeys, label) {
  assert(isPlainObject(value), `${label}: harus berupa objek JSON`);
  const actual = Object.keys(value).sort();
  const expected = [...expectedKeys].sort();
  assert(
    actual.length === expected.length &&
      actual.every((key, index) => key === expected[index]),
    `${label}: field tidak sesuai kontrak (${actual.join(", ")})`,
  );
}

function trimTrailingSlash(value) {
  return String(value).replace(/\/+$/, "");
}

function resolveConfig(env) {
  const rawBaseUrl = typeof env.PREVIEW_BASE_URL === "string"
    ? env.PREVIEW_BASE_URL.trim()
    : "";
  assert(
    rawBaseUrl.length > 0,
    "PREVIEW_BASE_URL wajib diisi dengan base URL preview",
  );

  let parsed;
  try {
    parsed = new URL(rawBaseUrl);
  } catch {
    throw new Error("PREVIEW_BASE_URL bukan URL yang valid");
  }
  assert(
    parsed.protocol === "http:" || parsed.protocol === "https:",
    "PREVIEW_BASE_URL harus memakai http atau https",
  );
  assert(
    parsed.username === "" && parsed.password === "",
    "PREVIEW_BASE_URL tidak boleh memuat kredensial",
  );
  assert(
    parsed.search === "" && parsed.hash === "",
    "PREVIEW_BASE_URL tidak boleh memuat query atau fragment",
  );

  let path = parsed.pathname.replace(/\/+$/, "");
  if (path === "") {
    path = "/api/v1";
  } else if (!path.endsWith("/api/v1")) {
    path = `${path}/api/v1`;
  }
  parsed.pathname = path;
  parsed.search = "";
  parsed.hash = "";
  const apiBaseUrl = trimTrailingSlash(parsed.toString());

  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (
    typeof env.SMOKE_TIMEOUT_MS === "string" &&
    env.SMOKE_TIMEOUT_MS.trim().length > 0
  ) {
    const parsedTimeout = Number(env.SMOKE_TIMEOUT_MS.trim());
    assert(
      Number.isInteger(parsedTimeout) && parsedTimeout > 0,
      "SMOKE_TIMEOUT_MS harus bilangan bulat positif",
    );
    timeoutMs = parsedTimeout;
  }

  let expectSecureCookie = null;
  if (
    typeof env.SMOKE_EXPECT_COOKIE_SECURE === "string" &&
    env.SMOKE_EXPECT_COOKIE_SECURE.trim().length > 0
  ) {
    const raw = env.SMOKE_EXPECT_COOKIE_SECURE.trim().toLowerCase();
    if (raw === "true") {
      expectSecureCookie = true;
    } else if (raw === "false") {
      expectSecureCookie = false;
    } else {
      throw new Error(
        "SMOKE_EXPECT_COOKIE_SECURE harus true atau false",
      );
    }
  }

  return { apiBaseUrl, timeoutMs, expectSecureCookie };
}

function readSetCookieHeaders(headers) {
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }
  const combined = headers.get("set-cookie");
  if (!combined) {
    return [];
  }
  return combined.split(/,(?=\s*[^;,=\s]+=)/);
}

function parseSetCookieHeader(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return null;
  }
  const [nameValue, ...attributes] = raw.split(";");
  const separator = nameValue.indexOf("=");
  if (separator <= 0) {
    return null;
  }
  const name = nameValue.slice(0, separator).trim();
  const value = nameValue.slice(separator + 1).trim();
  if (name.length === 0) {
    return null;
  }
  const parsedAttributes = new Map();
  for (const segment of attributes) {
    const trimmed = segment.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const eq = trimmed.indexOf("=");
    if (eq === -1) {
      parsedAttributes.set(trimmed.toLowerCase(), true);
    } else {
      parsedAttributes.set(
        trimmed.slice(0, eq).trim().toLowerCase(),
        trimmed.slice(eq + 1).trim(),
      );
    }
  }
  return { name, value, attributes: parsedAttributes };
}

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  apply(setCookies) {
    for (const raw of setCookies) {
      const parsed = parseSetCookieHeader(raw);
      if (!parsed) {
        continue;
      }
      const rawMaxAge = parsed.attributes.get("max-age");
      const maxAge = rawMaxAge === undefined
        ? null
        : Number.parseInt(String(rawMaxAge), 10);
      const rawExpires = parsed.attributes.get("expires");
      const expires = typeof rawExpires === "string"
        ? new Date(rawExpires)
        : null;
      const expired =
        parsed.value.length === 0 ||
        (Number.isFinite(maxAge) && maxAge <= 0) ||
        (expires !== null &&
          !Number.isNaN(expires.getTime()) &&
          expires.getTime() <= Date.now());
      if (expired) {
        this.cookies.delete(parsed.name);
      } else {
        this.cookies.set(parsed.name, parsed.value);
      }
    }
  }

  header() {
    return Array.from(this.cookies.entries())
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }

  has(name) {
    return this.cookies.has(name);
  }

  capture(name) {
    const value = this.cookies.get(name);
    assert(
      typeof value === "string" && value.length > 0,
      `cookie ${name} tidak tersedia untuk replay`,
    );
    return {
      name,
      value,
      header: `${name}=${value}`,
    };
  }
}

async function performRequest(context, method, path, options = {}) {
  const { body, jar, cookieHeader, headers = {} } = options;
  const requestHeaders = { Accept: "application/json", ...headers };
  if (body !== undefined) {
    requestHeaders["Content-Type"] = "application/json";
  }
  if (cookieHeader !== undefined) {
    requestHeaders.Cookie = cookieHeader;
  } else if (jar) {
    const jarHeader = jar.header();
    if (jarHeader.length > 0) {
      requestHeaders.Cookie = jarHeader;
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    context.config.timeoutMs,
  );
  try {
    const response = await fetch(`${context.apiBaseUrl}${path}`, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      redirect: "manual",
    });
    const text = await response.text();
    const setCookies = readSetCookieHeaders(response.headers);
    if (jar) {
      jar.apply(setCookies);
    }

    let json;
    let parseError = null;
    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch (error) {
        parseError = error;
      }
    }
    return {
      status: response.status,
      headers: response.headers,
      setCookies,
      text,
      json,
      parseError,
    };
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw new Error(
        `${method} ${path}: timeout setelah ${context.config.timeoutMs} ms`,
      );
    }
    throw new Error(
      `${method} ${path}: permintaan gagal (${error?.name ?? "Error"})`,
    );
  } finally {
    clearTimeout(timer);
  }
}

function assertJsonContentType(response, label) {
  const contentType = (response.headers.get("content-type") ?? "")
    .trim()
    .toLowerCase();
  assert(
    contentType === "application/json" ||
      contentType.startsWith("application/json;"),
    `${label}: Content-Type harus application/json`,
  );
}

function assertCacheNoStore(response, label) {
  const cacheControl = (response.headers.get("cache-control") ?? "")
    .trim()
    .toLowerCase();
  assert(
    cacheControl === "no-store",
    `${label}: Cache-Control harus no-store`,
  );
}

function assertRequestIdHeader(response, label) {
  const requestId = response.headers.get("x-request-id");
  assert(
    typeof requestId === "string" && REQUEST_ID_RE.test(requestId),
    `${label}: header X-Request-ID tidak valid`,
  );
  return requestId;
}

function assertSuccess(response, expectedStatus, label, options = {}) {
  const { cacheNoStore = true } = options;
  assert(
    response.status === expectedStatus,
    `${label}: status ${response.status}, diharapkan ${expectedStatus}`,
  );
  assertJsonContentType(response, label);
  if (cacheNoStore) {
    assertCacheNoStore(response, label);
  }
  const requestId = assertRequestIdHeader(response, label);
  assert(
    response.parseError === null && isPlainObject(response.json),
    `${label}: body bukan objek JSON yang valid`,
  );
  assertKeys(response.json, ["data", "meta"], `${label}: envelope sukses`);
  assertKeys(response.json.meta, ["requestId"], `${label}: meta`);
  assert(
    typeof response.json.meta.requestId === "string" &&
      response.json.meta.requestId.length > 0,
    `${label}: meta.requestId wajib ada`,
  );
  assert(
    response.json.meta.requestId === requestId,
    `${label}: meta.requestId harus sama dengan X-Request-ID`,
  );
  return response.json.data;
}

function assertErrorEnvelope(response, expectedStatus, label, expected) {
  assert(
    response.status === expectedStatus,
    `${label}: status ${response.status}, diharapkan ${expectedStatus}`,
  );
  assertJsonContentType(response, label);
  assertCacheNoStore(response, label);
  const requestId = assertRequestIdHeader(response, label);
  assert(
    response.parseError === null && isPlainObject(response.json),
    `${label}: body bukan objek JSON error yang valid`,
  );
  assertKeys(response.json, ["error"], `${label}: envelope error`);
  const error = response.json.error;
  assertKeys(error, ["code", "message", "requestId"], `${label}: error`);
  assert(
    error.code === expected.code,
    `${label}: error.code tidak sesuai kontrak`,
  );
  assert(
    error.message === expected.message,
    `${label}: error.message tidak sesuai kontrak`,
  );
  assert(
    error.requestId === requestId,
    `${label}: error.requestId harus sama dengan X-Request-ID`,
  );
  for (const value of expected.noLeak ?? []) {
    if (typeof value === "string" && value.length > 0) {
      assert(
        !response.text.includes(value),
        `${label}: respons error membocorkan data terlarang`,
      );
    }
  }
  return error;
}

function assertUserPublic(data, label, expectations = {}) {
  assertKeys(data, ["id", "email"], `${label}: data pengguna`);
  assert(
    typeof data.id === "string" && POSITIVE_ID_RE.test(data.id),
    `${label}: id pengguna harus bilangan bulat positif berbentuk string`,
  );
  assert(
    typeof data.email === "string" &&
      data.email.length > 0 &&
      data.email === data.email.trim().toLowerCase(),
    `${label}: email pengguna harus ternormalisasi`,
  );
  if (expectations.id !== undefined) {
    assert(data.id === expectations.id, `${label}: id pengguna tidak cocok`);
  }
  if (expectations.email !== undefined) {
    assert(
      data.email === expectations.email,
      `${label}: email pengguna tidak cocok`,
    );
  }
}

function assertRfc3339Utc(value, label) {
  assert(
    typeof value === "string" &&
      RFC3339_UTC_RE.test(value) &&
      !Number.isNaN(Date.parse(value)),
    `${label}: timestamp harus RFC3339 UTC`,
  );
}

function assertNoteShape(note, label, options = {}) {
  assertKeys(
    note,
    ["id", "user_id", "title", "content", "created_at", "updated_at"],
    `${label}: note`,
  );
  assert(
    typeof note.id === "string" && POSITIVE_ID_RE.test(note.id),
    `${label}: id note tidak valid`,
  );
  assert(
    typeof note.user_id === "string" && POSITIVE_ID_RE.test(note.user_id),
    `${label}: user_id note tidak valid`,
  );
  assert(typeof note.title === "string", `${label}: title harus string`);
  assert(typeof note.content === "string", `${label}: content harus string`);
  assertRfc3339Utc(note.created_at, `${label}: created_at`);
  assertRfc3339Utc(note.updated_at, `${label}: updated_at`);
  if (options.userId !== undefined) {
    assert(
      note.user_id === options.userId,
      `${label}: user_id note harus pemilik sesi`,
    );
  }
}

function assertLoginSessionCookie(setCookies, label, expectSecureCookie) {
  assert(
    Array.isArray(setCookies) && setCookies.length === 1,
    `${label}: login harus mengirim tepat satu Set-Cookie`,
  );
  const parsed = parseSetCookieHeader(setCookies[0]);
  assert(
    parsed !== null && parsed.name === SESSION_COOKIE_NAME,
    `${label}: cookie sesi harus bernama ${SESSION_COOKIE_NAME}`,
  );
  assert(parsed.value.length > 0, `${label}: nilai cookie sesi kosong`);
  const attributes = parsed.attributes;
  assert(
    !attributes.has("domain"),
    `${label}: cookie sesi tidak boleh memiliki Domain`,
  );
  assert(
    attributes.get("path") === "/",
    `${label}: Path cookie sesi harus /`,
  );
  assert(
    attributes.has("httponly"),
    `${label}: cookie sesi harus HttpOnly`,
  );
  assert(
    String(attributes.get("samesite") ?? "").toLowerCase() === "lax",
    `${label}: SameSite cookie sesi harus Lax`,
  );
  const maxAge = Number.parseInt(String(attributes.get("max-age") ?? ""), 10);
  assert(
    Number.isFinite(maxAge) && maxAge > 0,
    `${label}: Max-Age cookie sesi harus positif`,
  );
  const rawExpires = attributes.get("expires");
  const expires = new Date(String(rawExpires ?? ""));
  assert(
    rawExpires !== undefined &&
      !Number.isNaN(expires.getTime()) &&
      expires.getTime() > Date.now(),
    `${label}: Expires cookie sesi harus di masa depan`,
  );
  if (expectSecureCookie !== null) {
    assert(
      attributes.has("secure") === expectSecureCookie,
      `${label}: atribut Secure cookie sesi tidak sesuai ekspektasi`,
    );
  }
}

function assertClearingSessionCookie(setCookies, label, expectSecureCookie) {
  assert(
    Array.isArray(setCookies) && setCookies.length === 1,
    `${label}: logout harus mengirim tepat satu Set-Cookie`,
  );
  const parsed = parseSetCookieHeader(setCookies[0]);
  assert(
    parsed !== null && parsed.name === SESSION_COOKIE_NAME,
    `${label}: cookie yang dihapus harus bernama ${SESSION_COOKIE_NAME}`,
  );
  assert(
    parsed.value === "",
    `${label}: cookie yang dihapus harus bernilai kosong`,
  );
  const attributes = parsed.attributes;
  assert(
    !attributes.has("domain"),
    `${label}: cookie yang dihapus tidak boleh memiliki Domain`,
  );
  assert(
    attributes.get("path") === "/",
    `${label}: Path cookie yang dihapus harus /`,
  );
  assert(
    attributes.has("httponly"),
    `${label}: cookie yang dihapus harus HttpOnly`,
  );
  assert(
    String(attributes.get("samesite") ?? "").toLowerCase() === "lax",
    `${label}: SameSite cookie yang dihapus harus Lax`,
  );
  const maxAge = Number.parseInt(String(attributes.get("max-age") ?? ""), 10);
  assert(
    Number.isFinite(maxAge) && maxAge === 0,
    `${label}: Max-Age cookie yang dihapus harus 0`,
  );
  const rawExpires = attributes.get("expires");
  const expires = new Date(String(rawExpires ?? ""));
  assert(
    rawExpires !== undefined &&
      !Number.isNaN(expires.getTime()) &&
      expires.getTime() < Date.now(),
    `${label}: Expires cookie yang dihapus harus di masa lalu`,
  );
  if (expectSecureCookie !== null) {
    assert(
      attributes.has("secure") === expectSecureCookie,
      `${label}: atribut Secure cookie yang dihapus tidak sesuai ekspektasi`,
    );
  }
}

function assertNoContent(response, label) {
  assert(
    response.status === 204,
    `${label}: status ${response.status}, diharapkan 204`,
  );
  assert(response.text === "", `${label}: respons 204 harus berbody kosong`);
  assertCacheNoStore(response, label);
  assertRequestIdHeader(response, label);
}

function createContext(env) {
  const config = resolveConfig(env);
  const runId = `${Date.now().toString(36)}-${randomBytes(5).toString("hex")}`;
  const makePassword = () =>
    `Smoke-${randomBytes(24).toString("base64url")}`;

  const userA = {
    label: "pengguna A",
    email: `smoke-a-${runId}@example.test`,
    password: makePassword(),
    jar: new CookieJar(),
    id: null,
  };
  const userB = {
    label: "pengguna B",
    email: `smoke-b-${runId}@example.test`,
    password: makePassword(),
    jar: new CookieJar(),
    id: null,
  };

  return {
    config,
    apiBaseUrl: config.apiBaseUrl,
    runId,
    keyword: `kw-${runId}`,
    missingKeyword: `tidak-ada-${runId}`,
    users: { a: userA, b: userB },
    notes: {},
    captured: {},
  };
}

const steps = [
  {
    id: "health",
    title: "Health endpoint mengembalikan envelope sukses",
    async run(ctx) {
      const response = await performRequest(ctx, "GET", "/health");
      const data = assertSuccess(response, 200, "health", {
        cacheNoStore: false,
      });
      assertKeys(data, ["status"], "health: data");
      assert(data.status === "ok", "health: status harus ok");
    },
  },
  {
    id: "register-user-a",
    title: "Registrasi pengguna A unik tanpa cookie sesi",
    async run(ctx) {
      const user = ctx.users.a;
      const response = await performRequest(ctx, "POST", "/auth/register", {
        body: { email: user.email, password: user.password },
      });
      const data = assertSuccess(response, 201, "register A");
      assert(
        response.setCookies.length === 0,
        "register A: registrasi tidak boleh mengirim Set-Cookie",
      );
      assertUserPublic(data, "register A", { email: user.email });
      user.id = data.id;
    },
  },
  {
    id: "register-user-b",
    title: "Registrasi pengguna B unik tanpa cookie sesi",
    async run(ctx) {
      const user = ctx.users.b;
      const response = await performRequest(ctx, "POST", "/auth/register", {
        body: { email: user.email, password: user.password },
      });
      const data = assertSuccess(response, 201, "register B");
      assert(
        response.setCookies.length === 0,
        "register B: registrasi tidak boleh mengirim Set-Cookie",
      );
      assertUserPublic(data, "register B", { email: user.email });
      user.id = data.id;
    },
  },
  {
    id: "login-user-a",
    title: "Login A dengan envelope sukses dan cookie HttpOnly SameSite=Lax",
    async run(ctx) {
      const user = ctx.users.a;
      const response = await performRequest(ctx, "POST", "/auth/login", {
        body: { email: user.email, password: user.password },
        jar: user.jar,
      });
      const data = assertSuccess(response, 200, "login A");
      assertLoginSessionCookie(
        response.setCookies,
        "login A",
        ctx.config.expectSecureCookie,
      );
      assertUserPublic(data, "login A", {
        id: user.id,
        email: user.email,
      });
      assert(
        user.jar.has(SESSION_COOKIE_NAME),
        "login A: cookie sesi harus tersimpan",
      );
    },
  },
  {
    id: "login-user-b",
    title: "Login B dengan envelope sukses dan cookie HttpOnly SameSite=Lax",
    async run(ctx) {
      const user = ctx.users.b;
      const response = await performRequest(ctx, "POST", "/auth/login", {
        body: { email: user.email, password: user.password },
        jar: user.jar,
      });
      const data = assertSuccess(response, 200, "login B");
      assertLoginSessionCookie(
        response.setCookies,
        "login B",
        ctx.config.expectSecureCookie,
      );
      assertUserPublic(data, "login B", {
        id: user.id,
        email: user.email,
      });
      assert(
        user.jar.has(SESSION_COOKIE_NAME),
        "login B: cookie sesi harus tersimpan",
      );
    },
  },
  {
    id: "protected-auth-me",
    title: "Endpoint terproteksi GET /auth/me dapat diakses dengan sesi A",
    async run(ctx) {
      const user = ctx.users.a;
      const response = await performRequest(ctx, "GET", "/auth/me", {
        jar: user.jar,
      });
      const data = assertSuccess(response, 200, "auth/me A");
      assertUserPublic(data, "auth/me A", {
        id: user.id,
        email: user.email,
      });
    },
  },
  {
    id: "notes-create",
    title: "Pengguna A membuat dua catatan (satu memuat kata kunci unik)",
    async run(ctx) {
      const user = ctx.users.a;
      const keyword = ctx.keyword;
      const title1 = `Smoke ${ctx.runId} ${keyword}`;
      const content1 = `Konten uji ${keyword} milik A`;
      const response1 = await performRequest(ctx, "POST", "/notes", {
        body: { title: title1, content: content1 },
        jar: user.jar,
      });
      const note1 = assertSuccess(response1, 201, "create note A1");
      assertNoteShape(note1, "create note A1", { userId: user.id });
      assert(note1.title === title1, "create note A1: title tidak cocok");
      assert(
        note1.content === content1,
        "create note A1: content tidak cocok",
      );
      ctx.notes.a1 = note1;

      const title2 = `Smoke lain ${ctx.runId}`;
      const content2 = `Tanpa kata kunci ${ctx.runId}`;
      const response2 = await performRequest(ctx, "POST", "/notes", {
        body: { title: title2, content: content2 },
        jar: user.jar,
      });
      const note2 = assertSuccess(response2, 201, "create note A2");
      assertNoteShape(note2, "create note A2", { userId: user.id });
      assert(note2.title === title2, "create note A2: title tidak cocok");
      assert(
        note2.content === content2,
        "create note A2: content tidak cocok",
      );
      ctx.notes.a2 = note2;
    },
  },
  {
    id: "notes-list",
    title: "List catatan A hanya memuat catatan milik A",
    async run(ctx) {
      const user = ctx.users.a;
      const response = await performRequest(ctx, "GET", "/notes", {
        jar: user.jar,
      });
      const data = assertSuccess(response, 200, "list notes A");
      assert(Array.isArray(data), "list notes A: data harus array");
      assert(data.length === 2, "list notes A: jumlah catatan tidak sesuai");
      for (const note of data) {
        assertNoteShape(note, "list notes A", { userId: user.id });
      }
      const ids = data.map((note) => note.id).sort();
      const expectedIds = [ctx.notes.a1.id, ctx.notes.a2.id].sort();
      assert(
        ids.length === expectedIds.length &&
          ids.every((id, index) => id === expectedIds[index]),
        "list notes A: daftar id catatan tidak sesuai",
      );
    },
  },
  {
    id: "notes-detail",
    title: "Detail catatan A mengembalikan catatan yang dibuat",
    async run(ctx) {
      const user = ctx.users.a;
      const expected = ctx.notes.a1;
      const response = await performRequest(
        ctx,
        "GET",
        `/notes/${expected.id}`,
        { jar: user.jar },
      );
      const note = assertSuccess(response, 200, "detail note A1");
      assertNoteShape(note, "detail note A1", { userId: user.id });
      assert(note.id === expected.id, "detail note A1: id tidak cocok");
      assert(
        note.title === expected.title,
        "detail note A1: title tidak cocok",
      );
      assert(
        note.content === expected.content,
        "detail note A1: content tidak cocok",
      );
      assert(
        note.created_at === expected.created_at,
        "detail note A1: created_at tidak cocok",
      );
    },
  },
  {
    id: "notes-update",
    title: "Update catatan A mempertahankan id, pemilik, dan created_at",
    async run(ctx) {
      const user = ctx.users.a;
      const previous = ctx.notes.a1;
      const title = `Smoke ${ctx.runId} diperbarui ${ctx.keyword}`;
      const content = `Konten diperbarui ${ctx.keyword}`;
      const response = await performRequest(
        ctx,
        "PUT",
        `/notes/${previous.id}`,
        {
          body: { title, content },
          jar: user.jar,
        },
      );
      const note = assertSuccess(response, 200, "update note A1");
      assertNoteShape(note, "update note A1", { userId: user.id });
      assert(note.id === previous.id, "update note A1: id berubah");
      assert(
        note.user_id === previous.user_id,
        "update note A1: user_id berubah",
      );
      assert(
        note.created_at === previous.created_at,
        "update note A1: created_at berubah",
      );
      assert(note.title === title, "update note A1: title tidak diperbarui");
      assert(
        note.content === content,
        "update note A1: content tidak diperbarui",
      );
      assert(
        Date.parse(note.updated_at) >= Date.parse(previous.created_at),
        "update note A1: updated_at tidak valid",
      );
      ctx.notes.a1 = note;
    },
  },
  {
    id: "notes-search",
    title: "Pencarian kata kunci unik positif dan negatif pada sesi A",
    async run(ctx) {
      const user = ctx.users.a;
      const positiveQuery = ctx.keyword.toUpperCase();
      const positiveResponse = await performRequest(
        ctx,
        "GET",
        `/notes?q=${encodeURIComponent(positiveQuery)}`,
        { jar: user.jar },
      );
      const positive = assertSuccess(
        positiveResponse,
        200,
        "search notes positif",
      );
      assert(
        Array.isArray(positive),
        "search notes positif: data harus array",
      );
      assert(
        positive.length === 1,
        "search notes positif: harus menemukan tepat satu catatan",
      );
      assertNoteShape(positive[0], "search notes positif", {
        userId: user.id,
      });
      assert(
        positive[0].id === ctx.notes.a1.id,
        "search notes positif: catatan yang ditemukan tidak sesuai",
      );

      const negativeResponse = await performRequest(
        ctx,
        "GET",
        `/notes?q=${encodeURIComponent(ctx.missingKeyword)}`,
        { jar: user.jar },
      );
      const negative = assertSuccess(
        negativeResponse,
        200,
        "search notes negatif",
      );
      assert(
        Array.isArray(negative),
        "search notes negatif: data harus array",
      );
      assert(
        negative.length === 0,
        "search notes negatif: hasil harus array kosong",
      );
    },
  },
  {
    id: "notes-delete",
    title: "Delete catatan A, 404 setelah delete, dan pembersihan catatan uji",
    async run(ctx) {
      const user = ctx.users.a;
      const target = ctx.notes.a1;
      const deleteResponse = await performRequest(
        ctx,
        "DELETE",
        `/notes/${target.id}`,
        { jar: user.jar },
      );
      const deleted = assertSuccess(deleteResponse, 200, "delete note A1");
      assertKeys(deleted, ["id"], "delete note A1: data");
      assert(
        deleted.id === target.id,
        "delete note A1: id catatan terhapus tidak cocok",
      );

      const afterDelete = await performRequest(
        ctx,
        "GET",
        `/notes/${target.id}`,
        { jar: user.jar },
      );
      assertErrorEnvelope(afterDelete, 404, "get note A1 setelah delete", {
        code: "NOT_FOUND",
        message: MESSAGE_NOT_FOUND,
        noLeak: [target.title, target.content],
      });

      const cleanup = await performRequest(
        ctx,
        "DELETE",
        `/notes/${ctx.notes.a2.id}`,
        { jar: user.jar },
      );
      const cleanupData = assertSuccess(
        cleanup,
        200,
        "cleanup note A2",
      );
      assertKeys(cleanupData, ["id"], "cleanup note A2: data");
      assert(
        cleanupData.id === ctx.notes.a2.id,
        "cleanup note A2: id tidak cocok",
      );
    },
  },
  {
    id: "idor-two-users",
    title:
      "IDOR dua pengguna: A ditolak 404 untuk detail/update/delete catatan B",
    async run(ctx) {
      const userA = ctx.users.a;
      const userB = ctx.users.b;
      const title = `Rahasia milik B ${ctx.runId}`;
      const content = `Konten rahasia B ${ctx.runId}`;

      const createResponse = await performRequest(ctx, "POST", "/notes", {
        body: { title, content },
        jar: userB.jar,
      });
      const noteB = assertSuccess(createResponse, 201, "create note B");
      assertNoteShape(noteB, "create note B", { userId: userB.id });
      assert(noteB.title === title, "create note B: title tidak cocok");
      assert(noteB.content === content, "create note B: content tidak cocok");
      ctx.notes.b1 = noteB;

      const listA = await performRequest(ctx, "GET", "/notes", {
        jar: userA.jar,
      });
      const dataA = assertSuccess(listA, 200, "list notes A saat IDOR");
      assert(Array.isArray(dataA), "list notes A saat IDOR: data harus array");
      for (const note of dataA) {
        assertNoteShape(note, "list notes A saat IDOR", {
          userId: userA.id,
        });
      }
      assert(
        !dataA.some((note) => note.id === noteB.id),
        "list notes A saat IDOR: catatan B tidak boleh terlihat",
      );

      const noLeak = [title, content, userB.email];
      const getAttempt = await performRequest(
        ctx,
        "GET",
        `/notes/${noteB.id}`,
        { jar: userA.jar },
      );
      assertErrorEnvelope(getAttempt, 404, "IDOR detail note B", {
        code: "NOT_FOUND",
        message: MESSAGE_NOT_FOUND,
        noLeak,
      });

      const updateAttempt = await performRequest(
        ctx,
        "PUT",
        `/notes/${noteB.id}`,
        {
          body: {
            title: `Upaya ubah ${ctx.runId}`,
            content: `Upaya ubah konten ${ctx.runId}`,
          },
          jar: userA.jar,
        },
      );
      assertErrorEnvelope(updateAttempt, 404, "IDOR update note B", {
        code: "NOT_FOUND",
        message: MESSAGE_NOT_FOUND,
        noLeak,
      });

      const deleteAttempt = await performRequest(
        ctx,
        "DELETE",
        `/notes/${noteB.id}`,
        { jar: userA.jar },
      );
      assertErrorEnvelope(deleteAttempt, 404, "IDOR delete note B", {
        code: "NOT_FOUND",
        message: MESSAGE_NOT_FOUND,
        noLeak,
      });

      const verifyB = await performRequest(
        ctx,
        "GET",
        `/notes/${noteB.id}`,
        { jar: userB.jar },
      );
      const intact = assertSuccess(verifyB, 200, "verifikasi note B utuh");
      assertNoteShape(intact, "verifikasi note B utuh", {
        userId: userB.id,
      });
      assert(intact.id === noteB.id, "verifikasi note B utuh: id berubah");
      assert(
        intact.title === title,
        "verifikasi note B utuh: title berubah",
      );
      assert(
        intact.content === content,
        "verifikasi note B utuh: content berubah",
      );
      assert(
        intact.created_at === noteB.created_at,
        "verifikasi note B utuh: created_at berubah",
      );
      assert(
        intact.updated_at === noteB.updated_at,
        "verifikasi note B utuh: updated_at berubah",
      );

      const cleanupB = await performRequest(
        ctx,
        "DELETE",
        `/notes/${noteB.id}`,
        { jar: userB.jar },
      );
      const cleanupData = assertSuccess(
        cleanupB,
        200,
        "cleanup note B",
      );
      assertKeys(cleanupData, ["id"], "cleanup note B: data");
      assert(
        cleanupData.id === noteB.id,
        "cleanup note B: id tidak cocok",
      );
    },
  },
  {
    id: "logout-session-replay",
    title:
      "Logout A menghapus cookie dan replay cookie lama ditolak 401 tanpa data catatan",
    async run(ctx) {
      const user = ctx.users.a;
      const captured = user.jar.capture(SESSION_COOKIE_NAME);
      ctx.captured.a = captured;

      const logoutResponse = await performRequest(
        ctx,
        "POST",
        "/auth/logout",
        { jar: user.jar },
      );
      assertNoContent(logoutResponse, "logout A");
      assertClearingSessionCookie(
        logoutResponse.setCookies,
        "logout A",
        ctx.config.expectSecureCookie,
      );
      assert(
        !user.jar.has(SESSION_COOKIE_NAME),
        "logout A: cookie sesi harus dihapus dari jar",
      );

      const meReplay = await performRequest(ctx, "GET", "/auth/me", {
        cookieHeader: captured.header,
      });
      const meError = assertErrorEnvelope(
        meReplay,
        401,
        "replay cookie logout ke /auth/me",
        {
          code: "UNAUTHENTICATED",
          message: MESSAGE_UNAUTHENTICATED,
        },
      );

      const notesReplay = await performRequest(ctx, "GET", "/notes", {
        cookieHeader: captured.header,
      });
      const notesError = assertErrorEnvelope(
        notesReplay,
        401,
        "replay cookie logout ke /notes",
        {
          code: "UNAUTHENTICATED",
          message: MESSAGE_UNAUTHENTICATED,
          noLeak: [
            ctx.notes.a1.title,
            ctx.notes.a1.content,
            ctx.notes.a2.title,
            ctx.notes.a2.content,
          ],
        },
      );

      assert(
        meError.code === notesError.code &&
          meError.message === notesError.message,
        "replay cookie logout: envelope error harus konsisten",
      );
      assert(
        !Object.prototype.hasOwnProperty.call(notesReplay.json, "data"),
        "replay cookie logout: respons tidak boleh memuat data catatan",
      );
    },
  },
  {
    id: "cleanup-user-b-session",
    title: "Logout pengguna B untuk membersihkan sesi uji",
    async run(ctx) {
      const user = ctx.users.b;
      const logoutResponse = await performRequest(
        ctx,
        "POST",
        "/auth/logout",
        { jar: user.jar },
      );
      assertNoContent(logoutResponse, "logout B");
      assertClearingSessionCookie(
        logoutResponse.setCookies,
        "logout B",
        ctx.config.expectSecureCookie,
      );
      assert(
        !user.jar.has(SESSION_COOKIE_NAME),
        "logout B: cookie sesi harus dihapus dari jar",
      );
    },
  },
];

function safeErrorMessage(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, " ").slice(0, 500);
}

async function main() {
  const context = createContext(process.env);
  console.log(
    `Smoke test preview /api/v1 dimulai (run ${context.runId}, base ${context.apiBaseUrl})`,
  );

  const results = [];
  let failed = false;
  for (const step of steps) {
    if (failed) {
      results.push({ id: step.id, status: "SKIP" });
      console.log(`[SKIP] ${step.id} — ${step.title}`);
      continue;
    }
    const startedAt = Date.now();
    try {
      await step.run(context);
      const durationMs = Date.now() - startedAt;
      results.push({ id: step.id, status: "PASS", durationMs });
      console.log(
        `[PASS] ${step.id} — ${step.title} (${durationMs} ms)`,
      );
    } catch (error) {
      failed = true;
      const durationMs = Date.now() - startedAt;
      const message = safeErrorMessage(error);
      results.push({
        id: step.id,
        status: "FAIL",
        durationMs,
        error: message,
      });
      console.error(
        `[FAIL] ${step.id} — ${step.title} (${durationMs} ms): ${message}`,
      );
    }
  }

  const passed = results.filter((result) => result.status === "PASS").length;
  const failedCount = results.filter(
    (result) => result.status === "FAIL",
  ).length;
  const skipped = results.filter(
    (result) => result.status === "SKIP",
  ).length;
  console.log(
    `Ringkasan: ${passed} lulus, ${failedCount} gagal, ${skipped} dilewati.`,
  );
  console.log(`Hasil: ${failedCount === 0 ? "LULUS" : "GAGAL"}`);
  process.exitCode = failedCount === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error(`[FAIL] konfigurasi/eksekusi — ${safeErrorMessage(error)}`);
  process.exitCode = 1;
});
