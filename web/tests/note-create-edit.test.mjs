import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { NoteEditorView } = await import(
  "../components/notes/NoteEditorView.tsx"
);
const { NoteForm } = await import("../components/notes/NoteForm.tsx");
const { NoteCreatePageContent } = await import(
  "../components/notes/NoteCreatePageContent.tsx"
);
const { NoteEditPageContent } = await import(
  "../components/notes/NoteEditPageContent.tsx"
);
const { SessionProvider } = await import(
  "../components/auth/SessionProvider.tsx"
);
const { default: NoteCreatePage } = await import(
  "../app/(protected)/notes/new/page.tsx"
);
const { default: NoteEditPage } = await import(
  "../app/(protected)/notes/[id]/edit/page.tsx"
);
const { createNoteEditorController } = await import(
  "../lib/notes/note-editor-controller.ts"
);
const {
  createInitialNoteEditorState,
  noteEditorReducer,
} = await import("../lib/notes/note-editor-state.ts");
const { NOTE_FORM_MESSAGES } = await import(
  "../lib/notes/note-form-validation.ts"
);
const { NOTE_UI_MESSAGES } = await import("../lib/notes/note-errors.ts");
const {
  buildNoteCreateHref,
  buildNoteDetailHref,
  buildNoteEditHref,
  completeNoteEditorNavigation,
  subscribeNotesListInvalidated,
} = await import("../lib/notes/notes-revalidation.ts");
const { createSessionExpiryController } = await import(
  "../lib/auth/session-expiry.ts"
);
const { subscribeSessionExpired } = await import(
  "../lib/auth/session-events.ts"
);
const {
  createNote,
  updateNote,
  getNote,
} = await import("../lib/api/notes.ts");
const { ApiError } = await import("../lib/api/errors.ts");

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

const CREATED = {
  id: "43",
  user_id: USER.id,
  title: "Catatan baru dari server",
  content: "Isi dari respons server",
  created_at: "2026-01-03T00:00:00Z",
  updated_at: "2026-01-03T00:00:00Z",
};

const UPDATED = {
  ...NOTE,
  title: "Judul terbaru dari server",
  content: "Isi terbaru dari server",
  updated_at: "2026-01-04T00:00:00Z",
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

function render(Component, props) {
  return renderToStaticMarkup(React.createElement(Component, props));
}

function createController(overrides = {}) {
  const mode = overrides.mode ?? "create";
  return createNoteEditorController({
    mode,
    noteId: overrides.noteId,
    fetchNote:
      mode === "edit"
        ? overrides.fetchNote ??
          (({ id, signal }) => getNote(id, { signal }))
        : undefined,
    createNote:
      mode === "create"
        ? overrides.createNote ??
          (({ values, signal }) => createNote(values, { signal }))
        : undefined,
    updateNote:
      mode === "edit"
        ? overrides.updateNote ??
          (({ id, values, signal }) => updateNote(id, values, { signal }))
        : undefined,
    getExternalSignal: overrides.getExternalSignal,
    getNextPath: overrides.getNextPath,
  });
}

test("create sukses: POST via API client, tombol nonaktif saat request, ID respons server dipakai untuk detail + revalidasi", async () => {
  const gate = deferred();
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return gate.promise;
  };
  const controller = createController({ mode: "create" });

  await controller.activateUser(USER.id);
  assert.equal(controller.getState().phase, "ready");

  const submission = controller.submit({
    title: "  Judul baru  ",
    content: "Isi baru",
  });
  assert.equal(controller.getState().submitPhase, "submitting");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/notes");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.credentials, "include");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    title: "Judul baru",
    content: "Isi baru",
  });

  const pendingMarkup = render(NoteEditorView, {
    state: controller.getState(),
    listHref: "/notes",
    onSubmit: () => {},
    onCancel: () => {},
  });
  assert.match(pendingMarkup, /aria-busy="true"/);
  assert.match(pendingMarkup, /Menyimpan…/);
  assert.match(pendingMarkup, /Menyimpan catatan…/);
  assert.doesNotMatch(pendingMarkup, /berhasil disimpan/i);
  const pendingButtons = pendingMarkup.match(/<button\b[^>]*>/g) ?? [];
  assert.equal(pendingButtons.length, 2);
  for (const button of pendingButtons) {
    assert.match(button, /disabled=""/);
  }
  const pendingInputs = pendingMarkup.match(/<(?:input|textarea)\b[^>]*>/g) ?? [];
  assert.equal(pendingInputs.length, 2);
  for (const input of pendingInputs) {
    assert.match(input, /disabled=""/);
  }

  gate.resolve(
    jsonResponse(
      { data: CREATED, meta: { requestId: "req-create" } },
      { status: 201 },
    ),
  );
  const outcome = await submission;
  assert.deepEqual(outcome, { kind: "created", note: CREATED });
  const state = controller.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.submitPhase, "success");
  assert.deepEqual(state.note, CREATED);
  assert.deepEqual(state.initialValues, {
    title: CREATED.title,
    content: CREATED.content,
  });
  assert.equal(calls.length, 1, "tidak ada request ganda setelah sukses");

  const invalidated = [];
  const unsubscribe = subscribeNotesListInvalidated((query) => {
    invalidated.push(query);
  });
  try {
    let refreshed = 0;
    const navigations = [];
    const href = completeNoteEditorNavigation({
      noteId: outcome.note.id,
      q: "  cari  ",
      refresh: () => {
        refreshed += 1;
      },
      navigate: (destination) => {
        navigations.push(destination);
      },
    });
    assert.equal(href, "/notes/43?q=cari");
    assert.equal(refreshed, 1);
    assert.deepEqual(navigations, ["/notes/43?q=cari"]);
    assert.deepEqual(invalidated, ["cari"]);
  } finally {
    unsubscribe();
  }
});

