import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { NoteDetailView } = await import(
  "../components/notes/NoteDetailView.tsx"
);
const { NoteEditorView } = await import(
  "../components/notes/NoteEditorView.tsx"
);
const { NoteForm } = await import("../components/notes/NoteForm.tsx");
const { ConfirmDeleteDialog } = await import(
  "../components/notes/ConfirmDeleteDialog.tsx"
);
const { NoteNotFoundState } = await import(
  "../components/notes/NoteNotFoundState.tsx"
);
const { ErrorState } = await import("../components/notes/ErrorState.tsx");
const { LoadingState } = await import(
  "../components/notes/LoadingState.tsx"
);
const { SessionProvider } = await import(
  "../components/auth/SessionProvider.tsx"
);
const { ProtectedShell } = await import(
  "../components/auth/ProtectedShell.tsx"
);
const { default: ProtectedLayout } = await import(
  "../app/(protected)/layout.tsx"
);
const { default: NoteDetailPage } = await import(
  "../app/(protected)/notes/[id]/page.tsx"
);
const { default: NoteCreatePage } = await import(
  "../app/(protected)/notes/new/page.tsx"
);
const { default: NoteEditPage } = await import(
  "../app/(protected)/notes/[id]/edit/page.tsx"
);
const middlewareModule = await import("../middleware.ts");
const middleware = middlewareModule.default;
const { config } = middlewareModule;
const { createNoteDetailController } = await import(
  "../lib/notes/note-detail-controller.ts"
);
const { createNoteEditorController } = await import(
  "../lib/notes/note-editor-controller.ts"
);
const { createNotesController } = await import(
  "../lib/notes/notes-controller.ts"
);
const {
  getNote,
  deleteNote,
  createNote,
  updateNote,
  listNotes,
} = await import("../lib/api/notes.ts");
const { ApiError } = await import("../lib/api/errors.ts");
const { NOTE_UI_MESSAGES } = await import(
  "../lib/notes/note-errors.ts"
);
const { NOTE_FORM_MESSAGES } = await import(
  "../lib/notes/note-form-validation.ts"
);
const {
  completeNoteDeleteNavigation,
  completeNoteEditorNavigation,
  subscribeNotesListInvalidated,
} = await import("../lib/notes/notes-revalidation.ts");
const { mapNoteError } = await import("../lib/notes/note-errors.ts");
const {
  DIALOG_FOCUSABLE_SELECTOR,
  resolveDialogKeyAction,
} = await import("../lib/notes/dialog-focus.ts");
const { createSessionExpiryController } = await import(
  "../lib/auth/session-expiry.ts"
);
const { subscribeSessionExpired } = await import(
  "../lib/auth/session-events.ts"
);

const originalFetch = globalThis.fetch;
const originalApiInternalUrl = process.env.API_INTERNAL_URL;

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete globalThis.__authTestRequestHeaders;
  delete globalThis.__authTestNavigations;
  delete globalThis.__authTestPathname;
  delete globalThis.__authTestSearch;
  globalThis.__authTestRefreshes = 0;
  if (originalApiInternalUrl === undefined) {
    delete process.env.API_INTERNAL_URL;
  } else {
    process.env.API_INTERNAL_URL = originalApiInternalUrl;
  }
});

const USER = {
  id: "user-1",
  email: "pemilik@example.test",
};

const OTHER_USER = {
  id: "user-2",
  email: "pengguna.lain@example.test",
};

function makeNote(overrides = {}) {
  return {
    id: "42",
    user_id: USER.id,
    title: "Rencana minggu ini",
    content: "Baris pertama\nBaris kedua dengan teks panjang.",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T03:04:05Z",
    ...overrides,
  };
}

const NOTE = makeNote();
const CREATED = makeNote({
  id: "43",
  title: "Rencana baru dari server",
  content: "Isi baru dari respons server",
  created_at: "2026-01-03T00:00:00Z",
  updated_at: "2026-01-03T00:00:00Z",
});
const UPDATED = makeNote({
  title: "Rencana diperbarui dari server",
  content: "Isi terbaru dari respons server",
  updated_at: "2026-01-04T00:00:00Z",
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

function render(Component, props) {
  return renderToStaticMarkup(React.createElement(Component, props));
}

function interactiveTags(markup) {
  return markup.match(/<(?:a|button|input|textarea)\b[^>]*>/g) ?? [];
}

function assertDescribedByTargets(markup) {
  const ids = new Set(
    [...markup.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]),
  );
  for (const attribute of ["aria-describedby", "aria-labelledby"]) {
    const pattern = new RegExp(`\\b${attribute}="([^"]+)"`, "g");
    for (const match of markup.matchAll(pattern)) {
      for (const id of match[1].split(/\s+/).filter(Boolean)) {
        assert.ok(
          ids.has(id),
          `${attribute} harus menunjuk id yang ada: ${id}`,
        );
      }
    }
  }
}

async function runWithSessionExpiry(currentPath, action) {
  let cleared = 0;
  const redirects = [];
  const expiry = createSessionExpiryController({
    getCurrentPath: () => currentPath,
    clearSession: () => {
      cleared += 1;
    },
    redirect: (destination) => {
      redirects.push(destination);
    },
  });
  const unsubscribe = subscribeSessionExpired(() => {
    expiry.expire();
  });
  try {
    const value = await action();
    return { value, cleared, redirects };
  } finally {
    unsubscribe();
  }
}

function assertLoginRedirect(redirects, expectedNext) {
  assert.equal(redirects.length, 1, "harus ada tepat satu redirect login");
  const destination = new URL(redirects[0], "https://app.example");
  assert.equal(destination.pathname, "/login");
  assert.equal(destination.searchParams.get("reason"), "expired");
  assert.equal(destination.searchParams.get("next"), expectedNext);
}

async function collectProductionSources() {
  const webRoot = fileURLToPath(new URL("..", import.meta.url));
  const roots = ["app", "components", "lib"].map((root) =>
    path.join(webRoot, root),
  );

  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        files.push(...(await walk(entryPath)));
      } else if (/\.(tsx?|mjs)$/.test(entry.name)) {
        files.push(entryPath);
      }
    }
    return files;
  }

  const files = [path.join(webRoot, "middleware.ts")];
  for (const root of roots) {
    files.push(...(await walk(root)));
  }
  return Promise.all(
    files.map(async (file) => ({
      file,
      relative: path.relative(webRoot, file).split(path.sep).join("/"),
      source: await readFile(file, "utf8"),
    })),
  );
}

test("AC-01 route detail/buat/ubah terproteksi: middleware, SSR tanpa fetch, dan tanpa render untuk sesi kosong", async () => {
  assert.ok(config.matcher.includes("/notes"));
  assert.ok(config.matcher.includes("/notes/:path*"));

  process.env.API_INTERNAL_URL = "http://api.internal:8080";
  let middlewareFetches = 0;
  globalThis.fetch = async () => {
    middlewareFetches += 1;
    throw new Error("tanpa cookie middleware tidak boleh memanggil backend");
  };

  for (const pathname of [
    "/notes/new",
    "/notes/42",
    "/notes/42/edit?q=halo",
  ]) {
    const response = await middleware(
      new Request(`https://app.example${pathname}`),
    );
    assert.equal(response.status, 307);
    const location = new URL(
      response.headers.get("location"),
      "https://app.example",
    );
    assert.equal(location.pathname, "/login");
    assert.equal(location.searchParams.get("reason"), "session_required");
    assert.equal(location.searchParams.get("next"), pathname);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(await response.text(), "");
  }
  assert.equal(middlewareFetches, 0);

  globalThis.__authTestRequestHeaders = {};
  await assert.rejects(
    () =>
      ProtectedLayout({
        children: React.createElement("p", null, "Konten rahasia"),
      }),
    (error) => {
      const destination = new URL(error.destination, "https://app.example");
      assert.equal(destination.pathname, "/login");
      assert.equal(destination.searchParams.get("reason"), "session_required");
      assert.equal(destination.searchParams.get("next"), "/notes");
      return true;
    },
  );

  globalThis.fetch = async () => {
    assert.fail("SSR halaman catatan tidak boleh memanggil backend");
  };
  const detailElement = await NoteDetailPage({
    params: Promise.resolve({ id: "42" }),
  });
  const editElement = await NoteEditPage({
    params: Promise.resolve({ id: "42" }),
  });
  const createElement = NoteCreatePage();

  const protectedSurfaces = [
    {
      name: "detail",
      element: detailElement,
      expected: /Memuat catatan\.\.\./,
      absent: /Rencana minggu ini|Baris pertama|Ubah|Hapus|role="dialog"/,
    },
    {
      name: "buat",
      element: createElement,
      expected: /Catatan baru/,
      absent: /Rencana minggu ini|Baris pertama/,
    },
    {
      name: "ubah",
      element: editElement,
      expected: /Memuat catatan\.\.\./,
      absent: /Rencana minggu ini|Baris pertama|Simpan perubahan/,
    },
  ];

  for (const surface of protectedSurfaces) {
    const markup = renderToStaticMarkup(
      React.createElement(
        SessionProvider,
        { initialUser: USER },
        surface.element,
      ),
    );
    assert.match(markup, /<header/);
    assert.match(markup, /<main/);
    assert.match(markup, /pemilik@example\.test/);
    assert.match(markup, surface.expected, surface.name);
    assert.doesNotMatch(markup, surface.absent, surface.name);

    const unauthenticated = renderToStaticMarkup(
      React.createElement(
        SessionProvider,
        { initialUser: null },
        surface.element,
      ),
    );
    assert.equal(unauthenticated, "", `${surface.name} tanpa sesi kosong`);
  }

  for (const [relative, contentName] of [
    ["../app/(protected)/notes/[id]/page.tsx", "NoteDetailPageContent"],
    ["../app/(protected)/notes/new/page.tsx", "NoteCreatePageContent"],
    [
      "../app/(protected)/notes/[id]/edit/page.tsx",
      "NoteEditPageContent",
    ],
  ]) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.match(source, /export const dynamic = "force-dynamic"/);
    assert.match(source, /export const revalidate = 0/);
    assert.match(source, /unstable_noStore\(\)/);
    assert.match(source, /ProtectedShell/);
    assert.ok(source.includes(contentName));
  }
});

