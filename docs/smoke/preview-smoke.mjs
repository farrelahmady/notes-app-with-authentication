#!/usr/bin/env node
/**
 * Smoke test rilis preview untuk Notes App With Authentication.
 *
 * Skrip ini hanya memakai modul bawaan Node.js (fetch + crypto), tidak
 * membutuhkan dependency, Docker, browser, atau Playwright. Target diambil dari
 * variabel lingkungan PREVIEW_BASE_URL dan seluruh request diarahkan ke
 * endpoint /api/v1 pada origin tersebut.
 *
 * Password, cookie sesi, dan token tidak pernah dicetak. Setiap kegagalan hanya
 * melaporkan status langkah dan alasan aman tanpa body respons mentah.
 */

import { randomBytes } from "node:crypto";

const API_PREFIX = "/api/v1";
const SESSION_COOKIE_NAME = "session";
const DEFAULT_TIMEOUT_MS = 15_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 120_000;
const NOTE_FIELDS = [
  "id",
  "user_id",
  "title",
  "content",
  "created_at",
  "updated_at",
];

class SmokeError extends Error {}

function fail(message) {
  throw new SmokeError(message);
}

function assert(condition, message) {
  if (!condition) {
    fail(message);
  }
}

function describe(value) {
  if (typeof value === "string") {
    const preview =
      value.length > 80 ? `${value.slice(0, 77)}...` : value;
    return JSON.stringify(preview);
  }
  return String(value);
}

function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    fail(
      `${label}: diharapkan ${describe(expected)}, diterima ${describe(actual)}`,
    );
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertExactKeys(value, expected, label) {
  assert(isPlainObject(value), `${label}: harus berupa objek JSON`);
  const actualKeys = Object.keys(value).sort();
  const expectedKeys = [...expected].sort();
  const matches =
    actualKeys.length === expectedKeys.length &&
    actualKeys.every((key, index) => key === expectedKeys[index]);
  assert(
    matches,
    `${label}: field harus ${expectedKeys.join(", ")} (diterima: ${actualKeys.join(", ") || "kosong"})`,
  );
}

