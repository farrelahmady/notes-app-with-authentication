import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { NoteDetailView } = await import(
  "../components/notes/NoteDetailView.tsx"
);
const { ConfirmDeleteDialog } = await import(
  "../components/notes/ConfirmDeleteDialog.tsx"
);
const { NoteCard } = await import("../components/notes/NoteCard.tsx");
const { NotesGrid } = await import("../components/notes/NotesGrid.tsx");
const { NotesResultsRegion } = await import(
  "../components/notes/NotesResultsRegion.tsx"
);
const { SessionProvider } = await import(
  "../components/auth/SessionProvider.tsx"
);
const { default: NoteDetailPage } = await import(
  "../app/(protected)/notes/[id]/page.tsx"
);
const { createNoteDetailController } = await import(
  "../lib/notes/note-detail-controller.ts"
);
const {
  createInitialNoteDetailState,
  noteDetailReducer,
} = await import("../lib/notes/note-detail-state.ts");
const { mapNoteError } = await import("../lib/notes/note-errors.ts");
const {
  DIALOG_FOCUSABLE_SELECTOR,
  resolveDialogKeyAction,
} = await import("../lib/notes/dialog-focus.ts");
const {
  buildNoteDetailHref,
  buildNoteEditHref,
  buildNotesListHref,
  completeNoteDeleteNavigation,
  subscribeNotesListInvalidated,
} = await import("../lib/notes/notes-revalidation.ts");
const { createSessionExpiryController } = await import(
  "../lib/auth/session-expiry.ts"
);
const { subscribeSessionExpired } = await import(
  "../lib/auth/session-events.ts"
);
const { ApiError } = await import("../lib/api/errors.ts");
const { getNote, deleteNote } = await import("../lib/api/notes.ts");
const {
  createInitialNotesState,
  notesReducer,
} = await import("../lib/notes/notes-state.ts");

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete globalThis.__authTestRequestHeaders;
  delete globalThis.__authTestNavigations;
  delete globalThis.__authTestPathname;
  delete globalThis.__authTestSearch;
  globalThis.__authTestRefreshes = 0;
});

const USER = {
  id: "user-1",
  email: "pemilik@example.test",
};

const NOTE = {
  id: "42",
  user_id: USER.id,
  title: "Rencana minggu ini",
  content: "Baris pertama\nBaris kedua dengan teks panjang.",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T03:04:05Z",
};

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

function makeNote(overrides = {}) {
  return { ...NOTE, ...overrides };
}

function loadingDetailState(noteId = "42") {
  let state = createInitialNoteDetailState(noteId, USER.id);
  state = noteDetailReducer(state, {
    type: "LOAD_START",
    requestId: 1,
  });
  return state;
}

function detailState(note = NOTE) {
  return noteDetailReducer(loadingDetailState(note.id), {
    type: "LOAD_SUCCESS",
    requestId: 1,
    note,
  });
}

function errorState(error, noteId = "42") {
  return noteDetailReducer(loadingDetailState(noteId), {
    type: "LOAD_ERROR",
    requestId: 1,
    error,
  });
}

function notFoundState(noteId = "42") {
  return noteDetailReducer(loadingDetailState(noteId), {
    type: "LOAD_NOT_FOUND",
    requestId: 1,
  });
}

function render(Component, props) {
  return renderToStaticMarkup(React.createElement(Component, props));
}

