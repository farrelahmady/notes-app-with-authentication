import test from "node:test";
import assert from "node:assert/strict";

import {
  ERROR_FIELD_FALLBACKS,
  ERROR_MESSAGES,
  mapError,
  parseErrorEnvelope,
} from "../lib/errors.ts";
import { ApiError, apiErrorFromResponse } from "../lib/api/errors.ts";
import { mapLoginError } from "../lib/auth/login-flow.ts";
import { mapRegisterError } from "../lib/auth/register-flow.ts";
import { mapNoteError } from "../lib/notes/note-errors.ts";
import { mapNotesError } from "../lib/notes/notes-errors.ts";

test("parseErrorEnvelope menerima hanya amplop error ketat dengan details map string", () => {
  const valid = parseErrorEnvelope({
    error: {
      code: "VALIDATION_ERROR",
      message: "Input tidak valid.",
      details: { email: "Format email tidak valid." },
      requestId: "req-1",
    },
  });
  assert.deepEqual(valid, {
    error: {
      code: "VALIDATION_ERROR",
      message: "Input tidak valid.",
      details: { email: "Format email tidak valid." },
      requestId: "req-1",
    },
  });

  const invalidPayloads = [
    null,
    "text",
    [],
    { data: {} },
    { error: {}, extra: true },
    { error: { code: "VALIDATION_ERROR" } },
    { error: { message: "Hanya pesan" } },
    { error: { code: " ", message: "Input" } },
    { error: { code: "VALIDATION_ERROR", message: "" } },
    { error: { code: "VALIDATION_ERROR", message: "Input", unknown: 1 } },
    {
      error: {
        code: "VALIDATION_ERROR",
        message: "Input",
        details: [{ field: "email" }],
      },
    },
    {
      error: {
        code: "VALIDATION_ERROR",
        message: "Input",
        details: { email: 42 },
      },
    },
    {
      error: {
        code: "VALIDATION_ERROR",
        message: "Input",
        details: { email: "  " },
      },
    },
    {
      error: {
        code: "VALIDATION_ERROR",
        message: "Input",
        requestId: 12,
      },
    },
  ];
  for (const payload of invalidPayloads) {
    assert.equal(parseErrorEnvelope(payload), null, JSON.stringify(payload));
  }
});

test("mapError 400 VALIDATION_ERROR memetakan field dikenal, form-level, dan id dengan aman", () => {
  const auth = mapError(
    400,
    "VALIDATION_ERROR",
    {
      email: "Format email tidak valid.",
      password: "Kata sandi minimal 8 karakter.",
      unknown: "secret.internal",
    },
    "login",
  );
  assert.equal(auth.kind, "validation");
  assert.equal(auth.message, ERROR_MESSAGES.validation);
  assert.equal(auth.fieldErrors.email, "Format email tidak valid.");
  assert.equal(auth.fieldErrors.password, "Kata sandi minimal 8 karakter.");
  assert.equal(auth.fieldErrors.unknown, undefined);
  assert.ok(!JSON.stringify(auth).includes("secret.internal"));

  const formLevel = mapError(
    400,
    "VALIDATION_ERROR",
    { body: "Body permintaan harus berupa objek JSON." },
    "note-editor",
  );
  assert.deepEqual(formLevel.fieldErrors, {});
  assert.equal(
    formLevel.message,
    "Body permintaan harus berupa objek JSON.",
  );

  const contentType = mapError(
    400,
    "VALIDATION_ERROR",
    { contentType: "Content-Type harus application/json." },
    "login",
  );
  assert.equal(
    contentType.message,
    "Content-Type harus application/json.",
  );

  const invalidLink = mapError(
    400,
    "VALIDATION_ERROR",
    { id: "ID catatan tidak valid." },
    "note-detail",
  );
  assert.equal(invalidLink.message, ERROR_MESSAGES.invalidNoteLink);
  assert.deepEqual(invalidLink.fieldErrors, {});

  const unsafe = mapError(
    400,
    "VALIDATION_ERROR",
    {
      title: "<script>alert(1)</script>",
      content: "SELECT * FROM notes",
      q: "C:\\workspace\\api\\internal\\notes\\handler.go",
    },
    "note-editor",
  );
  assert.equal(unsafe.fieldErrors.title, ERROR_FIELD_FALLBACKS.title);
  assert.ok(!JSON.stringify(unsafe).includes("<script>"));
  assert.ok(!JSON.stringify(unsafe).includes("SELECT"));
  assert.ok(!JSON.stringify(unsafe).includes("handler.go"));

  const invalidDetails = mapError(
    400,
    "VALIDATION_ERROR",
    [{ field: "email" }],
    "login",
  );
  assert.deepEqual(invalidDetails.fieldErrors, {});
  assert.equal(invalidDetails.message, ERROR_MESSAGES.validation);
});

