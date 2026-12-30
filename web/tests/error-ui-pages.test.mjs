import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { ErrorMessage } = await import("../components/ErrorMessage.tsx");
const { FormField } = await import("../components/auth/FormField.tsx");
const { NotesSearchForm } = await import(
  "../components/notes/NotesSearchForm.tsx"
);
const { NotesResultsRegion } = await import(
  "../components/notes/NotesResultsRegion.tsx"
);
const { NoteDetailView } = await import(
  "../components/notes/NoteDetailView.tsx"
);
const { NoteEditorView } = await import(
  "../components/notes/NoteEditorView.tsx"
);
const { SessionTransition } = await import(
  "../components/auth/SessionTransition.tsx"
);
const { ERROR_MESSAGES } = await import("../lib/errors.ts");
const { resolveLoginNotice } = await import("../lib/auth/login-notice.ts");
const { submitLogin } = await import("../lib/auth/login-flow.ts");
const { submitRegistration } = await import(
  "../lib/auth/register-flow.ts"
);
const { createNotesController } = await import(
  "../lib/notes/notes-controller.ts"
);
const { createNoteDetailController } = await import(
  "../lib/notes/note-detail-controller.ts"
);
const { createNoteEditorController } = await import(
  "../lib/notes/note-editor-controller.ts"
);
const { createSessionExpiryController } = await import(
  "../lib/auth/session-expiry.ts"
);
const { subscribeSessionExpired } = await import(
  "../lib/auth/session-events.ts"
);
const {
  listNotes,
  getNote,
  deleteNote,
  createNote,
  updateNote,
} = await import("../lib/api/notes.ts");

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const USER = {
  id: "user-1",
  email: "pemilik@example.test",
};

const NOTE = {
  id: "42",
  user_id: USER.id,
  title: "Judul lama rahasia",
  content: "Isi lama rahasia",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T03:04:05Z",
};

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

function assertNoInternalDom(markup, extraForbidden = []) {
  for (const marker of [...INTERNAL_MARKERS, ...extraForbidden]) {
    assert.ok(
      !markup.includes(marker),
      `DOM tidak boleh memuat penanda internal: ${marker}`,
    );
  }
  assert.doesNotMatch(markup, /<(?:script|html|body)\b/i);
}

test("halaman login: 400 validasi dan 401 INVALID_CREDENTIALS menampilkan pesan terpetakan", async () => {
  let expiredEvents = 0;
  const unsubscribe = subscribeSessionExpired(() => {
    expiredEvents += 1;
  });
  try {
    let calls = 0;
    let navigated = null;
    const validation = await withFetch(
      async () => {
        calls += 1;
        return errorResponse(400, {
          code: "VALIDATION_ERROR",
          message: "panic: SELECT * FROM users",
          details: {
            email: "Format email tidak valid.",
            password: "Kata sandi minimal 8 karakter.",
            body: "Body permintaan harus berupa objek JSON.",
          },
          requestId: "req-login-400",
        });
      },
      () =>
        submitLogin({
          values: { email: "ada@example.com", password: "rahasia123" },
          next: "/notes",
          navigate: (destination) => {
            navigated = destination;
          },
        }),
    );
    assert.equal(calls, 1);
    assert.equal(navigated, null);
    assert.equal(validation.kind, "submit-error");
    assert.equal(validation.formError, "Body permintaan harus berupa objek JSON.");
    assert.equal(validation.fieldErrors.email, "Format email tidak valid.");
    assert.equal(
      validation.fieldErrors.password,
      "Kata sandi minimal 8 karakter.",
    );
    const validationMarkup = renderAuthErrors({
      formError: validation.formError,
      fieldErrors: validation.fieldErrors,
    });
    assert.match(validationMarkup, /role="alert"/);
    assert.match(validationMarkup, /Body permintaan harus berupa objek JSON\./);
    assert.match(validationMarkup, /Format email tidak valid\./);
    assert.match(validationMarkup, /Kata sandi minimal 8 karakter\./);
    assert.match(validationMarkup, /aria-invalid="true"/);
    assertNoInternalDom(validationMarkup);

    const withoutDetails = await withFetch(
      async () =>
        errorResponse(400, {
          code: "VALIDATION_ERROR",
          message: "Input tidak valid.",
          requestId: "req-login-400-empty",
        }),
      () =>
        submitLogin({
          values: { email: "ada@example.com", password: "rahasia123" },
          next: "/notes",
          navigate: () => {
            navigated = "/unexpected";
          },
        }),
    );
    assert.equal(withoutDetails.kind, "submit-error");
    assert.equal(withoutDetails.formError, ERROR_MESSAGES.validation);
    assert.deepEqual(withoutDetails.fieldErrors, {});
    assert.equal(navigated, null);

    const credentials = await withFetch(
      async () =>
        errorResponse(401, {
          code: "INVALID_CREDENTIALS",
          message: "Email atau password salah.",
          requestId: "req-login-401",
        }),
      () =>
        submitLogin({
          values: { email: "ada@example.com", password: "rahasia123" },
          next: "/notes",
          navigate: (destination) => {
            navigated = destination;
          },
        }),
    );
    assert.equal(credentials.kind, "submit-error");
    assert.equal(credentials.formError, "Email atau password salah.");
    assert.deepEqual(credentials.fieldErrors, {});
    assert.equal(navigated, null);
    const credentialsMarkup = renderAuthErrors({
      formError: credentials.formError,
      fieldErrors: credentials.fieldErrors,
    });
    assert.match(credentialsMarkup, /Email atau password salah\./);
    assert.doesNotMatch(credentialsMarkup, /Sesi tidak valid atau telah berakhir/);
    assertNoInternalDom(credentialsMarkup);
  } finally {
    unsubscribe();
  }
  assert.equal(expiredEvents, 0);
});