test("controller memuat detail: loading sebelum respons, GET terautentikasi, lalu state detail dari server", async () => {
  const gate = deferred();
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return gate.promise;
  };
  const controller = createNoteDetailController({
    noteId: "42",
    fetchNote: ({ id, signal }) => getNote(id, { signal }),
    deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
    getNextPath: () => "/notes/42?q=halo",
  });

  assert.equal(controller.getState().phase, "guard-check");
  const activation = controller.activateUser(USER.id);
  assert.equal(controller.getState().phase, "loading");
  assert.equal(controller.getState().note, null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/notes/42");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.credentials, "include");
  assert.equal(calls[0].init.cache, "no-store");

  const loadingMarkup = render(NoteDetailView, {
    state: controller.getState(),
  });
  assert.match(loadingMarkup, /role="status"/);
  assert.match(loadingMarkup, /Memuat catatan\.\.\./);
  assert.match(loadingMarkup, /aria-busy="true"/);
  assert.match(loadingMarkup, /aria-hidden="true"/);
  assert.ok(!loadingMarkup.includes(NOTE.title));
  assert.doesNotMatch(loadingMarkup, /Ubah|Hapus|role="alert"/);

  gate.resolve(jsonResponse({ data: NOTE, meta: { requestId: "req-1" } }));
  await activation;
  const state = controller.getState();
  assert.equal(state.phase, "detail");
  assert.deepEqual(state.note, NOTE);

  const detailMarkup = render(NoteDetailView, {
    state,
    listHref: "/notes?q=halo",
    query: "halo",
    onRetry: () => {},
    onOpenDelete: () => {},
  });
  assert.match(detailMarkup, /<h1[^>]*>Rencana minggu ini<\/h1>/);
  assert.match(detailMarkup, /Baris pertama/);
  assert.match(detailMarkup, /Baris kedua dengan teks panjang\./);
  assert.match(
    detailMarkup,
    /<time dateTime="2026-01-01T00:00:00Z">/,
  );
  assert.match(
    detailMarkup,
    /<time dateTime="2026-01-02T03:04:05Z">/,
  );
  assert.match(detailMarkup, /Dibuat/);
  assert.match(detailMarkup, /Diperbarui/);
  assert.match(detailMarkup, /href="\/notes\/42\/edit\?q=halo"[^>]*>Ubah<\/a>/);
  assert.match(detailMarkup, /<button[^>]*type="button"[^>]*>Hapus<\/button>/);
  assert.match(detailMarkup, /href="\/notes\?q=halo"[^>]*>Kembali ke daftar<\/a>/);
  assert.match(detailMarkup, /min-h-\[44px\]/);
  assert.match(detailMarkup, /focus-visible:ring-2/);
  assert.match(detailMarkup, /min-w-0/);
  assert.doesNotMatch(detailMarkup, /role="dialog"|localStorage|sessionStorage/);
});

test("controller 404 generik: data dan error dibersihkan, markup identik tanpa aksi atau detail server", async () => {
  const states = [];
  for (const payload of [
    { code: "NOT_FOUND", message: "Note not found" },
    {
      code: "NOT_FOUND",
      message: "<html>secret.internal pemilik lain</html>",
      details: { owner: "user-2", title: "Judul rahasia" },
    },
  ]) {
    globalThis.fetch = async () =>
      errorResponse(404, payload, { "x-request-id": "req-404" });
    const controller = createNoteDetailController({
      noteId: "42",
      fetchNote: ({ id, signal }) => getNote(id, { signal }),
      deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
    });
    await controller.activateUser(USER.id);
    const state = controller.getState();
    assert.equal(state.phase, "not-found");
    assert.equal(state.note, null);
    assert.equal(state.error, null);
    assert.equal(state.deleteError, null);
    states.push(state);
  }

  let invalidIdFetches = 0;
  globalThis.fetch = async () => {
    invalidIdFetches += 1;
    return jsonResponse({ data: NOTE });
  };
  const invalidController = createNoteDetailController({
    noteId: "bukan-angka",
    fetchNote: ({ id, signal }) => getNote(id, { signal }),
    deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
  });
  await invalidController.activateUser(USER.id);
  assert.equal(invalidController.getState().phase, "error");
  assert.equal(invalidController.getState().error?.message, "Tautan catatan tidak valid.");
  assert.equal(invalidIdFetches, 0);

  const markupA = render(NoteDetailView, {
    state: states[0],
    listHref: "/notes?q=cari",
  });
  const markupB = render(NoteDetailView, {
    state: states[1],
    listHref: "/notes?q=cari",
  });
  assert.equal(markupA, markupB);
  assert.match(markupA, /Catatan tidak ditemukan/);
  assert.match(markupA, /href="\/notes\?q=cari"[^>]*>Kembali ke daftar catatan<\/a>/);
  assert.doesNotMatch(markupA, /Ubah|Hapus|<button|<form/);
  assert.doesNotMatch(markupA, /<time\b|Dibuat|Diperbarui|user_id|pemilik/i);
  assert.doesNotMatch(
    markupA,
    /Rencana minggu ini|Baris pertama|secret\.internal|Judul rahasia|<html/i,
  );
  assert.doesNotMatch(markupA, /role="alert"/);
});

