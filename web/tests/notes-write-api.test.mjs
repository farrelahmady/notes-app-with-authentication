import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  NOTES_OPERATIONS,
  createNote,
  updateNote,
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

test("createNote memanggil POST /api/v1/notes lewat klien terpusat dan memparse Note ketat", async () => {
  assert.deepEqual(NOTES_OPERATIONS.createNote, {
    method: "POST",
    path: "/notes",
  });
  const calls = [];
  const note = await withFetch(
    async (url, init) => {
      calls.push({ url: String(url), init });
      return jsonResponse(
        { data: NOTE, meta: { requestId: "req-create" } },
        { status: 201 },
      );
    },
    () =>
      createNote({
        title: "Rencana minggu ini",
        content: "Belanja dan olahraga",
      }),
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/notes");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.credentials, "include");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(calls[0].init.redirect, "manual");
  const headers = new Headers(calls[0].init.headers);
  assert.equal(headers.get("accept"), "application/json");
  assert.equal(headers.get("content-type"), "application/json");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    title: "Rencana minggu ini",
    content: "Belanja dan olahraga",
  });
  assert.deepEqual(note, NOTE);

  for (const payload of [
    null,
    "bukan object",
    [],
    { ...NOTE, id: 42 },
    { ...NOTE, content: null },
    { ...NOTE, updated_at: undefined },
  ]) {
    await withFetch(
      async () => jsonResponse({ data: payload }, { status: 201 }),
      async () => {
        await assert.rejects(
          () => createNote({ title: "Judul", content: "" }),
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

test("updateNote memanggil PUT /api/v1/notes/{id}, mengirim payload tulis, dan memvalidasi id respons", async () => {
  assert.deepEqual(NOTES_OPERATIONS.updateNote, {
    method: "PUT",
    path: "/notes/{id}",
  });
  const updated = {
    ...NOTE,
    title: "Rencana baru",
    content: "Isi baru",
    updated_at: "2026-01-03T00:00:00Z",
  };
  const calls = [];
  const note = await withFetch(
    async (url, init) => {
      calls.push({ url: String(url), init });
      return jsonResponse({ data: updated, meta: { requestId: "req-update" } });
    },
    () => updateNote("42", { title: "Rencana baru", content: "Isi baru" }),
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/notes/42");
  assert.equal(calls[0].init.method, "PUT");
  assert.equal(calls[0].init.credentials, "include");
  assert.equal(calls[0].init.cache, "no-store");
  const headers = new Headers(calls[0].init.headers);
  assert.equal(headers.get("content-type"), "application/json");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    title: "Rencana baru",
    content: "Isi baru",
  });
  assert.deepEqual(note, updated);

  for (const payload of [
    null,
    { ...NOTE, id: "43" },
    { ...NOTE, title: undefined },
    [],
  ]) {
    await withFetch(
      async () => jsonResponse({ data: payload }),
      async () => {
        await assert.rejects(
          () => updateNote("42", { title: "Judul", content: "" }),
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

test("updateNote menolak id tidak valid sebagai 404 generik tanpa request", async () => {
  let fetches = 0;
  await withFetch(
    async () => {
      fetches += 1;
      return jsonResponse({ data: NOTE });
    },
    async () => {
      for (const id of ["new", "../42", "1/2", "42?x=1", "", "abc"]) {
        await assert.rejects(
          () => updateNote(id, { title: "Judul", content: "" }),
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

test("createNote/updateNote meneruskan 400/404 dan 401 memicu event session-expired", async () => {
  let expired = 0;
  const unsubscribe = subscribeSessionExpired(() => {
    expired += 1;
  });
  try {
    await withFetch(
      async () =>
        errorResponse(400, {
          code: "VALIDATION_ERROR",
          message: "Permintaan tidak valid.",
          details: [{ field: "title", code: "required", message: "Wajib." }],
          requestId: "req-400",
        }),
      async () => {
        await assert.rejects(
          () => createNote({ title: "", content: "" }),
          (error) => {
            assert.ok(error instanceof ApiError);
            assert.equal(error.status, 400);
            assert.equal(error.code, "VALIDATION_ERROR");
            assert.deepEqual(error.details, [
              { field: "title", code: "required", message: "Wajib." },
            ]);
            return true;
          },
        );
      },
    );

    await withFetch(
      async () =>
        errorResponse(404, {
          code: "NOT_FOUND",
          message: "Note not found",
          requestId: "req-404",
        }),
      async () => {
        await assert.rejects(
          () => updateNote("99", { title: "Judul", content: "" }),
          (error) => {
            assert.ok(error instanceof ApiError);
            assert.equal(error.status, 404);
            assert.equal(error.code, "NOT_FOUND");
            return true;
          },
        );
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
        await assert.rejects(
          () => createNote({ title: "Judul", content: "" }),
          (error) => {
            assert.ok(error instanceof ApiError);
            assert.equal(error.status, 401);
            return true;
          },
        );
        assert.equal(expired, 1);
        await assert.rejects(
          () => updateNote("42", { title: "Judul", content: "" }),
          (error) => {
            assert.ok(error instanceof ApiError);
            assert.equal(error.status, 401);
            return true;
          },
        );
        assert.equal(expired, 2);
      },
    );
  } finally {
    unsubscribe();
  }
});

test("adapter tulis catatan hanya memakai apiRequest tanpa fetch mentah atau storage", async () => {
  const source = await readFile(
    new URL("../lib/api/notes.ts", import.meta.url),
    "utf8",
  );
  assert.match(source, /apiRequest/);
  assert.match(source, /createNote/);
  assert.match(source, /updateNote/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/);
});
