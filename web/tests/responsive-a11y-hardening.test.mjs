import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { default: LoginPage } = await import("../app/(auth)/login/page.tsx");
const { default: RegisterPage } = await import(
  "../app/(auth)/register/page.tsx"
);
const { default: AuthLayout } = await import("../app/(auth)/layout.tsx");
const { SessionProvider } = await import(
  "../components/auth/SessionProvider.tsx"
);
const { ProtectedShell } = await import(
  "../components/auth/ProtectedShell.tsx"
);
const { NotesPageHeader } = await import(
  "../components/notes/NotesPageHeader.tsx"
);
const { NotesSearchForm } = await import(
  "../components/notes/NotesSearchForm.tsx"
);
const { NotesResultsRegion } = await import(
  "../components/notes/NotesResultsRegion.tsx"
);
const { NotesGrid } = await import("../components/notes/NotesGrid.tsx");
const { NoteDetailView } = await import(
  "../components/notes/NoteDetailView.tsx"
);
const { NoteEditorView } = await import(
  "../components/notes/NoteEditorView.tsx"
);
const { ConfirmDeleteDialog } = await import(
  "../components/notes/ConfirmDeleteDialog.tsx"
);
const { StatePanel } = await import("../components/notes/StatePanel.tsx");
const {
  createInitialNotesState,
  notesReducer,
} = await import("../lib/notes/notes-state.ts");

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete globalThis.__authTestRequestHeaders;
  delete globalThis.__authTestNavigations;
  globalThis.__authTestRefreshes = 0;
});

const USER = {
  id: "user-1",
  email: "alamat.email.panjang.sekali@example-domain.test",
};

const LONG_TITLE =
  "JudulSangatPanjangTanpaSpasiYangHarusMembungkusTanpaOverflowHorizontal";

const NOTE = {
  id: "42",
  user_id: USER.id,
  title: LONG_TITLE,
  content: "Baris pertama\nBaris kedua yang sangat panjang ".repeat(8).trim(),
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T03:04:05Z",
};

function render(Component, props) {
  return renderToStaticMarkup(React.createElement(Component, props));
}

function interactiveTags(markup) {
  return markup.match(/<(?:a|button|input|textarea)\b[^>]*>/g) ?? [];
}

test("checklist 375x667 dan 1280x800: alur auth dan notes tanpa overflow horizontal serta target sentuh minimal 44px", async () => {
  delete globalThis.__authTestRequestHeaders;
  globalThis.__authTestNavigations = [];
  globalThis.fetch = async () => {
    assert.fail("halaman auth tanpa cookie tidak boleh memanggil backend");
  };

  const loginPage = renderToStaticMarkup(
    React.createElement(AuthLayout, null, await LoginPage({})),
  );
  const registerPage = renderToStaticMarkup(
    React.createElement(AuthLayout, null, await RegisterPage({})),
  );
  const authLayout = renderToStaticMarkup(
    React.createElement(AuthLayout, null, React.createElement("p", null, "Isi")),
  );
  const notesPage = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: USER },
      React.createElement(
        ProtectedShell,
        null,
        React.createElement(NotesPageHeader),
        React.createElement(NotesSearchForm, {
          value: "x".repeat(101),
          onChange: () => {},
          onSubmit: () => {},
          onClear: () => {},
          validationError: "Kata kunci pencarian maksimal 100 karakter.",
        }),
        React.createElement(NotesResultsRegion, {
          state: (() => {
            let state = createInitialNotesState(USER.id);
            state = notesReducer(state, {
              type: "SET_INPUT",
              value: LONG_TITLE,
            });
            state = notesReducer(state, {
              type: "LOAD_START",
              requestId: 1,
              query: LONG_TITLE,
              input: LONG_TITLE,
            });
            return notesReducer(state, {
              type: "LOAD_SUCCESS",
              requestId: 1,
              query: LONG_TITLE,
              notes: [NOTE],
            });
          })(),
        }),
      ),
    ),
  );

  for (const [label, markup] of [
    ["login", loginPage],
    ["register", registerPage],
    ["notes", notesPage],
  ]) {
    assert.match(markup, /<h1[^>]*>/, `${label} harus memiliki heading utama`);
    assert.match(markup, /<main[^>]*>/, `${label} harus memiliki landmark main`);
    assert.doesNotMatch(markup, /whitespace-nowrap/, label);
    assert.doesNotMatch(
      markup,
      /\b(?:w|min-w)-\[\d+(?:\.\d+)?px\]/,
      `${label} tidak boleh memakai lebar piksel tetap`,
    );

    const tags = interactiveTags(markup);
    assert.ok(tags.length > 0, `${label} harus memiliki kontrol interaktif`);
    for (const tag of tags) {
      assert.match(tag, /focus-visible:ring-2/, `${label}: ${tag}`);
      assert.match(
        tag,
        /min-h-\[44px\]|min-h-40/,
        `${label} target sentuh minimal 44px: ${tag}`,
      );
    }
  }

  assert.match(authLayout, /min-h-dvh/);
  assert.match(authLayout, /w-full/);
  assert.match(authLayout, /max-w-md/);
  assert.match(authLayout, /px-4/);
  assert.match(authLayout, /sm:px-6/);
  assert.match(notesPage, /max-w-5xl/);
  assert.match(notesPage, /min-w-0/);
  assert.match(notesPage, /px-4[^"]*sm:px-6[^"]*lg:px-8/);
  assert.match(notesPage, /flex-col[^"]*sm:flex-row/);
});