test("create Batal tidak mengirim request; validasi klien memblokir submit invalid tanpa fetch", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse({ data: CREATED }, { status: 201 });
  };
  const controller = createController({ mode: "create" });
  await controller.activateUser(USER.id);
  assert.equal(calls, 0);

  const markup = render(NoteEditorView, {
    state: controller.getState(),
    listHref: "/notes?q=halo",
    onSubmit: () => {},
    onCancel: () => {},
  });
  assert.match(markup, /Catatan baru/);
  assert.match(markup, /<button[^>]*type="button"[^>]*>Batal<\/button>/);
  assert.match(markup, /href="\/notes\?q=halo"[^>]*>Kembali ke daftar<\/a>/);
  assert.equal(calls, 0, "render halaman create tidak boleh memicu mutasi");

  const invalid = await controller.submit({ title: "   ", content: "" });
  assert.equal(invalid.kind, "validation");
  assert.equal(calls, 0, "validasi klien harus memblokir request");
  const state = controller.getState();
  assert.equal(state.fieldErrors.title, NOTE_FORM_MESSAGES.titleRequired);
  assert.equal(state.formError, NOTE_FORM_MESSAGES.validationSummary);
  assert.equal(state.phase, "ready");
  assert.equal(state.submitPhase, "idle");

  const invalidMarkup = render(NoteEditorView, {
    state,
    listHref: "/notes",
    onSubmit: () => {},
  });
  assert.match(invalidMarkup, /id="note-form-error"[^>]*role="alert"/);
  assert.match(invalidMarkup, /aria-invalid="true"/);
  assert.match(invalidMarkup, /Judul wajib diisi\./);
});

test("400 server create dipetakan ke field/form error, input dipertahankan, dan submit ulang manual berhasil", async () => {
  let mode = "400";
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (mode === "400") {
      return errorResponse(400, {
        code: "VALIDATION_ERROR",
        message: "Permintaan tidak valid.",
        details: [
          { field: "title", code: "required", message: "Wajib diisi." },
          { field: "content", code: "invalid_value", message: "Tidak valid." },
          { field: "unknown", code: "ignored", message: "Diabaikan." },
        ],
        requestId: "req-400",
      });
    }
    return jsonResponse({ data: CREATED }, { status: 201 });
  };
  const controller = createController({ mode: "create" });
  await controller.activateUser(USER.id);

  const first = await controller.submit({
    title: "Judul diketik pengguna",
    content: "Isi diketik pengguna",
  });
  assert.equal(first.kind, "validation");
  assert.equal(calls, 1, "tidak boleh retry otomatis");
  let state = controller.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.submitPhase, "idle");
  assert.equal(state.fieldErrors.title, NOTE_UI_MESSAGES.validationTitle);
  assert.equal(state.fieldErrors.content, NOTE_UI_MESSAGES.validationContent);
  assert.equal(state.formError, NOTE_UI_MESSAGES.validation);
  assert.equal(state.note, null);
  assert.doesNotMatch(state.formError, /Permintaan tidak valid|<html/);

  const preservedForm = render(NoteForm, {
    initialValues: {
      title: "Judul diketik pengguna",
      content: "Isi diketik pengguna",
    },
    fieldErrors: state.fieldErrors,
    formError: state.formError,
    onSubmit: () => {},
  });
  assert.match(preservedForm, /value="Judul diketik pengguna"/);
  assert.match(preservedForm, /Isi diketik pengguna/);
  assert.match(preservedForm, /role="alert"/);
  assert.match(preservedForm, /Judul tidak valid/);

  controller.clearSubmitErrors();
  state = controller.getState();
  assert.deepEqual(state.fieldErrors, {});
  assert.equal(state.formError, null);
  assert.equal(state.submitPhase, "idle");

  mode = "success";
  const second = await controller.submit({
    title: "Judul diketik pengguna",
    content: "Isi diketik pengguna",
  });
  assert.equal(second.kind, "created");
  assert.equal(calls, 2, "hanya request manual kedua yang dikirim");
  assert.equal(controller.getState().submitPhase, "success");
});

