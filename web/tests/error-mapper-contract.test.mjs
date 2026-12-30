import test from "node:test";
import assert from "node:assert/strict";

import {
  ERROR_FIELD_FALLBACKS,
  ERROR_MESSAGES,
  mapError,
  parseErrorEnvelope,
} from "../lib/errors.ts";
import { apiErrorFromResponse } from "../lib/api/errors.ts";

function mappedFromEnvelope(status, error) {
  const apiError = apiErrorFromResponse({
    status,
    bodyText: JSON.stringify({ error }),
    requestIdHeader: error.requestId ?? "req-test",
  });
  return {
    apiError,
    mapped: mapError(apiError.status, apiError.code, apiError.details, "generic"),
  };
}

test("mapper 400 VALIDATION_ERROR: details lengkap, tanpa details, body, contentType, dan id", () => {
  const complete = mapError(
    400,
    "VALIDATION_ERROR",
    {
      email: "Format email tidak valid.",
      password: "Kata sandi minimal 8 karakter.",
      title: "Judul wajib diisi.",
      content: "Isi wajib diisi.",
      q: "Pencarian maksimal 100 karakter.",
      body: "Body permintaan harus berupa objek JSON.",
      contentType: "Content-Type harus application/json.",
    },
    "generic",
  );
  assert.equal(complete.status, 400);
  assert.equal(complete.code, "VALIDATION_ERROR");
  assert.equal(complete.kind, "validation");
  assert.equal(complete.message, "Body permintaan harus berupa objek JSON.");
  assert.equal(complete.formError, "Body permintaan harus berupa objek JSON.");
  assert.equal(complete.fieldErrors.email, "Format email tidak valid.");
  assert.equal(complete.fieldErrors.password, "Kata sandi minimal 8 karakter.");
  assert.equal(complete.fieldErrors.title, "Judul wajib diisi.");
  assert.equal(complete.fieldErrors.content, "Isi wajib diisi.");
  assert.equal(complete.fieldErrors.q, "Pencarian maksimal 100 karakter.");
  assert.equal(complete.requiresRedirect, false);

  for (const details of [undefined, {}, null, "bukan-objek"]) {
    const withoutDetails = mapError(
      400,
      "VALIDATION_ERROR",
      details,
      "register",
    );
    assert.equal(withoutDetails.kind, "validation");
    assert.equal(withoutDetails.message, ERROR_MESSAGES.validation);
    assert.deepEqual(withoutDetails.fieldErrors, {});
  }

  const body = mapError(
    400,
    "VALIDATION_ERROR",
    { body: "Body permintaan wajib diisi." },
    "login",
  );
  assert.equal(body.message, "Body permintaan wajib diisi.");
  assert.equal(body.formError, "Body permintaan wajib diisi.");
  assert.deepEqual(body.fieldErrors, {});

  const contentType = mapError(
    400,
    "VALIDATION_ERROR",
    { contentType: "Content-Type harus application/json." },
    "note-create",
  );
  assert.equal(contentType.message, "Content-Type harus application/json.");
  assert.deepEqual(contentType.fieldErrors, {});

  const invalidId = mapError(
    400,
    "VALIDATION_ERROR",
    { id: "ID catatan tidak valid." },
    "note-detail",
  );
  assert.equal(invalidId.message, ERROR_MESSAGES.invalidNoteLink);
  assert.equal(invalidId.formError, ERROR_MESSAGES.invalidNoteLink);
  assert.deepEqual(invalidId.fieldErrors, {});
});