test("dialog hapus dibatasi max-height dengan scroll internal dan tetap dapat dipakai pada viewport pendek", () => {
  const markup = render(ConfirmDeleteDialog, {
    noteTitle: LONG_TITLE,
    error: "Gagal menghapus catatan. Silakan coba lagi.",
    onCancel: () => {},
    onConfirm: () => {},
  });

  assert.match(markup, /role="dialog"/);
  assert.match(markup, /aria-modal="true"/);
  assert.match(markup, /fixed inset-0/);
  assert.match(markup, /overflow-y-auto/);
  assert.match(
    markup,
    /max-h-\[calc\(100dvh-2rem\)\][^"]*overflow-y-auto|overflow-y-auto[^"]*max-h-\[calc\(100dvh-2rem\)\]/,
  );
  assert.match(markup, /overscroll-contain/);
  assert.match(markup, /w-full min-w-0 max-w-md/);
  assert.match(markup, /\[overflow-wrap:anywhere\]/);
  assert.ok(markup.includes(LONG_TITLE));
  assert.doesNotMatch(markup, /whitespace-nowrap/);

  const tags = interactiveTags(markup);
  assert.equal(tags.length, 2);
  for (const tag of tags) {
    assert.match(tag, /min-h-\[44px\]/);
    assert.match(tag, /focus-visible:ring-2/);
    assert.match(tag, /w-full/);
    assert.match(tag, /sm:w-auto/);
  }
});