test("create 5xx/jaringan menampilkan error aman, mempertahankan form, dan tidak retry otomatis", async () => {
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
    return jsonResponse({ data: CREATED }, { status: 201 });
  };
  const controller = createController({ mode: "create" });
  await controller.activateUser(USER.id);

  const serverOutcome = await controller.submit({
    title: "Judul",
    content: "Isi",
  });
  assert.equal(serverOutcome.kind, "error");
  assert.equal(calls, 1, "tidak boleh retry otomatis");
  let state = controller.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.submitPhase, "error");
  assert.equal(state.formError, NOTE_UI_MESSAGES.server);
  assert.doesNotMatch(state.formError, /secret\.internal|<html|bocor/i);
  let markup = render(NoteEditorView, {
    state,
    listHref: "/notes",
    onSubmit: () => {},
  });
  assert.match(markup, /role="alert"/);
  assert.match(markup, /Terjadi kesalahan pada server/);
  assert.doesNotMatch(markup, /berhasil disimpan|secret\.internal|<html/i);
  const submitTag = markup.match(/<button[^>]*type="submit"[^>]*>/)?.[0] ?? "";
  assert.doesNotMatch(submitTag, /disabled=""/);

  controller.clearSubmitErrors();
  mode = "network";
  const networkOutcome = await controller.submit({
    title: "Judul",
    content: "Isi",
  });
  assert.equal(networkOutcome.kind, "error");
  assert.equal(calls, 2);
  state = controller.getState();
  assert.equal(state.formError, NOTE_UI_MESSAGES.network);
  assert.equal(state.submitPhase, "error");
  markup = render(NoteEditorView, {
    state,
    listHref: "/notes",
    onSubmit: () => {},
  });
  assert.match(markup, /Tidak dapat terhubung ke server/);
  assert.doesNotMatch(markup, /berhasil disimpan|secret\.internal/i);

  mode = "success";
  const successOutcome = await controller.submit({
    title: "Judul",
    content: "Isi",
  });
  assert.equal(successOutcome.kind, "created");
  assert.equal(calls, 3, "hanya submit manual ketiga yang dikirim");
});

