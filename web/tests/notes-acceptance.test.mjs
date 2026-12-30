import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { createNotesController } = await import(
  "../lib/notes/notes-controller.ts"
);
const { listNotes } = await import("../lib/api/notes.ts");
const { createSessionExpiryController } = await import(
  "../lib/auth/session-expiry.ts"
);
const { subscribeSessionExpired } = await import(
  "../lib/auth/session-events.ts"
);
const {
  createInitialNotesState,
  notesReducer,
} = await import("../lib/notes/notes-state.ts");
const { NOTES_MESSAGES } = await import("../lib/notes/search.ts");
const { NotesPageHeader } = await import(
  "../components/notes/NotesPageHeader.tsx"
);
const { NotesSearchForm } = await import(
  "../components/notes/NotesSearchForm.tsx"
);
const { NotesResultsRegion } = await import(
  "../components/notes/NotesResultsRegion.tsx"
);
const { NotesGrid, NOTES_GRID_CLASS } = await import(
  "../components/notes/NotesGrid.tsx"
);
const { SessionProvider } = await import(
  "../components/auth/SessionProvider.tsx"
);
const { default: NotesPage } = await import(
  "../app/(protected)/notes/page.tsx"
);
const { default: ProtectedLayout } = await import(
  "../app/(protected)/layout.tsx"
);

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete globalThis.__authTestRequestHeaders;
  delete globalThis.__authTestNavigations;
  delete globalThis.__authTestPathname;
  delete globalThis.__authTestSearch;
  globalThis.__authTestRefreshes = 0;
});

const USER_A = {
  id: "user-a",
  email: "user.a@example.test",
};

const USER_B = {
  id: "user-b",
  email: "user.b@example.test",
};

function makeNote(id, userId, overrides = {}) {
  return {
    id,
    user_id: userId,
    title: `Catatan ${id}`,
    content: `Isi catatan ${id}`,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T03:04:05Z",
    ...overrides,
  };
}

const NOTE_A = makeNote("note-a", USER_A.id, {
  title: "Catatan uji isolasi pengguna A",
  content: "Isi catatan pengguna A untuk pengujian.",
});
const NOTE_A2 = makeNote("note-a2", USER_A.id, {
  title: "Catatan kedua pengguna A",
  content: "Isi catatan kedua pengguna A.",
});
const NOTE_B = makeNote("note-b", USER_B.id, {
  title: "Catatan uji isolasi pengguna B",
  content: "Isi catatan pengguna B untuk pengujian.",
});

const FIXTURE_MARKERS = [
  NOTE_A.title,
  NOTE_A2.title,
  NOTE_B.title,
  "Catatan contoh",
  "Lorem ipsum",
  "mock-note",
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
  return notesReducer(createInitialNotesState(USER_A.id), {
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

function interactiveTags(markup) {
  return markup.match(/<(?:a|button|input)\b[^>]*>/g) ?? [];
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
      relative: path.relative(webRoot, file),
      source: await readFile(file, "utf8"),
    })),
  );
}

test("AC-01 pemuatan awal /notes: guard-check tanpa data, hanya item respons API, dan state kosong", async () => {
  globalThis.fetch = async () => {
    assert.fail("SSR /notes tidak boleh memanggil backend sebelum efek klien");
  };
  const guardMarkup = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: USER_A },
      React.createElement(NotesPage),
    ),
  );
  assert.match(guardMarkup, /Catatan Saya/);
  assert.match(guardMarkup, /Cari catatan/);
  assert.match(guardMarkup, /Memeriksa sesi\.\.\./);
  assert.match(guardMarkup, /aria-busy="true"/);
  assert.doesNotMatch(guardMarkup, /<article/);
  assert.ok(!guardMarkup.includes(NOTE_A.title));

  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return jsonResponse({ data: [NOTE_A, NOTE_A2] });
  };
  const controller = createNotesController({
    fetchNotes: ({ q, signal }) => listNotes({ q, signal }),
  });
  assert.equal(controller.getState().phase, "guard-check");
  assert.equal(controller.getState().notes.length, 0);

  await controller.activateUser(USER_A.id);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/notes");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.credentials, "include");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(controller.getState().phase, "list");
  assert.deepEqual(
    controller.getState().notes.map((note) => note.id),
    [NOTE_A.id, NOTE_A2.id],
  );

  const listMarkup = render(NotesResultsRegion, {
    state: controller.getState(),
  });
  assert.equal((listMarkup.match(/<article\b/g) ?? []).length, 2);
  assert.ok(listMarkup.includes(NOTE_A.title));
  assert.ok(listMarkup.includes(NOTE_A2.title));
  assert.ok(!listMarkup.includes(NOTE_B.title));
  assert.doesNotMatch(
    listMarkup,
    /Belum ada catatan|Tidak ada catatan yang cocok|Memuat catatan|role="alert"/,
  );

  globalThis.fetch = async () => jsonResponse({ data: [] });
  await controller.activateUser(USER_A.id);
  assert.equal(controller.getState().phase, "empty");
  const emptyMarkup = render(NotesResultsRegion, {
    state: controller.getState(),
  });
  assert.match(emptyMarkup, /Belum ada catatan/);
  assert.match(
    emptyMarkup,
    /<a[^>]*href="\/notes\/new"[^>]*>Buat catatan pertama<\/a>/,
  );
  assert.doesNotMatch(
    emptyMarkup,
    /<article|role="alert"|Tidak ada catatan yang cocok/,
  );
});