test("401 halaman detail memicu session-expired dan redirect login dengan path saat ini", async () => {
  globalThis.fetch = async () =>
    errorResponse(401, {
      code: "UNAUTHENTICATED",
      message: "Authentication required",
      requestId: "req-401",
    });

  let activeUser = true;
  const events = [];
  const redirects = [];
  const expiry = createSessionExpiryController({
    getCurrentPath: () => "/notes/42?q=halo",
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
  try {
    const controller = createNoteDetailController({
      noteId: "42",
      fetchNote: ({ id, signal }) => getNote(id, { signal }),
      deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
      getNextPath: () => "/notes/42?q=halo",
    });
    await controller.activateUser(USER.id);
    const state = controller.getState();
    assert.equal(state.phase, "unauthorized");
    assert.equal(state.note, null);
    assert.equal(state.error?.kind, "unauthorized");
    assert.equal(
      state.error?.loginUrl,
      "/login?next=%2Fnotes%2F42%3Fq%3Dhalo&reason=session",
    );
    assert.deepEqual(events, ["clear", "redirect"]);
    const destination = new URL(redirects[0], "https://app.example");
    assert.equal(destination.pathname, "/login");
    assert.equal(destination.searchParams.get("reason"), "session");
    assert.equal(destination.searchParams.get("next"), "/notes/42?q=halo");
    assert.equal(render(NoteDetailView, { state }), "");
  } finally {
    unsubscribe();
  }
});

test("5xx dan jaringan menampilkan ErrorState aman dengan Coba lagi; retry berhasil tanpa retry otomatis", async () => {
  let mode = "500";
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (mode === "500") {
      return errorResponse(500, {
        code: "INTERNAL_ERROR",
        message: "<html>stack trace secret.internal</html>",
        details: { secret: "bocor" },
        requestId: "req-500",
      });
    }
    if (mode === "network") {
      throw new TypeError("fetch gagal secret.internal");
    }
    return jsonResponse({ data: NOTE });
  };
  const controller = createNoteDetailController({
    noteId: "42",
    fetchNote: ({ id, signal }) => getNote(id, { signal }),
    deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
  });

  await controller.activateUser(USER.id);
  assert.equal(calls, 1);
  let state = controller.getState();
  assert.equal(state.phase, "error");
  assert.equal(state.note, null);
  assert.equal(state.error?.kind, "server");
  assert.equal(state.error?.retryable, true);
  assert.doesNotMatch(state.error.message, /secret\.internal|<html|bocor/i);

  const errorMarkup = render(NoteDetailView, {
    state,
    listHref: "/notes?q=halo",
    onRetry: () => {},
  });
  assert.match(errorMarkup, /role="alert"/);
  assert.match(errorMarkup, /Gagal memuat catatan/);
  assert.match(errorMarkup, /Coba lagi/);
  assert.match(errorMarkup, /Kembali ke daftar/);
  assert.match(errorMarkup, /href="\/notes\?q=halo"/);
  assert.doesNotMatch(errorMarkup, /Rencana minggu ini|Ubah|Hapus/);
  assert.doesNotMatch(errorMarkup, /secret\.internal|<html|bocor/i);
  assert.equal(calls, 1, "tidak boleh retry otomatis");

  mode = "network";
  await controller.retry();
  state = controller.getState();
  assert.equal(state.phase, "error");
  assert.equal(state.error?.kind, "network");
  assert.equal(state.error?.retryable, true);
  assert.doesNotMatch(state.error.message, /secret\.internal/);
  const networkMarkup = render(NoteDetailView, {
    state,
    onRetry: () => {},
  });
  assert.match(networkMarkup, /Coba lagi/);
  assert.match(networkMarkup, /terhubung ke server/);

  mode = "success";
  await controller.retry();
  state = controller.getState();
  assert.equal(state.phase, "detail");
  assert.equal(state.note?.id, "42");
  assert.equal(calls, 3);
});

test("delete tidak dikirim sebelum konfirmasi; single-flight, cancel/error tidak menganggap terhapus", async () => {
  const deleteGate = deferred();
  let deleteCalls = 0;
  const controller = createNoteDetailController({
    noteId: "42",
    fetchNote: async () => makeNote(),
    deleteNote: async () => {
      deleteCalls += 1;
      return deleteGate.promise;
    },
  });
  await controller.activateUser(USER.id);
  assert.equal(controller.getState().phase, "detail");
  assert.equal(deleteCalls, 0, "membuka/membatalkan dialog tidak boleh menghapus");

  // Cancel di UI tidak pernah memanggil deleteCurrent; state tetap detail.
  const closedDialogMarkup = render(NoteDetailView, {
    state: controller.getState(),
    deleteDialogOpen: false,
    onOpenDelete: () => {},
    onCancelDelete: () => {},
    onConfirmDelete: () => {},
  });
  assert.doesNotMatch(closedDialogMarkup, /role="dialog"/);
  assert.equal(deleteCalls, 0);

  const openDialogMarkup = render(NoteDetailView, {
    state: controller.getState(),
    deleteDialogOpen: true,
    onOpenDelete: () => {},
    onCancelDelete: () => {},
    onConfirmDelete: () => {},
  });
  assert.match(openDialogMarkup, /role="dialog"/);
  assert.equal(deleteCalls, 0);

  const first = controller.deleteCurrent();
  const second = controller.deleteCurrent();
  assert.equal(deleteCalls, 1);
  assert.equal(controller.getState().deletePhase, "deleting");
  const secondOutcome = await second;
  assert.deepEqual(secondOutcome, { kind: "skipped" });

  const pendingMarkup = render(NoteDetailView, {
    state: controller.getState(),
    deleteDialogOpen: true,
    onCancelDelete: () => {},
    onConfirmDelete: () => {},
  });
  assert.match(pendingMarkup, /Menghapus…/);
  assert.match(pendingMarkup, /aria-busy="true"/);
  const dialogMarkup = pendingMarkup.slice(
    pendingMarkup.indexOf('role="dialog"'),
  );
  const pendingButtons = dialogMarkup.match(/<button\b[^>]*>/g) ?? [];
  assert.equal(pendingButtons.length, 2);
  for (const button of pendingButtons) {
    assert.match(button, /disabled=""/);
  }

  deleteGate.resolve({ id: "42" });
  const firstOutcome = await first;
  assert.deepEqual(firstOutcome, { kind: "deleted", id: "42" });
  const state = controller.getState();
  assert.equal(state.phase, "deleted");
  assert.equal(state.note, null);
  assert.equal(state.deletePhase, "idle");
  assert.equal(state.deleteError, null);
  const deletedMarkup = render(NoteDetailView, { state });
  assert.doesNotMatch(
    deletedMarkup,
    /Rencana minggu ini|Baris pertama|Ubah|Hapus|role="dialog"/,
  );
});

test("delete 5xx/jaringan tampil di dalam dialog tanpa menghapus catatan dan bisa dicoba lagi", async () => {
  let mode = "500";
  let deleteCalls = 0;
  const controller = createNoteDetailController({
    noteId: "42",
    fetchNote: async () => makeNote(),
    deleteNote: async () => {
      deleteCalls += 1;
      if (mode === "500") {
        throw new ApiError({
          status: 500,
          code: "INTERNAL_ERROR",
          message: "<html>secret.internal</html>",
          kind: "api",
        });
      }
      if (mode === "network") {
        throw new TypeError("secret.internal network");
      }
      return { id: "42" };
    },
  });
  await controller.activateUser(USER.id);

  const firstOutcome = await controller.deleteCurrent();
  assert.equal(firstOutcome.kind, "error");
  let state = controller.getState();
  assert.equal(state.phase, "detail");
  assert.equal(state.note?.id, "42");
  assert.equal(state.deletePhase, "error");
  assert.equal(state.deleteError?.kind, "server");
  assert.doesNotMatch(state.deleteError.message, /secret\.internal|<html/i);

  const dialogErrorMarkup = render(NoteDetailView, {
    state,
    deleteDialogOpen: true,
    onCancelDelete: () => {},
    onConfirmDelete: () => {},
  });
  assert.match(dialogErrorMarkup, /role="dialog"/);
  assert.ok(dialogErrorMarkup.includes(NOTE.title));
  assert.match(dialogErrorMarkup, /role="alert"/);
  assert.match(
    dialogErrorMarkup,
    /Terjadi kesalahan pada server\. Silakan coba lagi\./,
  );
  assert.doesNotMatch(dialogErrorMarkup, /secret\.internal|<html/i);
  assert.doesNotMatch(dialogErrorMarkup, /Catatan telah dihapus/);
  assert.doesNotMatch(
    dialogErrorMarkup,
    /<article[^>]*>[\s\S]*Catatan telah dihapus/,
  );
  assert.ok(dialogErrorMarkup.includes(NOTE.content.split("\n")[0]));

  controller.clearDeleteError();
  state = controller.getState();
  assert.equal(state.deletePhase, "idle");
  assert.equal(state.deleteError, null);

  mode = "network";
  const networkOutcome = await controller.deleteCurrent();
  assert.equal(networkOutcome.kind, "error");
  state = controller.getState();
  assert.equal(state.phase, "detail");
  assert.equal(state.deletePhase, "error");
  assert.equal(state.deleteError?.kind, "network");
  assert.match(state.deleteError.message, /terhubung ke server/);

  controller.clearDeleteError();
  mode = "success";
  const successOutcome = await controller.deleteCurrent();
  assert.deepEqual(successOutcome, { kind: "deleted", id: "42" });
  assert.equal(controller.getState().phase, "deleted");
  assert.equal(deleteCalls, 3);
});

test("delete 404 menjadi state tidak ditemukan generik setelah dialog ditutup; delete 401 mengarahkan login", async () => {
  const notFoundController = createNoteDetailController({
    noteId: "42",
    fetchNote: async () => makeNote(),
    deleteNote: async () => {
      throw new ApiError({
        status: 404,
        code: "NOT_FOUND",
        message: "Note not found",
        kind: "api",
      });
    },
  });
  await notFoundController.activateUser(USER.id);
  const outcome = await notFoundController.deleteCurrent();
  assert.deepEqual(outcome, { kind: "not-found" });
  const state = notFoundController.getState();
  assert.equal(state.phase, "not-found");
  assert.equal(state.note, null);
  assert.equal(state.error, null);
  assert.equal(state.deletePhase, "idle");
  const viewAfterNotFound = render(NoteDetailView, {
    state,
    listHref: "/notes?q=halo",
    deleteDialogOpen: false,
  });
  assert.match(viewAfterNotFound, /Catatan tidak ditemukan/);
  assert.doesNotMatch(viewAfterNotFound, /Rencana minggu ini|Ubah|Hapus/);

  let expired = 0;
  const unsubscribe = subscribeSessionExpired(() => {
    expired += 1;
  });
  try {
    globalThis.fetch = async (url, init) => {
      if (init?.method === "GET") {
        return jsonResponse({ data: NOTE });
      }
      assert.equal(init?.method, "DELETE");
      return errorResponse(401, {
        code: "UNAUTHENTICATED",
        message: "Authentication required",
      });
    };
    const unauthorizedController = createNoteDetailController({
      noteId: "42",
      fetchNote: ({ id, signal }) => getNote(id, { signal }),
      deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
      getNextPath: () => "/notes/42?q=halo",
    });
    await unauthorizedController.activateUser(USER.id);
    assert.equal(unauthorizedController.getState().phase, "detail");
    const unauthorizedOutcome = await unauthorizedController.deleteCurrent();
    assert.equal(unauthorizedOutcome.kind, "unauthorized");
    assert.equal(
      unauthorizedOutcome.loginUrl,
      "/login?next=%2Fnotes%2F42%3Fq%3Dhalo&reason=session",
    );
    const unauthorizedState = unauthorizedController.getState();
    assert.equal(unauthorizedState.phase, "unauthorized");
    assert.equal(unauthorizedState.note, null);
    assert.equal(expired, 1);
    assert.equal(render(NoteDetailView, { state: unauthorizedState }), "");
  } finally {
    unsubscribe();
  }
});

test("delete sukses mempertahankan q, merevalidasi daftar, mengarahkan replace, dan daftar memuat data baru tanpa catatan terhapus", async () => {
  let notes = [NOTE];
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method });
    if (init?.method === "GET" && url === "/api/v1/notes/42") {
      return jsonResponse({ data: NOTE });
    }
    if (init?.method === "DELETE" && url === "/api/v1/notes/42") {
      notes = [];
      return jsonResponse({ data: { id: "42" } });
    }
    if (init?.method === "GET" && String(url).startsWith("/api/v1/notes")) {
      return jsonResponse({ data: notes });
    }
    throw new Error(`unexpected request ${url} ${init?.method}`);
  };

  const controller = createNoteDetailController({
    noteId: "42",
    fetchNote: ({ id, signal }) => getNote(id, { signal }),
    deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
  });
  await controller.activateUser(USER.id);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].url, "/api/v1/notes/42");
  assert.equal(calls.filter((call) => call.method === "DELETE").length, 0);

  const outcome = await controller.deleteCurrent();
  assert.deepEqual(outcome, { kind: "deleted", id: "42" });
  assert.equal(calls.at(-1).method, "DELETE");
  assert.equal(calls.at(-1).url, "/api/v1/notes/42");

  const invalidated = [];
  const unsubscribe = subscribeNotesListInvalidated((query) => {
    invalidated.push(query);
  });
  try {
    let refreshed = 0;
    const replacements = [];
    const href = completeNoteDeleteNavigation({
      q: "  halo dunia  ",
      refresh: () => {
        refreshed += 1;
      },
      replace: (destination) => {
        replacements.push(destination);
      },
    });
    assert.equal(href, "/notes?q=halo+dunia");
    assert.equal(refreshed, 1);
    assert.deepEqual(replacements, ["/notes?q=halo+dunia"]);
    assert.deepEqual(invalidated, ["halo dunia"]);
  } finally {
    unsubscribe();
  }

  let listState = notesReducer(createInitialNotesState(USER.id), {
    type: "LOAD_START",
    requestId: 1,
    query: "halo dunia",
  });
  listState = notesReducer(listState, {
    type: "LOAD_SUCCESS",
    requestId: 1,
    query: "halo dunia",
    notes,
  });
  const listMarkup = render(NotesResultsRegion, { state: listState });
  assert.doesNotMatch(listMarkup, /Rencana minggu ini/);
  assert.match(listMarkup, /Tidak ada catatan yang cocok/);
});