test("halaman registrasi: 400 validasi dan 409 EMAIL_ALREADY_EXISTS menampilkan pesan terpetakan", async () => {
  let navigated = null;
  const validation = await withFetch(
    async () =>
      errorResponse(400, {
        code: "VALIDATION_ERROR",
        message: "SELECT * FROM users panic",
        details: {
          email: "Email tidak valid.",
          body: "Body permintaan tidak boleh berisi field yang tidak dikenal.",
          unknown: "secret.internal",
        },
        requestId: "req-register-400",
      }),
    () =>
      submitRegistration({
        values: { email: "ada@example.com", password: "rahasia123" },
        next: "/notes",
        navigate: (destination) => {
          navigated = destination;
        },
      }),
  );
  assert.equal(navigated, null);
  assert.equal(validation.kind, "submit-error");
  assert.equal(
    validation.formError,
    "Body permintaan tidak boleh berisi field yang tidak dikenal.",
  );
  assert.equal(validation.fieldErrors.email, "Email tidak valid.");
  const validationMarkup = renderAuthErrors({
    formError: validation.formError,
    fieldErrors: validation.fieldErrors,
  });
  assert.match(validationMarkup, /role="alert"/);
  assert.match(validationMarkup, /Email tidak valid\./);
  assert.match(validationMarkup, /aria-invalid="true"/);
  assertNoInternalDom(validationMarkup);

  const conflict = await withFetch(
    async () =>
      errorResponse(409, {
        code: "EMAIL_ALREADY_EXISTS",
        message: "constraint users_email_key SQLSTATE 23505",
        requestId: "req-register-409",
      }),
    () =>
      submitRegistration({
        values: { email: "ada@example.com", password: "rahasia123" },
        next: "/notes",
        navigate: (destination) => {
          navigated = destination;
        },
      }),
  );
  assert.equal(navigated, null);
  assert.equal(conflict.kind, "submit-error");
  assert.equal(conflict.formError, "Email sudah terdaftar.");
  assert.equal(conflict.fieldErrors.email, "Email sudah terdaftar.");
  const conflictMarkup = renderAuthErrors({
    formError: conflict.formError,
    fieldErrors: conflict.fieldErrors,
  });
  assert.match(conflictMarkup, /role="alert"/);
  assert.match(conflictMarkup, /Email sudah terdaftar\./);
  assert.match(conflictMarkup, /aria-invalid="true"/);
  assert.match(conflictMarkup, /id="email-error"/);
  assertNoInternalDom(conflictMarkup);
});

