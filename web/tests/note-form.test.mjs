import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { NoteForm } = await import("../components/notes/NoteForm.tsx");
const {
  NOTE_FORM_MESSAGES,
  hasNoteFieldErrors,
  prepareNoteSubmission,
  toNoteWritePayload,
  validateNoteContent,
  validateNoteFields,
  validateNoteTitle,
} = await import("../lib/notes/note-form-validation.ts");

function render(props) {
  return renderToStaticMarkup(React.createElement(NoteForm, props));
}

test("NoteForm SSR merender label programatik Judul/Isi, required sesuai kontrak, dan tombol Simpan/Batal", () => {
  const markup = render({ onSubmit: () => {} });

  assert.match(markup, /<form[^>]*novalidate=""/i);
  assert.doesNotMatch(markup, /aria-busy/);
  assert.doesNotMatch(markup, /disabled=""/);
  assert.doesNotMatch(markup, /aria-invalid/);

  assert.match(markup, /<label[^>]*for="note-title"[^>]*>Judul<\/label>/);
  assert.match(markup, /<label[^>]*for="note-content"[^>]*>Isi<\/label>/);
  assert.match(markup, /<textarea[^>]*id="note-content"[^>]*name="content"/);

  const titleTag = markup.match(/<input[^>]*id="note-title"[^>]*>/)?.[0] ?? "";
  assert.match(titleTag, /name="title"/);
  assert.match(titleTag, /type="text"/);
  assert.match(titleTag, /required=""/);
  assert.match(titleTag, /autocomplete="off"/i);
  const contentTag =
    markup.match(/<textarea[^>]*id="note-content"[^>]*>/)?.[0] ?? "";
  assert.doesNotMatch(
    contentTag,
    /required/,
    "isi boleh kosong sesuai kontrak sehingga tidak boleh required native",
  );
  assert.match(contentTag, /aria-describedby="note-content-hint"/);
  assert.match(markup, /id="note-content-hint"/);
  assert.match(markup, /Isi boleh kosong/);

  const submitTag = markup.match(/<button[^>]*type="submit"[^>]*>/)?.[0];
  assert.ok(submitTag);
  assert.match(submitTag, /min-h-\[44px\]/);
  assert.match(submitTag, /focus-visible:ring-2/);
  assert.match(markup, /<button[^>]*type="submit"[^>]*>Simpan<\/button>/);
  assert.match(markup, /<button[^>]*type="button"[^>]*>Batal<\/button>/);
});