test("AC-02 pencarian server-side q: trim, kosong, 1-100, tepat 100, >100, Hapus pencarian, tanpa filter client", async () => {
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), init });
    const parsed = new URL(String(url), "https://app.example");
    const q = parsed.searchParams.get("q");
    if (q === "tidak-ada") {
      return jsonResponse({ data: [] });
    }
    return jsonResponse({
      data: [
        makeNote("note-search", USER_A.id, {
          title: "Judul tidak memuat kata kunci yang dicari",
          content: "Isi juga tidak memuat kata kunci tersebut",
        }),
      ],
    });
  };

  const controller = createNotesController({
    fetchNotes: ({ q, signal }) => listNotes({ q, signal }),
  });
  await controller.activateUser(USER_A.id);
  assert.equal(requests.at(-1).url, "/api/v1/notes");

  let pendingSubmit = null;
  const renderSearchForm = () =>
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
  const submitThroughForm = async () => {
    const form = formOf(renderSearchForm());
    assert.ok(form);
    let prevented = false;
    pendingSubmit = null;
    form.props.onSubmit({
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.ok(pendingSubmit);
    await pendingSubmit;
  };

  controller.setInput("  halo dunia  ");
  await controller.submitSearch("  halo dunia  ");
  assert.equal(requests.at(-1).url, "/api/v1/notes?q=halo+dunia");
  assert.equal(controller.getState().activeQuery, "halo dunia");
  assert.equal(controller.getState().phase, "list");
  assert.equal(
    controller.getState().notes[0].title,
    "Judul tidak memuat kata kunci yang dicari",
  );
  assert.equal(controller.getState().notes.length, 1);

  await controller.submitSearch("   ");
  assert.equal(requests.at(-1).url, "/api/v1/notes");
  assert.equal(controller.getState().activeQuery, null);
  assert.equal(controller.getState().phase, "list");

  await controller.submitSearch("a");
  assert.equal(requests.at(-1).url, "/api/v1/notes?q=a");

  const q100 = "x".repeat(100);
  await controller.submitSearch(q100);
  const parsed100 = new URL(requests.at(-1).url, "https://app.example");
  assert.equal(parsed100.searchParams.get("q"), q100);
  assert.equal(parsed100.searchParams.get("q").length, 100);

  const callsBeforeTooLong = requests.length;
  const tooLong = "x".repeat(101);
  const pasteInput = inputOf(renderSearchForm());
  assert.ok(pasteInput);
  assert.equal(pasteInput.props.maxLength, undefined);
  pasteInput.props.onChange({ target: { value: tooLong } });
  assert.equal(controller.getState().input, tooLong);
  assert.match(controller.getState().validationError ?? "", /100/);
  assert.equal(controller.getState().phase, "list");
  assert.equal(requests.length, callsBeforeTooLong);
  const invalidMarkup = renderToStaticMarkup(renderSearchForm());
  assert.doesNotMatch(invalidMarkup, /maxlength=/i);
  assert.match(invalidMarkup, /aria-invalid="true"/);
  assert.match(invalidMarkup, /role="alert"/);
  assert.match(invalidMarkup, /Kata kunci pencarian maksimal 100 karakter\./);
  await submitThroughForm();
  assert.equal(requests.length, callsBeforeTooLong);

  const emoji100 = "😀".repeat(100);
  const emojiInput = inputOf(renderSearchForm());
  assert.ok(emojiInput);
  emojiInput.props.onChange({ target: { value: emoji100 } });
  assert.equal(controller.getState().input, emoji100);
  assert.equal(Array.from(controller.getState().input).length, 100);
  assert.equal(controller.getState().validationError, null);
  await submitThroughForm();
  assert.equal(
    new URL(requests.at(-1).url, "https://app.example").searchParams.get("q"),
    emoji100,
  );
  const callsBeforeEmojiTooLong = requests.length;
  const emojiTooLong = "😀".repeat(101);
  const emojiPasteInput = inputOf(renderSearchForm());
  assert.ok(emojiPasteInput);
  emojiPasteInput.props.onChange({ target: { value: emojiTooLong } });
  assert.equal(controller.getState().input, emojiTooLong);
  assert.match(controller.getState().validationError ?? "", /100/);
  await submitThroughForm();
  assert.equal(requests.length, callsBeforeEmojiTooLong);

  controller.setInput("tidak-ada");
  await controller.submitSearch("tidak-ada");
  assert.equal(controller.getState().phase, "search-empty");
  assert.equal(controller.getState().activeQuery, "tidak-ada");
  const searchEmptyMarkup = render(NotesResultsRegion, {
    state: controller.getState(),
    onClearSearch: () => {},
  });
  assert.match(searchEmptyMarkup, /Tidak ada catatan yang cocok/);
  assert.match(searchEmptyMarkup, /&ldquo;tidak-ada&rdquo;|“tidak-ada”/);
  assert.match(
    searchEmptyMarkup,
    /<button[^>]*type="button"[^>]*>Hapus pencarian<\/button>/,
  );

  await controller.clearSearch();
  assert.equal(requests.at(-1).url, "/api/v1/notes");
  assert.equal(controller.getState().input, "");
  assert.equal(controller.getState().activeQuery, null);
  assert.equal(controller.getState().phase, "list");
});