test("edit memuat data server ke form, 404 menjadi state generik, dan 5xx/jaringan dapat di-retry manual", async () => {
  const gate = deferred();
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return gate.promise;
  };
  const controller = createController({ mode: "edit", noteId: "42" });
  const activation = controller.activateUser(USER.id);

  assert.equal(controller.getState().phase, "loading");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/notes/42");
  assert.equal(calls[0].init.method, "GET");
  const loadingMarkup = render(NoteEditorView, {
    state: controller.getState(),
    listHref: "/notes?q=halo",
    onSubmit: () => {},
  });
  assert.match(loadingMarkup, /role="status"/);
  assert.match(loadingMarkup, /Memuat catatan\.\.\./);
  assert.match(loadingMarkup, /aria-busy="true"/);
  assert.doesNotMatch(loadingMarkup, /<form|Rencana minggu ini|Simpan perubahan/);

  gate.resolve(jsonResponse({ data: NOTE }));
  await activation;
  let state = controller.getState();
  assert.equal(state.phase, "ready");
  assert.deepEqual(state.note, NOTE);
  assert.deepEqual(state.initialValues, {
    title: NOTE.title,
    content: NOTE.content,
  });
  const readyMarkup = render(NoteEditorView, {
    state,
    listHref: "/notes?q=halo",
    detailHref: "/notes/42?q=halo",
    onSubmit: () => {},
    onCancel: () => {},
  });
  assert.match(readyMarkup, /Ubah catatan/);
  assert.match(readyMarkup, /value="Rencana minggu ini"/);
  assert.match(readyMarkup, /Baris pertama/);
  assert.match(readyMarkup, />Simpan perubahan<\/button>/);
  assert.match(readyMarkup, />Batal<\/button>/);
  assert.match(
    readyMarkup,
    /href="\/notes\/42\?q=halo"[^>]*>Kembali ke detail<\/a>/,
  );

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
    const notFoundController = createController({
      mode: "edit",
      noteId: "42",
    });
    await notFoundController.activateUser(USER.id);
    const notFoundState = notFoundController.getState();
    assert.equal(notFoundState.phase, "not-found");
    assert.equal(notFoundState.note, null);
    assert.deepEqual(notFoundState.initialValues, { title: "", content: "" });
    assert.equal(notFoundState.error, null);
    const notFoundMarkup = render(NoteEditorView, {
      state: notFoundState,
      listHref: "/notes?q=halo",
    });
    assert.match(notFoundMarkup, /Catatan tidak ditemukan/);
    assert.doesNotMatch(notFoundMarkup, /<form|Rencana minggu ini|Ubah catatan/);
    assert.doesNotMatch(notFoundMarkup, /secret\.internal|Judul rahasia/i);
  }

  let mode = "500";
  let loadCalls = 0;
  globalThis.fetch = async () => {
    loadCalls += 1;
    if (mode === "500") {
      return errorResponse(500, {
        code: "INTERNAL_ERROR",
        message: "<html>secret.internal</html>",
        requestId: "req-500",
      });
    }
    if (mode === "network") {
      throw new TypeError("secret.internal network");
    }
    return jsonResponse({ data: NOTE });
  };
  const errorController = createController({ mode: "edit", noteId: "42" });
  await errorController.activateUser(USER.id);
  assert.equal(loadCalls, 1, "tidak boleh retry otomatis");
  state = errorController.getState();
  assert.equal(state.phase, "error");
  assert.equal(state.error?.kind, "server");
  assert.doesNotMatch(state.error.message, /secret\.internal|<html/i);
  let errorMarkup = render(NoteEditorView, {
    state,
    listHref: "/notes?q=halo",
    onRetryLoad: () => {},
  });
  assert.match(errorMarkup, /role="alert"/);
  assert.match(errorMarkup, /Gagal memuat catatan/);
  assert.match(errorMarkup, /Coba lagi/);
  assert.match(errorMarkup, /Kembali ke daftar/);
  assert.doesNotMatch(errorMarkup, /<form|Rencana minggu ini/);

  mode = "network";
  await errorController.retryLoad();
  assert.equal(loadCalls, 2);
  assert.equal(errorController.getState().error?.kind, "network");
  assert.match(
    render(NoteEditorView, {
      state: errorController.getState(),
      listHref: "/notes",
      onRetryLoad: () => {},
    }),
    /Tidak dapat terhubung ke server/,
  );

  mode = "success";
  await errorController.retryLoad();
  assert.equal(loadCalls, 3);
  assert.equal(errorController.getState().phase, "ready");
  assert.equal(errorController.getState().note?.id, "42");
});

test("edit simpan sukses mengirim PUT, memakai nilai terbaru server, dan Batal tidak mengubah data", async () => {
  const putGate = deferred();
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (init?.method === "GET") {
      return jsonResponse({ data: NOTE });
    }
    if (init?.method === "PUT") {
      return putGate.promise;
    }
    throw new Error(`unexpected request ${url} ${init?.method}`);
  };
  const controller = createController({ mode: "edit", noteId: "42" });
  await controller.activateUser(USER.id);
  assert.equal(controller.getState().phase, "ready");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, "GET");

  const beforeCancel = render(NoteEditorView, {
    state: controller.getState(),
    listHref: "/notes?q=halo",
    detailHref: "/notes/42?q=halo",
    onSubmit: () => {},
    onCancel: () => {},
  });
  assert.match(beforeCancel, />Batal<\/button>/);
  assert.equal(calls.length, 1, "Batal/render tidak boleh memicu request");
  assert.equal(controller.getState().note?.title, NOTE.title);

  const submission = controller.submit({
    title: "  Judul terbaru dari server  ",
    content: "Isi terbaru dari server",
  });
  assert.equal(controller.getState().submitPhase, "submitting");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, "/api/v1/notes/42");
  assert.equal(calls[1].init.method, "PUT");
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    title: "Judul terbaru dari server",
    content: "Isi terbaru dari server",
  });
  const pendingMarkup = render(NoteEditorView, {
    state: controller.getState(),
    listHref: "/notes?q=halo",
    detailHref: "/notes/42?q=halo",
    onSubmit: () => {},
  });
  assert.match(pendingMarkup, /aria-busy="true"/);
  assert.match(pendingMarkup, /Menyimpan…/);

  putGate.resolve(jsonResponse({ data: UPDATED }));
  const outcome = await submission;
  assert.deepEqual(outcome, { kind: "updated", note: UPDATED });
  const state = controller.getState();
  assert.equal(state.submitPhase, "success");
  assert.deepEqual(state.note, UPDATED);
  assert.deepEqual(state.initialValues, {
    title: UPDATED.title,
    content: UPDATED.content,
  });

  const invalidated = [];
  const unsubscribe = subscribeNotesListInvalidated((query) => {
    invalidated.push(query);
  });
  try {
    let refreshed = 0;
    const navigations = [];
    const href = completeNoteEditorNavigation({
      noteId: outcome.note.id,
      q: "halo",
      refresh: () => {
        refreshed += 1;
      },
      navigate: (destination) => {
        navigations.push(destination);
      },
    });
    assert.equal(href, "/notes/42?q=halo");
    assert.equal(refreshed, 1);
    assert.deepEqual(navigations, ["/notes/42?q=halo"]);
    assert.deepEqual(invalidated, ["halo"]);
  } finally {
    unsubscribe();
  }
});