test("ConfirmDeleteDialog SSR: role dialog, aria-modal, label/deskripsi, pending disabled, error di dalam dialog", () => {
  const baseProps = {
    noteTitle: NOTE.title,
    onCancel: () => {},
    onConfirm: () => {},
  };
  const markup = render(ConfirmDeleteDialog, baseProps);
  assert.match(markup, /role="dialog"/);
  assert.match(markup, /aria-modal="true"/);
  assert.match(markup, /aria-labelledby="confirm-delete-title"/);
  assert.match(markup, /aria-describedby="confirm-delete-description"/);
  assert.match(markup, /id="confirm-delete-title"[^>]*>Hapus catatan\?<\/h2>/);
  assert.match(markup, /id="confirm-delete-description"/);
  assert.match(markup, /Rencana minggu ini/);
  assert.match(markup, /tidak dapat dikembalikan/);
  assert.match(markup, /<button[^>]*type="button"[^>]*>Batal<\/button>/);
  assert.match(markup, /<button[^>]*type="button"[^>]*>Hapus<\/button>/);
  assert.match(markup, /min-h-\[44px\]/);
  assert.match(markup, /focus-visible:ring-2/);
  assert.match(markup, /min-w-0/);
  assert.doesNotMatch(markup, /disabled=""/);
  assert.doesNotMatch(markup, /role="alert"/);
  assert.doesNotMatch(markup, /whitespace-nowrap/);
  assert.equal(
    render(ConfirmDeleteDialog, { ...baseProps, open: false }),
    "",
  );

  const pending = render(ConfirmDeleteDialog, {
    ...baseProps,
    pending: true,
  });
  assert.match(pending, /role="status"/);
  assert.match(pending, /Menghapus…/);
  assert.match(pending, /aria-busy="true"/);
  const pendingButtons = pending.match(/<button\b[^>]*>/g) ?? [];
  assert.equal(pendingButtons.length, 2);
  for (const button of pendingButtons) {
    assert.match(button, /disabled=""/);
  }
  const confirmButton = pendingButtons.find((tag) =>
    /aria-busy="true"/.test(tag),
  );
  assert.ok(confirmButton);
  assert.match(confirmButton, /disabled=""/);

  const withError = render(ConfirmDeleteDialog, {
    ...baseProps,
    error: "Gagal menghapus catatan. Silakan coba lagi.",
  });
  assert.match(
    withError,
    /aria-describedby="confirm-delete-description confirm-delete-error"/,
  );
  assert.match(withError, /id="confirm-delete-error"[^>]*role="alert"/);
  assert.match(withError, /Gagal menghapus catatan\. Silakan coba lagi\./);
  assert.match(withError, /Rencana minggu ini/);
  assert.doesNotMatch(withError, /Catatan telah dihapus/);
});