test("AC-03 loading: aria-busy/status, skeleton aria-hidden, Cari nonaktif, submit ganda diabaikan", async () => {
  const first = deferred();
  const second = deferred();
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return calls === 1 ? first.promise : second.promise;
  };
  const controller = createNotesController({
    fetchNotes: ({ q, signal }) => listNotes({ q, signal }),
  });

  const activation = controller.activateUser(USER_A.id);
  assert.equal(calls, 1);
  assert.equal(controller.getState().phase, "loading");
  assert.equal(controller.getState().notes.length, 0);
  const loadingMarkup = render(NotesResultsRegion, {
    state: controller.getState(),
  });
  assert.match(loadingMarkup, /aria-label="Hasil catatan"/);
  assert.match(loadingMarkup, /aria-busy="true"/);
  assert.match(
    loadingMarkup,
    /role="status"[^>]*>Memuat catatan\.\.\.<\/p>/,
  );
  assert.match(loadingMarkup, /aria-hidden="true"/);
  assert.doesNotMatch(
    loadingMarkup,
    /<article|Belum ada catatan|Tidak ada catatan yang cocok|role="alert"/,
  );

  const loadingForm = render(NotesSearchForm, {
    value: "",
    onChange: () => {},
    onSubmit: () => {},
    onClear: () => {},
    submitting: true,
  });
  const submitTag = loadingForm.match(
    /<button[^>]*type="submit"[^>]*>/,
  )?.[0];
  assert.ok(submitTag);
  assert.match(submitTag, /disabled=""/);
  assert.match(submitTag, /aria-busy="true"/);

  await controller.submitSearch("halo");
  await controller.submitSearch("halo");
  assert.equal(calls, 1);

  first.resolve(jsonResponse({ data: [NOTE_A] }));
  await activation;
  assert.equal(controller.getState().phase, "list");
  const listMarkup = render(NotesResultsRegion, {
    state: controller.getState(),
  });
  assert.doesNotMatch(listMarkup, /aria-busy/);
  assert.match(listMarkup, /Menampilkan 1 catatan\./);
  assert.match(listMarkup, /<article/);

  const searchPromise = controller.submitSearch("  halo  ");
  assert.equal(calls, 2);
  assert.equal(controller.getState().phase, "loading");
  assert.equal(controller.getState().activeQuery, "halo");
  const searchLoadingMarkup = render(NotesResultsRegion, {
    state: controller.getState(),
  });
  assert.match(searchLoadingMarkup, /Mencari catatan\.\.\./);
  assert.match(searchLoadingMarkup, /aria-busy="true"/);
  assert.doesNotMatch(
    searchLoadingMarkup,
    /<article|Belum ada catatan|Tidak ada catatan yang cocok|role="alert"/,
  );

  await controller.submitSearch("halo");
  await controller.submitSearch("lain");
  assert.equal(calls, 2);

  second.resolve(jsonResponse({ data: [] }));
  await searchPromise;
  assert.equal(controller.getState().phase, "search-empty");
  const finishedMarkup = render(NotesResultsRegion, {
    state: controller.getState(),
  });
  assert.doesNotMatch(
    finishedMarkup,
    /aria-busy|Memuat catatan|Mencari catatan|Menampilkan 1 catatan/,
  );
});

test("AC-04 error non-401: 400, 5xx, dan jaringan menampilkan pesan aman, mengosongkan daftar, retry q terakhir, Ubah pencarian", async () => {
  let mode = "success";
  let lastCall = null;
  globalThis.fetch = async (url, init) => {
    lastCall = { url: String(url), init };
    if (mode === "success") {
      return jsonResponse({ data: [NOTE_A] });
    }
    if (mode === "500") {
      return errorResponse(500, {
        code: "INTERNAL_ERROR",
        message: "<html><body>stack trace secret.internal bocor</body></html>",
        details: { secret: "bocor" },
        requestId: "req-500",
      });
    }
    if (mode === "400") {
      return errorResponse(400, {
        code: "VALIDATION_ERROR",
        message: "Kata kunci tidak valid",
        details: { q: "Kata kunci tidak valid." },
        requestId: "req-400",
      });
    }
    if (mode === "network") {
      throw new TypeError("fetch gagal secret.internal");
    }
    throw new Error("mode tidak dikenal");
  };

  const controller = createNotesController({
    fetchNotes: ({ q, signal }) => listNotes({ q, signal }),
  });
  await controller.activateUser(USER_A.id);
  assert.equal(controller.getState().phase, "list");
  assert.ok(
    render(NotesResultsRegion, { state: controller.getState() }).includes(
      NOTE_A.title,
    ),
  );

  mode = "500";
  controller.setInput("  halo  ");
  await controller.submitSearch("  halo  ");
  assert.equal(lastCall.url, "/api/v1/notes?q=halo");
  let state = controller.getState();
  assert.equal(state.phase, "error");
  assert.deepEqual(state.notes, []);
  assert.equal(state.activeQuery, "halo");
  assert.equal(state.lastQuery, "halo");
  assert.ok(state.error);
  assert.doesNotMatch(
    state.error.message,
    /<html|secret\.internal|bocor|stack trace/i,
  );
  assert.match(state.error.message, /coba lagi/i);
  assert.equal(state.error.refocusSearch, false);

  const error500 = render(NotesResultsRegion, {
    state,
    onRetry: () => {},
  });
  assert.match(error500, /role="alert"/);
  assert.match(error500, /Gagal memuat catatan/);
  assert.match(error500, /Coba lagi/);
  assert.doesNotMatch(error500, /Ubah pencarian/);
  assert.doesNotMatch(
    error500,
    /<article|<html|stack trace|secret\.internal|bocor/,
  );
  assert.ok(!error500.includes(NOTE_A.title));

  mode = "success";
  const retryPromise = controller.retry();
  assert.equal(controller.getState().phase, "loading");
  assert.equal(lastCall.url, "/api/v1/notes?q=halo");
  await retryPromise;
  assert.equal(controller.getState().phase, "list");
  assert.equal(controller.getState().notes[0].id, NOTE_A.id);

  mode = "400";
  await controller.submitSearch("q salah");
  assert.equal(lastCall.url, "/api/v1/notes?q=q+salah");
  state = controller.getState();
  assert.equal(state.phase, "error");
  assert.deepEqual(state.notes, []);
  assert.equal(
    state.error.message,
    "Data yang Anda masukkan belum valid. Periksa kembali isian formulir.",
  );
  assert.equal(state.error.fieldErrors?.q, "Kata kunci tidak valid.");
  assert.equal(state.error.refocusSearch, true);
  const error400 = render(NotesResultsRegion, {
    state,
    onRetry: () => {},
    onRefocusSearch: () => {},
  });
  assert.match(error400, /role="alert"/);
  assert.match(error400, /Coba lagi/);
  assert.match(error400, /Ubah pencarian/);

  mode = "network";
  await controller.submitSearch("offline");
  state = controller.getState();
  assert.equal(state.phase, "error");
  assert.deepEqual(state.notes, []);
  assert.match(
    state.error.message,
    /terhubung ke server|coba lagi/i,
  );
  assert.doesNotMatch(state.error.message, /secret\.internal/);
  const networkMarkup = render(NotesResultsRegion, {
    state,
    onRetry: () => {},
  });
  assert.match(networkMarkup, /role="alert"/);
  assert.doesNotMatch(networkMarkup, /<article|secret\.internal|stack trace/);

  const contentSource = await readFile(
    new URL("../components/notes/NotesPageContent.tsx", import.meta.url),
    "utf8",
  );
  assert.match(
    contentSource,
    /onRefocusSearch[\s\S]*inputRef\.current\?\.focus\(\)/,
  );
});

