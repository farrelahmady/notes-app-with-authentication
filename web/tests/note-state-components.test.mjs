import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { registerTsxLoader } from "./helpers/tsx-loader.mjs";

registerTsxLoader();

const React = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { NoteNotFoundState } = await import(
  "../components/notes/NoteNotFoundState.tsx"
);
const { ErrorState } = await import("../components/notes/ErrorState.tsx");
const { LoadingState } = await import(
  "../components/notes/LoadingState.tsx"
);

function render(Component, props) {
  return renderToStaticMarkup(React.createElement(Component, props));
}

test("NoteNotFoundState generik untuk semua 404 tanpa data catatan atau aksi mutasi", () => {
  const markup = render(NoteNotFoundState, {});
  assert.match(markup, /Catatan tidak ditemukan/);
  assert.match(markup, /Catatan yang Anda cari tidak tersedia\./);
  assert.match(
    markup,
    /<a[^>]*href="\/notes"[^>]*>Kembali ke daftar catatan<\/a>/,
  );
  assert.match(markup, /min-h-\[44px\]/);
  assert.match(markup, /focus-visible:ring-2/);

  assert.doesNotMatch(markup, /<button\b/);
  assert.doesNotMatch(markup, /<form\b/);
  assert.doesNotMatch(markup, /Ubah|Hapus|Simpan/);
  assert.doesNotMatch(markup, /<time\b|Diperbarui|Dibuat/);
  assert.doesNotMatch(markup, /user_id|pemilik|owner/i);
  assert.doesNotMatch(markup, /role="alert"/);

  const same = render(NoteNotFoundState, {});
  assert.equal(markup, same, "semua 404 harus identik");
});

test("ErrorState menampilkan pesan aman, Coba lagi untuk baca, dan Kembali", () => {
  const withRetry = render(ErrorState, {
    title: "Gagal memuat catatan",
    message: "Terjadi kesalahan pada server. Silakan coba lagi.",
    onRetry: () => {},
    onBack: () => {},
  });
  assert.match(withRetry, /role="alert"/);
  assert.match(withRetry, /aria-live="assertive"/);
  assert.match(withRetry, /Gagal memuat catatan/);
  assert.match(withRetry, /Terjadi kesalahan pada server\. Silakan coba lagi\./);
  assert.match(withRetry, /<button[^>]*type="button"[^>]*>Coba lagi<\/button>/);
  assert.match(withRetry, /<button[^>]*type="button"[^>]*>Kembali<\/button>/);
  assert.match(withRetry, /min-h-\[44px\]/);
  assert.match(withRetry, /focus-visible:ring-2/);

  const linkBack = render(ErrorState, {
    message: "Tidak dapat terhubung ke server.",
    backHref: "/notes?q=halo",
  });
  assert.doesNotMatch(linkBack, /Coba lagi/);
  assert.match(
    linkBack,
    /<a[^>]*href="\/notes\?q=halo"[^>]*>Kembali<\/a>/,
  );
  assert.match(linkBack, /role="alert"/);

  const custom = render(ErrorState, {
    message: "Gagal menyimpan catatan.",
    onRetry: () => {},
    retryLabel: "Ulangi",
    backLabel: "Batalkan",
  });
  assert.match(custom, />Ulangi<\/button>/);
  assert.match(custom, /<a[^>]*href="\/notes"[^>]*>Batalkan<\/a>/);
});

test("LoadingState dapat diumumkan ke pembaca layar dengan skeleton tersembunyi", () => {
  const detail = render(LoadingState, {});
  assert.match(detail, /role="status"/);
  assert.match(detail, /aria-live="polite"/);
  assert.match(detail, /aria-busy="true"/);
  assert.match(detail, /Memuat catatan\.\.\./);
  assert.match(detail, /aria-hidden="true"/);
  assert.match(detail, /min-w-0/);

  const form = render(LoadingState, {
    label: "Menyiapkan formulir catatan...",
    variant: "form",
  });
  assert.match(form, /role="status"/);
  assert.match(form, /Menyiapkan formulir catatan\.\.\./);
  assert.match(form, /aria-hidden="true"/);
  assert.ok(!form.includes("Memuat catatan..."));

  const interactive = detail.match(/<(?:button|a|input|textarea)\b[^>]*>/g) ?? [];
  assert.equal(interactive.length, 0);
});

test("komponen state dan komponen catatan bersama mematuhi audit source aksesibilitas/keamanan", async () => {
  const files = [
    "../components/notes/NoteForm.tsx",
    "../components/notes/NoteNotFoundState.tsx",
    "../components/notes/ErrorState.tsx",
    "../components/notes/LoadingState.tsx",
    "../lib/notes/note-form-validation.ts",
    "../lib/notes/note-errors.ts",
    "../lib/notes/notes-revalidation.ts",
  ];
  for (const relative of files) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/);
    assert.doesNotMatch(source, /console\.(log|info|warn|error)/);
    assert.doesNotMatch(source, /\bfetch\s*\(/);
    assert.doesNotMatch(source, /window\.location/);
    assert.doesNotMatch(source, /whitespace-nowrap/);
    assert.doesNotMatch(source, /\b(?:w|min-w)-\[\d+(?:\.\d+)?px\]/);
  }

  for (const relative of [
    "../components/notes/NoteForm.tsx",
    "../components/notes/NoteNotFoundState.tsx",
    "../components/notes/ErrorState.tsx",
    "../components/notes/LoadingState.tsx",
  ]) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.match(source, /min-w-0/);
  }

  const errorSource = await readFile(
    new URL("../components/notes/ErrorState.tsx", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(errorSource, /\b(?:setTimeout|setInterval|useEffect)\b/);
});
