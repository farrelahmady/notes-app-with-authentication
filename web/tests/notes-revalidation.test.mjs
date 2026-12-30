import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  NOTES_LIST_PATH,
  buildNotesListHref,
  notesListHrefFromSearch,
  notifyNotesListInvalidated,
  revalidateNotesList,
  revalidateNotesListAfterMutation,
  subscribeNotesListInvalidated,
} from "../lib/notes/notes-revalidation.ts";
import { createNotesController } from "../lib/notes/notes-controller.ts";

test("buildNotesListHref mempertahankan q setelah trim dan meng-encode nilai dengan aman", () => {
  assert.equal(NOTES_LIST_PATH, "/notes");
  assert.equal(buildNotesListHref(), "/notes");
  assert.equal(buildNotesListHref(""), "/notes");
  assert.equal(buildNotesListHref("   "), "/notes");
  assert.equal(buildNotesListHref(null), "/notes");
  assert.equal(buildNotesListHref("   halo dunia   "), "/notes?q=halo+dunia");

  const special = buildNotesListHref("  a&b=c?d#e  ");
  const parsed = new URL(special, "https://app.example");
  assert.equal(parsed.pathname, "/notes");
  assert.equal(parsed.searchParams.get("q"), "a&b=c?d#e");
  assert.equal(parsed.searchParams.get("x"), null);

  const emoji = "😀".repeat(10);
  const parsedEmoji = new URL(buildNotesListHref(emoji), "https://app.example");
  assert.equal(parsedEmoji.searchParams.get("q"), emoji);

  const fromString = notesListHrefFromSearch("?q=halo+dunia&page=2");
  assert.equal(fromString, "/notes?q=halo+dunia");
  const fromParams = notesListHrefFromSearch(
    new URLSearchParams("page=2&q=  catatan  "),
  );
  assert.equal(fromParams, "/notes?q=catatan");
  assert.equal(notesListHrefFromSearch("?page=2"), "/notes");
  assert.equal(notesListHrefFromSearch("?q="), "/notes");
  assert.equal(notesListHrefFromSearch(null), "/notes");
});

test("revalidateNotesList memanggil refresh, memberi notifikasi q, dan mengembalikan href q", () => {
  const received = [];
  const unsubscribe = subscribeNotesListInvalidated((query) => {
    received.push(query);
  });
  try {
    let refreshed = 0;
    const href = revalidateNotesList({
      q: "  halo  ",
      refresh: () => {
        refreshed += 1;
      },
    });
    assert.equal(refreshed, 1);
    assert.equal(href, "/notes?q=halo");
    assert.deepEqual(received, ["halo"]);

    let routerRefreshes = 0;
    const routerHref = revalidateNotesList({
      q: "   ",
      router: {
        refresh: () => {
          routerRefreshes += 1;
        },
      },
    });
    assert.equal(routerRefreshes, 1);
    assert.equal(routerHref, "/notes");
    assert.deepEqual(received, ["halo", null]);

    assert.equal(revalidateNotesListAfterMutation, revalidateNotesList);
  } finally {
    unsubscribe();
  }

  notifyNotesListInvalidated("tidak terdengar");
  assert.deepEqual(received, ["halo", null]);

  let second = 0;
  const off = subscribeNotesListInvalidated(() => {
    second += 1;
  });
  notifyNotesListInvalidated("x");
  off();
  notifyNotesListInvalidated("y");
  assert.equal(second, 1);
});

test("controller.refresh memuat ulang daftar dengan q aktif dan activateUser mendukung q awal", async () => {
  const calls = [];
  const controller = createNotesController({
    fetchNotes: async ({ q }) => {
      calls.push(q);
      return [];
    },
  });

  await controller.activateUser("user-1", "  dunia  ");
  assert.deepEqual(calls, ["dunia"]);
  assert.equal(controller.getState().input, "dunia");
  assert.equal(controller.getState().activeQuery, "dunia");

  await controller.refresh();
  assert.deepEqual(calls, ["dunia", "dunia"]);
  assert.equal(controller.getState().activeQuery, "dunia");
  assert.equal(controller.getState().input, "dunia");

  await controller.activateUser("user-1", "x".repeat(101));
  assert.equal(calls.at(-1), undefined);

  await controller.activateUser("user-1");
  assert.equal(calls.at(-1), undefined);
});

test("NotesPageContent terhubung ke revalidasi daftar dan tidak memakai storage", async () => {
  const contentSource = await readFile(
    new URL("../components/notes/NotesPageContent.tsx", import.meta.url),
    "utf8",
  );
  assert.match(contentSource, /subscribeNotesListInvalidated/);
  assert.match(contentSource, /controller\.refresh\(\)/);
  assert.match(contentSource, /useSearchParams/);
  assert.match(contentSource, /normalizeSearchQuery/);

  const files = [
    "../lib/notes/notes-revalidation.ts",
    "../components/notes/NotesPageContent.tsx",
    "../lib/notes/notes-controller.ts",
  ];
  for (const relative of files) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/);
    assert.doesNotMatch(source, /console\.(log|info|warn|error)/);
    assert.doesNotMatch(source, /window\.location/);
  }
});