test("focus trap murni: Escape menutup saat tidak pending dan Tab/Shift+Tab memutar fokus", () => {
  assert.ok(DIALOG_FOCUSABLE_SELECTOR.includes("button:not([disabled])"));

  assert.equal(
    resolveDialogKeyAction({
      key: "Escape",
      pending: false,
      focusableCount: 2,
      activeIndex: 0,
    }),
    "close",
  );
  assert.equal(
    resolveDialogKeyAction({
      key: "Escape",
      pending: true,
      focusableCount: 0,
      activeIndex: -1,
    }),
    null,
  );
  assert.equal(
    resolveDialogKeyAction({
      key: "Tab",
      focusableCount: 2,
      activeIndex: 1,
    }),
    "focus-first",
  );
  assert.equal(
    resolveDialogKeyAction({
      key: "Tab",
      shiftKey: true,
      focusableCount: 2,
      activeIndex: 0,
    }),
    "focus-last",
  );
  assert.equal(
    resolveDialogKeyAction({
      key: "Tab",
      focusableCount: 2,
      activeIndex: 0,
    }),
    null,
  );
  assert.equal(
    resolveDialogKeyAction({
      key: "Tab",
      focusableCount: 2,
      activeIndex: -1,
    }),
    "focus-first",
  );
  assert.equal(
    resolveDialogKeyAction({
      key: "Tab",
      shiftKey: true,
      focusableCount: 2,
      activeIndex: -1,
    }),
    "focus-last",
  );
  assert.equal(
    resolveDialogKeyAction({
      key: "Tab",
      pending: true,
      focusableCount: 0,
      activeIndex: -1,
    }),
    "focus-panel",
  );
  assert.equal(
    resolveDialogKeyAction({
      key: "ArrowDown",
      focusableCount: 2,
      activeIndex: 0,
    }),
    null,
  );
});