function readConfig() {
  const rawBaseUrl = process.env.PREVIEW_BASE_URL;
  if (typeof rawBaseUrl !== "string" || rawBaseUrl.trim().length === 0) {
    fail(
      "PREVIEW_BASE_URL wajib diisi dengan origin preview (contoh: http://127.0.0.1:3000 atau https://preview.example.com).",
    );
  }

  let parsed;
  try {
    parsed = new URL(rawBaseUrl.trim());
  } catch {
    fail("PREVIEW_BASE_URL bukan URL yang valid.");
  }
  assert(
    parsed.protocol === "http:" || parsed.protocol === "https:",
    "PREVIEW_BASE_URL harus memakai protokol http atau https.",
  );
  assert(
    parsed.username === "" && parsed.password === "",
    "PREVIEW_BASE_URL tidak boleh memuat kredensial.",
  );
  assert(
    (parsed.pathname === "/" || parsed.pathname === "") &&
      parsed.search === "" &&
      parsed.hash === "",
    "PREVIEW_BASE_URL harus berupa origin tanpa path, query, atau fragment.",
  );

  let timeoutMs = DEFAULT_TIMEOUT_MS;
  const rawTimeout = process.env.SMOKE_TIMEOUT_MS;
  if (typeof rawTimeout === "string" && rawTimeout.trim().length > 0) {
    const parsedTimeout = Number(rawTimeout.trim());
    assert(
      Number.isInteger(parsedTimeout) &&
        parsedTimeout >= MIN_TIMEOUT_MS &&
        parsedTimeout <= MAX_TIMEOUT_MS,
      `SMOKE_TIMEOUT_MS harus bilangan bulat ${MIN_TIMEOUT_MS}-${MAX_TIMEOUT_MS}.`,
    );
    timeoutMs = parsedTimeout;
  }

  return { baseUrl: parsed.origin, timeoutMs };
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

function parseSetCookie(rawHeader) {
  if (typeof rawHeader !== "string" || rawHeader.length === 0) {
    return null;
  }
  const parts = rawHeader.split(";");
  const nameValue = parts[0];
  const separator = nameValue.indexOf("=");
  if (separator <= 0) {
    return null;
  }
  const name = nameValue.slice(0, separator).trim();
  const value = nameValue.slice(separator + 1).trim();
  if (name.length === 0) {
    return null;
  }

  const attributes = new Map();
  const flags = new Set();
  for (const rawAttribute of parts.slice(1)) {
    const attribute = rawAttribute.trim();
    if (attribute.length === 0) {
      continue;
    }
    const eq = attribute.indexOf("=");
    if (eq === -1) {
      flags.add(attribute.toLowerCase());
    } else {
      const key = attribute.slice(0, eq).trim().toLowerCase();
      const attributeValue = attribute.slice(eq + 1).trim();
      attributes.set(key, attributeValue);
    }
  }

  return { name, value, attributes, flags };
}

function parseJsonSafely(bodyText) {
  if (typeof bodyText !== "string" || bodyText.trim().length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(bodyText);
  } catch {
    return undefined;
  }
}

class PreviewClient {
  constructor({ baseUrl, timeoutMs, label, registerSecret, secrets }) {
    this.baseUrl = baseUrl;
    this.timeoutMs = timeoutMs;
    this.label = label;
    this.registerSecret = registerSecret;
    this.secrets = secrets;
    this.cookies = new Map();
  }

  cookieHeader() {
    return Array.from(this.cookies.entries())
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }

  hasSessionCookie() {
    return this.cookies.has(SESSION_COOKIE_NAME);
  }

  captureSessionCookieHeader() {
    const value = this.cookies.get(SESSION_COOKIE_NAME);
    assert(
      typeof value === "string" && value.length > 0,
      `${this.label}: cookie sesi tidak tersedia`,
    );
    const header = `${SESSION_COOKIE_NAME}=${value}`;
    this.registerSecret(header);
    return header;
  }

  storeSetCookies(headers) {
    for (const rawHeader of readSetCookieHeaders(headers)) {
      const parsed = parseSetCookie(rawHeader);
      if (!parsed) {
        continue;
      }
      const maxAgeRaw = parsed.attributes.get("max-age");
      const maxAge =
        typeof maxAgeRaw === "string"
          ? Number.parseInt(maxAgeRaw, 10)
          : null;
      const expiresRaw = parsed.attributes.get("expires");
      const expiresDate =
        typeof expiresRaw === "string" ? new Date(expiresRaw) : null;
      const expired =
        parsed.value.length === 0 ||
        (Number.isFinite(maxAge) && maxAge <= 0) ||
        (expiresDate !== null &&
          !Number.isNaN(expiresDate.getTime()) &&
          expiresDate.getTime() <= Date.now());

      if (expired) {
        this.cookies.delete(parsed.name);
      } else {
        this.cookies.set(parsed.name, parsed.value);
        this.registerSecret(parsed.value);
        this.registerSecret(`${parsed.name}=${parsed.value}`);
      }
    }
  }

  async request(method, path, options = {}) {
    assert(
      typeof path === "string" && path.startsWith(`${API_PREFIX}/`),
      `${this.label}: path API internal tidak valid`,
    );

    const headers = new Headers();
    headers.set("Accept", "application/json");

    let serializedBody;
    if (options.body !== undefined) {
      serializedBody = JSON.stringify(options.body);
      headers.set("Content-Type", "application/json");
    }

    let cookieHeader = "";
    if (options.cookieHeader !== undefined) {
      cookieHeader = options.cookieHeader;
    } else if (options.useJar !== false) {
      cookieHeader = this.cookieHeader();
    }
    if (cookieHeader.length > 0) {
      headers.set("Cookie", cookieHeader);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response;
    let bodyText;
    const safePath = path.split("?")[0];
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: serializedBody,
        redirect: "manual",
        cache: "no-store",
        signal: controller.signal,
      });
      bodyText = await response.text();
    } catch (error) {
      if (error?.name === "AbortError") {
        fail(`${this.label}: ${method} ${safePath} timeout`);
      }
      fail(`${this.label}: ${method} ${safePath} gagal jaringan`);
    } finally {
      clearTimeout(timer);
    }

    if (options.useJar !== false) {
      this.storeSetCookies(response.headers);
    }

    for (const secret of this.secrets) {
      if (
        typeof secret === "string" &&
        secret.length >= 8 &&
        bodyText.includes(secret)
      ) {
        fail(
          `${this.label}: respons memuat data sensitif yang tidak boleh keluar`,
        );
      }
    }

    return {
      status: response.status,
      headers: response.headers,
      bodyText,
      json: parseJsonSafely(bodyText),
    };
  }
}

function makeClient(ctx, label) {
  return new PreviewClient({
    baseUrl: ctx.config.baseUrl,
    timeoutMs: ctx.config.timeoutMs,
    label,
    registerSecret: (value) => ctx.addSecret(value),
    secrets: ctx.secrets,
  });
}

