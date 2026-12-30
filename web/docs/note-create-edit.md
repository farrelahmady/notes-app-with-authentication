# Halaman Buat dan Ubah Catatan (`/notes/new`, `/notes/[id]/edit`)

Implementasi Story UI detail, buat, ubah, dan hapus catatan untuk alur create
dan update. Tidak ada perubahan endpoint, skema, migrasi, maupun
`docs/api/openapi.yaml`; UI memakai kontrak `createNote` (`POST /notes`) dan
`updateNote` (`PUT /notes/{id}`) yang sudah ada.

## Route dan guard

- `web/app/(protected)/notes/new/page.tsx` dan
  `web/app/(protected)/notes/[id]/edit/page.tsx` berada di bawah middleware
  `/notes/:path*` dan `ProtectedLayout`, lalu merender `ProtectedShell`.
- Server Component hanya merender shell dan kontainer klien. Tidak ada data
  catatan yang diambil atau dirender saat SSR.
- Kontainer klien memakai `useSession`/`getSignal` yang sudah ada. Mode create
  tidak memuat data awal; mode edit memuat catatan lewat API client sebelum
  menampilkan form.

## Transport (`lib/api/notes.ts`)

- `createNote({title, content})` memanggil `POST /api/v1/notes` lewat
  `apiRequest` (`authMode: "session"`, credentials include, no-store) dan
  memparse respons 201 secara ketat sebagai `Note`.
- `updateNote(id, {title, content})` memvalidasi pola id `^[0-9]+$` sebelum
  transport (id lain menjadi 404 generik tanpa request), memanggil
  `PUT /api/v1/notes/{id}`, dan memastikan `Note` hasil respons memiliki id yang
  sama dengan id yang diminta; selain itu error aman 502 `INVALID_RESPONSE`.
- Payload hanya berisi `title` dan `content`; `title` di-trim dan `content`
  disimpan verbatim oleh helper validasi bersama T1. Identitas/ownership tidak
  pernah dikirim dari klien.
- Respons 401 tetap memicu event `session-expired` terpusat dari API client
  sehingga `SessionProvider` membersihkan sesi dan mengarahkan ke login dengan
  `next` path saat ini (termasuk `q`).

## State machine dan controller (`lib/notes/note-editor-state.ts`, `note-editor-controller.ts`)

Fase baca: `guard-check` (edit), `loading`, `ready`, `not-found`, `error`,
`unauthorized`. Fase submit terpisah: `idle | submitting | error | success`.

- Mode create langsung `ready` setelah guard sesi; mode edit `loading` sampai
  `GET /notes/{id}` sukses dan mengisi `initialValues` dari server.
- 404 saat memuat atau menyimpan mengosongkan `note`, `initialValues`, dan
  error sehingga `NoteNotFoundState` generik dipakai tanpa data/aksi mutasi.
- 401 membersihkan seluruh data/error dan mengembalikan outcome `unauthorized`;
  redirect ditangani mekanisme sesi terpusat.
- 5xx/jaringan saat memuat menjadi `ErrorState` dengan `Coba lagi` manual
  (`retryLoad`), tanpa retry otomatis.
- Submit berjalan single-flight. Validasi klien (`prepareNoteSubmission`)
  memblokir nilai tidak valid sebelum request. 400 server dipetakan ke
  `fieldErrors` (`title`/`content`) dan `formError`; 5xx/jaringan menjadi
  `formError` aman. State form tidak di-reset sehingga input pengguna tetap
  utuh dan dapat dikirim ulang secara manual.
- `clearSubmitErrors` dipanggil saat nilai form berubah agar error server lama
  hilang ketika pengguna memperbaiki input.
- Respons sukses mengembalikan `Note` dari server. Navigasi hanya dilakukan
  setelah outcome sukses.

## UI (`components/notes/NoteEditorView.tsx`, `NoteForm.tsx`)

- `NoteForm` dari T1 dipakai untuk create (`Simpan`) dan edit
  (`Simpan perubahan`), dengan `Batal` yang tidak pernah memanggil mutasi.
  Selama submit field/tombol dinonaktifkan dan status `Menyimpan…` diumumkan.
- Fokus error: `NoteForm` memfokuskan field pertama yang error (judul lalu isi)
  atau ringkasan error form-level bila tidak ada error field, baik untuk
  validasi klien maupun 400/5xx server.
- `NoteEditorView` menampilkan skeleton `LoadingState` varian form saat memuat
  data edit, `NoteNotFoundState` generik untuk 404, `ErrorState` untuk kegagalan
  baca, serta form dengan nilai awal server saat siap.
- Semua kontrol memakai target sentuh minimal 44px, focus ring `focus-visible`,
  teks panjang membungkus, dan layout `min-w-0` responsif tanpa lebar piksel
  tetap.

## Navigasi dan revalidasi (`lib/notes/notes-revalidation.ts`)

- `buildNoteCreateHref(q)` dan `buildNoteDetailHref(id, q)` /
  `buildNoteEditHref(id, q)` mempertahankan filter pencarian.
- `completeNoteEditorNavigation({noteId, q, router, navigate})` memanggil
  `revalidateNotesList` (router.refresh + notifikasi in-process ke halaman
  daftar yang ter-mount) lalu `navigate` ke detail memakai id dari respons
  server. `NoteEditorPageContent` memakai `router.replace` untuk navigasi
  setelah sukses dan `router.push` untuk Batal tanpa request.
- `NotesPageContent` yang sudah berlangganan invalidasi memuat ulang daftar
  dengan `q` aktif sehingga filter pencarian tidak hilang.

## Pengujian

- `web/tests/notes-write-api.test.mjs`: adapter `createNote`/`updateNote`,
  method/path/body/credentials, parsing ketat, id tidak valid, 400/404, dan
  event sesi 401.
- `web/tests/note-create-edit.test.mjs`: controller create/edit, submit
  single-flight, validasi klien, 400, 401, 404 generik, 5xx/jaringan tanpa
  retry otomatis, Batal tanpa mutasi, revalidasi dengan q aktif, SSR route terproteksi,
  fokus error, dan audit source tanpa storage/raw fetch.
- `web/tests/notes-detail-ui-acceptance.test.mjs`: suite penerimaan AC-01
  sampai AC-13 Story st-05 yang mencakup alur create/edit bersama detail dan
  delete, termasuk route guard, 400, 401, 404 generik, revalidasi daftar,
  aksesibilitas, storage, dan responsif; pemetaan lengkap ada di
  `web/docs/notes-detail-ui-test-matrix.md`.
- Semua test memakai `node:test`, `react-dom/server`, stub Next.js, dan mock
  `fetch`; tidak ada browser/Playwright/display yang dibutuhkan dan tidak ada
  test browser di `make test`/`make check`.