test("source dialog/controller memuat focus trap, Escape/Batal, restore focus, dan tidak memakai storage/raw fetch", async () => {
  const dialogSource = await readFile(
    new URL("../components/notes/ConfirmDeleteDialog.tsx", import.meta.url),
    "utf8",
  );
  assert.match(dialogSource, /role="dialog"/);
  assert.match(dialogSource, /aria-modal="true"/);
  assert.match(dialogSource, /aria-labelledby=\{titleId\}/);
  assert.match(dialogSource, /aria-describedby=/);
  assert.match(dialogSource, /document\.addEventListener\("keydown"/);
  assert.match(dialogSource, /document\.removeEventListener\("keydown"/);
  assert.match(dialogSource, /resolveDialogKeyAction/);
  assert.match(dialogSource, /cancelButtonRef\.current\?\.focus\(\)/);
  assert.match(dialogSource, /restoreFocusTo\.focus\(\)/);
  assert.match(dialogSource, /onCancelRef\.current\(\)/);
  assert.match(dialogSource, /onClick=\{onCancel\}/);
  assert.match(dialogSource, /disabled=\{pending\}/);
  assert.match(dialogSource, /pending \|\| confirmInFlightRef\.current/);
  assert.match(dialogSource, /handleConfirm/);
  assert.match(dialogSource, /returnFocusRef/);
  assert.match(dialogSource, /ErrorMessage/);
  const errorMessageSource = await readFile(
    new URL("../components/ErrorMessage.tsx", import.meta.url),
    "utf8",
  );
  assert.match(errorMessageSource, /role="alert"/);
  assert.match(errorMessageSource, /aria-live="assertive"/);

  const contentSource = await readFile(
    new URL("../components/notes/NoteDetailPageContent.tsx", import.meta.url),
    "utf8",
  );
  assert.match(contentSource, /getNote/);
  assert.match(contentSource, /deleteNote/);
  assert.match(contentSource, /completeNoteDeleteNavigation/);
  assert.match(contentSource, /router\.replace\(href\)/);
  assert.match(contentSource, /useSession/);
  assert.match(contentSource, /getSignal/);
  assert.match(contentSource, /deleteCurrent/);
  assert.doesNotMatch(contentSource, /\bfetch\s*\(/);
  assert.doesNotMatch(contentSource, /localStorage|sessionStorage|document\.cookie/);

  const pageSource = await readFile(
    new URL("../app/(protected)/notes/[id]/page.tsx", import.meta.url),
    "utf8",
  );
  assert.match(pageSource, /export const dynamic = "force-dynamic"/);
  assert.match(pageSource, /export const revalidate = 0/);
  assert.match(pageSource, /unstable_noStore\(\)/);
  assert.match(pageSource, /ProtectedShell/);
  assert.match(pageSource, /NoteDetailPageContent/);

  const files = [
    "../app/(protected)/notes/[id]/page.tsx",
    "../components/notes/ConfirmDeleteDialog.tsx",
    "../components/notes/NoteDetailPageContent.tsx",
    "../components/notes/NoteDetailView.tsx",
    "../lib/notes/note-detail-state.ts",
    "../lib/notes/note-detail-controller.ts",
    "../lib/notes/dialog-focus.ts",
    "../lib/notes/notes-revalidation.ts",
    "../lib/api/notes.ts",
  ];
  for (const relative of files) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/);
    assert.doesNotMatch(source, /console\.(log|info|warn|error)/);
    assert.doesNotMatch(source, /window\.location/);
    assert.doesNotMatch(source, /whitespace-nowrap/);
    assert.doesNotMatch(source, /\b(?:w|min-w)-\[\d+(?:\.\d+)?px\]/);
  }

  for (const relative of [
    "../components/notes/ConfirmDeleteDialog.tsx",
    "../components/notes/NoteDetailPageContent.tsx",
    "../components/notes/NoteDetailView.tsx",
  ]) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.match(source, /min-w-0/);
  }
});