test("mapper 401 INVALID_CREDENTIALS dan UNAUTHENTICATED memetakan pesan serta redirect sesuai konteks", () => {
  const invalidCredentials = mapError(
    401,
    "INVALID_CREDENTIALS",
    undefined,
    "login",
  );
  assert.equal(invalidCredentials.kind, "unauthorized");
  assert.equal(invalidCredentials.message, "Email atau password salah.");
  assert.equal(invalidCredentials.formError, "Email atau password salah.");
  assert.equal(invalidCredentials.requiresRedirect, false);
  assert.equal(invalidCredentials.redirectToLogin, false);
  assert.equal(invalidCredentials.redirectReason, null);
  assert.deepEqual(invalidCredentials.fieldErrors, {});

  const protectedContexts = [
    "notes",
    "note-detail",
    "note-editor",
    "note-create",
    "protected",
    "generic",
  ];
  for (const context of protectedContexts) {
    const session = mapError(
      401,
      "UNAUTHENTICATED",
      undefined,
      context,
    );
    assert.equal(session.kind, "unauthorized", context);
    assert.equal(
      session.message,
      "Sesi tidak valid atau telah berakhir. Silakan masuk kembali.",
      context,
    );
    assert.equal(session.requiresRedirect, true, context);
    assert.equal(session.redirectToLogin, true, context);
    assert.equal(session.redirectReason, "session", context);
    assert.deepEqual(session.fieldErrors, {}, context);
  }

  for (const context of ["login", "register"]) {
    const authPage = mapError(401, "UNAUTHENTICATED", undefined, context);
    assert.equal(authPage.requiresRedirect, false, context);
    assert.equal(authPage.redirectReason, null, context);
    assert.equal(
      authPage.message,
      "Sesi tidak valid atau telah berakhir. Silakan masuk kembali.",
      context,
    );
  }
});

test("mapper 404 NOT_FOUND dan 409 EMAIL_ALREADY_EXISTS memakai pesan kanonik tanpa details", () => {
  const notFound = mapError(
    404,
    "NOT_FOUND",
    { owner: "user-lain", title: "Judul rahasia" },
    "note-detail",
  );
  assert.equal(notFound.kind, "not-found");
  assert.equal(notFound.message, "Catatan tidak ditemukan.");
  assert.equal(notFound.formError, "Catatan tidak ditemukan.");
  assert.deepEqual(notFound.fieldErrors, {});
  assert.equal(notFound.requiresRedirect, false);
  assert.ok(!JSON.stringify(notFound).includes("rahasia"));

  const conflict = mapError(
    409,
    "EMAIL_ALREADY_EXISTS",
    { internal: "constraint users_email_key" },
    "register",
  );
  assert.equal(conflict.kind, "conflict");
  assert.equal(conflict.message, "Email sudah terdaftar.");
  assert.equal(conflict.fieldErrors.email, "Email sudah terdaftar.");
  assert.equal(conflict.requiresRedirect, false);
  assert.ok(!JSON.stringify(conflict).includes("users_email_key"));
});

test("mapper fallback non-envelope dan status tak dikenal memakai pesan umum tanpa body mentah", () => {
  const nonEnvelopeBodies = [
    "<html><body>panic: secret.internal stack trace</body></html>",
    "SQLSTATE 23505 relation users_email_key",
    '{"message":"bukan envelope","errorCode":"E_INTERNAL"}',
    '{"error":{"code":"VALIDATION_ERROR","message":"Input","details":{"email":42}}}',
    '{"error":{"code":"VALIDATION_ERROR","message":"Input"},"extra":true}',
  ];
  for (const bodyText of nonEnvelopeBodies) {
    const apiError = apiErrorFromResponse({
      status: 400,
      bodyText,
      requestIdHeader: "req-non-envelope",
    });
    assert.equal(apiError.hasEnvelope, false, bodyText);
    assert.equal(apiError.code, "REQUEST_FAILED", bodyText);
    assert.equal(apiError.details, undefined, bodyText);
    assert.equal(apiError.message, ERROR_MESSAGES.generic, bodyText);
    assert.ok(!apiError.message.includes("secret.internal"), bodyText);

    const mapped = mapError(
      apiError.status,
      apiError.code,
      apiError.details,
      "login",
    );
    assert.equal(mapped.kind, "unknown", bodyText);
    assert.equal(mapped.message, ERROR_MESSAGES.generic, bodyText);
    assert.equal(mapped.requiresRedirect, false, bodyText);
    assert.deepEqual(mapped.fieldErrors, {}, bodyText);
    assert.ok(!JSON.stringify(mapped).includes("secret.internal"), bodyText);
  }

  for (const status of [400, 404, 409]) {
    const apiError = apiErrorFromResponse({
      status,
      bodyText: "service unavailable",
    });
    const mapped = mapError(apiError.status, apiError.code, undefined, "notes");
    assert.equal(mapped.kind, "unknown", `status ${status}`);
    assert.equal(mapped.message, ERROR_MESSAGES.generic, `status ${status}`);
    assert.equal(mapped.requiresRedirect, false, `status ${status}`);
  }

  const nonEnvelopeUnauthorized = apiErrorFromResponse({
    status: 401,
    bodyText: "service unavailable",
  });
  const mappedUnauthorized = mapError(
    nonEnvelopeUnauthorized.status,
    nonEnvelopeUnauthorized.code,
    undefined,
    "notes",
  );
  assert.equal(mappedUnauthorized.kind, "unauthorized");
  assert.equal(mappedUnauthorized.message, ERROR_MESSAGES.sessionExpired);
  assert.equal(mappedUnauthorized.requiresRedirect, true);

  for (const status of [418, 422, 599]) {
    const { apiError, mapped } = mappedFromEnvelope(status, {
      code: "TEAPOT",
      message: "Pesan server tidak dikenal.",
      requestId: "req-unknown",
    });
    assert.equal(parseErrorEnvelope({ error: { code: "TEAPOT", message: "Pesan" } })?.error.code, "TEAPOT");
    assert.equal(apiError.hasEnvelope, true);
    assert.equal(mapped.kind, "unknown");
    assert.equal(mapped.message, ERROR_MESSAGES.generic);
    assert.equal(mapped.status, status);
    assert.equal(mapped.formError, ERROR_MESSAGES.generic);
  }
});