test("halaman daftar/pencarian: 400 field q mempertahankan input dan membersihkan daftar lama", async () => {
  let mode = "success";
  let lastUrl = null;
  globalThis.fetch = async (url) => {
    lastUrl = String(url);
    if (mode === "success") {
      return jsonResponse({ data: [NOTE], meta: { requestId: "req-list" } });
    }
    return errorResponse(400, {
      code: "VALIDATION_ERROR",
      message: "SELECT * FROM notes panic secret.internal",
      details: {
        q: "Pencarian maksimal 100 karakter.",
        unknown: "secret.internal",
      },
      requestId: "req-notes-400",
    });
  };
  const controller = createNotesController({
    fetchNotes: ({ q, signal }) => listNotes({ q, signal }),
  });
  await controller.activateUser(USER.id);
  assert.ok(
    render(NotesResultsRegion, { state: controller.getState() }).includes(
      NOTE.title,
    ),
  );

  mode = "400";
  controller.setInput("halo");
  await controller.submitSearch("halo");
  assert.equal(lastUrl, "/api/v1/notes?q=halo");
  const state = controller.getState();
  assert.equal(state.phase, "error");
  assert.deepEqual(state.notes, []);
  assert.equal(state.input, "halo");
  assert.equal(state.error?.fieldErrors?.q, "Pencarian maksimal 100 karakter.");
  assert.equal(state.error?.message, ERROR_MESSAGES.validation);
  assert.ok(!JSON.stringify(state.error).includes("secret.internal"));

  const searchMarkup = render(NotesSearchForm, {
    value: state.input,
    onChange: () => {},
    onSubmit: () => {},
    onClear: () => {},
    validationError: state.validationError ?? state.error?.fieldErrors?.q ?? null,
  });
  assert.match(searchMarkup, /value="halo"/);
  assert.match(searchMarkup, /aria-invalid="true"/);
  assert.match(searchMarkup, /Pencarian maksimal 100 karakter\./);
  assertNoInternalDom(searchMarkup);

  const resultsMarkup = render(NotesResultsRegion, {
    state,
    onRetry: () => {},
    onRefocusSearch: () => {},
  });
  assert.match(resultsMarkup, /role="alert"/);
  assert.match(resultsMarkup, /Gagal memuat catatan/);
  assert.match(resultsMarkup, /Pencarian maksimal 100 karakter\./);
  assert.match(resultsMarkup, /Ubah pencarian/);
  assert.doesNotMatch(resultsMarkup, /<article/);
  assert.ok(!resultsMarkup.includes(NOTE.title));
  assert.ok(!resultsMarkup.includes(NOTE.content));
  assertNoInternalDom(resultsMarkup);
});

test("halaman daftar/pencarian: 401 aksi baca membersihkan data, redirect login, dan pesan sesi sama", async () => {
  let mode = "success";
  globalThis.fetch = async () => {
    if (mode === "success") {
      return jsonResponse({ data: [NOTE], meta: { requestId: "req-list" } });
    }
    return errorResponse(401, {
      code: "UNAUTHENTICATED",
      message: "Sesi tidak valid atau telah berakhir.",
      requestId: "req-notes-401",
    });
  };
  const controller = createNotesController({
    fetchNotes: ({ q, signal }) => listNotes({ q, signal }),
  });
  await controller.activateUser(USER.id);
  assert.equal(controller.getState().phase, "list");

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

    const transition = render(SessionTransition, {});
    assert.match(
      transition,
      /Sesi tidak valid atau telah berakhir\. Silakan masuk kembali\./,
    );
    assert.doesNotMatch(transition, /Judul lama rahasia|Isi lama rahasia/);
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

test("aksi tulis create 401 membersihkan form, redirect login, dan tidak merender data", async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return errorResponse(401, {
      code: "UNAUTHENTICATED",
      message: "Sesi tidak valid atau telah berakhir.",
      requestId: "req-create-401",
    });
  };
  const recorder = installExpiryRecorder("/notes/new?q=halo");
  let outcome;
  let controller;
  try {
    controller = createNoteEditorController({
      mode: "create",
      createNote: ({ values, signal }) => createNote(values, { signal }),
      getNextPath: () => "/notes/new?q=halo",
    });
    await controller.activateUser(USER.id);
    outcome = await controller.submit({
      title: "Judul rahasia ditulis",
      content: "Isi rahasia ditulis",
    });
  } finally {
    recorder.unsubscribe();
  }

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/notes");
  assert.equal(calls[0].init.method, "POST");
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
  assert.doesNotMatch(transition, /Judul rahasia ditulis|Isi rahasia ditulis/);
  assertNoInternalDom(transition);
  recorder.assertRedirect("/notes/new?q=halo");
});