test("mapError memetakan 401, 404, 409, 5xx, dan fallback non-envelope sesuai kontrak", () => {
  const credentials = mapError(
    401,
    "INVALID_CREDENTIALS",
    undefined,
    "login",
  );
  assert.equal(credentials.message, "Email atau password salah.");
  assert.equal(credentials.requiresRedirect, false);
  assert.equal(credentials.redirectReason, null);

  const session = mapError(
    401,
    "UNAUTHENTICATED",
    undefined,
    "notes",
  );
  assert.equal(
    session.message,
    "Sesi tidak valid atau telah berakhir. Silakan masuk kembali.",
  );
  assert.equal(session.requiresRedirect, true);
  assert.equal(session.redirectToLogin, true);
  assert.equal(session.redirectReason, "session");

  const loginUnauthenticated = mapError(
    401,
    "UNAUTHENTICATED",
    undefined,
    "login",
  );
  assert.equal(loginUnauthenticated.requiresRedirect, false);

  const notFound = mapError(404, "NOT_FOUND", undefined, "note-detail");
  assert.equal(notFound.kind, "not-found");
  assert.equal(notFound.message, "Catatan tidak ditemukan.");
  assert.deepEqual(notFound.fieldErrors, {});

  const conflict = mapError(
    409,
    "EMAIL_ALREADY_EXISTS",
    undefined,
    "register",
  );
  assert.equal(conflict.kind, "conflict");
  assert.equal(conflict.message, "Email sudah terdaftar.");
  assert.equal(conflict.fieldErrors.email, "Email sudah terdaftar.");

  const server = mapError(500, "INTERNAL_ERROR", undefined, "notes");
  assert.equal(server.kind, "server");
  assert.equal(server.message, ERROR_MESSAGES.server);

  const unknownStatus = mapError(418, "TEAPOT", undefined, "generic");
  assert.equal(unknownStatus.kind, "unknown");
  assert.equal(unknownStatus.message, ERROR_MESSAGES.generic);

  const nonEnvelope = apiErrorFromResponse({
    status: 400,
    bodyText: "<html>secret.internal stack trace</html>",
  });
  const mappedNonEnvelope = mapError(
    nonEnvelope.status,
    nonEnvelope.code,
    nonEnvelope.details,
    "login",
  );
  assert.equal(nonEnvelope.hasEnvelope, false);
  assert.equal(nonEnvelope.details, undefined);
  assert.equal(mappedNonEnvelope.message, ERROR_MESSAGES.generic);
  assert.ok(!mappedNonEnvelope.message.includes("secret.internal"));
});

test("mapper domain memakai mapError terpusat untuk login, register, daftar, dan catatan", () => {
  assert.equal(
    mapLoginError(
      new ApiError({
        status: 401,
        code: "INVALID_CREDENTIALS",
        message: "raw",
        kind: "api",
      }),
    ).formError,
    "Email atau password salah.",
  );

  const registerConflict = mapRegisterError(
    apiErrorFromResponse({
      status: 409,
      bodyText:
        '{"error":{"code":"EMAIL_ALREADY_EXISTS","message":"raw","requestId":"req"}}',
    }),
  );
  assert.equal(registerConflict.formError, "Email sudah terdaftar.");
  assert.equal(registerConflict.fieldErrors.email, "Email sudah terdaftar.");

  const notesBadRequest = mapNotesError(
    apiErrorFromResponse({
      status: 400,
      bodyText:
        '{"error":{"code":"VALIDATION_ERROR","message":"raw","details":{"q":"Pencarian maksimal 100 karakter."}}}',
    }),
  );
  assert.equal(notesBadRequest.kind, "error");
  assert.equal(
    notesBadRequest.error.fieldErrors?.q,
    "Pencarian maksimal 100 karakter.",
  );

  const noteNotFound = mapNoteError(
    apiErrorFromResponse({
      status: 404,
      bodyText:
        '{"error":{"code":"NOT_FOUND","message":"secret.internal","details":{"owner":"x"}}}',
    }),
  );
  assert.equal(noteNotFound.kind, "not-found");
  assert.equal(noteNotFound.message, "Catatan tidak ditemukan.");
  assert.ok(!JSON.stringify(noteNotFound).includes("secret.internal"));
});