test("edit 400/5xx/jaringan mempertahankan input; 404 update generik; 401 mengarahkan login tanpa data", async () => {
  let putMode = "400";
  let putCalls = 0;
  globalThis.fetch = async (url, init) => {
    if (init?.method === "GET") {
      return jsonResponse({ data: NOTE });
    }
    if (init?.method === "PUT") {
      putCalls += 1;
      if (putMode === "400") {
        return errorResponse(400, {
          code: "VALIDATION_ERROR",
          message: "Permintaan tidak valid.",
          details: [{ field: "title", code: "invalid_value", message: "X" }],
        });
      }
      if (putMode === "500") {
        return errorResponse(500, {
          code: "INTERNAL_ERROR",
          message: "<html>secret.internal</html>",
        });
      }
      if (putMode === "network") {
        throw new TypeError("secret.internal network");
      }
      return jsonResponse({ data: UPDATED });
    }
    throw new Error(`unexpected request ${url}`);
  };

  const controller = createController({ mode: "edit", noteId: "42" });
  await controller.activateUser(USER.id);
  const first = await controller.submit({
    title: "Judul hasil edit",
    content: "Isi hasil edit",
  });
  assert.equal(first.kind, "validation");
  assert.equal(putCalls, 1, "tidak boleh retry otomatis");
  let state = controller.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.note?.id, "42");
  assert.deepEqual(state.initialValues, {
    title: NOTE.title,
    content: NOTE.content,
  });
  assert.equal(state.fieldErrors.title, NOTE_UI_MESSAGES.validationTitle);
  assert.equal(state.formError, NOTE_UI_MESSAGES.validation);
  assert.equal(state.submitPhase, "idle");

  controller.clearSubmitErrors();
  putMode = "500";
  const second = await controller.submit({
    title: "Judul hasil edit",
    content: "Isi hasil edit",
  });
  assert.equal(second.kind, "error");
  assert.equal(putCalls, 2);
  state = controller.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.note?.id, "42");
  assert.equal(state.formError, NOTE_UI_MESSAGES.server);
  assert.equal(state.submitPhase, "error");
  let markup = render(NoteEditorView, {
    state,
    listHref: "/notes",
    detailHref: "/notes/42",
    onSubmit: () => {},
  });
  assert.match(markup, /role="alert"/);
  assert.match(markup, /Terjadi kesalahan pada server/);
  assert.doesNotMatch(markup, /berhasil disimpan|secret\.internal|<html/i);

  controller.clearSubmitErrors();
  putMode = "network";
  const third = await controller.submit({
    title: "Judul hasil edit",
    content: "Isi hasil edit",
  });
  assert.equal(third.kind, "error");
  assert.equal(putCalls, 3);
  state = controller.getState();
  assert.equal(state.formError, NOTE_UI_MESSAGES.network);
  assert.equal(state.submitPhase, "error");
  assert.equal(state.note?.id, "42");

  controller.clearSubmitErrors();
  putMode = "success";
  const fourth = await controller.submit({
    title: "Judul hasil edit",
    content: "Isi hasil edit",
  });
  assert.equal(fourth.kind, "updated");
  assert.equal(putCalls, 4);
  assert.deepEqual(controller.getState().note, UPDATED);

  // 404 saat update menjadi state not-found generik tanpa data.
  globalThis.fetch = async (url, init) => {
    if (init?.method === "GET") {
      return jsonResponse({ data: NOTE });
    }
    return errorResponse(404, {
      code: "NOT_FOUND",
      message: "Note not found",
      details: { owner: "user-2", title: "Judul rahasia" },
    });
  };
  const notFoundController = createController({ mode: "edit", noteId: "42" });
  await notFoundController.activateUser(USER.id);
  const notFoundOutcome = await notFoundController.submit({
    title: "Judul",
    content: "Isi",
  });
  assert.deepEqual(notFoundOutcome, { kind: "not-found" });
  const notFoundState = notFoundController.getState();
  assert.equal(notFoundState.phase, "not-found");
  assert.equal(notFoundState.note, null);
  assert.deepEqual(notFoundState.initialValues, { title: "", content: "" });
  assert.equal(notFoundState.formError, null);
  const notFoundMarkup = render(NoteEditorView, {
    state: notFoundState,
    listHref: "/notes?q=halo",
  });
  assert.match(notFoundMarkup, /Catatan tidak ditemukan/);
  assert.doesNotMatch(notFoundMarkup, /<form|Judul rahasia|user-2/i);

  // 401 saat update membersihkan data dan memicu redirect login terpusat.
  let expired = 0;
  const events = [];
  const redirects = [];
  const expiry = createSessionExpiryController({
    getCurrentPath: () => "/notes/42/edit?q=halo",
    clearSession: () => {
      events.push("clear");
    },
    redirect: (destination) => {
      events.push("redirect");
      redirects.push(destination);
    },
  });
  const unsubscribe = subscribeSessionExpired(() => {
    expired += 1;
    expiry.expire();
  });
  try {
    globalThis.fetch = async (url, init) => {
      if (init?.method === "GET") {
        return jsonResponse({ data: NOTE });
      }
      return errorResponse(401, {
        code: "UNAUTHORIZED",
        message: "Authentication required",
      });
    };
    const unauthorizedController = createController({
      mode: "edit",
      noteId: "42",
      getNextPath: () => "/notes/42/edit?q=halo",
    });
    await unauthorizedController.activateUser(USER.id);
    assert.equal(unauthorizedController.getState().phase, "ready");
    const outcome = await unauthorizedController.submit({
      title: "Judul",
      content: "Isi",
    });
    assert.equal(outcome.kind, "unauthorized");
    assert.equal(
      outcome.loginUrl,
      "/login?next=%2Fnotes%2F42%2Fedit%3Fq%3Dhalo&reason=session_expired",
    );
    const stateUnauthorized = unauthorizedController.getState();
    assert.equal(stateUnauthorized.phase, "unauthorized");
    assert.equal(stateUnauthorized.note, null);
    assert.deepEqual(stateUnauthorized.initialValues, {
      title: "",
      content: "",
    });
    assert.equal(stateUnauthorized.formError, null);
    assert.equal(expired, 1);
    assert.deepEqual(events, ["clear", "redirect"]);
    const destination = new URL(redirects[0], "https://app.example");
    assert.equal(destination.pathname, "/login");
    assert.equal(destination.searchParams.get("reason"), "session_expired");
    assert.equal(destination.searchParams.get("next"), "/notes/42/edit?q=halo");
    assert.equal(
      render(NoteEditorView, {
        state: stateUnauthorized,
        listHref: "/notes",
      }),
      "",
    );
  } finally {
    unsubscribe();
  }
});