test("AC-02 detail memuat data server: skeleton, judul/isi/metadata server, Ubah/Hapus, dan q dipertahankan", async () => {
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
    listHref: "/notes?q=halo",
  });
  assert.match(loadingMarkup, /role="status"/);
  assert.match(loadingMarkup, /aria-live="polite"/);
  assert.match(loadingMarkup, /aria-busy="true"/);
  assert.match(loadingMarkup, /aria-hidden="true"/);
  assert.match(loadingMarkup, /Memuat catatan\.\.\./);
  assert.doesNotMatch(
    loadingMarkup,
    /Rencana minggu ini|Baris pertama|Ubah|Hapus|role="dialog"|role="alert"/,
  );

  gate.resolve(jsonResponse({ data: NOTE, meta: { requestId: "req-detail" } }));
  await activation;
  const state = controller.getState();
  assert.equal(state.phase, "detail");
  assert.deepEqual(state.note, NOTE);
  assert.equal(state.deletePhase, "idle");

  const detailMarkup = render(NoteDetailView, {
    state,
    listHref: "/notes?q=halo",
    query: "halo",
    onRetry: () => {},
    onOpenDelete: () => {},
    onCancelDelete: () => {},
    onConfirmDelete: () => {},
  });
  assert.equal((detailMarkup.match(/<h1\b/g) ?? []).length, 1);
  assert.match(detailMarkup, /<h1[^>]*>Rencana minggu ini<\/h1>/);
  assert.match(detailMarkup, /<article[^>]*aria-labelledby="note-detail-heading"/);
  assert.match(detailMarkup, /Baris pertama/);
  assert.match(detailMarkup, /Baris kedua dengan teks panjang\./);
  assert.match(detailMarkup, /<time[^>]*datetime="2026-01-01T00:00:00Z"/i);
  assert.match(detailMarkup, /<time[^>]*datetime="2026-01-02T03:04:05Z"/i);
  assert.match(detailMarkup, /Dibuat/);
  assert.match(detailMarkup, /Diperbarui/);
  assert.match(
    detailMarkup,
    /href="\/notes\/42\/edit\?q=halo"[^>]*>Ubah<\/a>/,
  );
  assert.match(detailMarkup, /<button[^>]*type="button"[^>]*>Hapus<\/button>/);
  assert.match(
    detailMarkup,
    /href="\/notes\?q=halo"[^>]*>Kembali ke daftar<\/a>/,
  );
  assert.doesNotMatch(detailMarkup, /role="dialog"/);
  assert.match(detailMarkup, /min-w-0/);
  assert.match(detailMarkup, /\[overflow-wrap:anywhere\]/);
  assert.equal(calls.length, 1, "render detail tidak boleh memicu request");

  const emptyNote = makeNote({ content: "" });
  const emptyState = {
    ...state,
    note: emptyNote,
  };
  const emptyMarkup = render(NoteDetailView, {
    state: emptyState,
    listHref: "/notes?q=halo",
  });
  assert.match(emptyMarkup, /Belum ada isi catatan\./);
});

