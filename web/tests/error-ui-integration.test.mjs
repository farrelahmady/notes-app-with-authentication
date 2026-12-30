import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { NotesResultsRegion } = await import(
  "../components/notes/NotesResultsRegion.tsx"
);
const { NotesSearchForm } = await import(
  "../components/notes/NotesSearchForm.tsx"
);
const { NoteDetailView } = await import(
  "../components/notes/NoteDetailView.tsx"
);
const { SessionTransition } = await import(
  "../components/auth/SessionTransition.tsx"
);
const { createNotesController } = await import(
  "../lib/notes/notes-controller.ts"
);
const { createNoteDetailController } = await import(
  "../lib/notes/note-detail-controller.ts"
);
const { createSessionExpiryController } = await import(
  "../lib/auth/session-expiry.ts"
);
const { subscribeSessionExpired } = await import(
  "../lib/auth/session-events.ts"
);
const { listNotes, getNote, deleteNote } = await import(
  "../lib/api/notes.ts"
);

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const NOTE = {
  id: "42",
  user_id: "user-1",
  title: "Judul rahasia",
  content: "Isi rahasia",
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

function errorResponse(status, error) {
  return jsonResponse({ error }, { status });
}

function render(Component, props) {
  return renderToStaticMarkup(React.createElement(Component, props));
}

function withExpiryRecorder(currentPath) {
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
    },
  };
}

test("401 aksi daftar membersihkan state catatan dan tidak merender data apa pun", async () => {
  globalThis.fetch = async () =>
    errorResponse(401, {
      code: "UNAUTHENTICATED",
      message: "Sesi tidak valid atau telah berakhir.",
      requestId: "req-401",
    });
  const recorder = withExpiryRecorder("/notes/42?q=halo");
  try {
    const controller = createNotesController({
      fetchNotes: ({ q, signal }) => listNotes({ q, signal }),
    });
    await controller.activateUser("user-1", "halo");
    const state = controller.getState();
    assert.equal(state.phase, "unauthorized");
    assert.deepEqual(state.notes, []);
    assert.equal(state.input, "");
    assert.equal(state.error, null);
    assert.equal(render(NotesResultsRegion, { state }), "");
    assert.ok(!render(NotesResultsRegion, { state }).includes(NOTE.title));
  } finally {
    recorder.unsubscribe();
  }
  recorder.assertRedirect("/notes/42?q=halo");
  assert.match(
    render(SessionTransition, {}),
    /Sesi tidak valid atau telah berakhir\. Silakan masuk kembali\./,
  );
  const transition = render(SessionTransition, {});
  assert.doesNotMatch(transition, /Judul rahasia|Isi rahasia/);
});

test("401 detail membersihkan catatan sebelum redirect login", async () => {
  globalThis.fetch = async () =>
    errorResponse(401, {
      code: "UNAUTHENTICATED",
      message: "Sesi tidak valid atau telah berakhir.",
      requestId: "req-401-detail",
    });
  const recorder = withExpiryRecorder("/notes/42?q=halo");
  try {
    const controller = createNoteDetailController({
      noteId: "42",
      fetchNote: ({ id, signal }) => getNote(id, { signal }),
      deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
      getNextPath: () => "/notes/42?q=halo",
    });
    await controller.activateUser("user-1");
    const state = controller.getState();
    assert.equal(state.phase, "unauthorized");
    assert.equal(state.note, null);
    assert.equal(state.deleteError, null);
    assert.equal(state.error?.kind, "unauthorized");
    assert.equal(
      state.error?.message,
      "Sesi tidak valid atau telah berakhir. Silakan masuk kembali.",
    );
    assert.equal(render(NoteDetailView, { state }), "");
    assert.doesNotMatch(render(NoteDetailView, { state }), /judul rahasia|isi rahasia/i);
  } finally {
    recorder.unsubscribe();
  }
  recorder.assertRedirect("/notes/42?q=halo");
});

test("400 pencarian dari server menandai field q, mempertahankan input, tanpa empty-state menyesatkan", async () => {
  globalThis.fetch = async () =>
    errorResponse(400, {
      code: "VALIDATION_ERROR",
      message: "Input tidak valid.",
      details: { q: "Pencarian maksimal 100 karakter." },
      requestId: "req-400",
    });
  const controller = createNotesController({
    fetchNotes: ({ q, signal }) => listNotes({ q, signal }),
  });
  await controller.activateUser("user-1");
  const input = "kata kunci yang dicari";
  controller.setInput(input);
  await controller.submitSearch(input);
  const state = controller.getState();
  assert.equal(state.phase, "error");
  assert.equal(state.input, input);
  assert.deepEqual(state.notes, []);
  assert.equal(state.error?.fieldErrors?.q, "Pencarian maksimal 100 karakter.");

  const searchMarkup = render(NotesSearchForm, {
    value: state.input,
    onChange: () => {},
    onSubmit: () => {},
    onClear: () => {},
    validationError: state.validationError ?? state.error?.fieldErrors?.q ?? null,
  });
  assert.match(searchMarkup, /value="kata kunci yang dicari"/);
  assert.match(searchMarkup, /aria-invalid="true"/);
  assert.match(searchMarkup, /Pencarian maksimal 100 karakter\./);

  const resultsMarkup = render(NotesResultsRegion, {
    state,
    onRetry: () => {},
    onRefocusSearch: () => {},
  });
  assert.match(resultsMarkup, /role="alert"/);
  assert.doesNotMatch(resultsMarkup, /Belum ada catatan|Tidak ada catatan yang cocok/);
  assert.doesNotMatch(resultsMarkup, /<article/);
});

test("halaman utama memakai ErrorMessage dan modul pemetaan tunggal", async () => {
  const files = [
    "../components/auth/LoginForm.tsx",
    "../components/auth/RegisterForm.tsx",
    "../components/auth/FormField.tsx",
    "../components/notes/NotesSearchForm.tsx",
    "../components/notes/NotesResultsRegion.tsx",
    "../components/notes/NoteForm.tsx",
    "../components/notes/ErrorState.tsx",
    "../components/notes/ConfirmDeleteDialog.tsx",
  ];
  for (const relative of files) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.match(source, /ErrorMessage/, relative);
    assert.doesNotMatch(
      source,
      /\berror\.message\b/,
      `${relative} tidak boleh merender error.message mentah`,
    );
  }
  const registerSource = await readFile(
    new URL("../components/auth/RegisterForm.tsx", import.meta.url),
    "utf8",
  );
  assert.match(registerSource, /emailRef\.current\?\.focus\(\)/);

  const errorModule = await readFile(
    new URL("../lib/errors.ts", import.meta.url),
    "utf8",
  );
  assert.match(errorModule, /export function parseErrorEnvelope/);
  assert.match(errorModule, /export function mapError/);
  assert.doesNotMatch(errorModule, /localStorage|sessionStorage|document\.cookie/);
});