test("aksi tulis update 401 membersihkan catatan dan input lalu redirect login tanpa data", async () => {
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls += 1;
    if (init?.method === "GET") {
      return jsonResponse({ data: NOTE, meta: { requestId: "req-load" } });
    }
    return errorResponse(401, {
      code: "UNAUTHENTICATED",
      message: "Sesi tidak valid atau telah berakhir.",
      requestId: "req-update-401",
    });
  };
  const recorder = installExpiryRecorder("/notes/42/edit?q=halo");
  let outcome;
  let controller;
  try {
    controller = createNoteEditorController({
      mode: "edit",
      noteId: NOTE.id,
      fetchNote: ({ id, signal }) => getNote(id, { signal }),
      updateNote: ({ id, values, signal }) =>
        updateNote(id, values, { signal }),
      getNextPath: () => "/notes/42/edit?q=halo",
    });
    await controller.activateUser(USER.id);
    const readyMarkup = render(NoteEditorView, {
      state: controller.getState(),
      listHref: "/notes?q=halo",
      detailHref: "/notes/42?q=halo",
    });
    assert.ok(readyMarkup.includes(NOTE.title));
    assert.ok(readyMarkup.includes(NOTE.content));
    outcome = await controller.submit({
      title: "Judul baru rahasia",
      content: "Isi baru rahasia",
    });
  } finally {
    recorder.unsubscribe();
  }

  assert.equal(calls, 2);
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
    /Judul lama rahasia|Isi lama rahasia|Judul baru rahasia|Isi baru rahasia/,
  );
  assertNoInternalDom(transition);
  recorder.assertRedirect("/notes/42/edit?q=halo");
});

test("detail dan edit 400 menampilkan pesan validasi aman tanpa metadata atau detail internal", async () => {
  const error400 = {
    code: "VALIDATION_ERROR",
    message: "panic: SELECT * FROM notes secret.internal",
    details: {
      id: "SELECT * FROM notes",
      owner: "secret.internal",
    },
    requestId: "req-detail-400",
  };

  for (const kind of ["detail", "edit"]) {
    globalThis.fetch = async () => errorResponse(400, error400);
    const state =
      kind === "detail"
        ? await (async () => {
            const controller = createNoteDetailController({
              noteId: NOTE.id,
              fetchNote: ({ id, signal }) => getNote(id, { signal }),
              deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
            });
            await controller.activateUser(USER.id);
            return controller.getState();
          })()
        : await (async () => {
            const controller = createNoteEditorController({
              mode: "edit",
              noteId: NOTE.id,
              fetchNote: ({ id, signal }) => getNote(id, { signal }),
              updateNote: ({ id, values, signal }) =>
                updateNote(id, values, { signal }),
            });
            await controller.activateUser(USER.id);
            return controller.getState();
          })();
    assert.equal(state.phase, "error", kind);
    assert.equal(state.note, null, kind);
    assert.equal(state.error?.message, ERROR_MESSAGES.invalidNoteLink, kind);
    const markup =
      kind === "detail"
        ? render(NoteDetailView, { state, listHref: "/notes?q=halo" })
        : render(NoteEditorView, { state, listHref: "/notes?q=halo" });
    assert.match(markup, /role="alert"/, kind);
    assert.match(markup, /Tautan catatan tidak valid\./, kind);
    assert.doesNotMatch(markup, /<form|<input|<textarea|<article/, kind);
    assert.doesNotMatch(
      markup,
      /Judul lama rahasia|Isi lama rahasia|owner|user_id/i,
      kind,
    );
    assertNoInternalDom(markup, ["SELECT * FROM notes"]);
  }

  globalThis.fetch = async (url, init) => {
    if (init?.method === "GET") {
      return jsonResponse({ data: NOTE, meta: { requestId: "req-load" } });
    }
    return errorResponse(400, {
      code: "VALIDATION_ERROR",
      message: "SELECT * FROM notes panic",
      details: {
        title: "Judul wajib diisi.",
        content: "Isi berisi karakter yang tidak valid.",
        owner: "secret.internal",
      },
      requestId: "req-update-400",
    });
  };
  const editor = createNoteEditorController({
    mode: "edit",
    noteId: NOTE.id,
    fetchNote: ({ id, signal }) => getNote(id, { signal }),
    updateNote: ({ id, values, signal }) => updateNote(id, values, { signal }),
  });
  await editor.activateUser(USER.id);
  const outcome = await editor.submit({
    title: "Judul pengguna",
    content: "Isi pengguna",
  });
  assert.equal(outcome.kind, "validation");
  assert.deepEqual(outcome.fieldErrors, {
    title: "Judul wajib diisi.",
    content: "Isi berisi karakter yang tidak valid.",
  });
  const state = editor.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.formError, ERROR_MESSAGES.validation);
  assert.equal(state.fieldErrors.title, "Judul wajib diisi.");
  assert.equal(
    state.fieldErrors.content,
    "Isi berisi karakter yang tidak valid.",
  );
  const markup = render(NoteEditorView, {
    state,
    listHref: "/notes?q=halo",
    detailHref: "/notes/42?q=halo",
  });
  assert.match(markup, /role="alert"/);
  assert.match(markup, /Judul wajib diisi\./);
  assert.match(markup, /Isi berisi karakter yang tidak valid\./);
  assert.match(markup, /aria-invalid="true"/);
  assertNoInternalDom(markup, ["SELECT * FROM notes", "secret.internal"]);
});