test("AC-05 401 membersihkan data dan query, mengarahkan ke login, lalu login ulang memuat data baru", async () => {
  let failWith401 = false;
  globalThis.fetch = async () => {
    if (failWith401) {
      return errorResponse(401, {
        code: "UNAUTHENTICATED",
        message: "Authentication required",
        requestId: "req-401",
      });
    }
    return jsonResponse({ data: [NOTE_A] });
  };

  let activeUser = true;
  const events = [];
  const redirects = [];
  const expiry = createSessionExpiryController({
    getCurrentPath: () => "/notes",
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
    const controller = createNotesController({
      fetchNotes: ({ q, signal }) => listNotes({ q, signal }),
    });
    await controller.activateUser(USER_A.id);
    assert.equal(controller.getState().phase, "list");
    assert.ok(
      render(NotesResultsRegion, { state: controller.getState() }).includes(
        NOTE_A.title,
      ),
    );

    controller.setInput("lama");
    failWith401 = true;
    await controller.submitSearch("lama");
    const unauthorizedState = controller.getState();
    assert.equal(unauthorizedState.phase, "unauthorized");
    assert.deepEqual(unauthorizedState.notes, []);
    assert.equal(unauthorizedState.activeQuery, null);
    assert.equal(unauthorizedState.lastQuery, null);
    assert.equal(unauthorizedState.input, "");
    assert.equal(unauthorizedState.error, null);
    assert.equal(unauthorizedState.validationError, null);
    assert.deepEqual(events, ["clear", "redirect"]);
    const destination = new URL(redirects[0], "https://app.example");
    assert.equal(destination.pathname, "/login");
    assert.equal(destination.searchParams.get("reason"), "session");
    assert.equal(destination.searchParams.get("next"), "/notes");
    assert.equal(
      render(NotesResultsRegion, { state: unauthorizedState }),
      "",
    );
    assert.ok(
      !render(NotesResultsRegion, { state: unauthorizedState }).includes(
        NOTE_A.title,
      ),
    );

    failWith401 = false;
    activeUser = true;
    const newNote = makeNote("note-baru", USER_A.id, {
      title: "Data baru setelah login ulang",
    });
    globalThis.fetch = async () =>
      jsonResponse({ data: [newNote] });
    await controller.activateUser(USER_A.id);
    const reloaded = controller.getState();
    assert.equal(reloaded.phase, "list");
    assert.equal(reloaded.notes.length, 1);
    assert.equal(reloaded.notes[0].title, newNote.title);
    assert.ok(!JSON.stringify(reloaded).includes(NOTE_A.title));
    const reloadedMarkup = render(NotesResultsRegion, { state: reloaded });
    assert.ok(reloadedMarkup.includes(newNote.title));
    assert.ok(!reloadedMarkup.includes(NOTE_A.title));
  } finally {
    unsubscribe();
  }
});

test("AC-06 navigasi detail/buat: tautan nyata, label aksesibel, fokusable keyboard, tanpa mutasi data", async () => {
  const header = render(NotesPageHeader, {});
  assert.match(header, /<h1[^>]*>Catatan Saya<\/h1>/);
  assert.match(
    header,
    /<a[^>]*href="\/notes\/new"[^>]*>Buat catatan<\/a>/,
  );

  const notes = [NOTE_A, NOTE_A2];
  const list = render(NotesResultsRegion, {
    state: successState(notes),
  });
  for (const note of notes) {
    const title = escapeRegExp(note.title);
    assert.match(
      list,
      new RegExp(`<a[^>]*href="/notes/${note.id}"[^>]*>${title}</a>`),
    );
    assert.match(
      list,
      new RegExp(`aria-label="Lihat detail: ${title}"`),
    );
    assert.match(
      list,
      new RegExp(`<a[^>]*href="/notes/${note.id}"[^>]*>Lihat detail</a>`),
    );
  }
  const detailLabels = [
    ...list.matchAll(/aria-label="(Lihat detail: [^"]+)"/g),
  ].map((match) => match[1]);
  assert.equal(detailLabels.length, notes.length);
  assert.equal(new Set(detailLabels).size, notes.length);

  const searchForm = render(NotesSearchForm, {
    value: "halo",
    onChange: () => {},
    onSubmit: () => {},
    onClear: () => {},
  });
  const surfaces = [
    header,
    searchForm,
    list,
    render(NotesResultsRegion, { state: successState([]) }),
    render(NotesResultsRegion, {
      state: successState([], "halo"),
      onClearSearch: () => {},
    }),
    render(NotesResultsRegion, {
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
    }),
  ];
  for (const markup of surfaces) {
    const tags = interactiveTags(markup);
    assert.ok(tags.length > 0);
    for (const tag of tags) {
      assert.match(tag, /focus-visible:ring-2/);
      assert.match(tag, /min-h-\[44px\]/);
      assert.doesNotMatch(tag, /tabindex="-1"/i);
      assert.doesNotMatch(
        tag,
        /opacity-0|invisible|group-hover|peer-hover|hover:(?:hidden|flex|block|opacity-0)/,
      );
      if (/^<a\b/.test(tag)) {
        assert.match(tag, /href="\//);
        assert.doesNotMatch(tag, /role="button"/);
      } else if (/^<button\b/.test(tag)) {
        assert.match(tag, /type="(?:button|submit)"/);
      } else {
        assert.match(tag, /type="text"/);
      }
    }
  }
  assert.doesNotMatch(list, /<form\b|<button\b|method="post"/i);
  assert.match(searchForm, /<form[^>]*role="search"/);
  assert.match(
    searchForm,
    /<label[^>]*for="cari-catatan"[^>]*>Cari catatan<\/label>/,
  );
  assert.match(
    searchForm,
    /<button[^>]*type="submit"[^>]*>Cari<\/button>/,
  );

  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method });
    return jsonResponse({ data: notes });
  };
  const controller = createNotesController({
    fetchNotes: ({ q, signal }) => listNotes({ q, signal }),
  });
  await controller.activateUser(USER_A.id);
  await controller.submitSearch("halo");
  await controller.clearSearch();
  assert.ok(calls.length >= 3);
  for (const call of calls) {
    assert.equal(call.method, "GET");
    assert.match(call.url, /^\/api\/v1\/notes(?:\?|$)/);
  }

  const files = [
    "../components/notes/NoteCard.tsx",
    "../components/notes/NotesGrid.tsx",
    "../components/notes/NotesPageHeader.tsx",
    "../components/notes/NotesSearchForm.tsx",
    "../components/notes/NotesResultsRegion.tsx",
    "../components/notes/NotesPageContent.tsx",
    "../components/notes/StatePanel.tsx",
    "../lib/notes/notes-controller.ts",
    "../lib/notes/notes-state.ts",
    "../lib/notes/notes-errors.ts",
    "../lib/notes/search.ts",
    "../app/(protected)/notes/page.tsx",
  ];
  for (const relative of files) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.doesNotMatch(source, /\b(?:POST|PUT|PATCH|DELETE)\b/);
    assert.doesNotMatch(source, /tabIndex=\{-1\}/);
  }
  // T2 menambahkan adapter detail/delete di lib/api/notes.ts; alur daftar pada
  // test ini tetap diverifikasi hanya memakai GET melalui calls di atas.
  const notesApiSource = await readFile(
    new URL("../lib/api/notes.ts", import.meta.url),
    "utf8",
  );
  assert.match(notesApiSource, /listNotes[\s\S]*method: NOTES_OPERATIONS\.listNotes\.method/);
  const searchFormSource = await readFile(
    new URL("../components/notes/NotesSearchForm.tsx", import.meta.url),
    "utf8",
  );
  assert.match(searchFormSource, /event\.preventDefault\(\)/);
  assert.match(searchFormSource, /type="submit"/);
  const contentSource = await readFile(
    new URL("../components/notes/NotesPageContent.tsx", import.meta.url),
    "utf8",
  );
  assert.match(contentSource, /submitSearch\(state\.input\)/);
});

