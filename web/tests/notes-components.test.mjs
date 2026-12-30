import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { SessionProvider } = await import(
  "../components/auth/SessionProvider.tsx"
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
const { StatePanel } = await import("../components/notes/StatePanel.tsx");
const { default: NotesPage } = await import(
  "../app/(protected)/notes/page.tsx"
);
const {
  createInitialNotesState,
  notesReducer,
} = await import("../lib/notes/notes-state.ts");
const { createNotesController } = await import(
  "../lib/notes/notes-controller.ts"
);

const AUTHENTICATED_USER = {
  id: "user-1",
  email: "ada@example.com",
};

const NOTE = {
  id: "42",
  user_id: "user-1",
  title: "Judul catatan yang sangat panjang untuk diuji pembungkusannya",
  content: "Isi catatan yang ditampilkan sebagai cuplikan maksimal tiga baris.",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T03:04:05Z",
};

function render(Component, props) {
  return renderToStaticMarkup(React.createElement(Component, props));
}

function findHostElement(node, predicate) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findHostElement(child, predicate);
      if (found) {
        return found;
      }
    }
    return null;
  }
  if (!React.isValidElement(node)) {
    return null;
  }
  if (predicate(node)) {
    return node;
  }
  return findHostElement(node.props?.children, predicate);
}

function loadingState(query = null) {
  return notesReducer(createInitialNotesState("user-1"), {
    type: "LOAD_START",
    requestId: 1,
    query,
  });
}

function successState(notes, query = null) {
  return notesReducer(loadingState(query), {
    type: "LOAD_SUCCESS",
    requestId: 1,
    query,
    notes,
  });
}

function errorState(error, query = "halo") {
  return notesReducer(loadingState(query), {
    type: "LOAD_ERROR",
    requestId: 1,
    query,
    error,
  });
}

test("NotesPageHeader merender h1 tunggal dan tautan nyata Buat catatan ke /notes/new", () => {
  const markup = render(NotesPageHeader, {});
  const h1Matches = markup.match(/<h1\b/g) ?? [];
  assert.equal(h1Matches.length, 1);
  assert.match(markup, /<h1[^>]*>Catatan Saya<\/h1>/);
  assert.match(markup, /<a[^>]*href="\/notes\/new"[^>]*>Buat catatan<\/a>/);
  assert.match(markup, /min-h-\[44px\]/);
  assert.match(markup, /focus-visible:ring-2/);
  assert.match(markup, /w-full/);
  assert.match(markup, /sm:w-auto/);
});

test("NotesSearchForm aksesibel: label, role search, batas 100, penghitung, validasi inline, dan tombol Hapus pencarian", () => {
  const emptyMarkup = render(NotesSearchForm, {
    value: "",
    onChange: () => {},
    onSubmit: () => {},
    onClear: () => {},
  });
  assert.match(emptyMarkup, /<form[^>]*role="search"/);
  assert.match(emptyMarkup, /<label[^>]*for="cari-catatan"[^>]*>Cari catatan<\/label>/);
  assert.match(
    emptyMarkup,
    /<input[^>]*id="cari-catatan"[^>]*type="text"[^>]*name="cari-catatan"/,
  );
  assert.match(emptyMarkup, /autocomplete="off"/i);
  assert.doesNotMatch(emptyMarkup, /maxlength=/i);
  assert.match(emptyMarkup, /placeholder="Cari di judul dan isi\.\.\."/);
  assert.match(emptyMarkup, /Maks\. 100 karakter/);
  assert.match(emptyMarkup, /<button[^>]*type="submit"[^>]*>Cari<\/button>/);
  assert.doesNotMatch(emptyMarkup, /Hapus pencarian/);
  assert.doesNotMatch(emptyMarkup, /80\/100/);
  assert.doesNotMatch(emptyMarkup, /disabled=""/);
  assert.doesNotMatch(emptyMarkup, /aria-busy/);

  const filledMarkup = render(NotesSearchForm, {
    value: "halo",
    onChange: () => {},
    onSubmit: () => {},
    onClear: () => {},
  });
  assert.match(filledMarkup, /aria-label="Hapus pencarian"/);
  assert.match(filledMarkup, />Hapus pencarian<\/button>/);

  const nearLimitMarkup = render(NotesSearchForm, {
    value: "a".repeat(80),
    onChange: () => {},
    onSubmit: () => {},
    onClear: () => {},
  });
  assert.match(nearLimitMarkup, /80\/100/);

  const loadingMarkup = render(NotesSearchForm, {
    value: "halo",
    onChange: () => {},
    onSubmit: () => {},
    onClear: () => {},
    submitting: true,
  });
  const submitButton = loadingMarkup.match(/<button[^>]*type="submit"[^>]*>/)?.[0];
  assert.ok(submitButton);
  assert.match(submitButton, /disabled=""/);
  assert.match(submitButton, /aria-busy="true"/);

  const errorMarkup = render(NotesSearchForm, {
    value: "a".repeat(101),
    onChange: () => {},
    onSubmit: () => {},
    onClear: () => {},
    validationError: "Kata kunci pencarian maksimal 100 karakter.",
  });
  assert.match(errorMarkup, /aria-invalid="true"/);
  assert.match(
    errorMarkup,
    /aria-describedby="cari-catatan-hint cari-catatan-error"/,
  );
  assert.match(errorMarkup, /id="cari-catatan-error"[^>]*role="alert"/);
  assert.match(errorMarkup, /Kata kunci pencarian maksimal 100 karakter\./);

  const interactiveTags = emptyMarkup.match(/<(?:button|input)\b[^>]*>/g) ?? [];
  assert.ok(interactiveTags.length >= 2);
  for (const tag of interactiveTags) {
    assert.match(tag, /focus-visible:ring-2/);
  }
});

