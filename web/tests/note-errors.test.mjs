import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  ApiError,
  apiErrorFromResponse,
  networkApiError,
  timeoutApiError,
} from "../lib/api/errors.ts";
import {
  NOTE_UI_MESSAGES,
  mapNoteError,
} from "../lib/notes/note-errors.ts";
import { NOTE_FORM_MESSAGES } from "../lib/notes/note-form-validation.ts";
import { ERROR_MESSAGES } from "../lib/errors.ts";

function leaksInternal(message) {
  return /secret\.internal|<html|<script|stack trace|SQLSTATE|detail internal/i.test(
    message,
  );
}

test("mapNoteError 400 validasi memetakan field dikenal tanpa membocorkan detail server", () => {
  const error = new ApiError({
    status: 400,
    code: "VALIDATION_ERROR",
    message: "<html>secret.internal stack trace</html>",
    details: {
      title: "secret.internal title bocor",
      content: "secret.internal content bocor",
      user_id: "secret.internal field asing",
    },
    kind: "api",
  });
  const mapped = mapNoteError(error);
  assert.equal(mapped.kind, "validation");
  assert.equal(mapped.status, 400);
  assert.equal(mapped.retryable, false);
  assert.equal(mapped.message, NOTE_UI_MESSAGES.validation);
  assert.equal(mapped.fieldErrors.title, NOTE_UI_MESSAGES.validationTitle);
  assert.equal(mapped.fieldErrors.content, NOTE_UI_MESSAGES.validationContent);
  assert.equal(mapped.fieldErrors.user_id, undefined);
  assert.ok(!leaksInternal(mapped.message));
  assert.ok(!leaksInternal(mapped.fieldErrors.title));
  assert.ok(!leaksInternal(mapped.fieldErrors.content));
  assert.ok(!JSON.stringify(mapped).includes("secret.internal"));
  assert.ok(!JSON.stringify(mapped).includes("user_id"));

  const safeDetails = mapNoteError(
    new ApiError({
      status: 400,
      code: "VALIDATION_ERROR",
      message: "raw",
      details: {
        title: "Judul wajib diisi.",
        content: "Isi terlalu panjang.",
      },
      kind: "api",
    }),
  );
  assert.equal(safeDetails.kind, "validation");
  assert.equal(safeDetails.fieldErrors.title, "Judul wajib diisi.");
  assert.equal(safeDetails.fieldErrors.content, "Isi terlalu panjang.");

  const formLevel = mapNoteError(
    new ApiError({
      status: 400,
      code: "VALIDATION_ERROR",
      message: "raw",
      details: { body: "Body permintaan harus berupa objek JSON." },
      kind: "api",
    }),
  );
  assert.equal(formLevel.kind, "validation");
  assert.equal(
    formLevel.message,
    "Body permintaan harus berupa objek JSON.",
  );
  assert.deepEqual(formLevel.fieldErrors, {});
  assert.ok(!JSON.stringify(formLevel).includes("secret"));

  const invalidLink = mapNoteError(
    new ApiError({
      status: 400,
      code: "VALIDATION_ERROR",
      message: "raw",
      details: { id: "ID catatan tidak valid." },
      kind: "api",
    }),
  );
  assert.equal(invalidLink.kind, "validation");
  assert.equal(invalidLink.message, ERROR_MESSAGES.invalidNoteLink);
  assert.deepEqual(invalidLink.fieldErrors, {});
});

