import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { startE2eHarness } from "./harness.mjs";
import { registerTsxLoader } from "../helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { ErrorMessage } = await import("../../components/ErrorMessage.tsx");
const { FormField } = await import("../../components/auth/FormField.tsx");
const { NotesSearchForm } = await import(
  "../../components/notes/NotesSearchForm.tsx"
);
const { NotesResultsRegion } = await import(
  "../../components/notes/NotesResultsRegion.tsx"
);
const { NoteDetailView } = await import(
  "../../components/notes/NoteDetailView.tsx"
);
const { NoteEditorView } = await import(
  "../../components/notes/NoteEditorView.tsx"
);
const { SessionTransition } = await import(
  "../../components/auth/SessionTransition.tsx"
);
const { ERROR_MESSAGES } = await import("../../lib/errors.ts");
const { resolveLoginNotice } = await import(
  "../../lib/auth/login-notice.ts"
);
const { submitLogin } = await import("../../lib/auth/login-flow.ts");
const { submitRegistration } = await import(
  "../../lib/auth/register-flow.ts"
);
const { createNotesController } = await import(
  "../../lib/notes/notes-controller.ts"
);
const { createInitialNotesState } = await import(
  "../../lib/notes/notes-state.ts"
);
const { mapNotesError } = await import(
  "../../lib/notes/notes-errors.ts"
);
const { createNoteDetailController } = await import(
  "../../lib/notes/note-detail-controller.ts"
);
const { createNoteEditorController } = await import(
  "../../lib/notes/note-editor-controller.ts"
);
const { createSessionExpiryController } = await import(
  "../../lib/auth/session-expiry.ts"
);
const { subscribeSessionExpired } = await import(
  "../../lib/auth/session-events.ts"
);
const {
  listNotes,
  getNote,
  deleteNote,
  updateNote,
} = await import("../../lib/api/notes.ts");

const nativeFetch = globalThis.fetch.bind(globalThis);
const originalFetch = globalThis.fetch;

const INTERNAL_MARKERS = [
  "panic:",
  "goroutine",
  "SQLSTATE",
  "SELECT * FROM",
  "DELETE FROM",
  "handler.go",
  "/workspace/",
  "api/internal",
  "secret.internal",
  "users_email_key",
  "relation ",
  "column ",
  "ERR_",
  "E_INTERNAL",
  "PgError",
  '{"details"',
  '{"error"',
  "&quot;details&quot;",
  "&quot;error&quot;",
];

function render(Component, props) {
  return renderToStaticMarkup(React.createElement(Component, props));
}

function renderAuthErrors({ formError = null, fieldErrors = {} }) {
  return renderToStaticMarkup(
    React.createElement(
      "div",
      null,
      React.createElement(ErrorMessage, {
        id: "form-error",
        message: formError,
      }),
      React.createElement(FormField, {
        id: "email",
        name: "email",
        label: "Email",
        type: "email",
        value: "ada@example.com",
        onChange: () => {},
        error: fieldErrors.email,
      }),
      React.createElement(FormField, {
        id: "password",
        name: "password",
        label: "Kata sandi",
        type: "password",
        value: "rahasia123",
        onChange: () => {},
        error: fieldErrors.password,
      }),
    ),
  );
}

function assertNoInternalDom(markup, extraForbidden = []) {
  for (const marker of [...INTERNAL_MARKERS, ...extraForbidden]) {
    assert.ok(
      !markup.includes(marker),
      `DOM tidak boleh memuat penanda internal: ${marker}`,
    );
  }
  assert.doesNotMatch(markup, /<(?:script|html|body)\b/i);
}

function makeHarnessFetch(webBaseUrl, cookieHeader = "") {
  return async (input, init = {}) => {
    const rawUrl = typeof input === "string" ? input : input.url;
    const url = rawUrl.startsWith("/") ? `${webBaseUrl}${rawUrl}` : rawUrl;
    const headers = new Headers(init.headers);
    if (cookieHeader) {
      headers.set("Cookie", cookieHeader);
    }
    return nativeFetch(url, { ...init, headers });
  };
}