test("AC-07 tata letak responsif 360x800, 768x1024, dan 1280x800: padding, kolom, max-width, wrapping, tanpa overflow", async () => {
  const viewports = [
    { name: "360x800", width: 360, height: 800, columns: 1, padding: 16 },
    { name: "768x1024", width: 768, height: 1024, columns: 2, padding: 24 },
    { name: "1280x800", width: 1280, height: 800, columns: 3, padding: 32 },
  ];

  globalThis.fetch = async () => {
    assert.fail("SSR responsif tidak boleh memanggil backend");
  };
  const shell = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: USER_A },
      React.createElement(NotesPage),
    ),
  );
  assert.match(shell, /overflow-x-hidden/);
  assert.match(shell, /max-w-5xl/);
  assert.match(shell, /mx-auto/);
  assert.match(shell, /px-4/);
  assert.match(shell, /sm:px-6/);
  assert.match(shell, /lg:px-8/);
  assert.match(shell, /min-w-0/);

  const tokens = NOTES_GRID_CLASS.split(/\s+/);
  assert.ok(tokens.includes("grid-cols-1"));
  assert.ok(tokens.includes("md:grid-cols-2"));
  assert.ok(tokens.includes("xl:grid-cols-3"));
  assert.ok(tokens.includes("min-w-0"));

  for (const viewport of viewports) {
    let columns = 1;
    if (
      viewport.width >= 768 &&
      tokens.includes("md:grid-cols-2")
    ) {
      columns = 2;
    }
    if (
      viewport.width >= 1280 &&
      tokens.includes("xl:grid-cols-3")
    ) {
      columns = 3;
    }
    assert.equal(columns, viewport.columns, `jumlah kolom ${viewport.name}`);

    let padding = 16;
    if (viewport.width >= 640 && /sm:px-6/.test(shell)) {
      padding = 24;
    }
    if (viewport.width >= 1024 && /lg:px-8/.test(shell)) {
      padding = 32;
    }
    assert.equal(padding, viewport.padding, `padding ${viewport.name}`);

    const maxContentWidth = 1024;
    const contentWidth =
      Math.min(maxContentWidth, viewport.width) - padding * 2;
    assert.ok(contentWidth > 0, `lebar konten ${viewport.name}`);
    assert.ok(
      contentWidth <= viewport.width,
      `konten tidak overflow horizontal ${viewport.name}`,
    );
    assert.ok(contentWidth >= viewport.columns * 44);
    assert.ok(viewport.height > 0);
  }

  const longTitle =
    "JudulSangatPanjangTanpaSpasiYangHarusMembungkusDiSemuaViewport";
  const gridMarkup = render(NotesGrid, {
    notes: [
      makeNote("note-panjang", USER_A.id, {
        title: longTitle,
        content: "Isi catatan panjang ".repeat(20),
      }),
    ],
  });
  assert.match(
    gridMarkup,
    /<ul[^>]*class="[^"]*grid-cols-1[^"]*md:grid-cols-2[^"]*xl:grid-cols-3[^"]*"/,
  );
  assert.match(gridMarkup, /<ul[^>]*min-w-0/);
  assert.match(gridMarkup, /<li[^>]*min-w-0/);
  assert.match(gridMarkup, /\[overflow-wrap:anywhere\]/);
  assert.match(gridMarkup, /break-words/);
  assert.match(gridMarkup, /line-clamp-3/);
  assert.ok(gridMarkup.includes(longTitle));
  assert.doesNotMatch(gridMarkup, /whitespace-nowrap/);

  const tags = interactiveTags(shell);
  assert.ok(tags.length >= 4);
  for (const tag of tags) {
    assert.match(tag, /min-h-\[44px\]/, `target sentuh 44px: ${tag}`);
  }

  const responsiveFiles = [
    "../components/notes/NoteCard.tsx",
    "../components/notes/NotesGrid.tsx",
    "../components/notes/NotesPageHeader.tsx",
    "../components/notes/NotesSearchForm.tsx",
    "../components/notes/NotesResultsRegion.tsx",
    "../components/notes/StatePanel.tsx",
    "../components/notes/NotesPageContent.tsx",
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
});