function createContext(config) {
  const secrets = new Set();
  return {
    config,
    secrets,
    runId: `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`,
    users: { A: null, B: null },
    notes: {},
    addSecret(value) {
      if (typeof value === "string" && value.length > 0) {
        secrets.add(value);
      }
    },
  };
}

function redact(ctx, text) {
  let output = String(text);
  const ordered = Array.from(ctx.secrets).sort((a, b) => b.length - a.length);
  for (const secret of ordered) {
    output = output.split(secret).join("[REDACTED]");
  }
  return output;
}

function requireUser(ctx, tag) {
  const user = ctx.users[tag];
  assert(user && user.client, `pengguna ${tag} belum memiliki sesi aktif`);
  return user;
}

function assertJsonContentType(response, label) {
  const contentType = response.headers.get("content-type") ?? "";
  assert(
    /^application\/json(?:;|\s|$)/i.test(contentType),
    `${label}: Content-Type harus application/json`,
  );
}

function assertCacheNoStore(response, label) {
  const cacheControl = response.headers.get("cache-control");
  assert(
    typeof cacheControl === "string" &&
      cacheControl.trim().toLowerCase() === "no-store",
    `${label}: Cache-Control harus no-store`,
  );
}

function assertRequestIdHeader(response, bodyRequestId, label) {
  const headerValue = response.headers.get("x-request-id");
  if (headerValue === null) {
    return;
  }
  assert(
    headerValue.length > 0 && headerValue === bodyRequestId,
    `${label}: header X-Request-ID harus sama dengan requestId body`,
  );
}

function assertSuccessEnvelope(response, { status, label, noStore = true }) {
  assertEqual(response.status, status, `${label}: status HTTP`);
  if (noStore) {
    assertCacheNoStore(response, label);
  }
  assertJsonContentType(response, label);
  const envelope = response.json;
  assertExactKeys(envelope, ["data", "meta"], `${label}: envelope sukses`);
  assertExactKeys(envelope.meta, ["requestId"], `${label}: meta`);
  assert(
    typeof envelope.meta.requestId === "string" &&
      envelope.meta.requestId.length > 0,
    `${label}: meta.requestId wajib ada`,
  );
  assertRequestIdHeader(response, envelope.meta.requestId, label);
  return envelope;
}

function assertErrorEnvelope(
  response,
  { status, code, message, label, forbidden = [] },
) {
  assertEqual(response.status, status, `${label}: status HTTP`);
  assertCacheNoStore(response, label);
  assertJsonContentType(response, label);
  const envelope = response.json;
  assertExactKeys(envelope, ["error"], `${label}: envelope error`);
  assertExactKeys(
    envelope.error,
    ["code", "message", "requestId"],
    `${label}: error`,
  );
  assertEqual(envelope.error.code, code, `${label}: error.code`);
  assertEqual(envelope.error.message, message, `${label}: error.message`);
  assert(
    typeof envelope.error.requestId === "string" &&
      envelope.error.requestId.length > 0,
    `${label}: error.requestId wajib ada`,
  );
  assertRequestIdHeader(response, envelope.error.requestId, label);
  for (const value of forbidden) {
    if (typeof value === "string" && value.length > 0) {
      assert(
        !response.bodyText.includes(value),
        `${label}: respons error tidak boleh memuat data catatan atau pengguna`,
      );
    }
  }
  return envelope.error;
}

function assertNoSetCookie(response, label) {
  const headers = readSetCookieHeaders(response.headers);
  assert(
    headers.length === 0,
    `${label}: tidak boleh mengirim header Set-Cookie`,
  );
}

function assertCookieAttributes(parsedCookie, { label, clearing }) {
  assert(parsedCookie !== null, `${label}: format Set-Cookie tidak valid`);
  assertEqual(
    parsedCookie.attributes.get("path"),
    "/",
    `${label}: atribut Path`,
  );
  assert(
    parsedCookie.flags.has("httponly"),
    `${label}: atribut HttpOnly wajib ada`,
  );
  const sameSite = parsedCookie.attributes.get("samesite");
  assert(
    typeof sameSite === "string" && sameSite.toLowerCase() === "lax",
    `${label}: atribut SameSite harus Lax`,
  );
  assert(
    !parsedCookie.attributes.has("domain") && !parsedCookie.flags.has("domain"),
    `${label}: atribut Domain tidak boleh ada`,
  );

  const maxAgeRaw = parsedCookie.attributes.get("max-age");
  const maxAge = Number.parseInt(maxAgeRaw ?? "", 10);
  const expiresRaw = parsedCookie.attributes.get("expires");
  const expires = new Date(expiresRaw ?? "");

  if (clearing) {
    assertEqual(parsedCookie.value, "", `${label}: nilai cookie penghapus`);
    assert(
      Number.isFinite(maxAge) && maxAge <= 0,
      `${label}: Max-Age cookie penghapus harus 0`,
    );
    assert(
      !Number.isNaN(expires.getTime()) && expires.getTime() <= Date.now(),
      `${label}: Expires cookie penghapus harus di masa lalu`,
    );
  } else {
    assert(
      parsedCookie.value.length > 0,
      `${label}: nilai cookie sesi wajib tidak kosong`,
    );
    assert(
      Number.isFinite(maxAge) && maxAge > 0,
      `${label}: Max-Age cookie sesi harus positif`,
    );
    assert(
      !Number.isNaN(expires.getTime()) && expires.getTime() > Date.now(),
      `${label}: Expires cookie sesi harus di masa depan`,
    );
  }
}

