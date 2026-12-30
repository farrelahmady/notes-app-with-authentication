# Halaman Detail Catatan dan Konfirmasi Hapus (`/notes/[id]`)

Implementasi Story UI detail, buat, ubah, dan hapus catatan untuk alur detail
dan delete. Tidak ada perubahan endpoint, skema, migrasi, maupun
`docs/api/openapi.yaml`.

## Route dan guard

- `web/app/(protected)/notes/[id]/page.tsx` berada di bawah middleware
  `/notes/:path*` dan `ProtectedLayout`, sama seperti `/notes`.
- Server Component hanya merender `ProtectedShell` dan
  `NoteDetailPageContent`; tidak ada data catatan yang diambil atau dirender
  saat SSR. Saat hidrasi, kontainer klien memakai `useSession`/`getSignal`
  yang sudah ada dan memuat detail lewat API client terautentikasi.

## Transport (`lib/api/notes.ts`)

- `getNote(id)` memanggil `GET /api/v1/notes/{id}` melalui `apiRequest`
  (`authMode: "session"`, credentials include, no-store) dan memparse ketat
  bentuk `Note`. Payload rusak menjadi `ApiError` 502 `INVALID_RESPONSE`.
- `deleteNote(id)` memanggil `DELETE /api/v1/notes/{id}` melalui `apiRequest`
  dan memastikan `data.id` sama dengan id yang dihapus; selain itu 502.
- Id yang tidak sesuai pola kontrak `^[0-9]+$` ditolak sebagai 404 generik
  tanpa request, sehingga path traversal/karakter kontrol tidak pernah sampai
  ke backend.
- Respons 401 tetap memicu event `session-expired` terpusat dari API client
  sehingga `SessionProvider` membersihkan sesi dan mengarahkan ke login dengan
  `next` path detail (termasuk `q`).

## State machine (`lib/notes/note-detail-state.ts`, `note-detail-controller.ts`)

Fase eksklusif: `guard-check`, `loading`, `detail`, `not-found`, `error`,
`unauthorized`, dan `deleted`.

- `loading` merender `LoadingState`; tidak pernah menampilkan data lama.
- `detail` hanya menyimpan `Note` dari respons server dan menampilkan judul,
  isi, waktu `Dibuat`/`Diperbarui` dari `created_at`/`updated_at`, aksi `Ubah`,
  dan `Hapus`.
- `not-found` membersihkan `note` dan `error` sehingga `NoteNotFoundState`
  generik identik untuk catatan tidak ada, milik pengguna lain, atau id tidak
  valid, tanpa detail server/owner/timestamp dan tanpa aksi Ubah/Hapus.
- `error` memakai `mapNoteError` dari T1 untuk 5xx/jaringan dengan
  `ErrorState` + `Coba lagi`; `retry()` mengulang permintaan tanpa retry
  otomatis.
- Delete berjalan single-flight (`deletePhase: idle | deleting | error`) tanpa
  mengubah fase `detail` sebelum respons sukses. 404 delete menjadi
  `not-found`, 401 menjadi `unauthorized`, 5xx/jaringan mengisi `deleteError`
  dan tetap mempertahankan catatan.
- `activateUser`/`deactivateUser` membatalkan request berjalan dan mereset
  state; hasil stale diabaikan.

## Dialog hapus (`components/notes/ConfirmDeleteDialog.tsx`)

- Modal accessible dengan `role="dialog"`, `aria-modal="true"`,
  `aria-labelledby`, `aria-describedby` (termasuk id error saat error muncul),
  fokus awal pada `Batal`, focus trap Tab/Shift+Tab (`lib/notes/dialog-focus.ts`),
  Escape/Batal menutup tanpa memanggil konfirmasi, dan fokus dikembalikan ke
  tombol `Hapus` pemicu saat ditutup.
- Selama `pending`, tombol `Batal`/`Hapus` dinonaktifkan, `aria-busy` aktif,
  dan label `Menghapus…` ditampilkan. Error 5xx/jaringan diumumkan dengan
  `role="alert"` di dalam dialog tanpa menganggap catatan sudah terhapus.
- Klik ganda dicegah oleh guard di dialog dan controller.

## Revalidasi dan q (`lib/notes/notes-revalidation.ts`)

- `buildNoteDetailHref`/`buildNoteEditHref` mempertahankan `q` pada tautan
  dari daftar/pencarian. `NoteCard`/`NotesGrid` memakai `q` aktif dari state
  daftar sehingga alur daftar → detail → hapus tidak kehilangan filter.
- Setelah delete sukses, `completeNoteDeleteNavigation` memanggil
  `revalidateNotesList` (router refresh + notifikasi in-process) lalu
  `router.replace` ke `/notes?q=...`.
- Tidak ada token, sesi, atau isi catatan di `localStorage`/`sessionStorage`.

## Pengujian

- `web/tests/notes-detail-api.test.mjs`: GET/DELETE adapter, parsing ketat,
  id tidak valid, 404/401, event sesi.
- `web/tests/note-detail-delete.test.mjs`: loading/detail/404 generik/401/
  5xx/jaringan + retry, dialog accessible, focus trap murni, cancel tanpa
  delete, single-flight, error delete di dialog, 404/401 delete, revalidasi +
  q, SSR route terproteksi, audit source tanpa storage/raw fetch.
- `web/tests/notes-detail-ui-acceptance.test.mjs`: suite penerimaan AC-01
  sampai AC-13 Story st-05 untuk detail, buat, ubah, dan hapus, termasuk dialog
  hapus/`Escape`/fokus, 400/401/404, revalidasi daftar, aksesibilitas, storage,
  dan responsif; pemetaan lengkap ada di
  `web/docs/notes-detail-ui-test-matrix.md`.
- Semua test memakai `node:test`, `react-dom/server`, stub Next.js, dan mock
  `fetch`; tidak ada browser/Playwright/display yang dibutuhkan dan tidak ada
  test browser di `make test`/`make check`.