test("NotesSearchForm memvalidasi code point saat input berubah: 100 emoji utuh dan paste >100 ditolak inline tanpa request", async () => {
  const requested = [];
  const controller = createNotesController({
    fetchNotes: async ({ q }) => {
      requested.push(q);
      return [];
    },
  });
  await controller.activateUser("user-1");
  assert.deepEqual(requested, [undefined]);

  let pendingSubmit = null;
  const renderForm = () =>
    NotesSearchForm({
      value: controller.getState().input,
      onChange: (value) => controller.setInput(value),
      onSubmit: () => {
        pendingSubmit = controller.submitSearch(controller.getState().input);
      },
      onClear: () => {
        pendingSubmit = controller.clearSearch();
      },
      validationError: controller.getState().validationError,
      submitting: controller.getState().phase === "loading",
    });
  const inputOf = (tree) =>
    findHostElement(tree, (element) => element.type === "input");
  const formOf = (tree) =>
    findHostElement(tree, (element) => element.type === "form");

  const input = inputOf(renderForm());
  assert.ok(input);
  assert.equal(input.props.maxLength, undefined);
  assert.equal(input.props.autoComplete, "off");

  const emoji100 = "😀".repeat(100);
  input.props.onChange({ target: { value: emoji100 } });
  assert.equal(controller.getState().input, emoji100);
  assert.equal(Array.from(controller.getState().input).length, 100);
  assert.equal(controller.getState().validationError, null);

  let prevented = false;
  const validForm = formOf(renderForm());
  assert.ok(validForm);
  validForm.props.onSubmit({
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.ok(pendingSubmit);
  await pendingSubmit;
  assert.deepEqual(requested, [undefined, emoji100]);
  assert.equal(controller.getState().phase, "search-empty");

  const tooLong = "x".repeat(101);
  inputOf(renderForm()).props.onChange({ target: { value: tooLong } });
  assert.equal(controller.getState().input, tooLong);
  assert.match(controller.getState().validationError ?? "", /100/);
  const invalidMarkup = renderToStaticMarkup(renderForm());
  assert.doesNotMatch(invalidMarkup, /maxlength=/i);
  assert.match(invalidMarkup, /aria-invalid="true"/);
  assert.match(invalidMarkup, /role="alert"/);
  assert.match(invalidMarkup, /Kata kunci pencarian maksimal 100 karakter\./);

  const callsBeforeRejectedSubmit = requested.length;
  formOf(renderForm()).props.onSubmit({ preventDefault: () => {} });
  assert.ok(pendingSubmit);
  await pendingSubmit;
  assert.equal(requested.length, callsBeforeRejectedSubmit);
  assert.equal(controller.getState().input, tooLong);

  const emojiTooLong = "😀".repeat(101);
  inputOf(renderForm()).props.onChange({ target: { value: emojiTooLong } });
  assert.equal(controller.getState().input, emojiTooLong);
  assert.match(controller.getState().validationError ?? "", /100/);
  formOf(renderForm()).props.onSubmit({ preventDefault: () => {} });
  assert.ok(pendingSubmit);
  await pendingSubmit;
  assert.equal(requested.length, callsBeforeRejectedSubmit);

  inputOf(renderForm()).props.onChange({
    target: { value: "😀".repeat(100) },
  });
  assert.equal(controller.getState().validationError, null);
});

test("NotesResultsRegion guard-check: aria-busy true, status Memeriksa sesi..., tanpa kartu", () => {
  const markup = render(NotesResultsRegion, {
    state: createInitialNotesState("user-1"),
  });
  assert.match(markup, /aria-label="Hasil catatan"/);
  assert.match(markup, /aria-busy="true"/);
  assert.match(markup, /role="status"/);
  assert.match(markup, /Memeriksa sesi\.\.\./);
  assert.doesNotMatch(markup, /<article/);
  assert.doesNotMatch(markup, /<ul/);
  assert.doesNotMatch(markup, /role="alert"/);
});

test("NotesResultsRegion loading: aria-busy, status terlihat, skeleton aria-hidden, tanpa daftar/error lama", () => {
  const listMarkup = render(NotesResultsRegion, {
    state: successState([NOTE]),
  });
  assert.match(listMarkup, /Judul catatan/);

  const markup = render(NotesResultsRegion, {
    state: loadingState(),
  });
  assert.match(markup, /aria-busy="true"/);
  assert.match(markup, /role="status"/);
  assert.match(markup, /Memuat catatan\.\.\./);
  assert.match(markup, /aria-hidden="true"/);
  assert.doesNotMatch(markup, /<article/);
  assert.doesNotMatch(markup, /Judul catatan/);
  assert.doesNotMatch(markup, /role="alert"/);

  const searching = render(NotesResultsRegion, {
    state: loadingState("halo"),
  });
  assert.match(searching, /Mencari catatan\.\.\./);
  assert.match(searching, /aria-busy="true"/);
});

test("NotesResultsRegion daftar: kartu semantik dengan judul, cuplikan, metadata, dan tautan detail", () => {
  const markup = render(NotesResultsRegion, {
    state: successState([NOTE, { ...NOTE, id: "43", title: "Catatan kedua" }]),
  });
  assert.doesNotMatch(markup, /aria-busy/);
  assert.match(markup, /<ul[^>]*grid-cols-1[^"]*md:grid-cols-2[^"]*xl:grid-cols-3/);
  assert.match(markup, /<li[^>]*>.*<article/s);
  assert.match(markup, /<a[^>]*href="\/notes\/42"[^>]*>Judul catatan yang sangat panjang/);
  assert.match(markup, /Isi catatan yang ditampilkan sebagai cuplikan maksimal tiga baris\./);
  assert.match(markup, /line-clamp-3/);
  assert.match(markup, /overflow-wrap:anywhere/);
  assert.match(markup, /Diperbarui/);
  assert.match(markup, /<time[^>]*dateTime="2026-01-02T03:04:05Z"/);
  assert.match(
    markup,
    /aria-label="Lihat detail: Judul catatan yang sangat panjang untuk diuji pembungkusannya"/,
  );
  assert.match(markup, />Lihat detail<\/a>/);
  assert.match(markup, /href="\/notes\/43"/);
  assert.doesNotMatch(markup, /Belum ada catatan/);
  assert.doesNotMatch(markup, /Gagal memuat catatan/);
});

test("NotesResultsRegion kosong dan hasil pencarian kosong adalah state berbeda", () => {
  const empty = render(NotesResultsRegion, {
    state: successState([]),
  });
  assert.match(empty, /Belum ada catatan/);
  assert.match(empty, /<a[^>]*href="\/notes\/new"[^>]*>Buat catatan pertama<\/a>/);
  assert.doesNotMatch(empty, /Tidak ada catatan yang cocok/);
  assert.doesNotMatch(empty, /role="alert"/);
  assert.doesNotMatch(empty, /<article/);

  const searchEmpty = render(NotesResultsRegion, {
    state: successState([], "halo"),
    onClearSearch: () => {},
  });
  assert.match(searchEmpty, /Tidak ada catatan yang cocok/);
  assert.match(searchEmpty, /&ldquo;halo&rdquo;|“halo”/);
  assert.match(searchEmpty, /<button[^>]*type="button"[^>]*>Hapus pencarian<\/button>/);
  assert.doesNotMatch(searchEmpty, /Belum ada catatan/);
  assert.doesNotMatch(searchEmpty, /role="alert"/);
  assert.doesNotMatch(searchEmpty, /<article/);
});

test("NotesResultsRegion error non-401 menampilkan role alert, pesan aman, Coba lagi, dan Ubah pencarian untuk 400", () => {
  const serverError = render(NotesResultsRegion, {
    state: errorState(
      {
        status: 503,
        code: "INTERNAL_ERROR",
        message: "Gagal memuat catatan. Silakan coba lagi.",
        refocusSearch: false,
      },
      "halo",
    ),
    onRetry: () => {},
  });
  assert.match(serverError, /role="alert"/);
  assert.match(serverError, /aria-live="assertive"/);
  assert.match(serverError, /Gagal memuat catatan/);
  assert.match(serverError, /Silakan coba lagi\./);
  assert.match(serverError, /<button[^>]*type="button"[^>]*>Coba lagi<\/button>/);
  assert.doesNotMatch(serverError, /Ubah pencarian/);
  assert.doesNotMatch(serverError, /<article/);
  assert.doesNotMatch(serverError, /<html>|stack trace/);

  const badRequest = render(NotesResultsRegion, {
    state: errorState(
      {
        status: 400,
        code: "VALIDATION_ERROR",
        message: "Kata kunci tidak valid",
        refocusSearch: true,
      },
      "halo",
    ),
    onRetry: () => {},
    onRefocusSearch: () => {},
  });
  assert.match(badRequest, /Ubah pencarian/);
  assert.match(badRequest, /Kata kunci tidak valid/);
});

test("NotesResultsRegion unauthorized tidak merender error generik maupun data catatan", () => {
  const state = notesReducer(loadingState("halo"), {
    type: "UNAUTHORIZED",
    requestId: 1,
  });
  assert.equal(state.phase, "unauthorized");
  const markup = render(NotesResultsRegion, { state });
  assert.equal(markup, "");
  assert.doesNotMatch(markup, /Gagal memuat catatan|role="alert"|<article/);
});

test("StatePanel mendukung mode netral dan alert dengan heading terhubung", () => {
  const markup = render(StatePanel, {
    title: "Judul panel",
    headingId: "panel-heading",
    tone: "alert",
    actions: React.createElement("button", { type: "button" }, "Aksi"),
  });
  assert.match(markup, /role="alert"/);
  assert.match(markup, /<h2 id="panel-heading"[^>]*>Judul panel<\/h2>/);
  assert.match(markup, />Aksi<\/button>/);
});

test("halaman /notes SSR merender shell, header, pencarian, guard-check, dan tidak merender catatan sebelum guard selesai", () => {
  const markup = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: AUTHENTICATED_USER },
      React.createElement(NotesPage),
    ),
  );
  assert.match(markup, /ada@example\.com/);
  assert.match(markup, />Keluar</);
  assert.match(markup, /Catatan Saya/);
  assert.match(markup, /Cari catatan/);
  assert.match(markup, /Memeriksa sesi\.\.\./);
  assert.match(markup, /aria-busy="true"/);
  assert.match(markup, /Buat catatan/);
  assert.doesNotMatch(markup, /<article/);
  assert.doesNotMatch(markup, /Belum ada catatan/);

  const unauthenticated = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: null },
      React.createElement(NotesPage),
    ),
  );
  assert.equal(unauthenticated, "");
});