test("create 401 mengarahkan login dengan next path aman tanpa data form", async () => {
  let expired = 0;
  const events = [];
  const redirects = [];
  const expiry = createSessionExpiryController({
    getCurrentPath: () => "/notes/new?q=halo",
    clearSession: () => {
      events.push("clear");
    },
    redirect: (destination) => {
      events.push("redirect");
      redirects.push(destination);
    },
  });
  const unsubscribe = subscribeSessionExpired(() => {
    expired += 1;
    expiry.expire();
  });
  try {
    globalThis.fetch = async () =>
      errorResponse(401, {
        code: "UNAUTHORIZED",
        message: "Authentication required",
      });
    const controller = createController({
      mode: "create",
      getNextPath: () => "/notes/new?q=halo",
    });
    await controller.activateUser(USER.id);
    const outcome = await controller.submit({
      title: "Judul",
      content: "Isi",
    });
    assert.equal(outcome.kind, "unauthorized");
    assert.equal(
      outcome.loginUrl,
      "/login?next=%2Fnotes%2Fnew%3Fq%3Dhalo&reason=session_expired",
    );
    const state = controller.getState();
    assert.equal(state.phase, "unauthorized");
    assert.equal(state.note, null);
    assert.deepEqual(state.initialValues, { title: "", content: "" });
    assert.equal(expired, 1);
    assert.deepEqual(events, ["clear", "redirect"]);
    assert.equal(
      new URL(redirects[0], "https://app.example").searchParams.get("next"),
      "/notes/new?q=halo",
    );
    assert.equal(
      render(NoteEditorView, { state, listHref: "/notes" }),
      "",
    );
  } finally {
    unsubscribe();
  }
});

