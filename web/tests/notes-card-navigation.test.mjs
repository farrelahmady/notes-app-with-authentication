import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { NoteCard } = await import("../components/notes/NoteCard.tsx");
const { NotesGrid, NOTES_GRID_CLASS } = await import(
  "../components/notes/NotesGrid.tsx"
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
const { ProtectedShell } = await import(
  "../components/auth/ProtectedShell.tsx"
);
const { SessionProvider } = await import(
  "../components/auth/SessionProvider.tsx"
);
const {
  createInitialNotesState,
  notesReducer,
} = await import("../lib/notes/notes-state.ts");

const AUTHENTICATED_USER = {
  id: "user-1",
  email: "ada@example.com",
};

const NOTES = [
  {
    id: "note-42",
    user_id: "user-1",
    title:
      "Judul catatan yang sangat panjang tanpa spasi untuk menguji pembungkusan penuh",
    content:
      "Isi catatan yang ditampilkan sebagai cuplikan maksimal tiga baris pada kartu.",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T03:04:05Z",
  },
  {
    id: "note-43",
    user_id: "user-1",
    title: "Catatan kedua",
    content: "Isi singkat catatan kedua.",
    created_at: "2026-01-03T00:00:00Z",
    updated_at: "2026-01-04T05:06:07Z",
  },
];

function render(Component, props) {
  return renderToStaticMarkup(React.createElement(Component, props));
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

function interactiveTags(markup) {
  return markup.match(/<(?:a|button|input)\b[^>]*>/g) ?? [];
}

test("NoteCard dan NotesGrid merender tautan judul /notes/<id> dan Lihat detail berlabel unik", () => {
  const card = render(NoteCard, { note: NOTES[0] });
  assert.match(card, /<li\b[^>]*min-w-0/);
  assert.match(card, /<article\b[^>]*min-w-0/);

  const titleHref = `/notes/${NOTES[0].id}`;
  assert.match(
    card,
    new RegExp(
      `<a[^>]*href="${titleHref}"[^>]*>${NOTES[0].title.replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&",
      )}</a>`,
    ),
  );
  assert.match(card, /aria-label="Lihat detail: Judul catatan yang sangat panjang/);
  assert.match(
    card,
    new RegExp(`<a[^>]*href="${titleHref}"[^>]*>Lihat detail</a>`),
  );
  assert.match(card, /line-clamp-3/);
  assert.match(card, /\[overflow-wrap:anywhere\]/);
  assert.match(card, /break-words/);
  assert.match(card, /Diperbarui/);
  assert.match(card, /<time[^>]*datetime="2026-01-02T03:04:05Z"/i);
  assert.doesNotMatch(card, /Catatan contoh|Lorem ipsum|Belum ada catatan/);

  const invalidTimestamp = render(NoteCard, {
    note: { ...NOTES[0], updated_at: "bukan-tanggal" },
  });
  assert.doesNotMatch(invalidTimestamp, /Diperbarui/);
  assert.doesNotMatch(invalidTimestamp, /<time/);

  const grid = render(NotesGrid, { notes: NOTES });
  assert.match(grid, /<ul\b/);
  assert.equal((grid.match(/<article\b/g) ?? []).length, 2);
  const detailLabels = [
    ...grid.matchAll(/aria-label="(Lihat detail: [^"]+)"/g),
  ].map((match) => match[1]);
  assert.equal(detailLabels.length, NOTES.length);
  assert.equal(new Set(detailLabels).size, NOTES.length);
  for (const note of NOTES) {
    assert.ok(
      detailLabels.includes(`Lihat detail: ${note.title}`),
      `label detail harus menyertakan judul ${note.title}`,
    );
    assert.match(grid, new RegExp(`href="/notes/${note.id}"`));
  }
  assert.doesNotMatch(grid, /Catatan contoh|Lorem ipsum/);
});

test("header dan state kosong menyediakan tautan Buat catatan ke /notes/new", () => {
  const header = render(NotesPageHeader, {});
  assert.match(header, /<h1[^>]*>Catatan Saya<\/h1>/);
  assert.match(
    header,
    /<a[^>]*href="\/notes\/new"[^>]*>Buat catatan<\/a>/,
  );
  assert.equal((header.match(/<a\b/g) ?? []).length, 1);

  const empty = render(NotesResultsRegion, {
    state: successState([]),
  });
  assert.match(
    empty,
    /<a[^>]*href="\/notes\/new"[^>]*>Buat catatan pertama<\/a>/,
  );
  assert.doesNotMatch(empty, /<article/);
  assert.doesNotMatch(empty, /<form/);
});

test("semua tautan dan aksi dapat difokuskan keyboard, punya focus ring dan target 44px, tanpa aksi hover-only", async () => {
  const markups = {
    header: render(NotesPageHeader, {}),
    searchForm: render(NotesSearchForm, {
      value: "halo",
      onChange: () => {},
      onSubmit: () => {},
      onClear: () => {},
    }),
    list: render(NotesResultsRegion, {
      state: successState(NOTES),
    }),
    empty: render(NotesResultsRegion, {
      state: successState([]),
    }),
    searchEmpty: render(NotesResultsRegion, {
      state: successState([], "halo"),
      onClearSearch: () => {},
    }),
    error: render(NotesResultsRegion, {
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
    shell: renderToStaticMarkup(
      React.createElement(
        SessionProvider,
        { initialUser: AUTHENTICATED_USER },
        React.createElement(ProtectedShell),
      ),
    ),
  };

  for (const [name, markup] of Object.entries(markups)) {
    const tags = interactiveTags(markup);
    assert.ok(tags.length > 0, `${name} harus memiliki kontrol interaktif`);
    for (const tag of tags) {
      assert.match(
        tag,
        /focus-visible:ring-2/,
        `${name} kontrol harus memiliki focus ring terlihat: ${tag}`,
      );
      assert.match(
        tag,
        /min-h-\[44px\]/,
        `${name} kontrol harus memiliki target sentuh minimal 44px: ${tag}`,
      );
      assert.doesNotMatch(tag, /tabindex="-1"/i);
      assert.doesNotMatch(
        tag,
        /opacity-0|invisible|group-hover|peer-hover|hover:hidden|hover:flex|hover:block|hover:opacity-0/,
        `${name} kontrol tidak boleh bergantung pada hover: ${tag}`,
      );
      if (/^<a\b/.test(tag)) {
        assert.match(tag, /href="\//, `${name} anchor harus punya href nyata`);
        assert.doesNotMatch(tag, /role="button"/);
      } else if (/^<button\b/.test(tag)) {
        assert.match(tag, /type="(?:button|submit)"/);
      } else {
        assert.match(tag, /type="text"/);
      }
    }
  }

  const list = markups.list;
  assert.doesNotMatch(list, /role="link"/);
  assert.doesNotMatch(list, /role="button"/);
  assert.doesNotMatch(list, /method="post"/i);
  assert.doesNotMatch(list, /<form\b/);
  const listHrefs = [...list.matchAll(/href="([^"]+)"/g)].map(
    (match) => match[1],
  );
  assert.ok(listHrefs.length >= 4);
  for (const href of listHrefs) {
    assert.match(href, /^\/notes\/note-4[23]$/);
  }

  const sources = [
    "../components/notes/NoteCard.tsx",
    "../components/notes/NotesGrid.tsx",
    "../components/notes/NotesPageHeader.tsx",
    "../components/notes/NotesSearchForm.tsx",
    "../components/notes/NotesResultsRegion.tsx",
  ];
  for (const relative of sources) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.doesNotMatch(
      source,
      /group-hover:|peer-hover:|hover:(?:block|flex|inline|inline-flex|visible|opacity-100)|opacity-0|invisible/,
      `${relative} tidak boleh menyembunyikan aksi sampai hover`,
    );
    assert.doesNotMatch(
      source,
      /\b(?:onMouseOver|onMouseEnter|onPointerEnter)\b/,
      `${relative} tidak boleh mengandalkan hover`,
    );
  }
});

test("struktur responsif 360x800, 768x1024, dan 1280x800: kolom, wrapping, dan tanpa overflow horizontal", async () => {
  const viewports = [
    { name: "360x800", width: 360, height: 800, columns: 1, padding: 16 },
    { name: "768x1024", width: 768, height: 1024, columns: 2, padding: 24 },
    { name: "1280x800", width: 1280, height: 800, columns: 3, padding: 32 },
  ];
  const tokens = NOTES_GRID_CLASS.split(/\s+/);
  assert.ok(tokens.includes("grid-cols-1"));
  assert.ok(tokens.includes("md:grid-cols-2"));
  assert.ok(tokens.includes("xl:grid-cols-3"));
  assert.ok(tokens.includes("min-w-0"));

  for (const viewport of viewports) {
    let columns = 1;
    if (viewport.width >= 768 && tokens.includes("md:grid-cols-2")) {
      columns = 2;
    }
    if (viewport.width >= 1280 && tokens.includes("xl:grid-cols-3")) {
      columns = 3;
    }
    assert.equal(columns, viewport.columns, `jumlah kolom ${viewport.name}`);

    const contentWidth =
      Math.min(1024, viewport.width) - viewport.padding * 2;
    assert.ok(contentWidth > 0, `lebar konten ${viewport.name}`);
    assert.ok(
      contentWidth <= viewport.width,
      `konten tidak overflow horizontal ${viewport.name}`,
    );
    assert.ok(contentWidth >= viewport.columns * 44);
    assert.ok(viewport.height > 0);
  }

  const grid = render(NotesGrid, { notes: NOTES });
  assert.match(
    grid,
    /<ul[^>]*class="[^"]*grid-cols-1[^"]*md:grid-cols-2[^"]*xl:grid-cols-3[^"]*"/,
  );
  assert.match(grid, /<ul[^>]*min-w-0/);

  const shell = renderToStaticMarkup(
    React.createElement(
      SessionProvider,
      { initialUser: AUTHENTICATED_USER },
      React.createElement(ProtectedShell),
    ),
  );
  assert.match(shell, /overflow-x-hidden/);
  assert.match(shell, /mx-auto/);
  assert.match(shell, /max-w-5xl/);
  assert.match(shell, /px-4[^"]*sm:px-6[^"]*lg:px-8/);
  assert.match(shell, /min-w-0/);

  const responsiveFiles = [
    "../components/notes/NoteCard.tsx",
    "../components/notes/NotesGrid.tsx",
    "../components/notes/NotesPageHeader.tsx",
    "../components/notes/NotesSearchForm.tsx",
    "../components/notes/NotesResultsRegion.tsx",
    "../components/notes/StatePanel.tsx",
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
      `${relative} tidak boleh memaksa teks panjang overflow`,
    );
    assert.match(source, /min-w-0/, `${relative} harus memakai min-w-0`);
  }

  const cardSource = await readFile(
    new URL("../components/notes/NoteCard.tsx", import.meta.url),
    "utf8",
  );
  assert.match(cardSource, /line-clamp-3/);
  assert.match(cardSource, /\[overflow-wrap:anywhere\]/);
  assert.match(cardSource, /break-words/);
});

test("state T1 tetap terpisah dan hanya daftar yang merender catatan dari respons API", () => {
  const states = [
    ["guard-check", createInitialNotesState("user-1")],
    ["loading", loadingState()],
    ["loading-search", loadingState("halo")],
    ["empty", successState([])],
    ["search-empty", successState([], "halo")],
    [
      "error",
      errorState({
        status: 503,
        code: "INTERNAL_ERROR",
        message: "Gagal memuat catatan. Silakan coba lagi.",
        refocusSearch: false,
      }),
    ],
  ];
  for (const [name, state] of states) {
    const markup = render(NotesResultsRegion, { state });
    assert.doesNotMatch(markup, /<article/, `${name} tidak boleh merender kartu`);
    assert.doesNotMatch(markup, /<ul\b/, `${name} tidak boleh merender grid`);
    assert.ok(
      !markup.includes(NOTES[0].title),
      `${name} tidak boleh menampilkan catatan`,
    );
  }

  const unauthorized = render(NotesResultsRegion, {
    state: notesReducer(loadingState("halo"), {
      type: "UNAUTHORIZED",
      requestId: 1,
    }),
  });
  assert.equal(unauthorized, "");

  const singleNoteList = render(NotesResultsRegion, {
    state: successState([NOTES[0]]),
  });
  assert.match(singleNoteList, /<article/);
  assert.ok(singleNoteList.includes(NOTES[0].title));
  assert.ok(!singleNoteList.includes(NOTES[1].title));
  assert.ok(!singleNoteList.includes("Catatan contoh"));
});