test("source halaman catatan mematuhi aturan transport, storage, dan responsif", async () => {
  const files = [
    "../components/notes/NotesPageHeader.tsx",
    "../components/notes/NotesSearchForm.tsx",
    "../components/notes/NotesResultsRegion.tsx",
    "../components/notes/NoteCard.tsx",
    "../components/notes/NotesGrid.tsx",
    "../components/notes/NotesPageContent.tsx",
    "../components/notes/StatePanel.tsx",
    "../lib/notes/search.ts",
    "../lib/notes/notes-state.ts",
    "../lib/notes/notes-errors.ts",
    "../lib/notes/notes-controller.ts",
    "../lib/api/notes.ts",
    "../app/(protected)/notes/page.tsx",
  ];
  for (const relative of files) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.doesNotMatch(source, /localStorage/);
    assert.doesNotMatch(source, /sessionStorage/);
    assert.doesNotMatch(source, /document\.cookie/);
    assert.doesNotMatch(source, /console\.(log|info|warn|error)/);
    assert.doesNotMatch(source, /window\.location/);
    assert.doesNotMatch(source, /\b(?:w|min-w)-\[\d+(?:\.\d+)?px\]/);
    assert.doesNotMatch(source, /whitespace-nowrap/);
  }

  const resultsSource = await readFile(
    new URL("../components/notes/NotesResultsRegion.tsx", import.meta.url),
    "utf8",
  );
  assert.match(resultsSource, /grid-cols-1/);
  assert.match(resultsSource, /md:grid-cols-2/);
  assert.match(resultsSource, /xl:grid-cols-3/);
  assert.match(resultsSource, /min-w-0/);

  const gridSource = await readFile(
    new URL("../components/notes/NotesGrid.tsx", import.meta.url),
    "utf8",
  );
  assert.match(gridSource, /grid-cols-1/);
  assert.match(gridSource, /md:grid-cols-2/);
  assert.match(gridSource, /xl:grid-cols-3/);
  assert.match(gridSource, /min-w-0/);

  const cardSource = await readFile(
    new URL("../components/notes/NoteCard.tsx", import.meta.url),
    "utf8",
  );
  assert.match(cardSource, /min-w-0/);
  assert.match(cardSource, /\[overflow-wrap:anywhere\]/);
  assert.match(cardSource, /min-h-\[44px\]/);

  const contentSource = await readFile(
    new URL("../components/notes/NotesPageContent.tsx", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(contentSource, /\bfetch\s*\(/);
  assert.match(contentSource, /listNotes/);
  assert.match(contentSource, /useSession/);
  assert.match(contentSource, /getSignal/);
});