test("AC-08 isolasi data dua pengguna: guard, logout/pergantian, respons stale, dan tanpa storage", async () => {
  globalThis.fetch = async () => {
    assert.fail("tanpa sesi tidak boleh memuat catatan");
  };
  const unauthenticated = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: null },
      React.createElement(NotesPage),
    ),
  );
  assert.equal(unauthenticated, "");
  await assert.rejects(
    () =>
      ProtectedLayout({
        children: React.createElement(NotesPage),
      }),
    (error) => {
      const location = new URL(error.destination, "https://app.example");
      assert.equal(location.pathname, "/login");
      assert.equal(location.searchParams.get("reason"), "session_required");
      return true;
    },
  );

  const pending = [];
  globalThis.fetch = async (url, init) => {
    const gate = deferred();
    pending.push({ url: String(url), init, gate });
    return gate.promise;
  };
  const controller = createNotesController({
    fetchNotes: ({ q, signal }) => listNotes({ q, signal }),
  });
  assert.equal(controller.getState().phase, "guard-check");
  assert.equal(controller.getState().notes.length, 0);
  const guardMarkup = render(NotesResultsRegion, {
    state: controller.getState(),
  });
  assert.match(guardMarkup, /Memeriksa sesi\.\.\./);
  assert.match(guardMarkup, /aria-busy="true"/);
  assert.doesNotMatch(guardMarkup, /<article/);

  const loadA = controller.activateUser(USER_A.id);
  assert.equal(pending.length, 1);
  assert.equal(controller.getState().phase, "loading");
  assert.equal(controller.getState().notes.length, 0);
  const loadingMarkup = render(NotesResultsRegion, {
    state: controller.getState(),
  });
  assert.doesNotMatch(loadingMarkup, /<article/);
  assert.ok(!loadingMarkup.includes(NOTE_A.title));

  const loadB = controller.activateUser(USER_B.id);
  assert.equal(pending.length, 2);
  assert.equal(
    pending[0].init.signal.aborted,
    true,
    "request pengguna lama harus dibatalkan",
  );
  assert.equal(controller.getState().userId, USER_B.id);
  assert.equal(controller.getState().notes.length, 0);
  assert.ok(!JSON.stringify(controller.getState()).includes(NOTE_A.title));

  pending[1].gate.resolve(jsonResponse({ data: [NOTE_B] }));
  await loadB;
  assert.equal(controller.getState().phase, "list");
  assert.equal(controller.getState().userId, USER_B.id);
  assert.deepEqual(
    controller.getState().notes.map((note) => note.id),
    [NOTE_B.id],
  );
  const listB = render(NotesResultsRegion, {
    state: controller.getState(),
  });
  assert.ok(listB.includes(NOTE_B.title));
  assert.ok(!listB.includes(NOTE_A.title));

  pending[0].gate.resolve(jsonResponse({ data: [NOTE_A] }));
  await loadA;
  assert.equal(controller.getState().userId, USER_B.id);
  assert.deepEqual(
    controller.getState().notes.map((note) => note.id),
    [NOTE_B.id],
  );
  assert.ok(!JSON.stringify(controller.getState()).includes(NOTE_A.title));
  const afterStaleA = render(NotesResultsRegion, {
    state: controller.getState(),
  });
  assert.ok(afterStaleA.includes(NOTE_B.title));
  assert.ok(!afterStaleA.includes(NOTE_A.title));

  controller.setInput("cari");
  controller.deactivateUser();
  let state = controller.getState();
  assert.equal(state.phase, "guard-check");
  assert.equal(state.userId, null);
  assert.equal(state.notes.length, 0);
  assert.equal(state.input, "");
  assert.equal(state.activeQuery, null);
  assert.equal(state.error, null);
  assert.doesNotMatch(
    render(NotesResultsRegion, { state }),
    /<article/,
  );

  pending.length = 0;
  const loadA2 = controller.activateUser(USER_A.id);
  assert.equal(pending.length, 1);
  pending[0].gate.resolve(jsonResponse({ data: [NOTE_A] }));
  await loadA2;
  assert.equal(controller.getState().phase, "list");

  const searchPromise = controller.submitSearch("lama");
  assert.equal(pending.length, 2);
  const searchRequest = pending[1];
  const clearPromise = controller.clearSearch();
  assert.equal(pending.length, 3);
  const clearRequest = pending[2];
  assert.equal(searchRequest.init.signal.aborted, true);
  clearRequest.gate.resolve(jsonResponse({ data: [NOTE_A, NOTE_A2] }));
  await clearPromise;
  assert.equal(controller.getState().activeQuery, null);
  assert.equal(controller.getState().notes.length, 2);

  searchRequest.gate.resolve(
    jsonResponse({
      data: [
        makeNote("note-stale", USER_A.id, {
          title: "Hasil pencarian lama",
        }),
      ],
    }),
  );
  await searchPromise;
  state = controller.getState();
  assert.equal(state.activeQuery, null);
  assert.equal(state.phase, "list");
  assert.deepEqual(
    state.notes.map((note) => note.id),
    [NOTE_A.id, NOTE_A2.id],
  );
  assert.ok(!JSON.stringify(state).includes("Hasil pencarian lama"));

  const notesSourceFiles = [
    "../components/notes/NoteCard.tsx",
    "../components/notes/NotesGrid.tsx",
    "../components/notes/NotesPageHeader.tsx",
    "../components/notes/NotesSearchForm.tsx",
    "../components/notes/NotesResultsRegion.tsx",
    "../components/notes/NotesPageContent.tsx",
    "../components/notes/StatePanel.tsx",
    "../lib/notes/notes-controller.ts",
    "../lib/notes/notes-state.ts",
    "../lib/notes/notes-errors.ts",
    "../lib/notes/search.ts",
    "../lib/api/notes.ts",
    "../app/(protected)/notes/page.tsx",
  ];
  for (const relative of notesSourceFiles) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.doesNotMatch(
      source,
      /localStorage|sessionStorage|document\.cookie|window\.location/,
    );
    assert.doesNotMatch(source, /console\.(log|info|warn|error)\(/);
  }
});