function assertTimestamp(value, label) {
  assert(
    typeof value === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
        value,
      ),
    `${label}: timestamp harus berformat RFC3339`,
  );
  assert(
    Number.isFinite(Date.parse(value)),
    `${label}: timestamp tidak dapat diparse`,
  );
}

function assertNoteShape(note, label) {
  assertExactKeys(note, NOTE_FIELDS, `${label}: field Note`);
  assert(
    /^[1-9][0-9]*$/.test(note.id),
    `${label}: id catatan harus bilangan desimal positif`,
  );
  assert(
    /^[1-9][0-9]*$/.test(note.user_id),
    `${label}: user_id catatan harus bilangan desimal positif`,
  );
  assert(
    typeof note.title === "string" && note.title.length > 0,
    `${label}: title catatan wajib string tidak kosong`,
  );
  assert(
    typeof note.content === "string",
    `${label}: content catatan wajib string`,
  );
  assertTimestamp(note.created_at, `${label}.created_at`);
  assertTimestamp(note.updated_at, `${label}.updated_at`);
}

function assertNoteMatches(actual, expected, label) {
  assertNoteShape(actual, label);
  for (const field of NOTE_FIELDS) {
    assertEqual(actual[field], expected[field], `${label}: field ${field}`);
  }
}

function normalizeError(error, label) {
  return JSON.stringify({
    label,
    keys: Object.keys(error).sort(),
    code: error.code,
    message: error.message,
  });
}

async function registerAndLogin(ctx, tag) {
  const client = makeClient(ctx, `user-${tag}`);
  const label = `AC-04 ${tag}`;
  const email = `smoke-${ctx.runId}-${tag.toLowerCase()}@example.test`;
  const password = `Smoke-${randomBytes(18).toString("base64url")}`;
  ctx.addSecret(password);

  const registerResponse = await client.request(
    "POST",
    `${API_PREFIX}/auth/register`,
    { body: { email, password } },
  );
  const registerEnvelope = assertSuccessEnvelope(registerResponse, {
    status: 201,
    label: `${label} register`,
  });
  assertNoSetCookie(registerResponse, `${label} register`);
  assertExactKeys(
    registerEnvelope.data,
    ["id", "email"],
    `${label} register data`,
  );
  assert(
    /^[1-9][0-9]*$/.test(registerEnvelope.data.id),
    `${label} register: id pengguna harus bilangan desimal positif`,
  );
  assertEqual(
    registerEnvelope.data.email,
    email,
    `${label} register: email harus ternormalisasi`,
  );
  assert(
    !client.hasSessionCookie(),
    `${label} register: tidak boleh membuat sesi`,
  );

  const loginResponse = await client.request(
    "POST",
    `${API_PREFIX}/auth/login`,
    { body: { email, password } },
  );
  const loginEnvelope = assertSuccessEnvelope(loginResponse, {
    status: 200,
    label: `${label} login`,
  });
  assertExactKeys(loginEnvelope.data, ["id", "email"], `${label} login data`);
  assertEqual(
    loginEnvelope.data.id,
    registerEnvelope.data.id,
    `${label} login: id pengguna`,
  );
  assertEqual(
    loginEnvelope.data.email,
    email,
    `${label} login: email pengguna`,
  );

  const rawSetCookies = readSetCookieHeaders(loginResponse.headers);
  assertEqual(
    rawSetCookies.length,
    1,
    `${label} login: jumlah header Set-Cookie`,
  );
  const sessionCookie = parseSetCookie(rawSetCookies[0]);
  assert(
    sessionCookie !== null && sessionCookie.name === SESSION_COOKIE_NAME,
    `${label} login: cookie sesi harus bernama ${SESSION_COOKIE_NAME}`,
  );
  assertCookieAttributes(sessionCookie, {
    label: `${label} login cookie`,
    clearing: false,
  });
  assert(client.hasSessionCookie(), `${label} login: cookie sesi harus aktif`);

  const meResponse = await client.request("GET", `${API_PREFIX}/auth/me`);
  const meEnvelope = assertSuccessEnvelope(meResponse, {
    status: 200,
    label: `${label} /auth/me`,
  });
  assertExactKeys(meEnvelope.data, ["id", "email"], `${label} /auth/me data`);
  assertEqual(
    meEnvelope.data.id,
    registerEnvelope.data.id,
    `${label} /auth/me: id pengguna`,
  );
  assertEqual(meEnvelope.data.email, email, `${label} /auth/me: email`);

  return {
    id: registerEnvelope.data.id,
    email,
    password,
    client,
  };
}

