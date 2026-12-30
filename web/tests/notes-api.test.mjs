import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { listNotes } from "../lib/api/notes.ts";
import { ApiError } from "../lib/api/errors.ts";
import { subscribeSessionExpired } from "../lib/auth/session-events.ts";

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
  const originalFetch = globalThis.fetch;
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

test("listNotes memanggil GET /api/v1/notes lewat klien terpusat dengan sesi aktif", async () => {
  const calls = [];
  const notes = await withFetch(
    async (url, init) => {
      calls.push({ url: String(url), init });
      return jsonResponse({ data: [NOTE], meta: { requestId: "req-1" } });
    },
    () => listNotes(),
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/notes");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.credentials, "include");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(calls[0].init.redirect, "manual");
  assert.equal(new Headers(calls[0].init.headers).get("accept"), "application/json");
  assert.deepEqual(notes, [NOTE]);
});

test("listNotes mengirim q setelah trim dan tidak mengirim q untuk input kosong atau spasi", async () => {
  const urls = [];
  const handler = async (url) => {
    urls.push(String(url));
    return jsonResponse({ data: [] });
  };

  await withFetch(handler, async () => {
    await listNotes({ q: "  halo dunia  " });
    await listNotes({ q: "   " });
    await listNotes({ q: "" });
    await listNotes();
  });

  assert.equal(urls[0], "/api/v1/notes?q=halo+dunia");
  assert.equal(urls[1], "/api/v1/notes");
  assert.equal(urls[2], "/api/v1/notes");
  assert.equal(urls[3], "/api/v1/notes");

  const parsed = new URL(urls[0], "https://app.example");
  assert.equal(parsed.pathname, "/api/v1/notes");
  assert.equal(parsed.searchParams.get("q"), "halo dunia");
});

test("listNotes mengembalikan seluruh item respons API tanpa filter client-side", async () => {
  const otherNote = {
    ...NOTE,
    id: "43",
    title: "Tidak mengandung kata kunci",
    content: "Isi lain",
  };
  const notes = await withFetch(
    async () => jsonResponse({ data: [NOTE, otherNote] }),
    () => listNotes({ q: "rencana" }),
  );

  assert.equal(notes.length, 2);
  assert.deepEqual(
    notes.map((note) => note.id),
    ["42", "43"],
  );
});

test("listNotes menolak payload respons tidak valid tanpa mengarang data", async () => {
  for (const payload of [
    null,
    "bukan array",
    [{ ...NOTE, id: 42 }],
    [{ ...NOTE, title: undefined }],
  ]) {
    await withFetch(
      async () => jsonResponse({ data: payload }),
      async () => {
        await assert.rejects(
          () => listNotes(),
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

test("listNotes 401 memicu event session-expired terpusat dan melempar ApiError 401", async () => {
  let expired = 0;
  const unsubscribe = subscribeSessionExpired(() => {
    expired += 1;
  });
  try {
    await withFetch(
      async () =>
        errorResponse(401, {
          code: "UNAUTHENTICATED",
          message: "Sesi tidak valid atau telah berakhir.",
          requestId: "req-401",
        }),
      async () => {
        await assert.rejects(
          () => listNotes(),
          (error) => {
            assert.ok(error instanceof ApiError);
            assert.equal(error.status, 401);
            assert.equal(error.code, "UNAUTHENTICATED");
            return true;
          },
        );
      },
    );
  } finally {
    unsubscribe();
  }
  assert.equal(expired, 1);
});

test("adapter catatan hanya memakai apiRequest dan tidak memanggil fetch mentah", async () => {
  const source = await readFile(
    new URL("../lib/api/notes.ts", import.meta.url),
    "utf8",
  );
  assert.match(source, /apiRequest/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/);
});
