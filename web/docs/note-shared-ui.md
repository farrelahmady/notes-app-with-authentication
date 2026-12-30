# Komponen dan Helper UI Catatan Bersama

Fondasi bersama untuk alur detail, buat, ubah, dan hapus catatan (Story st-05)
tanpa mengubah endpoint, skema, atau `docs/api/openapi.yaml`. Semua komponen
memakai struktur `web/components/notes/` dan helper di `web/lib/notes/` yang
sudah ada, tanpa dependency baru dan tanpa menyimpan token, sesi, atau isi
catatan di browser storage.

## Validasi form (`lib/notes/note-form-validation.ts`)

- Mengikuti kontrak `NoteWriteRequest` di `docs/api/openapi.yaml`: `title`
  wajib ada, di-trim sebelum disimpan, dan tidak boleh kosong setelah trim;
  `content` wajib berupa string, boleh kosong (`""`), dan tidak di-trim.
- Karakter NUL (`U+0000`) ditolak pada judul maupun isi.
- Tidak ada batas panjang tambahan di klien karena OpenAPI tidak menetapkan
  batas untuk `title`/`content`.
- `prepareNoteSubmission` mengembalikan error field + ringkasan form dan
  `payload: null` untuk nilai tidak valid sehingga komponen tidak pernah
  memanggil `onSubmit` untuk data invalid. `toNoteWritePayload` membentuk
  payload `{ title: trim, content: verbatim }`.
- Atribut `required` native dipasang pada field Judul saja; field Isi memakai
  teks bantuan "Isi boleh kosong dan disimpan apa adanya" agar tidak
  bertentangan dengan kontrak yang mengizinkan isi kosong.

## Komponen (`components/notes/`)

- `NoteForm`: form reusable create/edit dengan label programatik
  (`Judul`, `Isi`), `noValidate` + validasi klien, `aria-invalid` dan
  `aria-describedby` untuk error field, ringkasan error form-level
  (`role="alert"`) di bagian atas, tombol `Simpan` (label dapat diganti,
  misalnya `Simpan perubahan`) dan `Batal`, state pending yang menonaktifkan
  field/tombol serta mengumumkan status `role="status"`, dan single-flight
  guard untuk mencegah submit ganda. Input pengguna tetap utuh saat server
  mengembalikan error karena state form tidak direset.
- `NoteNotFoundState`: satu komponen generik identik untuk semua 404 (tidak
  ada, milik pengguna lain, atau id tidak valid). Hanya berisi pesan
  `Catatan tidak ditemukan`, penjelasan singkat, dan tautan `Kembali ke
  daftar`; tidak menerima/menampilkan data catatan dan tidak menyediakan aksi
  ubah/hapus.
- `ErrorState`: panel `role="alert"` untuk 5xx/jaringan dengan pesan aman,
  aksi opsional `Coba lagi` (operasi baca), dan aksi aman `Kembali` (tombol
  atau tautan). Tidak ada retry otomatis.
- `LoadingState`: skeleton untuk varian `detail` dan `form` dengan
  `role="status"`, `aria-live="polite"`, `aria-busy="true"`; placeholder
  visual `aria-hidden="true"` dan struktur responsif `min-w-0`.
- Semua target sentuh minimal 44px, focus ring `focus-visible`, teks panjang
  membungkus, dan tidak memakai lebar piksel tetap atau `whitespace-nowrap`.

## Pemetaan error (`lib/notes/note-errors.ts`)

`mapNoteError(error, { next? })` mengembalikan union aman:

- `400` -> `validation` dengan `fieldErrors` hanya untuk field yang dikenal
  (`title`, `content`); nama field/ pesan internal lain diabaikan.
- `401` (kode/envelope apa pun) -> `unauthorized` dengan `loginUrl` berisi
  `/login?reason=session&next=<path tersanitasi>`; event `session-expired`
  terpusat dari API client tetap bekerja.
- `404` -> `not-found` dengan pesan generik `Catatan tidak ditemukan.`
- `5xx` -> `server` (`retryable: true`) dengan pesan generik.
- `network`/timeout/`TypeError` -> `network` (`retryable: true`) dengan pesan
  koneksi generik.
- Error tak dikenal -> `unknown` (`retryable: true`) dengan pesan generik.

Pesan mentah server, HTML, stack trace, `details`, dan `requestId` tidak
pernah diteruskan ke UI.

## Revalidasi daftar (`lib/notes/notes-revalidation.ts`)

- `buildNotesListHref(q)` menghasilkan `/notes` atau `/notes?q=...` dengan
  `q` di-trim dan di-encode; `notesListHrefFromSearch` mengambil hanya `q`
  dari query string/`URLSearchParams`.
- `revalidateNotesList({ q, refresh?, router? })` memanggil
  `refresh()`/`router.refresh()`, memberi sinyal `subscribeNotesListInvalidated`
  (in-process, tanpa storage), dan mengembalikan href daftar yang
  mempertahankan `q` untuk navigasi setelah create/update/delete.
- `NotesPageContent` membaca `q` awal dari URL, berlangganan sinyal
  invalidasi, lalu memanggil `controller.refresh()` yang memuat ulang daftar
  dengan `activeQuery`/`input` saat ini sehingga filter pencarian tetap
  dipertahankan.

## Pengujian

- `web/tests/note-form.test.mjs`
- `web/tests/note-state-components.test.mjs`
- `web/tests/note-errors.test.mjs`
- `web/tests/notes-revalidation.test.mjs`
- `web/tests/notes-detail-ui-acceptance.test.mjs` (suite penerimaan AC-01–AC-13
  Story st-05; lihat `web/docs/notes-detail-ui-test-matrix.md`)

Seluruh test memakai `node:test`, `react-dom/server`, dan loader TSX yang
sudah ada; tidak ada browser/Playwright dan tidak ada test browser yang
dimasukkan ke `make test`/`make check`.