async function stepHealth(ctx) {
  const client = makeClient(ctx, "health");
  const response = await client.request("GET", `${API_PREFIX}/health`);
  const envelope = assertSuccessEnvelope(response, {
    status: 200,
    label: "AC-03 health",
    noStore: false,
  });
  assertExactKeys(envelope.data, ["status"], "AC-03 health data");
  assertEqual(envelope.data.status, "ok", "AC-03 health status");
}

async function stepAuth(ctx) {
  ctx.users.A = await registerAndLogin(ctx, "A");
  ctx.users.B = await registerAndLogin(ctx, "B");
}

async function stepNotesCrud(ctx) {
  const a = requireUser(ctx, "A");
  const marker = `${ctx.runId}-crud`;
  const title = `Smoke CRUD ${marker}`;
  const content = `Konten CRUD ${marker}`;

  const createResponse = await a.client.request(
    "POST",
    `${API_PREFIX}/notes`,
    { body: { title: `  ${title}  `, content } },
  );
  const createEnvelope = assertSuccessEnvelope(createResponse, {
    status: 201,
    label: "AC-05 create note",
  });
  assertNoteShape(createEnvelope.data, "AC-05 create note");
  assertEqual(
    createEnvelope.data.user_id,
    a.id,
    "AC-05 create note: kepemilikan dari sesi",
  );
  assertEqual(
    createEnvelope.data.title,
    title,
    "AC-05 create note: title harus di-trim",
  );
  assertEqual(
    createEnvelope.data.content,
    content,
    "AC-05 create note: content harus tersimpan",
  );
  const note = createEnvelope.data;

  const listResponse = await a.client.request("GET", `${API_PREFIX}/notes`);
  const listEnvelope = assertSuccessEnvelope(listResponse, {
    status: 200,
    label: "AC-05 list notes",
  });
  assert(
    Array.isArray(listEnvelope.data),
    "AC-05 list notes: data harus array",
  );
  assertEqual(
    listEnvelope.data.length,
    1,
    "AC-05 list notes: hanya catatan sesi ini",
  );
  assertNoteMatches(listEnvelope.data[0], note, "AC-05 list notes");

  const detailResponse = await a.client.request(
    "GET",
    `${API_PREFIX}/notes/${encodeURIComponent(note.id)}`,
  );
  const detailEnvelope = assertSuccessEnvelope(detailResponse, {
    status: 200,
    label: "AC-05 detail note",
  });
  assertNoteMatches(detailEnvelope.data, note, "AC-05 detail note");

  const updatedTitle = `Smoke CRUD updated ${marker}`;
  const updatedContent = `Konten CRUD diperbarui ${marker}`;
  const updateResponse = await a.client.request(
    "PUT",
    `${API_PREFIX}/notes/${encodeURIComponent(note.id)}`,
    { body: { title: updatedTitle, content: updatedContent } },
  );
  const updateEnvelope = assertSuccessEnvelope(updateResponse, {
    status: 200,
    label: "AC-05 update note",
  });
  assertNoteShape(updateEnvelope.data, "AC-05 update note");
  assertEqual(
    updateEnvelope.data.id,
    note.id,
    "AC-05 update note: id harus dipertahankan",
  );
  assertEqual(
    updateEnvelope.data.user_id,
    a.id,
    "AC-05 update note: user_id harus dipertahankan",
  );
  assertEqual(
    updateEnvelope.data.created_at,
    note.created_at,
    "AC-05 update note: created_at harus dipertahankan",
  );
  assertEqual(
    updateEnvelope.data.title,
    updatedTitle,
    "AC-05 update note: title harus berubah",
  );
  assertEqual(
    updateEnvelope.data.content,
    updatedContent,
    "AC-05 update note: content harus berubah",
  );
  assert(
    Date.parse(updateEnvelope.data.updated_at) >=
      Date.parse(updateEnvelope.data.created_at),
    "AC-05 update note: updated_at tidak boleh sebelum created_at",
  );

  const deleteResponse = await a.client.request(
    "DELETE",
    `${API_PREFIX}/notes/${encodeURIComponent(note.id)}`,
  );
  const deleteEnvelope = assertSuccessEnvelope(deleteResponse, {
    status: 200,
    label: "AC-05 delete note",
  });
  assertExactKeys(deleteEnvelope.data, ["id"], "AC-05 delete note data");
  assertEqual(
    deleteEnvelope.data.id,
    note.id,
    "AC-05 delete note: id catatan terhapus",
  );

  const afterDeleteResponse = await a.client.request(
    "GET",
    `${API_PREFIX}/notes/${encodeURIComponent(note.id)}`,
  );
  assertErrorEnvelope(afterDeleteResponse, {
    status: 404,
    code: "NOT_FOUND",
    message: "Data tidak ditemukan.",
    label: "AC-05 detail note setelah delete",
    forbidden: [updatedTitle, updatedContent],
  });
}