test("detail dan edit 404 identik untuk catatan tidak ada dan milik pengguna lain tanpa metadata", async () => {
  const scenarios = [
    {
      noteId: "999001",
      payload: {
        code: "NOT_FOUND",
        message: "Data tidak ditemukan.",
        requestId: "req-404-missing",
      },
    },
    {
      noteId: "777002",
      payload: {
        code: "NOT_FOUND",
        message: "<html>panic secret.internal</html>",
        details: {
          owner: "user-2",
          title: "Judul rahasia pengguna lain",
          content: "Isi rahasia pengguna lain",
        },
        requestId: "req-404-foreign",
      },
    },
  ];
  const detailMarkups = [];
  const editMarkups = [];

  for (const scenario of scenarios) {
    globalThis.fetch = async () => errorResponse(404, scenario.payload);

    const detail = createNoteDetailController({
      noteId: scenario.noteId,
      fetchNote: ({ id, signal }) => getNote(id, { signal }),
      deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
    });
    await detail.activateUser(USER.id);
    const detailState = detail.getState();
    assert.equal(detailState.phase, "not-found");
    assert.equal(detailState.note, null);
    assert.equal(detailState.error, null);
    const detailMarkup = render(NoteDetailView, {
      state: detailState,
      listHref: "/notes?q=halo",
    });
    assert.match(detailMarkup, /Data tidak ditemukan/);
    assert.match(detailMarkup, /Data yang Anda cari tidak tersedia\./);
    assert.match(
      detailMarkup,
      /href="\/notes\?q=halo"[^>]*>Kembali ke daftar catatan<\/a>/,
    );
    assert.doesNotMatch(detailMarkup, /<button|<form|<article|<time/);
    assert.doesNotMatch(detailMarkup, /Ubah|Hapus|role="alert"/);
    assert.doesNotMatch(
      detailMarkup,
      /Judul lama rahasia|Isi lama rahasia|Judul rahasia pengguna lain|Isi rahasia pengguna lain|user-2|secret\.internal|<html/i,
    );
    assertNoInternalDom(detailMarkup, [
      "Judul rahasia pengguna lain",
      "Isi rahasia pengguna lain",
    ]);
    detailMarkups.push(detailMarkup);

    const editor = createNoteEditorController({
      mode: "edit",
      noteId: scenario.noteId,
      fetchNote: ({ id, signal }) => getNote(id, { signal }),
      updateNote: ({ id, values, signal }) =>
        updateNote(id, values, { signal }),
    });
    await editor.activateUser(USER.id);
    const editState = editor.getState();
    assert.equal(editState.phase, "not-found");
    assert.equal(editState.note, null);
    assert.deepEqual(editState.initialValues, { title: "", content: "" });
    const editMarkup = render(NoteEditorView, {
      state: editState,
      listHref: "/notes?q=halo",
    });
    assert.match(editMarkup, /Data tidak ditemukan/);
    assert.doesNotMatch(editMarkup, /<form|<button|<input|<textarea/);
    assert.doesNotMatch(
      editMarkup,
      /Judul lama rahasia|Isi lama rahasia|Judul rahasia pengguna lain|Isi rahasia pengguna lain|user-2|secret\.internal|<html/i,
    );
    assertNoInternalDom(editMarkup, [
      "Judul rahasia pengguna lain",
      "Isi rahasia pengguna lain",
    ]);
    editMarkups.push(editMarkup);
  }

  assert.equal(detailMarkups[0], detailMarkups[1]);
  assert.equal(editMarkups[0], editMarkups[1]);

  globalThis.fetch = async (url, init) => {
    if (init?.method === "GET") {
      return jsonResponse({ data: NOTE, meta: { requestId: "req-load" } });
    }
    return errorResponse(404, {
      code: "NOT_FOUND",
      message: "SELECT * FROM notes secret.internal",
      details: {
        owner: "user-2",
        title: "Judul rahasia pengguna lain",
      },
      requestId: "req-update-404",
    });
  };
  const editor = createNoteEditorController({
    mode: "edit",
    noteId: NOTE.id,
    fetchNote: ({ id, signal }) => getNote(id, { signal }),
    updateNote: ({ id, values, signal }) => updateNote(id, values, { signal }),
  });
  await editor.activateUser(USER.id);
  const outcome = await editor.submit({
    title: "Judul baru",
    content: "Isi baru",
  });
  assert.deepEqual(outcome, { kind: "not-found" });
  const state = editor.getState();
  assert.equal(state.phase, "not-found");
  assert.equal(state.note, null);
  assert.deepEqual(state.initialValues, { title: "", content: "" });
  const markup = render(NoteEditorView, { state, listHref: "/notes?q=halo" });
  assert.match(markup, /Data tidak ditemukan/);
  assert.doesNotMatch(markup, /Judul lama rahasia|Isi lama rahasia|Judul baru|Isi baru/);
  assertNoInternalDom(markup);
});