test("NoteForm SSR mendukung initialValues, label kustom, escaping, dan field error terhubung", () => {
  const markup = render({
    initialValues: {
      title: "Judul awal",
      content: "Isi <b>tebal</b>",
    },
    submitLabel: "Simpan perubahan",
    cancelLabel: "Kembali",
    onSubmit: () => {},
    idPrefix: "ubah",
  });
  assert.match(markup, /<label[^>]*for="ubah-title"[^>]*>Judul<\/label>/);
  assert.match(markup, /value="Judul awal"/);
  assert.match(markup, /Isi &lt;b&gt;tebal&lt;\/b&gt;/);
  assert.ok(!markup.includes("Isi <b>tebal</b>"));
  assert.match(markup, />Simpan perubahan<\/button>/);
  assert.match(markup, />Kembali<\/button>/);

  const invalid = render({
    onSubmit: () => {},
    fieldErrors: {
      title: "Judul wajib diisi.",
      content: "Isi tidak valid.",
    },
    formError: "<script>alert(1)</script>",
  });
  assert.match(invalid, /id="note-form-error"/);
  assert.match(invalid, /role="alert"/);
  assert.match(invalid, /aria-live="assertive"/);
  assert.ok(invalid.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(!invalid.includes("<script>"));
  assert.match(invalid, /<form[^>]*aria-describedby="note-form-error"/);

  const titleTag = invalid.match(/<input[^>]*id="note-title"[^>]*>/)?.[0] ?? "";
  assert.match(titleTag, /aria-invalid="true"/);
  assert.match(titleTag, /aria-describedby="note-title-error"/);
  assert.match(invalid, /id="note-title-error"[^>]*role="alert"/);
  assert.match(invalid, /Judul wajib diisi\./);

  const contentTag =
    invalid.match(/<textarea[^>]*id="note-content"[^>]*>/)?.[0] ?? "";
  assert.match(contentTag, /aria-invalid="true"/);
  assert.match(
    contentTag,
    /aria-describedby="note-content-hint note-content-error"/,
  );
  assert.match(invalid, /id="note-content-error"[^>]*role="alert"/);
  assert.match(invalid, /Isi tidak valid\./);
});

test("NoteForm menonaktifkan kontrol dan menampilkan status saat pending", () => {
  const markup = render({
    onSubmit: () => {},
    pending: true,
  });
  assert.match(markup, /<form[^>]*aria-busy="true"/);
  assert.match(markup, /role="status"/);
  assert.match(markup, /Menyimpan catatan…/);
  const submitTag = markup.match(/<button[^>]*type="submit"[^>]*>/)?.[0];
  assert.ok(submitTag);
  assert.match(submitTag, /disabled=""/);
  assert.match(submitTag, /aria-busy="true"/);
  assert.match(markup, /Menyimpan…/);
  const cancelTag =
    markup.match(/<button[^>]*type="button"[^>]*>[\s\S]*?<\/button>/)?.[0] ??
    "";
  assert.match(cancelTag, /disabled=""/);
  const inputTags = markup.match(/<(?:input|textarea)\b[^>]*>/g) ?? [];
  assert.equal(inputTags.length, 2);
  for (const tag of inputTags) {
    assert.match(tag, /disabled=""/);
  }

  const alias = render({ onSubmit: () => {}, submitting: true });
  assert.match(alias, /aria-busy="true"/);
  assert.match(alias, /disabled=""/);
});

test("validasi catatan selaras OpenAPI: judul wajib non-kosong, isi boleh kosong, NUL ditolak", () => {
  assert.equal(validateNoteTitle(""), NOTE_FORM_MESSAGES.titleRequired);
  assert.equal(validateNoteTitle("   \t\n "), NOTE_FORM_MESSAGES.titleRequired);
  assert.equal(validateNoteTitle("Judul\u0000jahat"), NOTE_FORM_MESSAGES.titleNul);
  assert.equal(validateNoteTitle("  Judul  "), undefined);

  assert.equal(validateNoteContent(""), undefined);
  assert.equal(validateNoteContent("   "), undefined);
  assert.equal(validateNoteContent("Isi\u0000jahat"), NOTE_FORM_MESSAGES.contentNul);
  assert.equal(validateNoteContent(null), NOTE_FORM_MESSAGES.contentInvalidType);

  const errors = validateNoteFields({ title: "  ", content: "aman\u0000" });
  assert.deepEqual(errors, {
    title: NOTE_FORM_MESSAGES.titleRequired,
    content: NOTE_FORM_MESSAGES.contentNul,
  });
  assert.equal(hasNoteFieldErrors(errors), true);
  assert.deepEqual(validateNoteFields({ title: "Judul", content: "" }), {});
  assert.equal(hasNoteFieldErrors({}), false);
});

test("prepareNoteSubmission memblokir nilai tidak valid dan membentuk payload yang benar", () => {
  const invalid = prepareNoteSubmission({ title: "   ", content: "" });
  assert.equal(invalid.valid, false);
  assert.equal(invalid.payload, null);
  assert.equal(invalid.fieldErrors.title, NOTE_FORM_MESSAGES.titleRequired);
  assert.equal(invalid.formError, NOTE_FORM_MESSAGES.validationSummary);

  const nulContent = prepareNoteSubmission({
    title: "Judul",
    content: "isi\u0000",
  });
  assert.equal(nulContent.valid, false);
  assert.equal(nulContent.payload, null);
  assert.equal(nulContent.fieldErrors.content, NOTE_FORM_MESSAGES.contentNul);

  const emptyContent = prepareNoteSubmission({
    title: "  Judul dengan spasi  ",
    content: "",
  });
  assert.equal(emptyContent.valid, true);
  assert.equal(emptyContent.formError, null);
  assert.deepEqual(emptyContent.payload, {
    title: "Judul dengan spasi",
    content: "",
  });

  assert.deepEqual(
    toNoteWritePayload({ title: "  Judul  ", content: "  isi apa adanya  " }),
    { title: "Judul", content: "  isi apa adanya  " },
  );
});

test("NoteForm mencegah submit ganda, memvalidasi sebelum onSubmit, dan mematuhi aturan source", async () => {
  const source = await readFile(
    new URL("../components/notes/NoteForm.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /event\.preventDefault\(\)/);
  assert.match(source, /prepareNoteSubmission\(\{ title, content \}\)/);
  assert.match(source, /if \(!check\.valid\)[\s\S]*return;/);
  const invalidIndex = source.indexOf("if (!check.valid)");
  const submitIndex = source.indexOf("const result = onSubmit(");
  assert.ok(invalidIndex !== -1 && submitIndex !== -1);
  assert.ok(invalidIndex < submitIndex);
  assert.match(source, /submitLockRef\.current/);
  assert.match(source, /disabled=\{isDisabled\}/);
  assert.match(source, /aria-busy=\{isPending \? "true" : undefined\}/);
  assert.match(source, /min-w-0/);
  assert.doesNotMatch(source, /\b(?:w|min-w)-\[\d+(?:\.\d+)?px\]/);
  assert.doesNotMatch(source, /whitespace-nowrap/);
  assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/);
  assert.doesNotMatch(source, /console\.(log|info|warn|error)/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /window\.location/);

  const markup = render({ onSubmit: () => {} });
  const interactive = markup.match(/<(?:button|input|textarea)\b[^>]*>/g) ?? [];
  assert.ok(interactive.length >= 4);
  for (const tag of interactive) {
    if (/^<(?:button|input)\b/.test(tag)) {
      assert.match(tag, /focus-visible:ring-2/);
      assert.match(tag, /min-h-\[44px\]/);
    }
  }
  const tags = markup.match(/<(?:button|input|textarea)\b[^>]*>/g) ?? [];
  for (const tag of tags) {
    if (/^<button\b/.test(tag)) {
      assert.match(tag, /type="(?:button|submit)"/);
    }
  }
});