async function stepSearch(ctx) {
  const a = requireUser(ctx, "A");
  const marker = `${ctx.runId}-search`;
  const title = `Smoke Search ${ctx.runId}`;
  const content = `Konten pencarian ${marker}`;

  const createResponse = await a.client.request(
    "POST",
    `${API_PREFIX}/notes`,
    { body: { title, content } },
  );
  const createEnvelope = assertSuccessEnvelope(createResponse, {
    status: 201,
    label: "AC-06 create search note",
  });
  assertNoteShape(createEnvelope.data, "AC-06 create search note");
  assertEqual(
    createEnvelope.data.user_id,
    a.id,
    "AC-06 create search note: kepemilikan dari sesi",
  );
  assertEqual(
    createEnvelope.data.title,
    title,
    "AC-06 create search note: title",
  );
  assertEqual(
    createEnvelope.data.content,
    content,
    "AC-06 create search note: content",
  );
  const note = createEnvelope.data;
  ctx.notes.search = note;

  const positiveResponse = await a.client.request(
    "GET",
    `${API_PREFIX}/notes?q=${encodeURIComponent(marker)}`,
  );
  const positiveEnvelope = assertSuccessEnvelope(positiveResponse, {
    status: 200,
    label: "AC-06 pencarian positif",
  });
  assert(
    Array.isArray(positiveEnvelope.data),
    "AC-06 pencarian positif: data harus array",
  );
  assertEqual(
    positiveEnvelope.data.length,
    1,
    "AC-06 pencarian positif: harus menemukan satu catatan",
  );
  assertNoteMatches(
    positiveEnvelope.data[0],
    note,
    "AC-06 pencarian positif",
  );

  const negativeMarker = `${marker}-tidak-ada`;
  const negativeResponse = await a.client.request(
    "GET",
    `${API_PREFIX}/notes?q=${encodeURIComponent(negativeMarker)}`,
  );
  const negativeEnvelope = assertSuccessEnvelope(negativeResponse, {
    status: 200,
    label: "AC-06 pencarian negatif",
  });
  assert(
    Array.isArray(negativeEnvelope.data) &&
      negativeEnvelope.data.length === 0,
    "AC-06 pencarian negatif: data harus array kosong",
  );
  assert(
    !negativeResponse.bodyText.includes(marker),
    "AC-06 pencarian negatif: tidak boleh memuat catatan positif",
  );
}