test("detail dan edit 401 memakai pesan sesi sama, redirect login, dan tidak merender data", async () => {
  globalThis.fetch = async () =>
    errorResponse(401, {
      code: "UNAUTHENTICATED",
      message: "Sesi tidak valid atau telah berakhir.",
      requestId: "req-detail-401",
    });

  let detailState;
  const detailRecorder = installExpiryRecorder("/notes/42?q=halo");
  try {
    const detail = createNoteDetailController({
      noteId: NOTE.id,
      fetchNote: ({ id, signal }) => getNote(id, { signal }),
      deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
      getNextPath: () => "/notes/42?q=halo",
    });
    await detail.activateUser(USER.id);
    detailState = detail.getState();
  } finally {
    detailRecorder.unsubscribe();
  }
  assert.equal(detailState.phase, "unauthorized");
  assert.equal(detailState.note, null);
  assert.equal(detailState.deleteError, null);
  assert.equal(detailState.error?.message, ERROR_MESSAGES.sessionExpired);
  assert.equal(render(NoteDetailView, { state: detailState }), "");
  const detailTransition = render(SessionTransition, {});
  assert.match(
    detailTransition,
    /Sesi tidak valid atau telah berakhir\. Silakan masuk kembali\./,
  );
  assert.doesNotMatch(detailTransition, /Judul lama rahasia|Isi lama rahasia/);
  detailRecorder.assertRedirect("/notes/42?q=halo");

  let editState;
  const editRecorder = installExpiryRecorder("/notes/42/edit?q=halo");
  try {
    const editor = createNoteEditorController({
      mode: "edit",
      noteId: NOTE.id,
      fetchNote: ({ id, signal }) => getNote(id, { signal }),
      updateNote: ({ id, values, signal }) =>
        updateNote(id, values, { signal }),
      getNextPath: () => "/notes/42/edit?q=halo",
    });
    await editor.activateUser(USER.id);
    editState = editor.getState();
  } finally {
    editRecorder.unsubscribe();
  }
  assert.equal(editState.phase, "unauthorized");
  assert.equal(editState.note, null);
  assert.deepEqual(editState.initialValues, { title: "", content: "" });
  assert.equal(editState.error?.message, ERROR_MESSAGES.sessionExpired);
  assert.equal(render(NoteEditorView, { state: editState }), "");
  const editTransition = render(SessionTransition, {});
  assert.match(
    editTransition,
    /Sesi tidak valid atau telah berakhir\. Silakan masuk kembali\./,
  );
  assert.doesNotMatch(editTransition, /Judul lama rahasia|Isi lama rahasia/);
  editRecorder.assertRedirect("/notes/42/edit?q=halo");
});