function staticResponseFetch(status, body, headers = {}) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json",
        "x-request-id": "req-e2e-static",
        ...headers,
      },
    });
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

function rawResponseFetch(status, body, contentType) {
  return async () =>
    new Response(body, {
      status,
      headers: {
        "content-type": contentType,
        "x-request-id": "req-e2e-raw",
      },
    });
}

async function withGlobalFetch(fetchImpl, callback) {
  globalThis.fetch = fetchImpl;
  try {
    return await callback();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function installExpiryRecorder(currentPath) {
  const events = [];
  const redirects = [];
  const expiry = createSessionExpiryController({
    getCurrentPath: () => currentPath,
    clearSession: () => events.push("clear"),
    redirect: (destination) => {
      events.push("redirect");
      redirects.push(destination);
    },
  });
  const unsubscribe = subscribeSessionExpired(() => expiry.expire());
  return {
    events,
    redirects,
    unsubscribe,
    assertRedirect(expectedNext) {
      assert.deepEqual(events, ["clear", "redirect"]);
      assert.equal(redirects.length, 1);
      const url = new URL(redirects[0], "https://app.example");
      assert.equal(url.pathname, "/login");
      assert.equal(url.searchParams.get("reason"), "session");
      assert.equal(url.searchParams.get("next"), expectedNext);
      assert.ok(!redirects[0].includes("session="));
    },
  };
}

async function loadMissingNoteId(harness) {
  const result = await harness.query(
    `SELECT (COALESCE(MAX(id), 0) + 1000000)::text AS id FROM notes`,
  );
  const id = result.rows[0]?.id;
  assert.ok(id && /^[0-9]+$/.test(id));
  assert.notEqual(id, harness.userA.note.id);
  assert.notEqual(id, harness.userB.note.id);
  return id;
}

let harness;

before(async () => {
  harness = await startE2eHarness();
});

after(async () => {
  if (!harness) {
    return;
  }
  const summary = await harness.cleanup();
  process.stdout.write(
    `[e2e-error-ui] cleanup: removed notes=${summary.removed.notes} sessions=${summary.removed.sessions} users=${summary.removed.users}; remaining users=${summary.remaining.users} sessions=${summary.remaining.sessions} notes=${summary.remaining.notes}\n`,
  );
});

test("E2E error UI: login 400/401 dan registrasi 400/409 memakai respons API nyata", async () => {
  const anonymousFetch = makeHarnessFetch(harness.webBaseUrl);
  let calls = 0;
  const recordingFetch = async (input, init) => {
    calls += 1;
    return anonymousFetch(input, init);
  };

  let navigated = null;
  const validPassword = harness.userA.password;
  const wrongPassword = `${harness.userA.password}-salah`;
  const login400 = await withGlobalFetch(recordingFetch, () =>
    submitLogin({
      values: { email: "invalid@example.c", password: validPassword },
      next: "/notes",
      navigate: (destination) => {
        navigated = destination;
      },
    }),
  );
  assert.equal(navigated, null);
  assert.equal(login400.kind, "submit-error");
  assert.equal(login400.formError, ERROR_MESSAGES.validation);
  assert.equal(login400.fieldErrors.email, "Email tidak valid.");
  const login400Markup = renderAuthErrors({
    formError: login400.formError,
    fieldErrors: login400.fieldErrors,
  });
  assert.match(login400Markup, /role="alert"/);
  assert.match(login400Markup, /Email tidak valid\./);
  assert.match(login400Markup, /aria-invalid="true"/);
  assertNoInternalDom(login400Markup);

  const login401 = await withGlobalFetch(recordingFetch, () =>
    submitLogin({
      values: {
        email: harness.userA.email,
        password: wrongPassword,
      },
      next: "/notes",
      navigate: (destination) => {
        navigated = destination;
      },
    }),
  );
  assert.equal(navigated, null);
  assert.equal(login401.kind, "submit-error");
  assert.equal(login401.formError, "Email atau password salah.");
  assert.deepEqual(login401.fieldErrors, {});
  const login401Markup = renderAuthErrors({
    formError: login401.formError,
    fieldErrors: login401.fieldErrors,
  });
  assert.match(login401Markup, /Email atau password salah\./);
  assert.doesNotMatch(login401Markup, /Sesi tidak valid/);
  assertNoInternalDom(login401Markup);

  const register400 = await withGlobalFetch(recordingFetch, () =>
    submitRegistration({
      values: { email: "invalid@example.c", password: validPassword },
      next: "/notes",
      navigate: (destination) => {
        navigated = destination;
      },
    }),
  );
  assert.equal(navigated, null);
  assert.equal(register400.kind, "submit-error");
  assert.equal(register400.formError, ERROR_MESSAGES.validation);
  assert.equal(register400.fieldErrors.email, "Email tidak valid.");
  const register400Markup = renderAuthErrors({
    formError: register400.formError,
    fieldErrors: register400.fieldErrors,
  });
  assert.match(register400Markup, /aria-invalid="true"/);
  assert.match(register400Markup, /Email tidak valid\./);
  assertNoInternalDom(register400Markup);

  const register409 = await withGlobalFetch(recordingFetch, () =>
    submitRegistration({
      values: {
        email: harness.userA.email.toUpperCase(),
        password: validPassword,
      },
      next: "/notes",
      navigate: (destination) => {
        navigated = destination;
      },
    }),
  );
  assert.equal(navigated, null);
  assert.equal(register409.kind, "submit-error");
  assert.equal(register409.formError, "Email sudah terdaftar.");
  assert.equal(register409.fieldErrors.email, "Email sudah terdaftar.");
  const register409Markup = renderAuthErrors({
    formError: register409.formError,
    fieldErrors: register409.fieldErrors,
  });
  assert.match(register409Markup, /Email sudah terdaftar\./);
  assert.match(register409Markup, /id="email-error"/);
  assertNoInternalDom(register409Markup);
  assert.equal(calls, 4);
});

test("E2E error UI: daftar/pencarian 400 nyata dan 401 baca deterministik membersihkan data", async () => {
  const authFetch = makeHarnessFetch(
    harness.webBaseUrl,
    harness.userA.client.cookieHeader(),
  );
  const longQuery = "x".repeat(101);
  let searchError;
  try {
    await listNotes({ q: longQuery, fetchImpl: authFetch });
    assert.fail("pencarian >100 karakter harus ditolak 400 oleh API nyata");
  } catch (error) {
    searchError = error;
  }
  assert.equal(searchError.status, 400);
  assert.equal(searchError.code, "VALIDATION_ERROR");
  assert.equal(typeof searchError.details?.q, "string");
  const mappedSearch = mapNotesError(searchError);
  assert.equal(mappedSearch.kind, "error");
  assert.equal(mappedSearch.error.status, 400);
  assert.equal(mappedSearch.error.message, ERROR_MESSAGES.validation);
  assert.equal(typeof mappedSearch.error.fieldErrors?.q, "string");

  const errorState = {
    ...createInitialNotesState(harness.userA.id),
    phase: "error",
    input: longQuery,
    activeQuery: longQuery,
    lastQuery: longQuery,
    error: mappedSearch.error,
  };
  const searchMarkup = render(NotesSearchForm, {
    value: errorState.input,
    onChange: () => {},
    onSubmit: () => {},
    onClear: () => {},
    validationError: errorState.error.fieldErrors?.q ?? null,
  });
  assert.match(searchMarkup, /aria-invalid="true"/);
  assert.match(searchMarkup, /Pencarian maksimal 100 karakter\./);
  assertNoInternalDom(searchMarkup);

  const resultsMarkup = render(NotesResultsRegion, {
    state: errorState,
    onRetry: () => {},
    onRefocusSearch: () => {},
  });
  assert.match(resultsMarkup, /role="alert"/);
  assert.match(resultsMarkup, /Gagal memuat catatan/);
  assert.match(resultsMarkup, /Ubah pencarian/);
  assert.doesNotMatch(resultsMarkup, /<article/);
  assertNoInternalDom(resultsMarkup, [
    harness.userA.note.title,
    harness.userA.note.content,
  ]);

  let mode = "real";
  const intercepted401 = staticResponseFetch(401, {
    error: {
      code: "UNAUTHENTICATED",
      message: "Sesi tidak valid atau telah berakhir.",
      requestId: "req-e2e-read-401",
    },
  });
  const controller = createNotesController({
    fetchNotes: ({ q, signal }) => {
      if (mode === "real") {
        return listNotes({ q, signal, fetchImpl: authFetch });
      }
      return listNotes({ q, signal, fetchImpl: intercepted401 });
    },
  });
  await controller.activateUser(harness.userA.id);
  assert.equal(controller.getState().phase, "list");
  assert.ok(
    render(NotesResultsRegion, { state: controller.getState() }).includes(
      harness.userA.note.title,
    ),
  );

  const recorder = installExpiryRecorder("/notes?q=halo");
  try {
    mode = "401";
    controller.setInput("halo");
    await controller.submitSearch("halo");
    const state = controller.getState();
    assert.equal(state.phase, "unauthorized");
    assert.deepEqual(state.notes, []);
    assert.equal(state.input, "");
    assert.equal(state.error, null);
    assert.equal(render(NotesResultsRegion, { state }), "");
    assert.equal(intercepted401.calls.length, 1);
    const transition = render(SessionTransition, {});
    assert.match(
      transition,
      /Sesi tidak valid atau telah berakhir\. Silakan masuk kembali\./,
    );
    assert.ok(!transition.includes(harness.userA.note.title));
    assert.ok(!transition.includes(harness.userA.note.content));
    assertNoInternalDom(transition);
    assert.equal(
      resolveLoginNotice({ reason: "session" })?.message,
      "Sesi tidak valid atau telah berakhir. Silakan masuk kembali.",
    );
  } finally {
    recorder.unsubscribe();
  }
  recorder.assertRedirect("/notes?q=halo");
});

test("E2E error UI: aksi tulis update 401 membersihkan catatan dan input lalu redirect login", async () => {
  const authFetch = makeHarnessFetch(
    harness.webBaseUrl,
    harness.userA.client.cookieHeader(),
  );
  const intercepted401 = staticResponseFetch(401, {
    error: {
      code: "UNAUTHENTICATED",
      message: "Sesi tidak valid atau telah berakhir.",
      requestId: "req-e2e-write-401",
    },
  });
  const note = harness.userA.note;
  const currentPath = `/notes/${note.id}/edit?q=${encodeURIComponent(harness.runId)}`;
  const recorder = installExpiryRecorder(currentPath);
  let outcome;
  let controller;
  try {
    controller = createNoteEditorController({
      mode: "edit",
      noteId: note.id,
      fetchNote: ({ id, signal }) =>
        getNote(id, { signal, fetchImpl: authFetch }),
      updateNote: ({ id, values, signal }) =>
        updateNote(id, { ...values }, { signal, fetchImpl: intercepted401 }),
      getNextPath: () => currentPath,
    });
    await controller.activateUser(harness.userA.id);
    const readyMarkup = render(NoteEditorView, {
      state: controller.getState(),
      listHref: "/notes",
      detailHref: `/notes/${note.id}`,
    });
    assert.ok(readyMarkup.includes(note.title));
    assert.ok(readyMarkup.includes(note.content));
    outcome = await controller.submit({
      title: "Judul rahasia baru E2E",
      content: "Isi rahasia baru E2E",
    });
  } finally {
    recorder.unsubscribe();
  }

  assert.equal(intercepted401.calls.length, 1);
  assert.equal(intercepted401.calls[0].init.method, "PUT");
  assert.equal(outcome.kind, "unauthorized");
  const state = controller.getState();
  assert.equal(state.phase, "unauthorized");
  assert.equal(state.note, null);
  assert.deepEqual(state.initialValues, { title: "", content: "" });
  assert.equal(state.formError, null);
  assert.deepEqual(state.fieldErrors, {});
  assert.equal(render(NoteEditorView, { state }), "");
  const transition = render(SessionTransition, {});
  assert.match(
    transition,
    /Sesi tidak valid atau telah berakhir\. Silakan masuk kembali\./,
  );
  assert.doesNotMatch(
    transition,
    /Judul rahasia baru E2E|Isi rahasia baru E2E/,
  );
  assertNoInternalDom(transition, [note.title, note.content]);
  recorder.assertRedirect(currentPath);
});

test("E2E error UI: detail/edit 404 identik untuk catatan tidak ada dan milik pengguna lain tanpa metadata", async () => {
  const authFetch = makeHarnessFetch(
    harness.webBaseUrl,
    harness.userA.client.cookieHeader(),
  );
  const missingId = await loadMissingNoteId(harness);
  const foreignId = harness.userB.note.id;
  const noteB = harness.userB.note;
  const detailMarkups = [];
  const editMarkups = [];

  for (const noteId of [missingId, foreignId]) {
    const detail = createNoteDetailController({
      noteId,
      fetchNote: ({ id, signal }) =>
        getNote(id, { signal, fetchImpl: authFetch }),
      deleteNote: ({ id, signal }) =>
        deleteNote(id, { signal, fetchImpl: authFetch }),
    });
    await detail.activateUser(harness.userA.id);
    const detailState = detail.getState();
    assert.equal(detailState.phase, "not-found");
    assert.equal(detailState.note, null);
    assert.equal(detailState.error, null);
    const detailMarkup = render(NoteDetailView, {
      state: detailState,
      listHref: "/notes",
    });
    assert.match(detailMarkup, /Catatan tidak ditemukan/);
    assert.match(detailMarkup, /Catatan yang Anda cari tidak tersedia\./);
    assert.match(
      detailMarkup,
      /href="\/notes"[^>]*>Kembali ke daftar catatan<\/a>/,
    );
    assert.doesNotMatch(detailMarkup, /<button|<form|<article|<time/);
    assert.doesNotMatch(detailMarkup, /Ubah|Hapus|role="alert"/);
    assertNoInternalDom(detailMarkup, [
      noteB.title,
      noteB.content,
      harness.userB.email,
    ]);
    detailMarkups.push(detailMarkup);

    const editor = createNoteEditorController({
      mode: "edit",
      noteId,
      fetchNote: ({ id, signal }) =>
        getNote(id, { signal, fetchImpl: authFetch }),
      updateNote: ({ id, values, signal }) =>
        updateNote(id, values, { signal, fetchImpl: authFetch }),
    });
    await editor.activateUser(harness.userA.id);
    const editState = editor.getState();
    assert.equal(editState.phase, "not-found");
    assert.equal(editState.note, null);
    assert.deepEqual(editState.initialValues, { title: "", content: "" });
    const editMarkup = render(NoteEditorView, {
      state: editState,
      listHref: "/notes",
    });
    assert.match(editMarkup, /Catatan tidak ditemukan/);
    assert.doesNotMatch(editMarkup, /<form|<button|<input|<textarea/);
    assertNoInternalDom(editMarkup, [
      noteB.title,
      noteB.content,
      harness.userB.email,
    ]);
    editMarkups.push(editMarkup);
  }

  assert.equal(detailMarkups[0], detailMarkups[1]);
  assert.equal(editMarkups[0], editMarkups[1]);

  for (const kind of ["detail", "edit"]) {
    const state =
      kind === "detail"
        ? await (async () => {
            const controller = createNoteDetailController({
              noteId: "bukan-id",
              fetchNote: ({ id, signal }) =>
                getNote(id, { signal, fetchImpl: authFetch }),
              deleteNote: ({ id, signal }) =>
                deleteNote(id, { signal, fetchImpl: authFetch }),
            });
            await controller.activateUser(harness.userA.id);
            return controller.getState();
          })()
        : await (async () => {
            const controller = createNoteEditorController({
              mode: "edit",
              noteId: "bukan-id",
              fetchNote: ({ id, signal }) =>
                getNote(id, { signal, fetchImpl: authFetch }),
              updateNote: ({ id, values, signal }) =>
                updateNote(id, values, { signal, fetchImpl: authFetch }),
            });
            await controller.activateUser(harness.userA.id);
            return controller.getState();
          })();
    assert.equal(state.phase, "error", kind);
    assert.equal(state.note, null, kind);
    assert.equal(state.error?.message, ERROR_MESSAGES.invalidNoteLink, kind);
    const markup =
      kind === "detail"
        ? render(NoteDetailView, { state, listHref: "/notes" })
        : render(NoteEditorView, { state, listHref: "/notes" });
    assert.match(markup, /role="alert"/, kind);
    assert.match(markup, /Tautan catatan tidak valid\./, kind);
    assert.doesNotMatch(markup, /<form|<input|<textarea|<article/, kind);
    assertNoInternalDom(markup, [noteB.title, noteB.content]);
  }
});

test("E2E error UI: respons non-envelope deterministik menjadi pesan umum tanpa dump mentah", async () => {
  let navigated = null;
  const loginNonEnvelope = await withGlobalFetch(
    rawResponseFetch(
      400,
      "<html><body>panic: SQLSTATE 23505 SELECT * FROM users secret.internal</body></html>",
      "text/html",
    ),
    () =>
      submitLogin({
        values: { email: "ada@example.com", password: "rahasia123" },
        next: "/notes",
        navigate: (destination) => {
          navigated = destination;
        },
      }),
  );
  assert.equal(navigated, null);
  assert.equal(loginNonEnvelope.kind, "submit-error");
  assert.equal(loginNonEnvelope.formError, ERROR_MESSAGES.generic);
  assert.deepEqual(loginNonEnvelope.fieldErrors, {});
  const loginMarkup = renderAuthErrors({
    formError: loginNonEnvelope.formError,
    fieldErrors: loginNonEnvelope.fieldErrors,
  });
  assert.match(
    loginMarkup,
    /Permintaan tidak dapat diproses\. Silakan coba lagi\./,
  );
  assertNoInternalDom(loginMarkup);

  const recorder = installExpiryRecorder("/notes");
  try {
    const controller = createNotesController({
      fetchNotes: ({ q, signal }) =>
        listNotes({
          q,
          signal,
          fetchImpl: rawResponseFetch(
            500,
            "<html>panic: SELECT * FROM notes secret.internal</html>",
            "text/html",
          ),
        }),
    });
    await controller.activateUser(harness.userA.id);
    const state = controller.getState();
    assert.equal(state.phase, "error");
    assert.deepEqual(state.notes, []);
    assert.equal(state.error?.message, ERROR_MESSAGES.generic);
    const markup = render(NotesResultsRegion, { state, onRetry: () => {} });
    assert.match(markup, /role="alert"/);
    assert.match(
      markup,
      /Permintaan tidak dapat diproses\. Silakan coba lagi\./,
    );
    assert.doesNotMatch(markup, /<article/);
    assertNoInternalDom(markup, [
      harness.userA.note.title,
      harness.userA.note.content,
    ]);
    assert.deepEqual(recorder.events, []);
  } finally {
    recorder.unsubscribe();
  }
});