async function stepIdorTwoUsers(ctx) {
  const a = requireUser(ctx, "A");
  const b = requireUser(ctx, "B");
  const marker = `${ctx.runId}-idor`;
  const bTitle = `Catatan B ${marker}`;
  const bContent = `Rahasia B ${marker}`;

  const createResponse = await b.client.request(
    "POST",
    `${API_PREFIX}/notes`,
    { body: { title: bTitle, content: bContent } },
  );
  const createEnvelope = assertSuccessEnvelope(createResponse, {
    status: 201,
    label: "AC-08 B create note",
  });
  assertNoteShape(createEnvelope.data, "AC-08 B create note");
  assertEqual(
    createEnvelope.data.user_id,
    b.id,
    "AC-08 B create note: kepemilikan B",
  );
  assertEqual(
    createEnvelope.data.title,
    bTitle,
    "AC-08 B create note: title",
  );
  assertEqual(
    createEnvelope.data.content,
    bContent,
    "AC-08 B create note: content",
  );
  const bNote = createEnvelope.data;
  const notePath = `${API_PREFIX}/notes/${encodeURIComponent(bNote.id)}`;
  const forbiddenB = [bTitle, bContent, b.email];
  const attackBody = {
    title: `Serangan ${marker}`,
    content: `Konten serangan ${marker}`,
  };

  const attacks = [
    { method: "GET", body: undefined, label: "GET detail" },
    { method: "PUT", body: attackBody, label: "PUT update" },
    { method: "PATCH", body: attackBody, label: "PATCH update" },
    { method: "DELETE", body: undefined, label: "DELETE" },
  ];
  let firstShape = null;
  for (const attack of attacks) {
    const response = await a.client.request(
      attack.method,
      notePath,
      attack.body === undefined ? {} : { body: attack.body },
    );
    const error = assertErrorEnvelope(response, {
      status: 404,
      code: "NOT_FOUND",
      message: "Data tidak ditemukan.",
      label: `AC-08 A ${attack.label} catatan B`,
      forbidden: forbiddenB,
    });
    const shape = normalizeError(error, "error");
    if (firstShape === null) {
      firstShape = shape;
    } else {
      assert(
        shape === firstShape,
        `AC-08 ${attack.label}: envelope 404 harus identik dengan operasi lain`,
      );
    }
  }

  const listAResponse = await a.client.request("GET", `${API_PREFIX}/notes`);
  const listAEnvelope = assertSuccessEnvelope(listAResponse, {
    status: 200,
    label: "AC-08 list A",
  });
  assert(
    Array.isArray(listAEnvelope.data),
    "AC-08 list A: data harus array",
  );
  for (const note of listAEnvelope.data) {
    assertNoteShape(note, "AC-08 list A");
    assertEqual(
      note.user_id,
      a.id,
      "AC-08 list A: hanya catatan milik A",
    );
    assert(
      note.id !== bNote.id,
      "AC-08 list A: catatan B tidak boleh muncul",
    );
  }
  assert(
    !listAResponse.bodyText.includes(bTitle) &&
      !listAResponse.bodyText.includes(bContent) &&
      !listAResponse.bodyText.includes(b.email),
    "AC-08 list A: tidak boleh memuat data pengguna B",
  );

  const bDetailResponse = await b.client.request("GET", notePath);
  const bDetailEnvelope = assertSuccessEnvelope(bDetailResponse, {
    status: 200,
    label: "AC-08 B detail setelah percobaan A",
  });
  assertNoteMatches(
    bDetailEnvelope.data,
    bNote,
    "AC-08 catatan B harus tetap utuh",
  );
}

async function stepLogout(ctx) {
  const a = requireUser(ctx, "A");
  const oldCookieHeader = a.client.captureSessionCookieHeader();

  const logoutResponse = await a.client.request(
    "POST",
    `${API_PREFIX}/auth/logout`,
  );
  assertEqual(logoutResponse.status, 204, "AC-07 logout: status HTTP");
  assertCacheNoStore(logoutResponse, "AC-07 logout");
  assertEqual(
    logoutResponse.bodyText.length,
    0,
    "AC-07 logout: body harus kosong",
  );

  const rawSetCookies = readSetCookieHeaders(logoutResponse.headers);
  assertEqual(
    rawSetCookies.length,
    1,
    "AC-07 logout: jumlah header Set-Cookie",
  );
  const clearedCookie = parseSetCookie(rawSetCookies[0]);
  assert(
    clearedCookie !== null && clearedCookie.name === SESSION_COOKIE_NAME,
    `AC-07 logout: cookie ${SESSION_COOKIE_NAME} harus dihapus`,
  );
  assertCookieAttributes(clearedCookie, {
    label: "AC-07 logout cookie",
    clearing: true,
  });
  assert(
    !a.client.hasSessionCookie(),
    "AC-07 logout: cookie jar harus menghapus cookie sesi",
  );

  const forbiddenA = [a.email];
  const searchNote = ctx.notes.search;
  if (searchNote) {
    forbiddenA.push(searchNote.title, searchNote.content);
  }

  const replayClient = makeClient(ctx, "replay-cookie-lama");
  const replayNotes = await replayClient.request(
    "GET",
    `${API_PREFIX}/notes`,
    { useJar: false, cookieHeader: oldCookieHeader },
  );
  const replayNotesError = assertErrorEnvelope(replayNotes, {
    status: 401,
    code: "UNAUTHENTICATED",
    message: "Sesi tidak valid atau telah berakhir.",
    label: "AC-07 replay cookie lama GET notes",
    forbidden: forbiddenA,
  });
  assertNoSetCookie(replayNotes, "AC-07 replay cookie lama GET notes");

  const replayMe = await replayClient.request(
    "GET",
    `${API_PREFIX}/auth/me`,
    { useJar: false, cookieHeader: oldCookieHeader },
  );
  const replayMeError = assertErrorEnvelope(replayMe, {
    status: 401,
    code: "UNAUTHENTICATED",
    message: "Sesi tidak valid atau telah berakhir.",
    label: "AC-07 replay cookie lama GET /auth/me",
    forbidden: forbiddenA,
  });
  assertNoSetCookie(replayMe, "AC-07 replay cookie lama GET /auth/me");

  const anonymousClient = makeClient(ctx, "tanpa-cookie");
  const anonymousResponse = await anonymousClient.request(
    "GET",
    `${API_PREFIX}/notes`,
  );
  const anonymousError = assertErrorEnvelope(anonymousResponse, {
    status: 401,
    code: "UNAUTHENTICATED",
    message: "Sesi tidak valid atau telah berakhir.",
    label: "AC-07 tanpa cookie GET notes",
    forbidden: forbiddenA,
  });

  const replayNotesShape = normalizeError(replayNotesError, "error");
  assert(
    replayNotesShape === normalizeError(replayMeError, "error") &&
      replayNotesShape === normalizeError(anonymousError, "error"),
    "AC-07 envelope 401 replay dan tanpa cookie harus konsisten",
  );

  const b = ctx.users.B;
  if (b && b.client) {
    const bMeResponse = await b.client.request("GET", `${API_PREFIX}/auth/me`);
    const bMeEnvelope = assertSuccessEnvelope(bMeResponse, {
      status: 200,
      label: "AC-07 sesi B tetap aktif",
    });
    assertExactKeys(
      bMeEnvelope.data,
      ["id", "email"],
      "AC-07 sesi B tetap aktif data",
    );
    assertEqual(
      bMeEnvelope.data.id,
      b.id,
      "AC-07 sesi B tetap aktif: id pengguna",
    );
    assertEqual(
      bMeEnvelope.data.email,
      b.email,
      "AC-07 sesi B tetap aktif: email",
    );
  }
}