test("AC-09 state matrix eksklusif, semantik/aksesibilitas, validasi inline, dan tanpa fixture produksi", async () => {
  const notes = [NOTE_A, NOTE_A2];
  const unauthorized = notesReducer(loadingState("halo"), {
    type: "UNAUTHORIZED",
    requestId: 1,
  });
  const states = {
    "guard-check": createInitialNotesState(USER_A.id),
    loading: loadingState(),
    "loading-search": loadingState("halo"),
    list: successState(notes),
    empty: successState([]),
    "search-empty": successState([], "halo"),
    "error-500": errorState({
      status: 500,
      code: "INTERNAL_ERROR",
      message: "Gagal memuat catatan. Silakan coba lagi.",
      refocusSearch: false,
    }),
    "error-400": errorState(
      {
        status: 400,
        code: "VALIDATION_ERROR",
        message: "Kata kunci tidak valid",
        refocusSearch: true,
      },
      "halo",
    ),
    unauthorized,
  };

  const guardMarkup = render(NotesResultsRegion, {
    state: states["guard-check"],
  });
  assert.match(guardMarkup, /Memeriksa sesi\.\.\./);
  assert.match(guardMarkup, /aria-busy="true"/);
  assert.doesNotMatch(
    guardMarkup,
    /<article|<ul|Belum ada catatan|Tidak ada catatan yang cocok|role="alert"/,
  );

  for (const key of ["loading", "loading-search"]) {
    const markup = render(NotesResultsRegion, { state: states[key] });
    assert.match(markup, /aria-busy="true"/);
    assert.match(markup, /aria-hidden="true"/);
    assert.match(markup, /role="status"/);
    if (key === "loading") {
      assert.match(markup, /Memuat catatan\.\.\./);
    } else {
      assert.match(markup, /Mencari catatan\.\.\./);
    }
    assert.doesNotMatch(
      markup,
      /<article|<ul|Belum ada catatan|Tidak ada catatan yang cocok|role="alert"/,
    );
  }

  const listMarkup = render(NotesResultsRegion, { state: states.list });
  assert.equal((listMarkup.match(/<article\b/g) ?? []).length, 2);
  assert.match(listMarkup, /<ul\b/);
  assert.match(listMarkup, /aria-label="Hasil catatan"/);
  assert.match(listMarkup, /aria-live="polite"/);
  assert.doesNotMatch(
    listMarkup,
    /aria-busy|Memeriksa sesi|Memuat catatan|Mencari catatan|Belum ada catatan|Tidak ada catatan yang cocok|role="alert"/,
  );
  assert.ok(listMarkup.includes(NOTE_A.title));
  assert.ok(listMarkup.includes(NOTE_A2.title));

  const emptyMarkup = render(NotesResultsRegion, { state: states.empty });
  assert.match(emptyMarkup, /Belum ada catatan/);
  assert.match(emptyMarkup, /href="\/notes\/new"/);
  assert.doesNotMatch(
    emptyMarkup,
    /<article|<ul|Memeriksa sesi|Memuat catatan|Tidak ada catatan yang cocok|role="alert"/,
  );

  const searchEmptyMarkup = render(NotesResultsRegion, {
    state: states["search-empty"],
    onClearSearch: () => {},
  });
  assert.match(searchEmptyMarkup, /Tidak ada catatan yang cocok/);
  assert.match(searchEmptyMarkup, /“halo”|&ldquo;halo&rdquo;/);
  assert.match(searchEmptyMarkup, />Hapus pencarian<\/button>/);
  assert.doesNotMatch(
    searchEmptyMarkup,
    /<article|<ul|Memeriksa sesi|Memuat catatan|Belum ada catatan|role="alert"/,
  );

  const error500 = render(NotesResultsRegion, {
    state: states["error-500"],
    onRetry: () => {},
  });
  assert.match(error500, /role="alert"/);
  assert.match(error500, /Gagal memuat catatan/);
  assert.match(error500, /Coba lagi/);
  assert.doesNotMatch(
    error500,
    /<article|<ul|Memeriksa sesi|Memuat catatan|Belum ada catatan|Tidak ada catatan yang cocok|Ubah pencarian/,
  );

  const error400 = render(NotesResultsRegion, {
    state: states["error-400"],
    onRetry: () => {},
    onRefocusSearch: () => {},
  });
  assert.match(error400, /role="alert"/);
  assert.match(error400, /Coba lagi/);
  assert.match(error400, /Ubah pencarian/);
  assert.doesNotMatch(
    error400,
    /<article|<ul|Memeriksa sesi|Memuat catatan|Belum ada catatan|Tidak ada catatan yang cocok/,
  );

  assert.equal(
    render(NotesResultsRegion, { state: states.unauthorized }),
    "",
  );
  assert.doesNotMatch(
    render(NotesResultsRegion, { state: states.unauthorized }),
    /role="alert"|<article/,
  );

  globalThis.fetch = async () => {
    assert.fail("SSR halaman /notes tidak boleh memanggil backend");
  };
  const pageMarkup = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: USER_A },
      React.createElement(NotesPage),
    ),
  );
  assert.equal((pageMarkup.match(/<h1\b/g) ?? []).length, 1);
  assert.match(pageMarkup, /<h1[^>]*>Catatan Saya<\/h1>/);
  assert.match(
    pageMarkup,
    /<form[^>]*role="search"[^>]*aria-label="Pencarian catatan"/,
  );
  assert.match(
    pageMarkup,
    /<label[^>]*for="cari-catatan"[^>]*>Cari catatan<\/label>/,
  );
  assert.match(pageMarkup, /<section[^>]*aria-label="Hasil catatan"/);
  assert.match(pageMarkup, /aria-live="polite"/);

  const validationMarkup = render(NotesSearchForm, {
    value: "x".repeat(101),
    onChange: () => {},
    onSubmit: () => {},
    onClear: () => {},
    validationError: NOTES_MESSAGES.searchTooLong,
  });
  assert.match(validationMarkup, /aria-invalid="true"/);
  assert.match(validationMarkup, /role="alert"/);
  const ids = new Set(
    [...validationMarkup.matchAll(/\bid="([^"]+)"/g)].map(
      (match) => match[1],
    ),
  );
  const describedBy =
    validationMarkup.match(/aria-describedby="([^"]+)"/)?.[1] ?? "";
  assert.ok(describedBy.length > 0);
  for (const id of describedBy.split(/\s+/)) {
    assert.ok(ids.has(id), `aria-describedby harus menunjuk id ${id}`);
  }

  const productionSources = await collectProductionSources();
  assert.ok(productionSources.length > 10);
  for (const entry of productionSources) {
    for (const marker of FIXTURE_MARKERS) {
      assert.ok(
        !entry.source.includes(marker),
        `${entry.relative} tidak boleh memuat data fixture ${marker}`,
      );
    }
  }
});
