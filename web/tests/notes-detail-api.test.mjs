import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  NOTES_OPERATIONS,
  deleteNote,
  getNote,
  isValidNoteId,
  parseNoteDeletePayload,
  parseNotePayload,
} from "../lib/api/notes.ts";
import { ApiError } from "../lib/api/errors.ts";
import { subscribeSessionExpired } from "../lib/auth/session-events.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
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

function errorResponse(status, error, headers = {}) {
  return jsonResponse({ error }, { status, headers });
}

async function withFetch(handler, callback) {
  globalThis.fetch = handler;
  try {
    return await callback();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const NOTE = {
  id: "42",
  user_id: "7",
  title: "Rencana minggu ini",
  content: "Belanja dan olahraga",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T03:04:05Z",
};

test("getNote memanggil GET /api/v1/notes/{id} lewat klien terpusat dan memparse Note ketat", async () => {
  assert.deepEqual(NOTES_OPERATIONS.getNote, {
    method: "GET",
    path: "/notes/{id}",
  });
  const calls = [];
  const note = await withFetch(
    async (url, init) => {
      calls.push({ url: String(url), init });
      return jsonResponse({ data: NOTE, meta: { requestId: "req-1" } });
    },
    () => getNote("42"),
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/notes/42");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.credentials, "include");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(calls[0].init.redirect, "manual");
  assert.equal(
    new Headers(calls[0].init.headers).get("accept"),
    "application/json",
  );
  assert.deepEqual(note, NOTE);

  for (const payload of [
    null,
    "bukan object",
    [],
    { ...NOTE, id: 42 },
    { ...NOTE, content: null },
    { ...NOTE, created_at: undefined },
  ]) {
    await withFetch(
      async () => jsonResponse({ data: payload }),
      async () => {
        await assert.rejects(
          () => getNote("42"),
          (error) => {
            assert.ok(error instanceof ApiError);
            assert.equal(error.status, 502);
            assert.equal(error.code, "INVALID_RESPONSE");
            return true;
          },
        );
      },
    );
  }
});

test("deleteNote memanggil DELETE /api/v1/notes/{id} dan memvalidasi id respons", async () => {
  assert.deepEqual(NOTES_OPERATIONS.deleteNote, {
    method: "DELETE",
    path: "/notes/{id}",
  });
  const calls = [];
  const result = await withFetch(
    async (url, init) => {
      calls.push({ url: String(url), init });
      return jsonResponse({ data: { id: "42" }, meta: { requestId: "req-2" } });
    },
    () => deleteNote("42"),
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/notes/42");
  assert.equal(calls[0].init.method, "DELETE");
  assert.equal(calls[0].init.credentials, "include");
  assert.equal(calls[0].init.cache, "no-store");
  assert.deepEqual(result, { id: "42" });

  for (const payload of [
    null,
    {},
    { id: "" },
    { id: 42 },
    { id: "43" },
    { id: "42", user_id: "7" },
  ]) {
    await withFetch(
      async () => jsonResponse({ data: payload }),
      async () => {
        if (payload && payload.id === "42" && payload.user_id === "7") {
          // additional properties tidak mengubah id yang valid; kontrak tetap
          // menerima bentuk data minimal yang memiliki id benar.
          const value = await deleteNote("42");
          assert.equal(value.id, "42");
          return;
        }
        await assert.rejects(
          () => deleteNote("42"),
          (error) => {
            assert.ok(error instanceof ApiError);
            assert.equal(error.status, 502);
            assert.equal(error.code, "INVALID_RESPONSE");
            return true;
          },
        );
      },
    );
  }
});

test("getNote/deleteNote menolak id tidak valid sebagai 404 generik tanpa request", async () => {
  assert.equal(isValidNoteId("42"), true);
  assert.equal(isValidNoteId("not-a-number"), false);
  assert.equal(isValidNoteId("1/2"), false);
  assert.equal(isValidNoteId(""), false);
  assert.equal(isValidNoteId(null), false);

  let fetches = 0;
  await withFetch(
    async () => {
      fetches += 1;
      return jsonResponse({ data: NOTE });
    },
    async () => {
      for (const id of ["new", "../42", "1/2", "42?x=1", "", "abc"]) {
        await assert.rejects(
          () => getNote(id),
          (error) => {
            assert.ok(error instanceof ApiError);
            assert.equal(error.status, 404);
            assert.equal(error.code, "NOT_FOUND");
            return true;
          },
        );
        await assert.rejects(
          () => deleteNote(id),
          (error) => {
            assert.ok(error instanceof ApiError);
            assert.equal(error.status, 404);
            assert.equal(error.code, "NOT_FOUND");
            return true;
          },
        );
      }
    },
  );
  assert.equal(fetches, 0);
});

test("getNote/deleteNote 404 melempar ApiError 404 dan 401 memicu event session-expired", async () => {
  let expired = 0;
  const unsubscribe = subscribeSessionExpired(() => {
    expired += 1;
  });
  try {
    await withFetch(
      async () =>
        errorResponse(404, {
          code: "NOT_FOUND",
          message: "Note not found",
          requestId: "req-404",
        }),
      async () => {
        for (const operation of [
          () => getNote("99"),
          () => deleteNote("99"),
        ]) {
          await assert.rejects(operation, (error) => {
            assert.ok(error instanceof ApiError);
            assert.equal(error.status, 404);
            assert.equal(error.code, "NOT_FOUND");
            return true;
          });
        }
      },
    );

    await withFetch(
      async () =>
        errorResponse(401, {
          code: "UNAUTHORIZED",
          message: "Authentication required",
          requestId: "req-401",
        }),
      async () => {
        await assert.rejects(() => getNote("42"), (error) => {
          assert.ok(error instanceof ApiError);
          assert.equal(error.status, 401);
          return true;
        });
        assert.equal(expired, 1);
        await assert.rejects(() => deleteNote("42"), (error) => {
          assert.ok(error instanceof ApiError);
          assert.equal(error.status, 401);
          return true;
        });
        assert.equal(expired, 2);
      },
    );
  } finally {
    unsubscribe();
  }
});

test("parser payload detail/delete menolak bentuk rusak", () => {
  assert.deepEqual(parseNotePayload(NOTE), NOTE);
  assert.equal(parseNotePayload({ ...NOTE, title: undefined }), null);
  assert.equal(parseNoteDeletePayload({ id: "42" }), "42");
  assert.equal(parseNoteDeletePayload({ id: " " }), null);
  assert.equal(parseNoteDeletePayload({ id: 42 }), null);
  assert.equal(parseNoteDeletePayload(null), null);
});

test("adapter catatan detail/delete hanya memakai apiRequest tanpa fetch mentah atau storage", async () => {
  const source = await readFile(
    new URL("../lib/api/notes.ts", import.meta.url),
    "utf8",
  );
  assert.match(source, /apiRequest/);
  assert.match(source, /getNote/);
  assert.match(source, /deleteNote/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/);
});