async function main() {
  if (typeof fetch !== "function") {
    fail("Node.js dengan fetch global (18+) diperlukan untuk smoke test.");
  }
  const config = readConfig();
  const ctx = createContext(config);
  const emit = (line) => {
    process.stdout.write(`${redact(ctx, line)}\n`);
  };

  const steps = [
    {
      name: "AC-03 Kesehatan preview GET /api/v1/health",
      requires: [],
      run: stepHealth,
    },
    {
      name: "AC-04 Registrasi, login, envelope, cookie, dan /auth/me",
      requires: [],
      run: stepAuth,
    },
    {
      name: "AC-05 Create, list, detail, update, delete, dan 404 setelah delete",
      requires: ["A"],
      run: stepNotesCrud,
    },
    {
      name: "AC-06 Pencarian kata kunci positif dan negatif dalam sesi yang sama",
      requires: ["A"],
      run: stepSearch,
    },
    {
      name: "AC-08 Isolasi IDOR dua pengguna A dan B",
      requires: ["A", "B"],
      run: stepIdorTwoUsers,
    },
    {
      name: "AC-07 Logout, cookie dihapus, dan replay sesi ditolak 401",
      requires: ["A"],
      run: stepLogout,
    },
  ];

  emit("[SMOKE] Memulai verifikasi rilis preview /api/v1");
  let passed = 0;
  let failed = 0;
  let skipped = 0;

  for (const step of steps) {
    const missing = (step.requires ?? []).filter(
      (tag) => !ctx.users[tag] || !ctx.users[tag].client,
    );
    if (missing.length > 0) {
      skipped += 1;
      emit(`[SKIP] ${step.name} - prasyarat sesi ${missing.join(", ")} tidak tersedia`);
      continue;
    }
    try {
      await step.run(ctx);
      passed += 1;
      emit(`[PASS] ${step.name}`);
    } catch (error) {
      failed += 1;
      const reason =
        error instanceof SmokeError
          ? error.message
          : `kesalahan tak terduga (${error instanceof Error ? error.name : "unknown"})`;
      emit(`[FAIL] ${step.name} - ${reason}`);
    }
  }

  emit(
    `[SMOKE] Ringkasan: ${passed} lulus, ${failed} gagal, ${skipped} dilewati`,
  );
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  const message =
    error instanceof SmokeError
      ? error.message
      : `kesalahan tak terduga (${error instanceof Error ? error.name : "unknown"})`;
  process.stderr.write(`[SMOKE] Gagal konfigurasi: ${message}\n`);
  process.exitCode = 2;
});