test("route detail SSR terproteksi: loading skeleton tanpa fetch, user kosong tidak merender apa pun", async () => {
  globalThis.fetch = async () => {
    assert.fail("SSR detail tidak boleh memanggil backend");
  };
  const element = await NoteDetailPage({
    params: Promise.resolve({ id: "42" }),
  });
  const markup = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: USER },
      element,
    ),
  );
  assert.match(markup, /pemilik@example\.test/);
  assert.match(markup, />Keluar</);
  assert.match(markup, /Memuat catatan\.\.\./);
  assert.match(markup, /aria-busy="true"/);
  assert.match(markup, /aria-hidden="true"/);
  assert.doesNotMatch(markup, /Rencana minggu ini|Baris pertama|Ubah|Hapus|role="dialog"/);

  const unauthenticated = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: null },
      element,
    ),
  );
  assert.equal(unauthenticated, "");
});

test("link daftar mempertahankan q ke detail/edit dan helper navigasi meng-encode q", () => {
  assert.equal(buildNoteDetailHref("42"), "/notes/42");
  assert.equal(buildNoteDetailHref("42", "  halo  "), "/notes/42?q=halo");
  assert.equal(
    buildNoteEditHref("42", "a&b=c?d#e"),
    "/notes/42/edit?q=a%26b%3Dc%3Fd%23e",
  );
  assert.equal(buildNotesListHref("  halo  "), "/notes?q=halo");

  const cardWithoutQuery = render(NoteCard, { note: NOTE });
  assert.match(cardWithoutQuery, /href="\/notes\/42"/);
  const cardWithQuery = render(NoteCard, { note: NOTE, query: "halo" });
  assert.match(cardWithQuery, /href="\/notes\/42\?q=halo"/);
  assert.match(
    cardWithQuery,
    /aria-label="Lihat detail: Rencana minggu ini"/,
  );

  const grid = render(NotesGrid, { notes: [NOTE], query: "halo" });
  assert.match(grid, /href="\/notes\/42\?q=halo"/);

  let state = notesReducer(createInitialNotesState(USER.id), {
    type: "LOAD_START",
    requestId: 1,
    query: "halo",
  });
  state = notesReducer(state, {
    type: "LOAD_SUCCESS",
    requestId: 1,
    query: "halo",
    notes: [NOTE],
  });
  const region = render(NotesResultsRegion, { state });
  assert.match(region, /href="\/notes\/42\?q=halo"/);

  let refreshed = 0;
  const replaced = [];
  const href = completeNoteDeleteNavigation({
    q: "a&b c",
    router: {
      refresh: () => {
        refreshed += 1;
      },
    },
    replace: (destination) => {
      replaced.push(destination);
    },
  });
  assert.equal(refreshed, 1);
  assert.equal(href, "/notes?q=a%26b+c");
  assert.deepEqual(replaced, [href]);
  const parsed = new URL(href, "https://app.example");
  assert.equal(parsed.searchParams.get("q"), "a&b c");

  const mapped = mapNoteError(
    new ApiError({
      status: 401,
      code: "UNAUTHENTICATED",
      message: "Authentication required",
      kind: "api",
    }),
    { next: "/notes/42?q=halo" },
  );
  assert.equal(mapped.kind, "unauthorized");
  assert.equal(
    mapped.loginUrl,
    "/login?next=%2Fnotes%2F42%3Fq%3Dhalo&reason=session",
  );
});