test("state machine editor menjaga data pada error submit dan membersihkan data pada 404/401", () => {
  let state = createInitialNoteEditorState("edit", "42", USER.id);
  assert.equal(state.phase, "guard-check");
  state = noteEditorReducer(state, { type: "LOAD_START", requestId: 1 });
  assert.equal(state.phase, "loading");
  state = noteEditorReducer(state, {
    type: "LOAD_SUCCESS",
    requestId: 1,
    note: NOTE,
  });
  assert.equal(state.phase, "ready");
  assert.deepEqual(state.initialValues, {
    title: NOTE.title,
    content: NOTE.content,
  });
  state = noteEditorReducer(state, { type: "SUBMIT_START" });
  state = noteEditorReducer(state, {
    type: "SUBMIT_ERROR",
    error: {
      kind: "server",
      status: 500,
      code: "INTERNAL_ERROR",
      message: NOTE_UI_MESSAGES.server,
      retryable: true,
    },
    formError: NOTE_UI_MESSAGES.server,
  });
  assert.equal(state.phase, "ready");
  assert.deepEqual(state.initialValues, {
    title: NOTE.title,
    content: NOTE.content,
  });
  assert.equal(state.submitPhase, "error");

  state = noteEditorReducer(state, { type: "CLEAR_SUBMIT_ERRORS" });
  assert.equal(state.submitPhase, "idle");
  assert.equal(state.formError, null);
  state = noteEditorReducer(state, { type: "SUBMIT_START" });
  state = noteEditorReducer(state, { type: "SUBMIT_NOT_FOUND" });
  assert.equal(state.phase, "not-found");
  assert.equal(state.note, null);
  assert.deepEqual(state.initialValues, { title: "", content: "" });

  const createState = createInitialNoteEditorState("create");
  assert.equal(createState.phase, "ready");
  const validation = noteEditorReducer(createState, {
    type: "SUBMIT_VALIDATION",
    fieldErrors: { title: NOTE_FORM_MESSAGES.titleRequired },
    formError: NOTE_FORM_MESSAGES.validationSummary,
  });
  assert.equal(validation.fieldErrors.title, NOTE_FORM_MESSAGES.titleRequired);
  assert.equal(validation.formError, NOTE_FORM_MESSAGES.validationSummary);
  assert.equal(validation.phase, "ready");

  // Error tak dikenal dari mapper juga aman.
  const mapped = new ApiError({
    status: 503,
    code: "UNAVAILABLE",
    message: "Service unavailable",
    kind: "upstream",
  });
  assert.equal(mapped.status, 503);
});

test("route create/edit SSR terproteksi, form create tampil, edit memuat skeleton tanpa fetch", async () => {
  globalThis.fetch = async () => {
    assert.fail("SSR halaman editor tidak boleh memanggil backend");
  };
  const createElement = NoteCreatePage();
  const createMarkup = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: USER },
      createElement,
    ),
  );
  assert.match(createMarkup, /pemilik@example\.test/);
  assert.match(createMarkup, />Keluar</);
  assert.match(createMarkup, /Catatan baru/);
  assert.match(createMarkup, /<label[^>]*for="note-title"[^>]*>Judul<\/label>/);
  assert.match(createMarkup, /<label[^>]*for="note-content"[^>]*>Isi<\/label>/);
  assert.match(createMarkup, />Simpan<\/button>/);
  assert.match(createMarkup, />Batal<\/button>/);
  assert.match(createMarkup, /href="\/notes"[^>]*>Kembali ke daftar<\/a>/);

  const createUnauthenticated = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: null },
      createElement,
    ),
  );
  assert.equal(createUnauthenticated, "");

  const editElement = await NoteEditPage({
    params: Promise.resolve({ id: "42" }),
  });
  const editMarkup = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: USER },
      editElement,
    ),
  );
  assert.match(editMarkup, /pemilik@example\.test/);
  assert.match(editMarkup, /Memuat catatan\.\.\./);
  assert.match(editMarkup, /role="status"/);
  assert.match(editMarkup, /aria-busy="true"/);
  assert.doesNotMatch(editMarkup, /<form|Rencana minggu ini|Simpan perubahan/);

  const editUnauthenticated = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: null },
      editElement,
    ),
  );
  assert.equal(editUnauthenticated, "");

  const createContentMarkup = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: USER },
      React.createElement(NoteCreatePageContent),
    ),
  );
  assert.match(createContentMarkup, /Catatan baru/);
  const editContentMarkup = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: USER },
      React.createElement(NoteEditPageContent, { noteId: "42" }),
    ),
  );
  assert.match(editContentMarkup, /Memuat catatan\.\.\./);
  assert.doesNotMatch(editContentMarkup, /Rencana minggu ini/);
});