test("AC-03 buat catatan: form awal, validasi klien, Batal tanpa mutasi, POST sukses memakai id server dan revalidasi q", async () => {
  const gate = deferred();
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return gate.promise;
  };
  const controller = createNoteEditorController({
    mode: "create",
    createNote: ({ values, signal }) => createNote(values, { signal }),
    getNextPath: () => "/notes/new?q=halo",
  });

  await controller.activateUser(USER.id);
  assert.equal(controller.getState().phase, "ready");
  assert.equal(controller.getState().submitPhase, "idle");
  assert.deepEqual(controller.getState().initialValues, {
    title: "",
    content: "",
  });
  assert.equal(calls.length, 0);

  const initialMarkup = render(NoteEditorView, {
    state: controller.getState(),
    listHref: "/notes?q=halo",
    onSubmit: () => {},
    onCancel: () => {},
  });
  assert.match(initialMarkup, /<h1[^>]*>Catatan baru<\/h1>/);
  assert.match(initialMarkup, /<form[^>]*novalidate=""/i);
  assert.match(initialMarkup, /<label[^>]*for="note-title"[^>]*>Judul<\/label>/);
  assert.match(initialMarkup, /<label[^>]*for="note-content"[^>]*>Isi<\/label>/);
  const titleTag =
    initialMarkup.match(/<input[^>]*id="note-title"[^>]*>/)?.[0] ?? "";
  assert.match(titleTag, /required=""/);
  const contentTag =
    initialMarkup.match(/<textarea[^>]*id="note-content"[^>]*>/)?.[0] ?? "";
  assert.doesNotMatch(contentTag, /required/);
  assert.match(initialMarkup, />Simpan<\/button>/);
  assert.match(initialMarkup, />Batal<\/button>/);
  assert.match(
    initialMarkup,
    /href="\/notes\?q=halo"[^>]*>Kembali ke daftar<\/a>/,
  );
  assert.equal(calls.length, 0, "render halaman buat tidak boleh memicu mutasi");

  const invalid = await controller.submit({ title: "   ", content: "" });
  assert.equal(invalid.kind, "validation");
  assert.equal(calls.length, 0, "validasi klien harus memblokir request");
  const invalidState = controller.getState();
  assert.equal(
    invalidState.fieldErrors.title,
    NOTE_FORM_MESSAGES.titleRequired,
  );
  assert.equal(invalidState.formError, NOTE_FORM_MESSAGES.validationSummary);
  const invalidMarkup = render(NoteEditorView, {
    state: invalidState,
    listHref: "/notes?q=halo",
    onSubmit: () => {},
    onCancel: () => {},
  });
  assert.match(invalidMarkup, /role="alert"/);
  assert.match(invalidMarkup, /aria-invalid="true"/);
  assert.match(invalidMarkup, /Judul wajib diisi\./);
  assertDescribedByTargets(invalidMarkup);

  const editorContentSource = await readFile(
    new URL("../components/notes/NoteEditorPageContent.tsx", import.meta.url),
    "utf8",
  );
  const cancelBlock = editorContentSource.match(
    /onCancel=\{\(\) => \{[\s\S]*?\n        \}\}/,
  )?.[0];
  assert.ok(cancelBlock);
  assert.match(cancelBlock, /router\.push\(buildNotesListHref/);
  assert.doesNotMatch(cancelBlock, /submit\(|createNote\(|updateNote\(|fetch\(/);

  controller.clearSubmitErrors();
  const submission = controller.submit({
    title: "  Judul baru  ",
    content: "  isi\napa adanya  ",
  });
  assert.equal(controller.getState().submitPhase, "submitting");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/notes");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.credentials, "include");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    title: "Judul baru",
    content: "  isi\napa adanya  ",
  });

  const pendingMarkup = render(NoteEditorView, {
    state: controller.getState(),
    listHref: "/notes?q=halo",
    onSubmit: () => {},
    onCancel: () => {},
  });
  assert.match(pendingMarkup, /aria-busy="true"/);
  assert.match(pendingMarkup, /Menyimpan…/);
  assert.match(pendingMarkup, /Menyimpan catatan…/);
  assert.doesNotMatch(pendingMarkup, /berhasil disimpan/i);
  for (const tag of pendingMarkup.match(/<button\b[^>]*>/g) ?? []) {
    assert.match(tag, /disabled=""/);
  }
  for (const tag of pendingMarkup.match(/<(?:input|textarea)\b[^>]*>/g) ?? []) {
    assert.match(tag, /disabled=""/);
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
  assert.equal(state.submitPhase, "success");
  assert.deepEqual(state.note, CREATED);
  assert.equal(calls.length, 1, "tidak ada request ganda setelah sukses");

  let listData = [NOTE, CREATED];
  const listCalls = [];
  globalThis.fetch = async (url, init) => {
    listCalls.push({ url: String(url), init });
    return jsonResponse({ data: listData });
  };
  const listController = createNotesController({
    fetchNotes: ({ q, signal }) => listNotes({ q, signal }),
  });
  await listController.activateUser(USER.id, "  halo  ");
  assert.equal(listCalls.at(-1).url, "/api/v1/notes?q=halo");

  let refreshPromise = null;
  const invalidated = [];
  const unsubscribe = subscribeNotesListInvalidated((query) => {
    invalidated.push(query);
    refreshPromise = listController.refresh();
  });
  try {
    let refreshed = 0;
    const navigations = [];
    const href = completeNoteEditorNavigation({
      noteId: outcome.note.id,
      q: "  halo  ",
      router: {
        refresh: () => {
          refreshed += 1;
        },
      },
      navigate: (destination) => {
        navigations.push(destination);
      },
    });
    assert.equal(href, "/notes/43?q=halo");
    assert.equal(refreshed, 1);
    assert.deepEqual(navigations, ["/notes/43?q=halo"]);
    assert.deepEqual(invalidated, ["halo"]);
    assert.ok(refreshPromise, "revalidasi harus memicu refresh daftar");
    await refreshPromise;
    refreshPromise = null;
    assert.equal(listCalls.at(-1).url, "/api/v1/notes?q=halo");
    assert.equal(listController.getState().activeQuery, "halo");
    assert.equal(listController.getState().input, "halo");
    assert.ok(
      listController
        .getState()
        .notes.some((note) => note.id === CREATED.id),
    );
  } finally {
    unsubscribe();
  }

  const pageSource = await readFile(
    new URL("../components/notes/NoteEditorPageContent.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    pageSource,
    /if \(outcome\.kind === "created" \|\| outcome\.kind === "updated"\) \{[\s\S]*completeNoteEditorNavigation/,
  );
  assert.match(
    pageSource,
    /completeNoteEditorNavigation\(\{[\s\S]*router\.replace\(href\)/,
  );
  assert.match(pageSource, /router\.replace\(href\)/);
});

test("AC-04 ubah catatan: memuat data awal server, PUT payload, Batal tanpa mutasi, sukses dan revalidasi q", async () => {
  const putGate = deferred();
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (init?.method === "GET" && url === "/api/v1/notes/42") {
      return jsonResponse({ data: NOTE });
    }
    if (init?.method === "PUT" && url === "/api/v1/notes/42") {
      return putGate.promise;
    }
    throw new Error(`unexpected request ${url} ${init?.method}`);
  };

  const controller = createNoteEditorController({
    mode: "edit",
    noteId: "42",
    fetchNote: ({ id, signal }) => getNote(id, { signal }),
    updateNote: ({ id, values, signal }) =>
      updateNote(id, values, { signal }),
    getNextPath: () => "/notes/42/edit?q=halo",
  });
  const activation = controller.activateUser(USER.id);
  assert.equal(controller.getState().phase, "loading");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/notes/42");
  assert.equal(calls[0].init.method, "GET");

  const loadingMarkup = render(NoteEditorView, {
    state: controller.getState(),
    listHref: "/notes?q=halo",
    detailHref: "/notes/42?q=halo",
    onSubmit: () => {},
    onCancel: () => {},
  });
  assert.match(loadingMarkup, /role="status"/);
  assert.match(loadingMarkup, /Memuat catatan\.\.\./);
  assert.match(loadingMarkup, /aria-busy="true"/);
  assert.doesNotMatch(
    loadingMarkup,
    /<form|Rencana minggu ini|Simpan perubahan/,
  );

  await activation;
  let state = controller.getState();
  assert.equal(state.phase, "ready");
  assert.deepEqual(state.note, NOTE);
  assert.deepEqual(state.initialValues, {
    title: NOTE.title,
    content: NOTE.content,
  });
  assert.equal(calls.length, 1, "memuat form ubah tidak boleh memicu PUT");

  const readyMarkup = render(NoteEditorView, {
    state,
    listHref: "/notes?q=halo",
    detailHref: "/notes/42?q=halo",
    query: "halo",
    onSubmit: () => {},
    onCancel: () => {},
  });
  assert.match(readyMarkup, /<h1[^>]*>Ubah catatan<\/h1>/);
  assert.match(readyMarkup, /value="Rencana minggu ini"/);
  assert.match(readyMarkup, /Baris pertama/);
  assert.match(readyMarkup, />Simpan perubahan<\/button>/);
  assert.match(readyMarkup, />Batal<\/button>/);
  assert.match(
    readyMarkup,
    /href="\/notes\/42\?q=halo"[^>]*>Kembali ke detail<\/a>/,
  );
  assert.equal(calls.length, 1, "render ulang tidak boleh memicu request");

  const editorContentSource = await readFile(
    new URL("../components/notes/NoteEditorPageContent.tsx", import.meta.url),
    "utf8",
  );
  const cancelBlock = editorContentSource.match(
    /onCancel=\{\(\) => \{[\s\S]*?\n        \}\}/,
  )?.[0];
  assert.ok(cancelBlock);
  assert.match(cancelBlock, /router\.push\(buildNoteDetailHref/);
  assert.doesNotMatch(cancelBlock, /submit\(|createNote\(|updateNote\(|fetch\(/);

  const submission = controller.submit({
    title: "  Rencana diperbarui dari server  ",
    content: "Isi terbaru dari respons server",
  });
  assert.equal(controller.getState().submitPhase, "submitting");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, "/api/v1/notes/42");
  assert.equal(calls[1].init.method, "PUT");
  assert.equal(calls[1].init.credentials, "include");
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    title: "Rencana diperbarui dari server",
    content: "Isi terbaru dari respons server",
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
  state = controller.getState();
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
      router: {
        refresh: () => {
          refreshed += 1;
        },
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

test("AC-05 hapus catatan: dialog accessible, Batal/Escape dan fokus dikelola, DELETE sukses + revalidasi q", async () => {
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
  assert.equal(deleteCalls, 0);

  const dialogProps = {
    state: controller.getState(),
    listHref: "/notes?q=halo",
    query: "halo",
    deleteDialogOpen: true,
    onOpenDelete: () => {},
    onCancelDelete: () => {},
    onConfirmDelete: () => {},
  };
  const dialogMarkup = render(NoteDetailView, dialogProps);
  assert.match(dialogMarkup, /role="dialog"/);
  assert.match(dialogMarkup, /aria-modal="true"/);
  assert.match(dialogMarkup, /aria-labelledby="confirm-delete-title"/);
  assert.match(
    dialogMarkup,
    /aria-describedby="confirm-delete-description"/,
  );
  assert.match(dialogMarkup, /Hapus catatan\?/);
  assert.match(dialogMarkup, /Rencana minggu ini/);
  assert.match(dialogMarkup, /tidak dapat dikembalikan/);
  assert.match(dialogMarkup, /<button[^>]*type="button"[^>]*>Batal<\/button>/);
  assert.match(dialogMarkup, /<button[^>]*type="button"[^>]*>Hapus<\/button>/);
  assertDescribedByTargets(dialogMarkup);
  assert.equal(
    deleteCalls,
    0,
    "membuka dialog tidak boleh langsung memanggil DELETE",
  );

  const closedMarkup = render(NoteDetailView, {
    ...dialogProps,
    deleteDialogOpen: false,
  });
  assert.doesNotMatch(closedMarkup, /role="dialog"/);
  assert.equal(deleteCalls, 0);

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
  assert.match(DIALOG_FOCUSABLE_SELECTOR, /button:not\(\[disabled\]\)/);

  const dialogSource = await readFile(
    new URL("../components/notes/ConfirmDeleteDialog.tsx", import.meta.url),
    "utf8",
  );
  assert.match(dialogSource, /role="dialog"/);
  assert.match(dialogSource, /aria-modal="true"/);
  assert.match(dialogSource, /document\.addEventListener\("keydown"/);
  assert.match(dialogSource, /document\.removeEventListener\("keydown"/);
  assert.match(dialogSource, /cancelButtonRef\.current\?\.focus\(\)/);
  assert.match(dialogSource, /restoreFocusTo\.focus\(\)/);
  assert.match(dialogSource, /returnFocusRef\?\.current/);
  assert.match(dialogSource, /tabIndex=\{-1\}/);
  assert.match(dialogSource, /onClick=\{onCancel\}/);
  const escapeBlock = dialogSource.match(
    /if \(action === "close"\) \{[\s\S]*?return;\n      \}/,
  )?.[0];
  assert.ok(escapeBlock);
  assert.match(escapeBlock, /onCancelRef\.current\(\)/);
  assert.doesNotMatch(escapeBlock, /onConfirm/);
  assert.match(dialogSource, /pending \|\| confirmInFlightRef\.current/);
  assert.match(dialogSource, /disabled=\{pending\}/);

  const detailContentSource = await readFile(
    new URL("../components/notes/NoteDetailPageContent.tsx", import.meta.url),
    "utf8",
  );
  const cancelDeleteBlock = detailContentSource.match(
    /onCancelDelete=\{\(\) => \{[\s\S]*?\n        \}\}/,
  )?.[0];
  assert.ok(cancelDeleteBlock);
  assert.match(cancelDeleteBlock, /setDeleteDialogOpen\(false\)/);
  assert.match(cancelDeleteBlock, /controller\.clearDeleteError\(\)/);
  assert.doesNotMatch(
    cancelDeleteBlock,
    /deleteCurrent|deleteNote|fetch\(/,
  );
  assert.match(
    detailContentSource,
    /deleteButtonRef=\{deleteButtonRef\}/,
  );
  assert.match(
    detailContentSource,
    /if \(result\.kind === "deleted"\) \{[\s\S]*completeNoteDeleteNavigation/,
  );
  assert.match(
    detailContentSource,
    /result\.kind === "not-found" \|\| result\.kind === "unauthorized"[\s\S]*setDeleteDialogOpen\(false\)/,
  );
  const detailViewSource = await readFile(
    new URL("../components/notes/NoteDetailView.tsx", import.meta.url),
    "utf8",
  );
  assert.match(detailViewSource, /returnFocusRef=\{deleteButtonRef\}/);

  const first = controller.deleteCurrent();
  const second = controller.deleteCurrent();
  assert.equal(deleteCalls, 1, "delete harus single-flight");
  assert.equal(controller.getState().deletePhase, "deleting");
  const secondOutcome = await second;
  assert.deepEqual(secondOutcome, { kind: "skipped" });

  const pendingMarkup = render(NoteDetailView, {
    ...dialogProps,
    state: controller.getState(),
  });
  assert.match(pendingMarkup, /Menghapus…/);
  assert.match(pendingMarkup, /aria-busy="true"/);
  assert.match(pendingMarkup, /role="status"/);
  const pendingDialog = pendingMarkup.slice(
    pendingMarkup.indexOf('role="dialog"'),
  );
  const pendingButtons = pendingDialog.match(/<button\b[^>]*>/g) ?? [];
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
  const deletedMarkup = render(NoteDetailView, { state });
  assert.match(deletedMarkup, /Catatan telah dihapus/);
  assert.doesNotMatch(
    deletedMarkup,
    /Rencana minggu ini|Baris pertama|Ubah|Hapus|role="dialog"/,
  );

  const invalidated = [];
  const unsubscribe = subscribeNotesListInvalidated((query) => {
    invalidated.push(query);
  });
  try {
    let refreshed = 0;
    const replacements = [];
    const href = completeNoteDeleteNavigation({
      q: "  halo  ",
      router: {
        refresh: () => {
          refreshed += 1;
        },
      },
      replace: (destination) => {
        replacements.push(destination);
      },
    });
    assert.equal(href, "/notes?q=halo");
    assert.equal(refreshed, 1);
    assert.deepEqual(replacements, ["/notes?q=halo"]);
    assert.deepEqual(invalidated, ["halo"]);
  } finally {
    unsubscribe();
  }
});

test("AC-06 validasi 400 server create/edit: error field/form aman, input dipertahankan, fokus error pertama, ARIA lengkap", async () => {
  let createCalls = 0;
  globalThis.fetch = async (url, init) => {
    createCalls += 1;
    assert.equal(url, "/api/v1/notes");
    assert.equal(init.method, "POST");
    return errorResponse(400, {
      code: "VALIDATION_ERROR",
      message: "<html>secret.internal payload tidak valid</html>",
      details: [
        {
          field: "title",
          code: "required",
          message: "secret.internal title",
        },
        {
          field: "content",
          code: "invalid_value",
          message: "secret.internal content",
        },
        {
          field: "user_id",
          code: "ignored",
          message: "secret.internal owner",
        },
      ],
      requestId: "req-400-create",
    });
  };
  const createController = createNoteEditorController({
    mode: "create",
    createNote: ({ values, signal }) => createNote(values, { signal }),
  });
  await createController.activateUser(USER.id);
  const createOutcome = await createController.submit({
    title: "Judul diketik pengguna",
    content: "Isi diketik pengguna",
  });
  assert.equal(createOutcome.kind, "validation");
  assert.equal(createCalls, 1, "400 tidak boleh memicu retry otomatis");
  let state = createController.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.submitPhase, "idle");
  assert.equal(state.fieldErrors.title, NOTE_UI_MESSAGES.validationTitle);
  assert.equal(state.fieldErrors.content, NOTE_UI_MESSAGES.validationContent);
  assert.equal(state.fieldErrors.user_id, undefined);
  assert.equal(state.formError, NOTE_UI_MESSAGES.validation);
  assert.doesNotMatch(
    JSON.stringify(state),
    /secret\.internal|<html|user_id/i,
  );

  const preservedCreateForm = render(NoteForm, {
    initialValues: {
      title: "Judul diketik pengguna",
      content: "Isi diketik pengguna",
    },
    fieldErrors: state.fieldErrors,
    formError: state.formError,
    onSubmit: () => {},
  });
  assert.match(preservedCreateForm, /value="Judul diketik pengguna"/);
  assert.match(preservedCreateForm, /Isi diketik pengguna/);
  assert.match(preservedCreateForm, /role="alert"/);
  assert.match(preservedCreateForm, /aria-invalid="true"/);
  assert.match(preservedCreateForm, /id="note-title-error"/);
  assert.match(preservedCreateForm, /id="note-content-error"/);
  assert.match(
    preservedCreateForm,
    /aria-describedby="note-title-error"/,
  );
  assert.match(
    preservedCreateForm,
    /aria-describedby="note-content-hint note-content-error"/,
  );
  assertDescribedByTargets(preservedCreateForm);
  assert.doesNotMatch(preservedCreateForm, /secret\.internal|<html/i);

  let putCalls = 0;
  globalThis.fetch = async (url, init) => {
    if (init?.method === "GET" && url === "/api/v1/notes/42") {
      return jsonResponse({ data: NOTE });
    }
    if (init?.method === "PUT" && url === "/api/v1/notes/42") {
      putCalls += 1;
      return errorResponse(400, {
        code: "VALIDATION_ERROR",
        message: "Validasi gagal",
        details: [
          {
            field: "content",
            code: "invalid_value",
            message: "secret.internal content",
          },
        ],
      });
    }
    throw new Error(`unexpected request ${url}`);
  };
  const editController = createNoteEditorController({
    mode: "edit",
    noteId: "42",
    fetchNote: ({ id, signal }) => getNote(id, { signal }),
    updateNote: ({ id, values, signal }) =>
      updateNote(id, values, { signal }),
  });
  await editController.activateUser(USER.id);
  const editOutcome = await editController.submit({
    title: "Judul hasil edit",
    content: "Isi hasil edit",
  });
  assert.equal(editOutcome.kind, "validation");
  assert.equal(putCalls, 1, "400 update tidak boleh retry otomatis");
  state = editController.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.note?.id, "42");
  assert.equal(state.fieldErrors.title, undefined);
  assert.equal(state.fieldErrors.content, NOTE_UI_MESSAGES.validationContent);
  assert.equal(state.formError, NOTE_UI_MESSAGES.validation);
  assert.doesNotMatch(JSON.stringify(state), /secret\.internal|Stack/i);

  const preservedEditForm = render(NoteForm, {
    initialValues: { title: "Judul hasil edit", content: "Isi hasil edit" },
    fieldErrors: state.fieldErrors,
    formError: state.formError,
    submitLabel: "Simpan perubahan",
    idPrefix: "ubah",
    onSubmit: () => {},
  });
  assert.match(preservedEditForm, /value="Judul hasil edit"/);
  assert.match(preservedEditForm, /Isi hasil edit/);
  assert.match(preservedEditForm, /id="ubah-content-error"/);
  assert.match(
    preservedEditForm,
    /aria-describedby="ubah-content-hint ubah-content-error"/,
  );
  assert.match(preservedEditForm, />Simpan perubahan<\/button>/);
  assertDescribedByTargets(preservedEditForm);

  const formSource = await readFile(
    new URL("../components/notes/NoteForm.tsx", import.meta.url),
    "utf8",
  );
  const titleFocusIndex = formSource.indexOf("titleInputRef.current?.focus()");
  const contentFocusIndex = formSource.indexOf(
    "contentInputRef.current?.focus()",
  );
  const formFocusIndex = formSource.indexOf("formErrorRef.current?.focus()");
  assert.ok(titleFocusIndex > 0);
  assert.ok(contentFocusIndex > titleFocusIndex);
  assert.ok(formFocusIndex > contentFocusIndex);
  assert.match(formSource, /setLocalErrors\(check\.fieldErrors\)/);
  assert.match(formSource, /onValuesChange\?\.\(\{ title: nextTitle, content: nextContent \}\)/);

  const editorContentSource = await readFile(
    new URL("../components/notes/NoteEditorPageContent.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    editorContentSource,
    /onValuesChange=\{\(\) => \{[\s\S]*controller\.clearSubmitErrors\(\)/,
  );
});

test("AC-07 401 pada detail/buat/ubah/hapus membersihkan data dan mengarahkan login dengan next + q", async () => {
  const unauthorizedError = {
    code: "UNAUTHORIZED",
    message: "Authentication required",
    requestId: "req-401",
  };

  // Detail GET 401.
  globalThis.fetch = async () =>
    errorResponse(401, unauthorizedError);
  {
    const { value: state, cleared, redirects } =
      await runWithSessionExpiry("/notes/42?q=halo", async () => {
        const controller = createNoteDetailController({
          noteId: "42",
          fetchNote: ({ id, signal }) => getNote(id, { signal }),
          deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
          getNextPath: () => "/notes/42?q=halo",
        });
        await controller.activateUser(USER.id);
        return controller.getState();
      });
    assert.equal(cleared, 1);
    assertLoginRedirect(redirects, "/notes/42?q=halo");
    assert.equal(state.phase, "unauthorized");
    assert.equal(state.note, null);
    assert.equal(state.error?.kind, "unauthorized");
    assert.equal(
      state.error?.loginUrl,
      "/login?next=%2Fnotes%2F42%3Fq%3Dhalo&reason=expired",
    );
    assert.equal(render(NoteDetailView, { state }), "");
  }

  // Create POST 401.
  globalThis.fetch = async () =>
    errorResponse(401, unauthorizedError);
  {
    const { value, cleared, redirects } =
      await runWithSessionExpiry("/notes/new?q=halo", async () => {
        const controller = createNoteEditorController({
          mode: "create",
          createNote: ({ values, signal }) => createNote(values, { signal }),
          getNextPath: () => "/notes/new?q=halo",
        });
        await controller.activateUser(USER.id);
        const outcome = await controller.submit({
          title: "Judul",
          content: "Isi",
        });
        return { outcome, state: controller.getState() };
      });
    assert.equal(cleared, 1);
    assertLoginRedirect(redirects, "/notes/new?q=halo");
    assert.equal(value.outcome.kind, "unauthorized");
    assert.equal(
      value.outcome.loginUrl,
      "/login?next=%2Fnotes%2Fnew%3Fq%3Dhalo&reason=expired",
    );
    assert.equal(value.state.phase, "unauthorized");
    assert.equal(value.state.note, null);
    assert.deepEqual(value.state.initialValues, { title: "", content: "" });
    assert.equal(value.state.formError, null);
    assert.equal(
      render(NoteEditorView, { state: value.state, listHref: "/notes" }),
      "",
    );
  }

  // Edit GET 401.
  globalThis.fetch = async () =>
    errorResponse(401, unauthorizedError);
  {
    const { value: state, cleared, redirects } =
      await runWithSessionExpiry("/notes/42/edit?q=halo", async () => {
        const controller = createNoteEditorController({
          mode: "edit",
          noteId: "42",
          fetchNote: ({ id, signal }) => getNote(id, { signal }),
          updateNote: ({ id, values, signal }) =>
            updateNote(id, values, { signal }),
          getNextPath: () => "/notes/42/edit?q=halo",
        });
        await controller.activateUser(USER.id);
        return controller.getState();
      });
    assert.equal(cleared, 1);
    assertLoginRedirect(redirects, "/notes/42/edit?q=halo");
    assert.equal(state.phase, "unauthorized");
    assert.equal(state.note, null);
    assert.equal(
      state.error?.loginUrl,
      "/login?next=%2Fnotes%2F42%2Fedit%3Fq%3Dhalo&reason=expired",
    );
    assert.equal(render(NoteEditorView, { state, listHref: "/notes" }), "");
  }

  // Edit PUT 401 setelah data awal termuat.
  globalThis.fetch = async (url, init) => {
    if (init?.method === "GET") {
      return jsonResponse({ data: NOTE });
    }
    return errorResponse(401, unauthorizedError);
  };
  {
    const { value, cleared, redirects } =
      await runWithSessionExpiry("/notes/42/edit?q=halo", async () => {
        const controller = createNoteEditorController({
          mode: "edit",
          noteId: "42",
          fetchNote: ({ id, signal }) => getNote(id, { signal }),
          updateNote: ({ id, values, signal }) =>
            updateNote(id, values, { signal }),
          getNextPath: () => "/notes/42/edit?q=halo",
        });
        await controller.activateUser(USER.id);
        const outcome = await controller.submit({
          title: "Judul",
          content: "Isi",
        });
        return { outcome, state: controller.getState() };
      });
    assert.equal(cleared, 1);
    assertLoginRedirect(redirects, "/notes/42/edit?q=halo");
    assert.equal(value.outcome.kind, "unauthorized");
    assert.equal(value.state.phase, "unauthorized");
    assert.equal(value.state.note, null);
    assert.deepEqual(value.state.initialValues, { title: "", content: "" });
  }

  // Delete 401.
  globalThis.fetch = async (url, init) => {
    if (init?.method === "GET") {
      return jsonResponse({ data: NOTE });
    }
    return errorResponse(401, unauthorizedError);
  };
  {
    const { value, cleared, redirects } =
      await runWithSessionExpiry("/notes/42?q=halo", async () => {
        const controller = createNoteDetailController({
          noteId: "42",
          fetchNote: ({ id, signal }) => getNote(id, { signal }),
          deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
          getNextPath: () => "/notes/42?q=halo",
        });
        await controller.activateUser(USER.id);
        assert.equal(controller.getState().phase, "detail");
        const outcome = await controller.deleteCurrent();
        return { outcome, state: controller.getState() };
      });
    assert.equal(cleared, 1);
    assertLoginRedirect(redirects, "/notes/42?q=halo");
    assert.equal(value.outcome.kind, "unauthorized");
    assert.equal(
      value.outcome.loginUrl,
      "/login?next=%2Fnotes%2F42%3Fq%3Dhalo&reason=expired",
    );
    assert.equal(value.state.phase, "unauthorized");
    assert.equal(value.state.note, null);
    assert.equal(render(NoteDetailView, { state: value.state }), "");
  }

  // next berbahaya tetap tersanitasi oleh mapper error.
  const unsafe = mapNoteError(
    new ApiError({
      status: 401,
      code: "UNAUTHORIZED",
      message: "Authentication required",
      kind: "api",
    }),
    { next: "https://evil.example/ambil" },
  );
  const safeDestination = new URL(unsafe.loginUrl, "https://app.example");
  assert.equal(safeDestination.searchParams.get("next"), "/notes");
  assert.ok(!unsafe.loginUrl.includes("evil.example"));
});

test("AC-08 404 generik: catatan tidak ada, milik pengguna lain, update/delete 404, dan id invalid identik tanpa data atau aksi", async () => {
  const payloads = [
    { code: "NOT_FOUND", message: "Note not found" },
    {
      code: "NOT_FOUND",
      message: "<html>secret.internal pemilik lain</html>",
      details: {
        owner: OTHER_USER.id,
        title: "Judul rahasia pengguna lain",
        content: "Isi rahasia pengguna lain",
      },
    },
  ];
  const detailMarkups = [];
  const editMarkups = [];

  for (const payload of payloads) {
    globalThis.fetch = async () =>
      errorResponse(404, payload, { "x-request-id": "req-404" });

    const detailController = createNoteDetailController({
      noteId: "42",
      fetchNote: ({ id, signal }) => getNote(id, { signal }),
      deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
    });
    await detailController.activateUser(USER.id);
    const detailState = detailController.getState();
    assert.equal(detailState.phase, "not-found");
    assert.equal(detailState.note, null);
    assert.equal(detailState.error, null);
    assert.equal(detailState.deleteError, null);
    const detailMarkup = render(NoteDetailView, {
      state: detailState,
      listHref: "/notes?q=halo",
    });
    assert.match(detailMarkup, /Catatan tidak ditemukan/);
    assert.match(detailMarkup, /Catatan yang Anda cari tidak tersedia\./);
    assert.match(
      detailMarkup,
      /href="\/notes\?q=halo"[^>]*>Kembali ke daftar catatan<\/a>/,
    );
    assert.doesNotMatch(detailMarkup, /<button|<form|Ubah|Hapus/);
    assert.doesNotMatch(detailMarkup, /<time\b|Dibuat|Diperbarui|user_id|owner/i);
    assert.doesNotMatch(
      detailMarkup,
      /Judul rahasia|Isi rahasia|secret\.internal|<html|req-404/i,
    );
    assert.doesNotMatch(detailMarkup, /role="alert"/);
    detailMarkups.push(detailMarkup);

    const editController = createNoteEditorController({
      mode: "edit",
      noteId: "42",
      fetchNote: ({ id, signal }) => getNote(id, { signal }),
      updateNote: ({ id, values, signal }) =>
        updateNote(id, values, { signal }),
    });
    await editController.activateUser(USER.id);
    const editState = editController.getState();
    assert.equal(editState.phase, "not-found");
    assert.equal(editState.note, null);
    assert.deepEqual(editState.initialValues, { title: "", content: "" });
    assert.equal(editState.error, null);
    const editMarkup = render(NoteEditorView, {
      state: editState,
      listHref: "/notes?q=halo",
    });
    assert.match(editMarkup, /Catatan tidak ditemukan/);
    assert.doesNotMatch(editMarkup, /<form|<button|Ubah catatan|Simpan/);
    assert.doesNotMatch(
      editMarkup,
      /Judul rahasia|Isi rahasia|secret\.internal|owner/i,
    );
    editMarkups.push(editMarkup);
  }

  assert.equal(
    detailMarkups[0],
    detailMarkups[1],
    "404 tidak ada dan milik pengguna lain harus identik",
  );
  assert.equal(
    editMarkups[0],
    editMarkups[1],
    "404 edit tidak ada dan milik pengguna lain harus identik",
  );

  // Update 404 setelah GET sukses.
  globalThis.fetch = async (url, init) => {
    if (init?.method === "GET") {
      return jsonResponse({ data: NOTE });
    }
    return errorResponse(404, {
      code: "NOT_FOUND",
      message: "Note not found",
      details: { owner: OTHER_USER.id, title: "Judul rahasia" },
    });
  };
  const updateController = createNoteEditorController({
    mode: "edit",
    noteId: "42",
    fetchNote: ({ id, signal }) => getNote(id, { signal }),
    updateNote: ({ id, values, signal }) =>
      updateNote(id, values, { signal }),
  });
  await updateController.activateUser(USER.id);
  const updateOutcome = await updateController.submit({
    title: "Judul baru",
    content: "Isi baru",
  });
  assert.deepEqual(updateOutcome, { kind: "not-found" });
  const updateState = updateController.getState();
  assert.equal(updateState.phase, "not-found");
  assert.equal(updateState.note, null);
  assert.deepEqual(updateState.initialValues, { title: "", content: "" });
  assert.equal(updateState.formError, null);
  const updateMarkup = render(NoteEditorView, {
    state: updateState,
    listHref: "/notes?q=halo",
  });
  assert.match(updateMarkup, /Catatan tidak ditemukan/);
  assert.doesNotMatch(updateMarkup, /<form|Judul rahasia|secret\.internal/);

  // Delete 404 setelah GET sukses.
  globalThis.fetch = async (url, init) => {
    if (init?.method === "GET") {
      return jsonResponse({ data: NOTE });
    }
    return errorResponse(404, {
      code: "NOT_FOUND",
      message: "Note not found",
      details: { owner: OTHER_USER.id, title: "Judul rahasia" },
    });
  };
  const deleteController = createNoteDetailController({
    noteId: "42",
    fetchNote: ({ id, signal }) => getNote(id, { signal }),
    deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
  });
  await deleteController.activateUser(USER.id);
  const deleteOutcome = await deleteController.deleteCurrent();
  assert.deepEqual(deleteOutcome, { kind: "not-found" });
  const deleteState = deleteController.getState();
  assert.equal(deleteState.phase, "not-found");
  assert.equal(deleteState.note, null);
  assert.equal(deleteState.error, null);
  assert.equal(deleteState.deletePhase, "idle");
  const deleteMarkup = render(NoteDetailView, {
    state: deleteState,
    listHref: "/notes?q=halo",
    deleteDialogOpen: false,
  });
  assert.match(deleteMarkup, /Catatan tidak ditemukan/);
  assert.doesNotMatch(deleteMarkup, /Rencana minggu ini|Baris pertama|Ubah|Hapus/);

  // Id tidak valid menjadi 404 generik tanpa request baru.
  let fetches = 0;
  globalThis.fetch = async () => {
    fetches += 1;
    return jsonResponse({ data: NOTE });
  };
  const invalidController = createNoteDetailController({
    noteId: "bukan-angka",
    fetchNote: ({ id, signal }) => getNote(id, { signal }),
    deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
  });
  await invalidController.activateUser(USER.id);
  assert.equal(invalidController.getState().phase, "not-found");
  assert.equal(fetches, 0);
  const invalidMarkup = render(NoteDetailView, {
    state: invalidController.getState(),
    listHref: "/notes?q=halo",
  });
  assert.equal(
    invalidMarkup,
    detailMarkups[0],
    "id invalid harus memakai state 404 generik yang sama",
  );
});

test("AC-09 error 5xx/jaringan: pesan aman, tanpa retry otomatis, retry manual, input tetap, dan error delete di dialog", async () => {
  let detailMode = "500";
  let detailCalls = 0;
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "/api/v1/notes/42");
    assert.equal(init.method, "GET");
    detailCalls += 1;
    if (detailMode === "500") {
      return errorResponse(500, {
        code: "INTERNAL_ERROR",
        message: "<html>stack trace secret.internal</html>",
        details: { secret: "bocor" },
        requestId: "req-500",
      });
    }
    if (detailMode === "network") {
      throw new TypeError("fetch gagal secret.internal");
    }
    return jsonResponse({ data: NOTE });
  };
  const detailController = createNoteDetailController({
    noteId: "42",
    fetchNote: ({ id, signal }) => getNote(id, { signal }),
    deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
  });
  await detailController.activateUser(USER.id);
  assert.equal(detailCalls, 1, "detail tidak boleh retry otomatis");
  let state = detailController.getState();
  assert.equal(state.phase, "error");
  assert.equal(state.note, null);
  assert.equal(state.error?.kind, "server");
  assert.equal(state.error?.retryable, true);
  assert.doesNotMatch(state.error.message, /secret\.internal|<html|bocor/i);
  let errorMarkup = render(NoteDetailView, {
    state,
    listHref: "/notes?q=halo",
    onRetry: () => {},
  });
  assert.match(errorMarkup, /role="alert"/);
  assert.match(errorMarkup, /aria-live="assertive"/);
  assert.match(errorMarkup, /Gagal memuat catatan/);
  assert.match(errorMarkup, /Terjadi kesalahan pada server/);
  assert.match(errorMarkup, /Coba lagi/);
  assert.match(
    errorMarkup,
    /href="\/notes\?q=halo"[^>]*>Kembali ke daftar<\/a>/,
  );
  assert.doesNotMatch(
    errorMarkup,
    /Rencana minggu ini|Baris pertama|Ubah|Hapus|secret\.internal|<html/i,
  );

  detailMode = "network";
  await detailController.retry();
  assert.equal(detailCalls, 2);
  state = detailController.getState();
  assert.equal(state.error?.kind, "network");
  assert.match(state.error.message, /terhubung ke server/);
  assert.doesNotMatch(state.error.message, /secret\.internal/);
  errorMarkup = render(NoteDetailView, {
    state,
    onRetry: () => {},
  });
  assert.match(errorMarkup, /Coba lagi/);
  assert.match(errorMarkup, /Tidak dapat terhubung ke server/);

  detailMode = "success";
  await detailController.retry();
  assert.equal(detailCalls, 3);
  assert.equal(detailController.getState().phase, "detail");
  assert.equal(detailController.getState().note?.id, "42");

  // Edit gagal memuat data awal: ErrorState + retry manual.
  let editCalls = 0;
  globalThis.fetch = async () => {
    editCalls += 1;
    return errorResponse(500, {
      code: "INTERNAL_ERROR",
      message: "<html>secret.internal</html>",
    });
  };
  const editController = createNoteEditorController({
    mode: "edit",
    noteId: "42",
    fetchNote: ({ id, signal }) => getNote(id, { signal }),
    updateNote: ({ id, values, signal }) =>
      updateNote(id, values, { signal }),
  });
  await editController.activateUser(USER.id);
  assert.equal(editCalls, 1, "edit tidak boleh retry otomatis");
  state = editController.getState();
  assert.equal(state.phase, "error");
  assert.equal(state.error?.kind, "server");
  errorMarkup = render(NoteEditorView, {
    state,
    listHref: "/notes?q=halo",
    onRetryLoad: () => {},
  });
  assert.match(errorMarkup, /role="alert"/);
  assert.match(errorMarkup, /Gagal memuat catatan/);
  assert.match(errorMarkup, /Coba lagi/);
  assert.doesNotMatch(errorMarkup, /<form|secret\.internal|<html/i);

  // Create 5xx/jaringan: formError aman, input pengguna dipertahankan, submit manual berhasil.
  let createMode = "500";
  let createCalls = 0;
  globalThis.fetch = async () => {
    createCalls += 1;
    if (createMode === "500") {
      return errorResponse(500, {
        code: "INTERNAL_ERROR",
        message: "<html>stack trace secret.internal</html>",
        details: { secret: "bocor" },
      });
    }
    if (createMode === "network") {
      throw new TypeError("fetch gagal secret.internal");
    }
    return jsonResponse({ data: CREATED }, { status: 201 });
  };
  const createController = createNoteEditorController({
    mode: "create",
    createNote: ({ values, signal }) => createNote(values, { signal }),
  });
  await createController.activateUser(USER.id);
  let outcome = await createController.submit({
    title: "Judul pengguna",
    content: "Isi pengguna",
  });
  assert.equal(outcome.kind, "error");
  assert.equal(createCalls, 1, "create tidak boleh retry otomatis");
  state = createController.getState();
  assert.equal(state.phase, "ready");
  assert.equal(state.submitPhase, "error");
  assert.equal(state.formError, NOTE_UI_MESSAGES.server);
  assert.doesNotMatch(
    JSON.stringify(state),
    /secret\.internal|<html|bocor/i,
  );
  let formMarkup = render(NoteForm, {
    initialValues: { title: "Judul pengguna", content: "Isi pengguna" },
    formError: state.formError,
    onSubmit: () => {},
  });
  assert.match(formMarkup, /role="alert"/);
  assert.match(formMarkup, /value="Judul pengguna"/);
  assert.match(formMarkup, /Isi pengguna/);
  assert.match(formMarkup, /Terjadi kesalahan pada server/);
  assert.doesNotMatch(formMarkup, /secret\.internal|<html|bocor/i);
  const submitTag =
    formMarkup.match(/<button[^>]*type="submit"[^>]*>/)?.[0] ?? "";
  assert.doesNotMatch(submitTag, /disabled=""/);

  createController.clearSubmitErrors();
  createMode = "network";
  outcome = await createController.submit({
    title: "Judul pengguna",
    content: "Isi pengguna",
  });
  assert.equal(outcome.kind, "error");
  assert.equal(createCalls, 2);
  state = createController.getState();
  assert.equal(state.formError, NOTE_UI_MESSAGES.network);
  formMarkup = render(NoteForm, {
    initialValues: { title: "Judul pengguna", content: "Isi pengguna" },
    formError: state.formError,
    onSubmit: () => {},
  });
  assert.match(formMarkup, /Tidak dapat terhubung ke server/);
  assert.match(formMarkup, /value="Judul pengguna"/);
  assert.doesNotMatch(formMarkup, /secret\.internal/);

  createController.clearSubmitErrors();
  createMode = "success";
  outcome = await createController.submit({
    title: "Judul pengguna",
    content: "Isi pengguna",
  });
  assert.equal(outcome.kind, "created");
  assert.equal(createCalls, 3, "hanya submit manual ketiga yang dikirim");

  // Delete 5xx/jaringan: error di dalam dialog, catatan belum dianggap terhapus.
  globalThis.fetch = async (url, init) => {
    if (init?.method === "GET") {
      return jsonResponse({ data: NOTE });
    }
    if (init?.method === "DELETE") {
      return errorResponse(500, {
        code: "INTERNAL_ERROR",
        message: "<html>secret.internal hapus</html>",
        details: { secret: "hapus" },
      });
    }
    throw new Error(`unexpected request ${url}`);
  };
  const deleteErrorController = createNoteDetailController({
    noteId: "42",
    fetchNote: ({ id, signal }) => getNote(id, { signal }),
    deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
  });
  await deleteErrorController.activateUser(USER.id);
  const deleteOutcome = await deleteErrorController.deleteCurrent();
  assert.equal(deleteOutcome.kind, "error");
  state = deleteErrorController.getState();
  assert.equal(state.phase, "detail");
  assert.equal(state.note?.id, "42");
  assert.equal(state.deletePhase, "error");
  assert.equal(state.deleteError?.kind, "server");
  const dialogErrorMarkup = render(NoteDetailView, {
    state,
    listHref: "/notes?q=halo",
    query: "halo",
    deleteDialogOpen: true,
    onCancelDelete: () => {},
    onConfirmDelete: () => {},
  });
  assert.match(dialogErrorMarkup, /role="dialog"/);
  assert.match(dialogErrorMarkup, /Rencana minggu ini/);
  assert.match(dialogErrorMarkup, /role="alert"/);
  assert.match(dialogErrorMarkup, /Terjadi kesalahan pada server/);
  assert.doesNotMatch(
    dialogErrorMarkup,
    /secret\.internal|<html|bocor|Catatan telah dihapus/i,
  );
  assert.match(dialogErrorMarkup, /Ubah/);
  assert.match(dialogErrorMarkup, /Hapus/);
});

test("AC-10 revalidasi daftar setelah create/update/delete mempertahankan q aktif dan memuat data terbaru", async () => {
  const serverState = {
    notes: [NOTE],
    nextId: 43,
  };
  const calls = [];

  function filterNotes(q) {
    if (!q) {
      return serverState.notes;
    }
    const needle = q.toLowerCase();
    return serverState.notes.filter(
      (note) =>
        note.title.toLowerCase().includes(needle) ||
        note.content.toLowerCase().includes(needle),
    );
  }

  globalThis.fetch = async (url, init) => {
    const requestUrl = new URL(String(url), "https://app.example");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({
      url: String(url),
      pathname: requestUrl.pathname,
      query: requestUrl.searchParams.get("q"),
      method,
      body,
    });

    if (method === "GET" && requestUrl.pathname === "/api/v1/notes") {
      return jsonResponse({
        data: filterNotes(requestUrl.searchParams.get("q")),
      });
    }
    if (method === "POST" && requestUrl.pathname === "/api/v1/notes") {
      const created = makeNote({
        id: String(serverState.nextId++),
        title: body.title,
        content: body.content,
      });
      serverState.notes = [created, ...serverState.notes];
      return jsonResponse({ data: created }, { status: 201 });
    }
    if (method === "GET" && /^\/api\/v1\/notes\/\d+$/.test(requestUrl.pathname)) {
      const id = requestUrl.pathname.split("/").at(-1);
      const note = serverState.notes.find((item) => item.id === id);
      if (!note) {
        return errorResponse(404, { code: "NOT_FOUND", message: "Note not found" });
      }
      return jsonResponse({ data: note });
    }
    if (method === "PUT" && /^\/api\/v1\/notes\/\d+$/.test(requestUrl.pathname)) {
      const id = requestUrl.pathname.split("/").at(-1);
      const existing = serverState.notes.find((item) => item.id === id);
      if (!existing) {
        return errorResponse(404, { code: "NOT_FOUND", message: "Note not found" });
      }
      const updated = {
        ...existing,
        title: body.title,
        content: body.content,
        updated_at: "2026-01-04T00:00:00Z",
      };
      serverState.notes = serverState.notes.map((item) =>
        item.id === id ? updated : item,
      );
      return jsonResponse({ data: updated });
    }
    if (method === "DELETE" && /^\/api\/v1\/notes\/\d+$/.test(requestUrl.pathname)) {
      const id = requestUrl.pathname.split("/").at(-1);
      serverState.notes = serverState.notes.filter((item) => item.id !== id);
      return jsonResponse({ data: { id } });
    }
    throw new Error(`unexpected request ${method} ${url}`);
  };

  const listController = createNotesController({
    fetchNotes: ({ q, signal }) => listNotes({ q, signal }),
  });
  await listController.activateUser(USER.id, "  rencana  ");
  assert.equal(listController.getState().activeQuery, "rencana");
  assert.equal(listController.getState().input, "rencana");
  assert.equal(calls.at(-1).url, "/api/v1/notes?q=rencana");

  const invalidatedQueries = [];
  let refreshPromise = null;
  let routerRefreshes = 0;
  const router = {
    refresh: () => {
      routerRefreshes += 1;
    },
  };
  const unsubscribe = subscribeNotesListInvalidated((query) => {
    invalidatedQueries.push(query);
    refreshPromise = listController.refresh();
  });

  try {
    // Create -> revalidasi daftar dengan q aktif.
    const createController = createNoteEditorController({
      mode: "create",
      createNote: ({ values, signal }) => createNote(values, { signal }),
    });
    await createController.activateUser(USER.id);
    const createOutcome = await createController.submit({
      title: "Rencana baru dari server",
      content: "Isi rencana baru",
    });
    assert.equal(createOutcome.kind, "created");
    assert.equal(createOutcome.note.id, "43");

    let navigations = [];
    let href = completeNoteEditorNavigation({
      noteId: createOutcome.note.id,
      q: "  rencana  ",
      router,
      navigate: (destination) => {
        navigations.push(destination);
      },
    });
    assert.equal(href, "/notes/43?q=rencana");
    assert.deepEqual(navigations, ["/notes/43?q=rencana"]);
    assert.equal(routerRefreshes, 1);
    assert.ok(refreshPromise);
    await refreshPromise;
    refreshPromise = null;
    let listState = listController.getState();
    assert.equal(listState.activeQuery, "rencana");
    assert.equal(listState.input, "rencana");
    assert.equal(calls.at(-1).url, "/api/v1/notes?q=rencana");
    assert.ok(listState.notes.some((note) => note.id === "43"));

    // Update -> revalidasi daftar dengan q aktif.
    const editController = createNoteEditorController({
      mode: "edit",
      noteId: "42",
      fetchNote: ({ id, signal }) => getNote(id, { signal }),
      updateNote: ({ id, values, signal }) =>
        updateNote(id, values, { signal }),
    });
    await editController.activateUser(USER.id);
    const updateOutcome = await editController.submit({
      title: "Rencana diperbarui dari server",
      content: "Isi terbaru rencana",
    });
    assert.equal(updateOutcome.kind, "updated");
    navigations = [];
    href = completeNoteEditorNavigation({
      noteId: updateOutcome.note.id,
      q: "rencana",
      router,
      navigate: (destination) => {
        navigations.push(destination);
      },
    });
    assert.equal(href, "/notes/42?q=rencana");
    assert.deepEqual(navigations, ["/notes/42?q=rencana"]);
    assert.equal(routerRefreshes, 2);
    assert.ok(refreshPromise);
    await refreshPromise;
    refreshPromise = null;
    listState = listController.getState();
    assert.equal(listState.activeQuery, "rencana");
    assert.equal(calls.at(-1).url, "/api/v1/notes?q=rencana");
    assert.equal(
      listState.notes.find((note) => note.id === "42").title,
      "Rencana diperbarui dari server",
    );

    // Delete -> revalidasi daftar dengan q aktif dan replace href daftar.
    const detailController = createNoteDetailController({
      noteId: "43",
      fetchNote: ({ id, signal }) => getNote(id, { signal }),
      deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
    });
    await detailController.activateUser(USER.id);
    const deleteOutcome = await detailController.deleteCurrent();
    assert.deepEqual(deleteOutcome, { kind: "deleted", id: "43" });
    const replacements = [];
    href = completeNoteDeleteNavigation({
      q: "  rencana  ",
      router,
      replace: (destination) => {
        replacements.push(destination);
      },
    });
    assert.equal(href, "/notes?q=rencana");
    assert.deepEqual(replacements, ["/notes?q=rencana"]);
    assert.equal(routerRefreshes, 3);
    assert.ok(refreshPromise);
    await refreshPromise;
    refreshPromise = null;
    listState = listController.getState();
    assert.equal(listState.activeQuery, "rencana");
    assert.equal(listState.input, "rencana");
    assert.equal(calls.at(-1).url, "/api/v1/notes?q=rencana");
    assert.ok(!listState.notes.some((note) => note.id === "43"));
    assert.deepEqual(invalidatedQueries, ["rencana", "rencana", "rencana"]);
  } finally {
    unsubscribe();
  }

  const pageSource = await readFile(
    new URL("../components/notes/NotesPageContent.tsx", import.meta.url),
    "utf8",
  );
  assert.match(pageSource, /subscribeNotesListInvalidated/);
  assert.match(pageSource, /controller\.refresh\(\)/);
});

test("AC-11 aksesibilitas dasar: label, error ARIA, live region, dialog modal, dan focus management", async () => {
  const fieldErrors = {
    title: NOTE_FORM_MESSAGES.titleRequired,
    content: NOTE_FORM_MESSAGES.contentNul,
  };
  const formMarkup = render(NoteForm, {
    initialValues: { title: "Judul", content: "Isi" },
    fieldErrors,
    formError: NOTE_FORM_MESSAGES.validationSummary,
    onSubmit: () => {},
  });
  assert.match(formMarkup, /<label[^>]*for="note-title"[^>]*>Judul<\/label>/);
  assert.match(formMarkup, /<label[^>]*for="note-content"[^>]*>Isi<\/label>/);
  const titleInput =
    formMarkup.match(/<input[^>]*id="note-title"[^>]*>/)?.[0] ?? "";
  assert.match(titleInput, /required=""/);
  assert.match(titleInput, /aria-invalid="true"/);
  assert.match(titleInput, /aria-describedby="note-title-error"/);
  const contentTextarea =
    formMarkup.match(/<textarea[^>]*id="note-content"[^>]*>/)?.[0] ?? "";
  assert.doesNotMatch(contentTextarea, /required/);
  assert.match(contentTextarea, /aria-invalid="true"/);
  assert.match(
    contentTextarea,
    /aria-describedby="note-content-hint note-content-error"/,
  );
  assert.match(formMarkup, /<form[^>]*aria-describedby="note-form-error"/);
  assert.match(formMarkup, /id="note-form-error"[^>]*role="alert"/);
  assert.match(formMarkup, /aria-live="assertive"/);
  assert.match(formMarkup, /aria-atomic="true"/);
  assert.match(formMarkup, /id="note-title-error"[^>]*role="alert"/);
  assert.match(formMarkup, /id="note-content-error"[^>]*role="alert"/);
  assert.match(formMarkup, /id="note-content-hint"/);
  assertDescribedByTargets(formMarkup);

  const pendingForm = render(NoteForm, { onSubmit: () => {}, pending: true });
  assert.match(pendingForm, /<form[^>]*aria-busy="true"/);
  assert.match(pendingForm, /role="status"/);
  assert.match(pendingForm, /aria-live="polite"/);
  assert.match(pendingForm, /Menyimpan catatan…/);
  assert.match(pendingForm, />Menyimpan…<\/button>/);
  for (const tag of pendingForm.match(/<button\b[^>]*>/g) ?? []) {
    assert.match(tag, /disabled=""/);
  }
  for (const tag of pendingForm.match(/<(?:input|textarea)\b[^>]*>/g) ?? []) {
    assert.match(tag, /disabled=""/);
  }

  const dialogMarkup = render(ConfirmDeleteDialog, {
    noteTitle: NOTE.title,
    error: "Gagal menghapus catatan. Silakan coba lagi.",
    onCancel: () => {},
    onConfirm: () => {},
  });
  assert.match(dialogMarkup, /role="dialog"/);
  assert.match(dialogMarkup, /aria-modal="true"/);
  assert.match(dialogMarkup, /aria-labelledby="confirm-delete-title"/);
  assert.match(
    dialogMarkup,
    /aria-describedby="confirm-delete-description confirm-delete-error"/,
  );
  assert.match(dialogMarkup, /<h2[^>]*id="confirm-delete-title"[^>]*>Hapus catatan\?<\/h2>/);
  assert.match(dialogMarkup, /id="confirm-delete-description"/);
  assert.match(dialogMarkup, /id="confirm-delete-error"[^>]*role="alert"/);
  assert.match(dialogMarkup, /aria-live="assertive"/);
  assertDescribedByTargets(dialogMarkup);

  const pendingDialog = render(ConfirmDeleteDialog, {
    noteTitle: NOTE.title,
    pending: true,
    onCancel: () => {},
    onConfirm: () => {},
  });
  assert.match(pendingDialog, /aria-busy="true"/);
  assert.match(pendingDialog, /role="status"/);
  assert.match(pendingDialog, /Menghapus…/);
  for (const tag of pendingDialog.match(/<button\b[^>]*>/g) ?? []) {
    assert.match(tag, /disabled=""/);
  }

  for (const variant of ["detail", "form"]) {
    const loading = render(LoadingState, { variant });
    assert.match(loading, /role="status"/);
    assert.match(loading, /aria-live="polite"/);
    assert.match(loading, /aria-busy="true"/);
    assert.match(loading, /aria-hidden="true"/);
    assert.match(loading, /Memuat catatan\.\.\./);
    assert.equal(
      (loading.match(/<(?:button|a|input|textarea)\b/g) ?? []).length,
      0,
    );
  }

  const notFound = render(NoteNotFoundState, { backHref: "/notes?q=halo" });
  assert.match(notFound, /Catatan tidak ditemukan/);
  assert.doesNotMatch(notFound, /<button|<form|role="alert"/);
  assert.match(
    notFound,
    /href="\/notes\?q=halo"[^>]*>Kembali ke daftar catatan<\/a>/,
  );

  const errorState = render(ErrorState, {
    title: "Gagal memuat catatan",
    message: NOTE_UI_MESSAGES.server,
    onRetry: () => {},
    backHref: "/notes",
  });
  assert.match(errorState, /role="alert"/);
  assert.match(errorState, /aria-live="assertive"/);
  assert.match(errorState, /Coba lagi/);
  assert.match(errorState, /Kembali/);

  const detailState = {
    phase: "detail",
    userId: USER.id,
    noteId: "42",
    note: NOTE,
    error: null,
    deletePhase: "idle",
    deleteError: null,
    requestId: 1,
  };
  const detailMarkup = render(NoteDetailView, {
    state: detailState,
    listHref: "/notes?q=halo",
    query: "halo",
  });
  assert.equal((detailMarkup.match(/<h1\b/g) ?? []).length, 1);
  assert.match(detailMarkup, /<section[^>]*aria-label="Isi catatan"/);
  assert.match(detailMarkup, /<article[^>]*aria-labelledby="note-detail-heading"/);

  const createState = {
    mode: "create",
    userId: USER.id,
    noteId: null,
    phase: "ready",
    note: null,
    initialValues: { title: "", content: "" },
    fieldErrors: {},
    formError: null,
    submitPhase: "idle",
    submitError: null,
    error: null,
    requestId: 0,
  };
  const createMarkup = render(NoteEditorView, {
    state: createState,
    listHref: "/notes",
  });
  assert.equal((createMarkup.match(/<h1\b/g) ?? []).length, 1);
  assert.match(createMarkup, /<h1[^>]*>Catatan baru<\/h1>/);
  assert.match(createMarkup, /<section[^>]*aria-labelledby="note-editor-heading"/);

  const dialogSource = await readFile(
    new URL("../components/notes/ConfirmDeleteDialog.tsx", import.meta.url),
    "utf8",
  );
  assert.match(dialogSource, /cancelButtonRef\.current\?\.focus\(\)/);
  assert.match(dialogSource, /returnFocusRef\?\.current/);
  assert.match(dialogSource, /restoreFocusTo\.focus\(\)/);
  assert.match(dialogSource, /document\.addEventListener\("keydown"/);
  assert.match(dialogSource, /document\.removeEventListener\("keydown"/);
  assert.match(dialogSource, /event\.preventDefault\(\)/);
  assert.match(dialogSource, /action === "focus-first"/);
  assert.match(dialogSource, /action === "focus-last"/);
  assert.match(dialogSource, /action === "close"/);
  assert.match(dialogSource, /onCancelRef\.current\(\)/);
  assert.match(dialogSource, /tabIndex=\{-1\}/);

  const detailContentSource = await readFile(
    new URL("../components/notes/NoteDetailPageContent.tsx", import.meta.url),
    "utf8",
  );
  assert.match(detailContentSource, /deleteButtonRef/);
  assert.match(detailContentSource, /deleteButtonRef=\{deleteButtonRef\}/);
  assert.match(detailContentSource, /setDeleteDialogOpen\(true\)/);

  const detailViewSource = await readFile(
    new URL("../components/notes/NoteDetailView.tsx", import.meta.url),
    "utf8",
  );
  assert.match(detailViewSource, /deleteButtonRef=\{deleteButtonRef\}/);
  assert.match(detailViewSource, /returnFocusRef=\{deleteButtonRef\}/);

  const formSource = await readFile(
    new URL("../components/notes/NoteForm.tsx", import.meta.url),
    "utf8",
  );
  assert.match(formSource, /titleInputRef\.current\?\.focus\(\)/);
  assert.match(formSource, /contentInputRef\.current\?\.focus\(\)/);
  assert.match(formSource, /formErrorRef\.current\?\.focus\(\)/);
  assert.match(formSource, /aria-invalid=\{effectiveFieldErrors\.title \? "true" : undefined\}/);
  assert.match(formSource, /aria-describedby=\{titleDescribedBy\}/);

  const formErrorSource = await readFile(
    new URL("../components/auth/FormError.tsx", import.meta.url),
    "utf8",
  );
  assert.match(formErrorSource, /role="alert"/);
  assert.match(formErrorSource, /aria-live="assertive"/);
  assert.match(formErrorSource, /aria-atomic="true"/);
  assert.match(formErrorSource, /tabIndex=\{elementRef \? -1 : undefined\}/);
});

test("AC-12 tidak ada token/sesi/isi catatan di localStorage/sessionStorage dan API hanya lewat API client", async () => {
  const sources = await collectProductionSources();
  assert.ok(sources.length > 20, "audit harus memindai seluruh source produksi");
  for (const entry of sources) {
    assert.doesNotMatch(
      entry.source,
      /localStorage|sessionStorage/,
      `${entry.relative} tidak boleh memakai browser storage`,
    );
    assert.doesNotMatch(
      entry.source,
      /document\.cookie/,
      `${entry.relative} tidak boleh membaca/menulis document.cookie`,
    );
    assert.doesNotMatch(
      entry.source,
      /console\.(log|info|warn|error)\(/,
      `${entry.relative} tidak boleh mencatat data ke console`,
    );
    if (entry.relative !== "lib/auth/browser-navigation.ts") {
      assert.doesNotMatch(
        entry.source,
        /window\.location/,
        `${entry.relative} tidak boleh memakai window.location`,
      );
    }
  }

  const allowedFetchModules = new Set([
    "lib/api/client.ts",
    "lib/api/server.ts",
  ]);
  for (const entry of sources) {
    if (allowedFetchModules.has(entry.relative)) {
      continue;
    }
    assert.doesNotMatch(
      entry.source,
      /\bglobalThis\.fetch\b|\bfetch\s*\(/,
      `${entry.relative} harus memakai API client terpusat`,
    );
  }

  const notesApiSource = await readFile(
    new URL("../lib/api/notes.ts", import.meta.url),
    "utf8",
  );
  assert.match(notesApiSource, /apiRequest/);
  assert.match(notesApiSource, /createNote/);
  assert.match(notesApiSource, /updateNote/);
  assert.match(notesApiSource, /getNote/);
  assert.match(notesApiSource, /deleteNote/);
  assert.doesNotMatch(notesApiSource, /\bfetch\s*\(/);
  assert.doesNotMatch(notesApiSource, /localStorage|sessionStorage/);

  const originalLocalStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  const originalSessionStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "sessionStorage",
  );
  let storageTouched = false;
  const forbidStorage = () => {
    storageTouched = true;
    throw new Error("browser storage tidak boleh diakses alur catatan");
  };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get: forbidStorage,
  });
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    get: forbidStorage,
  });

  try {
    const seenRequests = [];
    globalThis.fetch = async (url, init) => {
      seenRequests.push({ url: String(url), init });
      const method = init?.method ?? "GET";
      if (method === "POST") {
        return jsonResponse({ data: CREATED }, { status: 201 });
      }
      if (method === "PUT") {
        return jsonResponse({ data: UPDATED });
      }
      if (method === "DELETE") {
        return jsonResponse({ data: { id: "42" } });
      }
      if (String(url).endsWith("/notes/42")) {
        return jsonResponse({ data: NOTE });
      }
      return jsonResponse({ data: [NOTE] });
    };

    // Render seluruh permukaan utama alur catatan tanpa menyentuh storage.
    render(NoteForm, { onSubmit: () => {} });
    render(NoteDetailView, { state: detailStateFixture() });
    render(NoteEditorView, { state: editorStateFixture() });
    render(ConfirmDeleteDialog, { onCancel: () => {}, onConfirm: () => {} });
    renderToStaticMarkup(
      React.createElement(
        SessionProvider,
        { initialUser: USER },
        React.createElement(ProtectedShell),
      ),
    );

    const createController = createNoteEditorController({
      mode: "create",
      createNote: ({ values, signal }) => createNote(values, { signal }),
    });
    await createController.activateUser(USER.id);
    const createOutcome = await createController.submit({
      title: "Judul aman",
      content: "Isi aman",
    });
    assert.equal(createOutcome.kind, "created");

    const editController = createNoteEditorController({
      mode: "edit",
      noteId: "42",
      fetchNote: ({ id, signal }) => getNote(id, { signal }),
      updateNote: ({ id, values, signal }) =>
        updateNote(id, values, { signal }),
    });
    await editController.activateUser(USER.id);
    const updateOutcome = await editController.submit({
      title: "Judul aman diperbarui",
      content: "Isi aman diperbarui",
    });
    assert.equal(updateOutcome.kind, "updated");

    const detailController = createNoteDetailController({
      noteId: "42",
      fetchNote: ({ id, signal }) => getNote(id, { signal }),
      deleteNote: ({ id, signal }) => deleteNote(id, { signal }),
    });
    await detailController.activateUser(USER.id);
    const deleteOutcome = await detailController.deleteCurrent();
    assert.equal(deleteOutcome.kind, "deleted");

    const listController = createNotesController({
      fetchNotes: ({ q, signal }) => listNotes({ q, signal }),
    });
    await listController.activateUser(USER.id, "aman");
    await listController.refresh();

    completeNoteEditorNavigation({
      noteId: createOutcome.note.id,
      q: "aman",
      router: { refresh: () => {} },
      navigate: () => {},
    });
    completeNoteDeleteNavigation({
      q: "aman",
      router: { refresh: () => {} },
      replace: () => {},
    });

    assert.equal(storageTouched, false);
    for (const request of seenRequests) {
      assert.match(request.url, /^\/api\/v1\/notes(?:\/42)?(?:\?q=aman)?$/);
      assert.ok(!/password|session|token|@example/i.test(request.url));
      const headers = new Headers(request.init.headers);
      assert.equal(headers.get("authorization"), null);
      assert.equal(headers.get("cookie"), null);
    }
    for (const state of [
      createController.getState(),
      editController.getState(),
      detailController.getState(),
      listController.getState(),
    ]) {
      assert.doesNotMatch(
        JSON.stringify(state),
        /password|session_id|access_token|document\.cookie/i,
      );
    }
  } finally {
    if (originalLocalStorage === undefined) {
      delete globalThis.localStorage;
    } else {
      Object.defineProperty(
        globalThis,
        "localStorage",
        originalLocalStorage,
      );
    }
    if (originalSessionStorage === undefined) {
      delete globalThis.sessionStorage;
    } else {
      Object.defineProperty(
        globalThis,
        "sessionStorage",
        originalSessionStorage,
      );
    }
  }
});

function detailStateFixture() {
  return {
    phase: "detail",
    userId: USER.id,
    noteId: "42",
    note: NOTE,
    error: null,
    deletePhase: "idle",
    deleteError: null,
    requestId: 1,
  };
}

function editorStateFixture() {
  return {
    mode: "create",
    userId: USER.id,
    noteId: null,
    phase: "ready",
    note: null,
    initialValues: { title: "", content: "" },
    fieldErrors: {},
    formError: null,
    submitPhase: "idle",
    submitError: null,
    error: null,
    requestId: 0,
  };
}

test("AC-13 responsif dasar 320px-desktop: wrapping, target 44px, layout menumpuk, tanpa lebar tetap/overflow", async () => {
  for (const width of [320, 360, 768, 1280]) {
    const padding = width >= 1024 ? 32 : width >= 640 ? 24 : 16;
    const contentWidth = Math.min(1024, width) - padding * 2;
    assert.ok(contentWidth > 0, `lebar konten ${width}px harus positif`);
    assert.ok(contentWidth <= width, `konten ${width}px tidak boleh overflow`);
    assert.ok(contentWidth >= 44, `konten ${width}px tetap dapat menampung target`);
  }

  const longTitle =
    "JudulSangatPanjangTanpaSpasiYangTetapHarusMembungkusDiViewportSempit";
  const longNote = makeNote({
    title: longTitle,
    content: "Isi catatan panjang tanpa spasi ".repeat(12).trim(),
  });
  const detailState = {
    ...detailStateFixture(),
    note: longNote,
  };
  const detailMarkup = render(NoteDetailView, {
    state: detailState,
    listHref: "/notes?q=halo",
    query: "halo",
    deleteDialogOpen: true,
    onOpenDelete: () => {},
    onCancelDelete: () => {},
    onConfirmDelete: () => {},
  });
  assert.match(detailMarkup, /min-w-0/);
  assert.match(detailMarkup, /break-words/);
  assert.match(detailMarkup, /\[overflow-wrap:anywhere\]/);
  assert.match(detailMarkup, /flex[^"]*flex-col[^"]*sm:flex-row/);
  assert.ok(detailMarkup.includes(longTitle));
  assert.doesNotMatch(detailMarkup, /whitespace-nowrap/);
  assert.doesNotMatch(detailMarkup, /\b(?:w|min-w)-\[\d+(?:\.\d+)?px\]/);

  const editorCreateMarkup = render(NoteEditorView, {
    state: editorStateFixture(),
    listHref: "/notes?q=halo",
    onSubmit: () => {},
    onCancel: () => {},
  });
  assert.match(editorCreateMarkup, /min-w-0/);
  assert.match(editorCreateMarkup, /w-full min-w-0/);
  assert.match(editorCreateMarkup, /flex[^"]*flex-col[^"]*sm:flex-row/);
  assert.match(editorCreateMarkup, /min-h-40/);
  assert.doesNotMatch(editorCreateMarkup, /whitespace-nowrap/);
  assert.doesNotMatch(
    editorCreateMarkup,
    /\b(?:w|min-w)-\[\d+(?:\.\d+)?px\]/,
  );

  const dialogMarkup = render(ConfirmDeleteDialog, {
    noteTitle: longTitle,
    onCancel: () => {},
    onConfirm: () => {},
  });
  assert.match(dialogMarkup, /fixed inset-0/);
  assert.match(dialogMarkup, /overflow-y-auto/);
  assert.match(dialogMarkup, /p-4/);
  assert.match(dialogMarkup, /w-full min-w-0 max-w-md/);
  assert.match(dialogMarkup, /\[overflow-wrap:anywhere\]/);
  assert.ok(dialogMarkup.includes(longTitle));
  assert.doesNotMatch(dialogMarkup, /whitespace-nowrap/);
  assert.doesNotMatch(dialogMarkup, /\b(?:w|min-w)-\[\d+(?:\.\d+)?px\]/);

  const notFoundMarkup = render(NoteNotFoundState, {
    backHref: "/notes?q=halo",
  });
  const errorMarkup = render(ErrorState, {
    title: "Gagal memuat catatan",
    message: NOTE_UI_MESSAGES.network,
    onRetry: () => {},
    backHref: "/notes?q=halo",
  });
  const loadingDetail = render(LoadingState, { variant: "detail" });
  const loadingForm = render(LoadingState, { variant: "form" });

  for (const [name, markup] of [
    ["detail", detailMarkup],
    ["editor-create", editorCreateMarkup],
    ["dialog", dialogMarkup],
    ["not-found", notFoundMarkup],
    ["error", errorMarkup],
    ["loading-detail", loadingDetail],
    ["loading-form", loadingForm],
  ]) {
    const tags = interactiveTags(markup);
    for (const tag of tags) {
      assert.match(
        tag,
        /focus-visible:ring-2/,
        `${name} kontrol harus punya focus ring: ${tag}`,
      );
      assert.match(
        tag,
        /min-h-\[44px\]|min-h-40/,
        `${name} target sentuh minimal 44px: ${tag}`,
      );
      assert.doesNotMatch(tag, /tabindex="-1"/i);
    }
    assert.doesNotMatch(markup, /whitespace-nowrap/, name);
    assert.doesNotMatch(
      markup,
      /\b(?:w|min-w)-\[\d+(?:\.\d+)?px\]/,
      name,
    );
  }

  const responsiveFiles = [
    "../components/notes/NoteForm.tsx",
    "../components/notes/NoteDetailView.tsx",
    "../components/notes/NoteEditorView.tsx",
    "../components/notes/ConfirmDeleteDialog.tsx",
    "../components/notes/NoteNotFoundState.tsx",
    "../components/notes/ErrorState.tsx",
    "../components/notes/LoadingState.tsx",
    "../components/notes/StatePanel.tsx",
    "../components/notes/NoteDetailPageContent.tsx",
    "../components/notes/NoteEditorPageContent.tsx",
    "../components/auth/ProtectedShell.tsx",
  ];
  for (const relative of responsiveFiles) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.doesNotMatch(
      source,
      /\b(?:w|min-w)-\[\d+(?:\.\d+)?px\]/,
      `${relative} tidak boleh memakai lebar piksel tetap`,
    );
    assert.doesNotMatch(
      source,
      /whitespace-nowrap/,
      `${relative} tidak boleh memaksa teks overflow`,
    );
    assert.match(source, /min-w-0/, `${relative} harus memakai min-w-0`);
  }

  const shellMarkup = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: USER },
      React.createElement(ProtectedShell),
    ),
  );
  assert.match(shellMarkup, /overflow-x-hidden/);
  assert.match(shellMarkup, /max-w-5xl/);
  assert.match(shellMarkup, /mx-auto/);
  assert.match(shellMarkup, /min-w-0/);
});
