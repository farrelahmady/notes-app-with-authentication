import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { ApiError } from "../lib/api/errors.ts";
import { listNotes } from "../lib/api/notes.ts";
import { createSessionExpiryController } from "../lib/auth/session-expiry.ts";
import { subscribeSessionExpired } from "../lib/auth/session-events.ts";
import { createNotesController } from "../lib/notes/notes-controller.ts";
import { mapNotesError } from "../lib/notes/notes-errors.ts";
import {
  countSearchCharacters,
  normalizeSearchQuery,
  validateSearchQuery,
} from "../lib/notes/search.ts";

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

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeNote(id, overrides = {}) {
  return {
    id: String(id),
    user_id: "7",
    title: `Catatan ${id}`,
    content: `Isi catatan ${id}`,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T03:04:05Z",
    ...overrides,
  };
}

test("validasi q: trim, q kosong tanpa filter, 100 karakter diterima, lebih dari 100 ditolak", () => {
  assert.equal(normalizeSearchQuery("  halo dunia  "), "halo dunia");
  assert.equal(normalizeSearchQuery("   "), "");
  assert.equal(normalizeSearchQuery("😀".repeat(100)), "😀".repeat(100));
  assert.equal(countSearchCharacters("😀".repeat(100)), 100);
  assert.equal(validateSearchQuery(""), null);
  assert.equal(validateSearchQuery("   "), null);
  assert.equal(validateSearchQuery("a".repeat(100)), null);
  assert.equal(validateSearchQuery(`  ${"a".repeat(100)}  `), null);
  assert.equal(validateSearchQuery("😀".repeat(100)), null);
  assert.match(validateSearchQuery("a".repeat(101)) ?? "", /100/);
  assert.match(validateSearchQuery(`  ${"a".repeat(101)}  `) ?? "", /100/);
  assert.match(validateSearchQuery("😀".repeat(101)) ?? "", /100/);
});

test("controller memuat data awal, merender hasil sukses, dan membedakan kosong vs hasil pencarian kosong", async () => {
  const calls = [];
  let responseNotes = [makeNote(1), makeNote(2)];
  const controller = createNotesController({
    fetchNotes: async ({ q }) => {
      calls.push(q);
      return q === "tidak-ada" ? [] : responseNotes;
    },
  });

  assert.equal(controller.getState().phase, "guard-check");
  assert.equal(controller.getState().notes.length, 0);

  await controller.activateUser("user-1");
  assert.deepEqual(calls, [undefined]);
  assert.equal(controller.getState().phase, "list");
  assert.equal(controller.getState().userId, "user-1");
  assert.deepEqual(
    controller.getState().notes.map((note) => note.id),
    ["1", "2"],
  );

  await controller.submitSearch("  tidak-ada  ");
  assert.deepEqual(calls, [undefined, "tidak-ada"]);
  assert.equal(controller.getState().phase, "search-empty");
  assert.equal(controller.getState().activeQuery, "tidak-ada");
  assert.equal(controller.getState().notes.length, 0);

  await controller.clearSearch();
  assert.deepEqual(calls, [undefined, "tidak-ada", undefined]);
  assert.equal(controller.getState().phase, "list");
  assert.equal(controller.getState().activeQuery, null);
  assert.equal(controller.getState().input, "");
  assert.equal(controller.getState().notes.length, 2);

  responseNotes = [];
  await controller.activateUser("user-1");
  assert.equal(controller.getState().phase, "empty");
  assert.equal(controller.getState().notes.length, 0);

  await controller.submitSearch("   ");
  assert.equal(calls.at(-1), undefined);
  assert.equal(controller.getState().phase, "empty");
});

test("submit pencarian mengirim q hasil trim dan tidak memfilter hasil API di client", async () => {
  const calls = [];
  const serverNotes = [makeNote(1, { title: "Tanpa kata kunci" })];
  const controller = createNotesController({
    fetchNotes: async ({ q }) => {
      calls.push(q);
      return serverNotes;
    },
  });

  await controller.activateUser("user-1");
  await controller.submitSearch("  rencana  ");
  assert.deepEqual(calls, [undefined, "rencana"]);
  assert.equal(controller.getState().activeQuery, "rencana");
  assert.equal(controller.getState().phase, "list");
  assert.deepEqual(controller.getState().notes, serverNotes);
});

test("q lebih dari 100 karakter ditolak dengan validasi inline tanpa mengirim permintaan", async () => {
  let calls = 0;
  const controller = createNotesController({
    fetchNotes: async () => {
      calls += 1;
      return [makeNote(1)];
    },
  });
  await controller.activateUser("user-1");
  assert.equal(calls, 1);

  await controller.submitSearch("x".repeat(101));
  assert.equal(calls, 1);
  assert.equal(controller.getState().phase, "list");
  assert.match(controller.getState().validationError ?? "", /100/);
  assert.equal(controller.getState().notes.length, 1);

  controller.setInput("x".repeat(100));
  assert.equal(controller.getState().validationError, null);
  await controller.submitSearch("x".repeat(100));
  assert.equal(calls, 2);

  // Validasi juga berjalan saat input berubah, tanpa menunggu submit.
  controller.setInput("x".repeat(101));
  assert.equal(controller.getState().input.length, 101);
  assert.match(controller.getState().validationError ?? "", /100/);
  controller.setInput("😀".repeat(100));
  assert.equal(controller.getState().input, "😀".repeat(100));
  assert.equal(controller.getState().validationError, null);
  controller.setInput("😀".repeat(101));
  assert.equal(controller.getState().input, "😀".repeat(101));
  assert.match(controller.getState().validationError ?? "", /100/);
});