test("respons non-envelope dan status tak dikenal menjadi pesan umum tanpa JSON mentah atau detail internal", async () => {
  let navigated = null;
  const nonEnvelopeLogin = await withFetch(
    async () =>
      new Response(
        "<html><body>panic: SQLSTATE 23505 SELECT * FROM users secret.internal</body></html>",
        {
          status: 400,
          headers: { "content-type": "text/html" },
        },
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
  assert.equal(nonEnvelopeLogin.kind, "submit-error");
  assert.equal(nonEnvelopeLogin.formError, ERROR_MESSAGES.generic);
  assert.deepEqual(nonEnvelopeLogin.fieldErrors, {});
  const loginMarkup = renderAuthErrors({
    formError: nonEnvelopeLogin.formError,
    fieldErrors: nonEnvelopeLogin.fieldErrors,
  });
  assert.match(loginMarkup, /Permintaan tidak dapat diproses\. Silakan coba lagi\./);
  assertNoInternalDom(loginMarkup, ["<html>"]);

  const recorder = installExpiryRecorder("/notes?q=halo");
  try {
    globalThis.fetch = async () =>
      new Response(
        '{"error":"bukan-envelope","sql":"SELECT * FROM notes secret.internal"}',
        {
          status: 401,
          headers: { "content-type": "application/json" },
        },
      );
    const controller = createNotesController({
      fetchNotes: ({ q, signal }) => listNotes({ q, signal }),
    });
    await controller.activateUser(USER.id);
    const state = controller.getState();
    assert.equal(state.phase, "error");
    assert.deepEqual(state.notes, []);
    assert.equal(state.error?.message, ERROR_MESSAGES.generic);
    assert.doesNotMatch(state.error?.message ?? "", /secret\.internal|SELECT/i);
    const markup = render(NotesResultsRegion, {
      state,
      onRetry: () => {},
    });
    assert.match(markup, /role="alert"/);
    assert.match(markup, /Permintaan tidak dapat diproses\. Silakan coba lagi\./);
    assert.doesNotMatch(markup, /<article|Judul lama rahasia|Isi lama rahasia/);
    assertNoInternalDom(markup, ["SELECT * FROM notes"]);
    assert.deepEqual(recorder.events, [], "non-envelope 401 bukan sesi kanonik");
  } finally {
    recorder.unsubscribe();
  }

  globalThis.fetch = async () =>
    errorResponse(418, {
      code: "TEAPOT",
      message: "panic: SELECT * FROM notes secret.internal",
      requestId: "req-418",
    });
  const detail = createNoteDetailController({
    noteId: NOTE.id,
    fetchNote: ({ id, signal }) => getNote(id, { signal }),
    deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
  });
  await detail.activateUser(USER.id);
  const detailState = detail.getState();
  assert.equal(detailState.phase, "error");
  assert.equal(detailState.error?.message, ERROR_MESSAGES.generic);
  const detailMarkup = render(NoteDetailView, { state: detailState });
  assert.match(detailMarkup, /role="alert"/);
  assert.match(detailMarkup, /Permintaan tidak dapat diproses\. Silakan coba lagi\./);
  assertNoInternalDom(detailMarkup, ["SELECT * FROM notes"]);
});