test("alur catatan panjang membungkus, konten whitespace-pre-wrap, error in-flow, dan form satu kolom di mobile", () => {
  const grid = render(NotesGrid, { notes: [NOTE], query: "halo" });
  assert.match(grid, /grid-cols-1/);
  assert.match(grid, /md:grid-cols-2/);
  assert.match(grid, /xl:grid-cols-3/);
  assert.match(grid, /min-w-0/);
  assert.match(grid, /\[overflow-wrap:anywhere\]/);
  assert.match(grid, /break-words/);

  const detail = render(NoteDetailView, {
    state: {
      phase: "detail",
      userId: USER.id,
      noteId: NOTE.id,
      note: NOTE,
      error: null,
      deletePhase: "idle",
      deleteError: null,
      requestId: 1,
    },
    listHref: "/notes",
    query: "halo",
    deleteDialogOpen: true,
    onOpenDelete: () => {},
    onCancelDelete: () => {},
    onConfirmDelete: () => {},
  });
  assert.match(detail, /whitespace-pre-wrap/);
  assert.match(detail, /\[overflow-wrap:anywhere\]/);
  assert.match(detail, /min-w-0/);
  assert.match(detail, /flex[^"]*flex-col[^"]*sm:flex-row/);
  assert.ok(detail.includes(LONG_TITLE));
  assert.match(detail, /max-h-\[calc\(100dvh-2rem\)\]/);

  const editor = render(NoteEditorView, {
    state: {
      mode: "create",
      userId: USER.id,
      noteId: null,
      phase: "ready",
      note: null,
      initialValues: { title: LONG_TITLE, content: NOTE.content },
      fieldErrors: { title: "Judul wajib diisi." },
      formError: "Data belum valid.",
      submitPhase: "idle",
      submitError: null,
      error: null,
      requestId: 0,
    },
    listHref: "/notes?q=halo",
    onSubmit: () => {},
    onCancel: () => {},
  });
  assert.match(editor, /role="alert"/);
  assert.match(editor, /aria-live="assertive"/);
  assert.match(editor, /\[overflow-wrap:anywhere\]/);
  assert.match(editor, /flex[^"]*flex-col/);
  assert.doesNotMatch(editor, /absolute|fixed/);

  const search = render(NotesSearchForm, {
    value: "x".repeat(101),
    onChange: () => {},
    onSubmit: () => {},
    onClear: () => {},
    validationError: "Kata kunci pencarian maksimal 100 karakter.",
  });
  assert.match(search, /flex-1/);
  assert.match(search, /min-w-0/);
  assert.match(search, /role="alert"/);
  assert.match(search, /aria-live="assertive"/);
  assert.doesNotMatch(search, /absolute|fixed/);

  const errorPanel = render(StatePanel, {
    title: "Terjadi kesalahan",
    tone: "alert",
    children: LONG_TITLE,
  });
  assert.match(errorPanel, /\[overflow-wrap:anywhere\]/);
  assert.match(errorPanel, /role="alert"/);
});

test("tidak ada overflow-x:hidden global, lebar piksel tetap, atau whitespace-nowrap di UI yang diaudit", async () => {
  const globalsCss = await readFile(
    new URL("../app/globals.css", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(globalsCss, /overflow-x\s*:\s*hidden/i);
  assert.doesNotMatch(globalsCss, /\b(?:min-)?width\s*:\s*\d{3,}px/i);

  const files = [
    "../app/(auth)/layout.tsx",
    "../app/(auth)/login/page.tsx",
    "../app/(auth)/register/page.tsx",
    "../app/(protected)/notes/page.tsx",
    "../app/(protected)/notes/new/page.tsx",
    "../app/(protected)/notes/[id]/page.tsx",
    "../app/(protected)/notes/[id]/edit/page.tsx",
    "../components/auth/FormField.tsx",
    "../components/auth/FormError.tsx",
    "../components/auth/NoticeBanner.tsx",
    "../components/auth/SubmitButton.tsx",
    "../components/auth/LoginForm.tsx",
    "../components/auth/RegisterForm.tsx",
    "../components/auth/LogoutButton.tsx",
    "../components/auth/ProtectedShell.tsx",
    "../components/notes/ConfirmDeleteDialog.tsx",
    "../components/notes/ErrorState.tsx",
    "../components/notes/LoadingState.tsx",
    "../components/notes/NoteCard.tsx",
    "../components/notes/NoteEditorView.tsx",
    "../components/notes/NoteForm.tsx",
    "../components/notes/NoteNotFoundState.tsx",
    "../components/notes/NotesPageHeader.tsx",
    "../components/notes/NotesResultsRegion.tsx",
    "../components/notes/NotesSearchForm.tsx",
    "../components/notes/StatePanel.tsx",
  ];
  for (const relative of files) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.doesNotMatch(
      source,
      /\b(?:w|min-w)-\[\d+(?:\.\d+)?px\]/,
      `${relative} tidak boleh memakai lebar piksel tetap`,
    );
    assert.doesNotMatch(
      source,
      /whitespace-nowrap/,
      `${relative} tidak boleh memaksa teks overflow horizontal`,
    );
  }
});