test("mapNoteError 401, 404, 5xx, dan jaringan memakai pesan generik yang aman", () => {
  const unauthorized = mapNoteError(
    new ApiError({
      status: 401,
      code: "UNAUTHENTICATED",
      message: "secret.internal auth",
      kind: "api",
    }),
    { next: "/notes/42?q=halo" },
  );
  assert.equal(unauthorized.kind, "unauthorized");
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.retryable, false);
  assert.equal(unauthorized.message, NOTE_UI_MESSAGES.unauthorized);
  assert.equal(unauthorized.message, ERROR_MESSAGES.sessionExpired);
  const loginUrl = new URL(unauthorized.loginUrl, "https://app.example");
  assert.equal(loginUrl.pathname, "/login");
  assert.equal(loginUrl.searchParams.get("reason"), "session");
  assert.equal(loginUrl.searchParams.get("next"), "/notes/42?q=halo");
  assert.ok(!leaksInternal(JSON.stringify(unauthorized)));

  const unsafeNext = mapNoteError(
    new ApiError({
      status: 401,
      code: "UNAUTHENTICATED",
      message: "Authentication required",
      kind: "api",
    }),
    { next: "https://evil.example/steal" },
  );
  assert.equal(unsafeNext.kind, "unauthorized");
  assert.ok(!unsafeNext.loginUrl.includes("evil.example"));
  const safeNextUrl = new URL(unsafeNext.loginUrl, "https://app.example");
  assert.equal(safeNextUrl.searchParams.get("next"), "/notes");

  const defaultLogin = mapNoteError(
    new ApiError({
      status: 401,
      code: "UNAUTHENTICATED",
      message: "Authentication required",
      kind: "api",
    }),
  );
  assert.equal(defaultLogin.loginUrl, "/login?reason=session");

  const notFound = mapNoteError(
    new ApiError({
      status: 404,
      code: "NOT_FOUND",
      message: "Note not found",
      kind: "api",
    }),
  );
  assert.equal(notFound.kind, "not-found");
  assert.equal(notFound.status, 404);
  assert.equal(notFound.retryable, false);
  assert.equal(notFound.message, "Catatan tidak ditemukan.");
  assert.deepEqual(Object.keys(notFound).sort(), [
    "code",
    "kind",
    "message",
    "retryable",
    "status",
  ]);

  const server = mapNoteError(
    apiErrorFromResponse({
      status: 503,
      bodyText:
        '{"error":{"code":"INTERNAL_ERROR","message":"<html>secret.internal stack trace</html>","details":{"secret":"bocor"}}}',
    }),
  );
  assert.equal(server.kind, "server");
  assert.equal(server.status, 503);
  assert.equal(server.retryable, true);
  assert.equal(server.message, NOTE_UI_MESSAGES.server);
  assert.ok(!leaksInternal(JSON.stringify(server)));

  const nonEnvelope = mapNoteError(
    apiErrorFromResponse({
      status: 500,
      bodyText: "<html>secret.internal stack trace</html>",
    }),
  );
  assert.equal(nonEnvelope.kind, "unknown");
  assert.equal(nonEnvelope.message, ERROR_MESSAGES.generic);
  assert.ok(!leaksInternal(JSON.stringify(nonEnvelope)));

  const network = mapNoteError(networkApiError());
  assert.equal(network.kind, "network");
  assert.equal(network.status, 0);
  assert.equal(network.retryable, true);
  assert.equal(network.message, NOTE_UI_MESSAGES.network);

  const timeout = mapNoteError(timeoutApiError());
  assert.equal(timeout.kind, "network");
  assert.equal(timeout.message, NOTE_UI_MESSAGES.network);

  const rawType = mapNoteError(new TypeError("secret.internal fetch failed"));
  assert.equal(rawType.kind, "network");
  assert.ok(!leaksInternal(rawType.message));

  const rawError = mapNoteError(new Error("<html>secret.internal</html>"));
  assert.equal(rawError.kind, "unknown");
  assert.equal(rawError.retryable, true);
  assert.ok(!leaksInternal(rawError.message));

  const other = mapNoteError(
    new ApiError({
      status: 418,
      code: "TEAPOT",
      message: "secret.internal",
      kind: "api",
    }),
  );
  assert.equal(other.kind, "unknown");
  assert.equal(other.retryable, true);
  assert.ok(!leaksInternal(other.message));
});

test("pesan validasi form tidak memuat detail internal dan modul error bebas storage/raw fetch", async () => {
  for (const message of Object.values(NOTE_FORM_MESSAGES)) {
    assert.ok(!leaksInternal(message));
  }
  for (const message of Object.values(NOTE_UI_MESSAGES)) {
    assert.ok(!leaksInternal(message));
  }
  const source = await readFile(
    new URL("../lib/notes/note-errors.ts", import.meta.url),
    "utf8",
  );
  assert.match(source, /isApiError/);
  assert.match(source, /buildLoginUrl/);
  assert.match(source, /mapError/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/);
  assert.doesNotMatch(source, /console\.(log|info|warn|error)/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /window\.location/);
});