test("source halaman create/edit mematuhi guard, API client, fokus error, storage, dan responsif", async () => {
  const files = [
    "../app/(protected)/notes/new/page.tsx",
    "../app/(protected)/notes/[id]/edit/page.tsx",
    "../components/notes/NoteCreatePageContent.tsx",
    "../components/notes/NoteEditPageContent.tsx",
    "../components/notes/NoteEditorPageContent.tsx",
    "../components/notes/NoteEditorView.tsx",
    "../lib/notes/note-editor-state.ts",
    "../lib/notes/note-editor-controller.ts",
    "../lib/api/notes.ts",
    "../lib/notes/notes-revalidation.ts",
  ];
  for (const relative of files) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/);
    assert.doesNotMatch(source, /console\.(log|info|warn|error)/);
    assert.doesNotMatch(source, /window\.location/);
    assert.doesNotMatch(source, /whitespace-nowrap/);
    assert.doesNotMatch(source, /\b(?:w|min-w)-\[\d+(?:\.\d+)?px\]/);
  }

  const createPageSource = await readFile(
    new URL("../app/(protected)/notes/new/page.tsx", import.meta.url),
    "utf8",
  );
  assert.match(createPageSource, /export const dynamic = "force-dynamic"/);
  assert.match(createPageSource, /export const revalidate = 0/);
  assert.match(createPageSource, /unstable_noStore\(\)/);
  assert.match(createPageSource, /ProtectedShell/);
  assert.match(createPageSource, /NoteCreatePageContent/);

  const editPageSource = await readFile(
    new URL("../app/(protected)/notes/[id]/edit/page.tsx", import.meta.url),
    "utf8",
  );
  assert.match(editPageSource, /export const dynamic = "force-dynamic"/);
  assert.match(editPageSource, /export const revalidate = 0/);
  assert.match(editPageSource, /unstable_noStore\(\)/);
  assert.match(editPageSource, /ProtectedShell/);
  assert.match(editPageSource, /NoteEditPageContent/);

  const contentSource = await readFile(
    new URL("../components/notes/NoteEditorPageContent.tsx", import.meta.url),
    "utf8",
  );
  assert.match(contentSource, /createNote/);
  assert.match(contentSource, /updateNote/);
  assert.match(contentSource, /getNote/);
  assert.match(contentSource, /completeNoteEditorNavigation/);
  assert.match(contentSource, /router\.replace\(href\)/);
  assert.match(contentSource, /useSession/);
  assert.match(contentSource, /getSignal/);
  assert.doesNotMatch(contentSource, /\bfetch\s*\(/);
  assert.match(contentSource, /router\.push\(buildNotesListHref\(queryRef\.current\)\)/);
  assert.match(
    contentSource,
    /router\.push\(buildNoteDetailHref\(noteId, queryRef\.current\)\)/,
  );
  const cancelBlock = contentSource.match(
    /onCancel=\{\(\) => \{[\s\S]*?\n        \}\}/,
  )?.[0];
  assert.ok(cancelBlock);
  assert.doesNotMatch(cancelBlock, /submit\(|createNote\(|updateNote\(|fetch\(/);

  const viewSource = await readFile(
    new URL("../components/notes/NoteEditorView.tsx", import.meta.url),
    "utf8",
  );
  assert.match(viewSource, /min-w-0/);
  assert.match(viewSource, /NoteForm/);
  assert.match(viewSource, /NoteNotFoundState/);
  assert.match(viewSource, /ErrorState/);
  assert.match(viewSource, /LoadingState/);
  assert.match(viewSource, /Simpan perubahan/);
  assert.match(viewSource, /Catatan baru/);

  const formSource = await readFile(
    new URL("../components/notes/NoteForm.tsx", import.meta.url),
    "utf8",
  );
  assert.match(formSource, /titleInputRef/);
  assert.match(formSource, /contentInputRef/);
  assert.match(formSource, /formErrorRef/);
  assert.match(formSource, /\.focus\(\)/);
  assert.match(formSource, /useState\(initialValues\?\.title \?\? ""\)/);
  assert.match(formSource, /useState\(initialValues\?\.content \?\? ""\)/);
  assert.doesNotMatch(formSource, /setTitle\(initialValues/);
  assert.doesNotMatch(formSource, /setContent\(initialValues/);

  const revalidationSource = await readFile(
    new URL("../lib/notes/notes-revalidation.ts", import.meta.url),
    "utf8",
  );
  assert.match(revalidationSource, /completeNoteEditorNavigation/);
  assert.match(revalidationSource, /buildNoteCreateHref/);

  assert.equal(buildNoteDetailHref("42", "halo"), "/notes/42?q=halo");
  assert.equal(buildNoteEditHref("42", "halo"), "/notes/42/edit?q=halo");
  assert.equal(buildNoteCreateHref("halo"), "/notes/new?q=halo");
  assert.equal(buildNoteCreateHref("  "), "/notes/new");
});