test("state loading: aria-state bersih, submit ganda diabaikan, indikator hilang setelah respons", async () => {
  const first = deferred();
  const second = deferred();
  let calls = 0;
  const controller = createNotesController({
    fetchNotes: async () => {
      calls += 1;
      return calls === 1 ? first.promise : second.promise;
    },
  });

  const activation = controller.activateUser("user-1");
  assert.equal(controller.getState().phase, "loading");
  assert.equal(controller.getState().notes.length, 0);
  assert.equal(controller.getState().error, null);

  // Submit saat loading diabaikan dan tidak menambah request.
  await controller.submitSearch("halo");
  await controller.submitSearch("halo");
  assert.equal(calls, 1);

  first.resolve([makeNote(1)]);
  await activation;
  assert.equal(controller.getState().phase, "list");
  assert.equal(controller.getState().notes.length, 1);

  const searchPromise = controller.submitSearch("halo");
  assert.equal(controller.getState().phase, "loading");
  assert.equal(controller.getState().activeQuery, "halo");
  assert.equal(controller.getState().notes.length, 0);
  assert.equal(controller.getState().error, null);
  assert.equal(calls, 2);

  await controller.submitSearch("halo");
  await controller.submitSearch("lain");
  assert.equal(calls, 2);

  second.resolve([makeNote(2)]);
  await searchPromise;
  assert.equal(controller.getState().phase, "list");
  assert.equal(controller.getState().notes[0].id, "2");
});

test("error non-401 menampilkan pesan aman, mengosongkan daftar lama, dan retry memakai parameter terakhir", async () => {
  const calls = [];
  let mode = "success";
  const controller = createNotesController({
    fetchNotes: async ({ q }) => {
      calls.push(q);
      if (mode === "success") {
        return [makeNote(1)];
      }
      if (mode === "500") {
        throw new ApiError({
          status: 500,
          code: "INTERNAL_ERROR",
          message: "<html><body>stack trace internal secret.internal</body></html>",
          details: { secret: "bocor" },
          kind: "api",
        });
      }
      if (mode === "400") {
        throw new ApiError({
          status: 400,
          code: "VALIDATION_ERROR",
          message: "Input tidak valid.",
          details: { q: "Kata kunci tidak valid." },
          kind: "api",
        });
      }
      throw new ApiError({
        status: 0,
        code: "NETWORK_ERROR",
        message: "Tidak dapat terhubung ke server. Periksa koneksi Anda.",
        kind: "network",
      });
    },
  });

  await controller.activateUser("user-1");
  assert.equal(controller.getState().phase, "list");

  mode = "500";
  await controller.submitSearch("  halo  ");
  let state = controller.getState();
  assert.equal(state.phase, "error");
  assert.equal(state.notes.length, 0);
  assert.equal(state.error?.status, 500);
  assert.equal(state.error?.message, "Terjadi kesalahan pada server. Silakan coba lagi.");
  assert.doesNotMatch(state.error?.message ?? "", /<html>|secret\.internal|bocor/);
  assert.equal(state.error?.refocusSearch, false);
  assert.equal(state.activeQuery, "halo");

  mode = "success";
  const retryPromise = controller.retry();
  assert.equal(controller.getState().phase, "loading");
  assert.equal(calls.at(-1), "halo");
  await retryPromise;
  state = controller.getState();
  assert.equal(state.phase, "list");
  assert.equal(state.notes[0].id, "1");

  mode = "400";
  await controller.submitSearch("q salah");
  state = controller.getState();
  assert.equal(state.phase, "error");
  assert.equal(state.notes.length, 0);
  assert.equal(state.error?.message, "Data yang Anda masukkan belum valid. Periksa kembali isian formulir.");
  assert.equal(state.error?.fieldErrors?.q, "Kata kunci tidak valid.");
  assert.equal(state.error?.refocusSearch, true);
  assert.equal(state.error?.details, undefined);

  mode = "network";
  await controller.submitSearch("offline");
  state = controller.getState();
  assert.equal(state.phase, "error");
  assert.equal(state.notes.length, 0);
  assert.match(state.error?.message ?? "", /terhubung ke server/);
});