test("mapper menolak detail internal dan tidak menyimpan details non-validasi", () => {
  const unsafe400 = mapError(
    400,
    "VALIDATION_ERROR",
    {
      email: "SELECT * FROM users",
      password: "panic: runtime error: index out of range",
      title: "/workspace/api/internal/notes/handler.go:42",
      content: '{"details":{"sql":"DELETE FROM notes"}}',
      body: "SQLSTATE 23505 relation users_email_key",
      contentType: "goroutine 1 [running] C:\\workspace\\api\\main.go:12",
      unknown: "secret.internal token=abc",
    },
    "generic",
  );
  assert.equal(unsafe400.fieldErrors.email, ERROR_FIELD_FALLBACKS.email);
  assert.equal(unsafe400.fieldErrors.password, ERROR_FIELD_FALLBACKS.password);
  assert.equal(unsafe400.fieldErrors.title, ERROR_FIELD_FALLBACKS.title);
  assert.equal(unsafe400.fieldErrors.content, ERROR_FIELD_FALLBACKS.content);
  assert.equal(unsafe400.fieldErrors.unknown, undefined);
  assert.equal(unsafe400.message, ERROR_MESSAGES.validation);
  const serialized = JSON.stringify(unsafe400);
  for (const marker of [
    "SELECT * FROM users",
    "panic",
    "handler.go",
    "DELETE FROM notes",
    "SQLSTATE",
    "goroutine",
    "secret.internal",
  ]) {
    assert.ok(!serialized.includes(marker), marker);
  }

  const api404 = apiErrorFromResponse({
    status: 404,
    bodyText: JSON.stringify({
      error: {
        code: "NOT_FOUND",
        message: "<html>stack trace secret.internal</html>",
        details: {
          owner: "user-2",
          title: "Judul rahasia pengguna lain",
          sql: "SELECT id FROM notes",
        },
        requestId: "req-404",
      },
    }),
  });
  assert.equal(api404.hasEnvelope, true);
  assert.equal(api404.details, undefined);
  assert.ok(!api404.message.includes("secret.internal"));
  const mapped404 = mapError(
    api404.status,
    api404.code,
    api404.details,
    "note-detail",
  );
  assert.equal(mapped404.message, "Catatan tidak ditemukan.");
  assert.deepEqual(mapped404.fieldErrors, {});
  assert.ok(!JSON.stringify(mapped404).includes("secret.internal"));
  assert.ok(!JSON.stringify(mapped404).includes("Judul rahasia"));
});