test("pemetaan error: 401 unauthorized, ABORTED diabaikan, error asing menjadi pesan umum", () => {
  assert.deepEqual(
    mapNotesError(
      new ApiError({
        status: 401,
        code: "UNAUTHENTICATED",
        message: "Authentication required",
        kind: "api",
      }),
    ),
    { kind: "unauthorized" },
  );
  assert.deepEqual(
    mapNotesError(
      new ApiError({
        status: 0,
        code: "ABORTED",
        message: "Permintaan dibatalkan.",
        kind: "network",
      }),
    ),
    { kind: "ignored" },
  );
  assert.deepEqual(mapNotesError(new Error("rahasia internal")), {
    kind: "error",
    error: {
      status: 0,
      code: "UNKNOWN_ERROR",
      message: "Permintaan tidak dapat diproses. Silakan coba lagi.",
      refocusSearch: false,
    },
  });
});

test("respons stale diabaikan saat pergantian pengguna dan saat clear search mengalahkan request lama", async () => {
  const userA = deferred();
  const userB = deferred();
  const firstSearch = deferred();
  const clearLoad = deferred();
  let call = 0;

  const controller = createNotesController({
    fetchNotes: async ({ q }) => {
      call += 1;
      if (call === 1) {
        return userA.promise;
      }
      if (call === 2) {
        return userB.promise;
      }
      if (call === 3) {
        assert.equal(q, "halo");
        return firstSearch.promise;
      }
      assert.equal(q, undefined);
      return clearLoad.promise;
    },
  });

  const activationA = controller.activateUser("user-a");
  const activationB = controller.activateUser("user-b");
  userB.resolve([makeNote(2, { title: "Milik B" })]);
  await activationB;
  assert.equal(controller.getState().userId, "user-b");
  assert.equal(controller.getState().notes[0].title, "Milik B");

  userA.resolve([makeNote(1, { title: "Milik A" })]);
  await activationA;
  assert.equal(controller.getState().userId, "user-b");
  assert.equal(controller.getState().notes[0].title, "Milik B");
  assert.ok(!JSON.stringify(controller.getState()).includes("Milik A"));

  const searchPromise = controller.submitSearch("halo");
  const clearPromise = controller.clearSearch();
  clearLoad.resolve([makeNote(3, { title: "Daftar lengkap B" })]);
  await clearPromise;
  assert.equal(controller.getState().phase, "list");
  assert.equal(controller.getState().notes[0].title, "Daftar lengkap B");

  firstSearch.resolve([makeNote(9, { title: "Hasil lama" })]);
  await searchPromise;
  assert.equal(controller.getState().notes.length, 1);
  assert.equal(controller.getState().notes[0].title, "Daftar lengkap B");
  assert.equal(controller.getState().activeQuery, null);
});

test("deactivate mereset daftar, q, error, loading, dan input saat logout", async () => {
  const controller = createNotesController({
    fetchNotes: async () => [makeNote(1)],
  });
  await controller.activateUser("user-1");
  controller.setInput("cari");
  await controller.submitSearch("cari");
  assert.equal(controller.getState().phase, "list");

  controller.deactivateUser();
  const state = controller.getState();
  assert.equal(state.phase, "guard-check");
  assert.equal(state.userId, null);
  assert.equal(state.input, "");
  assert.equal(state.activeQuery, null);
  assert.equal(state.lastQuery, null);
  assert.equal(state.notes.length, 0);
  assert.equal(state.error, null);
  assert.equal(state.validationError, null);
});

test("401 membersihkan state tanpa error generik, memicu session-expired, dan login ulang memuat data baru", async () => {
  let failWith401 = true;
  globalThis.fetch = async () => {
    if (failWith401) {
      return errorResponse(401, {
        code: "UNAUTHENTICATED",
        message: "Sesi tidak valid atau telah berakhir.",
        requestId: "req-401",
      });
    }
    return jsonResponse({ data: [makeNote(5, { title: "Data baru" })] });
  };

  let activeUser = true;
  const events = [];
  const redirects = [];
  const expiry = createSessionExpiryController({
    getCurrentPath: () => "/notes?q=lama",
    clearSession: () => {
      activeUser = false;
      events.push("clear");
    },
    redirect: (destination) => {
      events.push("redirect");
      redirects.push(destination);
    },
  });
  const unsubscribe = subscribeSessionExpired(() => {
    if (activeUser) {
      expiry.expire();
    }
  });

  const controller = createNotesController({
    fetchNotes: ({ q, signal }) => listNotes({ q, signal }),
  });

  try {
    await controller.activateUser("user-1");
    const state = controller.getState();
    assert.equal(state.phase, "unauthorized");
    assert.equal(state.notes.length, 0);
    assert.equal(state.activeQuery, null);
    assert.equal(state.lastQuery, null);
    assert.equal(state.error, null);
    assert.equal(state.input, "");
    assert.deepEqual(events, ["clear", "redirect"]);
    const destination = new URL(redirects[0], "https://app.example");
    assert.equal(destination.pathname, "/login");
    assert.equal(destination.searchParams.get("reason"), "session");
    assert.equal(destination.searchParams.get("next"), "/notes?q=lama");

    // Setelah kembali terautentikasi, halaman memuat ulang data pengguna aktif.
    failWith401 = false;
    await controller.activateUser("user-1");
    const reloaded = controller.getState();
    assert.equal(reloaded.phase, "list");
    assert.equal(reloaded.notes[0].title, "Data baru");
  } finally {
    unsubscribe();
  }
});
