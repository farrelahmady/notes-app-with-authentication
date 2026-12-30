# Matriks Test UI Detail, Buat, Ubah, dan Hapus Catatan (AC-01–AC-13)

Dokumen ini memetakan detailed acceptance criteria Story **UI detail, buat,
ubah, dan hapus catatan** (st-05) ke automated test frontend. Seluruh test
berjalan deterministik dengan `node:test`, `react-dom/server`, loader
TypeScript/TSX yang sudah ada, dan mock `globalThis.fetch`; tidak memerlukan
jaringan, server backend, browser, Playwright, display, maupun Docker.

## Suite utama

`web/tests/notes-detail-ui-acceptance.test.mjs` berisi tiga belas test yang
masing-masing diberi nama sesuai acceptance criteria AC-01 sampai AC-13:

| AC | Perilaku yang diverifikasi | Test utama | Dukungan test lain |
| --- | --- | --- | --- |
| AC-01 | Route `/notes/new`, `/notes/[id]`, dan `/notes/[id]/edit` berada di bawah middleware `/notes/:path*`; tanpa sesi diarahkan ke login dengan `reason=session_required` dan `next` tersanitasi; SSR tidak memanggil backend dan tidak merender data catatan; `SessionProvider` tidak merender konten tanpa user. | `AC-01 route detail/buat/ubah terproteksi...` | `middleware.test.mjs`, `protected-shell.test.mjs`, `note-detail-delete.test.mjs`, `note-create-edit.test.mjs` |
| AC-02 | Halaman detail memakai `GET /api/v1/notes/{id}` terautentikasi, menampilkan skeleton `LoadingState` sebelum respons, lalu judul, isi, `Dibuat`/`Diperbarui` dari timestamp server, aksi `Ubah`/`Hapus`, tautan kembali, serta mempertahankan `q`. | `AC-02 detail memuat data server...` | `notes-detail-api.test.mjs`, `note-state-components.test.mjs` |
| AC-03 | Halaman buat menampilkan form awal berlabel, validasi klien memblokir submit invalid tanpa request, `Batal` tidak memicu mutasi, `POST /api/v1/notes` mengirim `title` hasil trim dan `content` verbatim, respons 201 memakai id server, lalu daftar direvalidasi dengan `q` aktif sebelum navigasi ke detail. | `AC-03 buat catatan...` | `notes-write-api.test.mjs`, `note-form.test.mjs`, `notes-revalidation.test.mjs` |
| AC-04 | Halaman ubah memuat data awal via `GET /api/v1/notes/{id}` dan menampilkan skeleton sebelum form siap, form terisi nilai server, `PUT /api/v1/notes/{id}` mengirim payload tulis, `Batal` tidak mengubah data/mengirim mutasi, dan sukses merevalidasi daftar dengan `q` lalu navigasi ke detail. | `AC-04 ubah catatan...` | `notes-write-api.test.mjs`, `note-create-edit.test.mjs` |
| AC-05 | Dialog hapus memiliki `role="dialog"`, `aria-modal`, `aria-labelledby`/`aria-describedby`, fokus awal `Batal`, focus trap Tab/Shift+Tab, `Escape`/`Batal` menutup tanpa `DELETE`, fokus kembali ke tombol pemicu, single-flight, status `Menghapus…` dengan tombol nonaktif, dan `DELETE` sukses merevalidasi daftar dengan `q` lalu `replace` ke `/notes?q=...`. | `AC-05 hapus catatan...` | `note-detail-delete.test.mjs`, `notes-detail-api.test.mjs` |
| AC-06 | Validasi 400 server pada create dan update dipetakan ke error field `title`/`content` dan ringkasan form aman, field asing/detail internal tidak diteruskan, input pengguna tetap utuh, fokus jatuh ke field error pertama lalu ringkasan form, dan `aria-invalid`/`aria-describedby` menunjuk id error yang ada. | `AC-06 validasi 400 server create/edit...` | `note-errors.test.mjs`, `note-form.test.mjs`, `note-create-edit.test.mjs` |
| AC-07 | Respons 401 pada detail, create, edit (muat maupun simpan), dan delete membersihkan data/form, memicu event sesi kedaluwarsa terpusat, redirect login tepat sekali dengan `reason=session_expired` dan `next` path saat ini termasuk `q`, serta `next` berbahaya tetap tersanitasi. | `AC-07 401 pada detail/buat/ubah/hapus...` | `session-expiry.test.mjs`, `integration-ac12.test.mjs`, `notes-detail-api.test.mjs` |
| AC-08 | 404 untuk catatan tidak ada, catatan milik pengguna lain, update/delete 404, dan id tidak valid memakai satu state generik `Catatan tidak ditemukan` yang identik tanpa judul/isi/pemilik/timestamp/detail server dan tanpa aksi `Ubah`/`Hapus` atau form; id tidak valid ditolak tanpa request. | `AC-08 404 generik...` | `notes-detail-api.test.mjs`, `note-state-components.test.mjs` |
| AC-09 | Error 5xx/jaringan pada detail, edit, create, dan delete menampilkan pesan aman tanpa HTML/stack trace/detail internal, tidak retry otomatis, menyediakan `Coba lagi` manual untuk operasi baca, mempertahankan input pengguna pada operasi tulis, dan menampilkan error delete di dalam dialog tanpa menganggap catatan terhapus. | `AC-09 error 5xx/jaringan...` | `note-errors.test.mjs`, `note-detail-delete.test.mjs`, `note-create-edit.test.mjs` |
| AC-10 | Setelah create, update, dan delete sukses, `router.refresh` dan sinyal revalidasi in-process dijalankan, controller daftar ter-mount memuat ulang data terbaru dengan `q` aktif tanpa menghapus filter, dan href navigasi tetap mempertahankan `q`. | `AC-10 revalidasi daftar...` | `notes-revalidation.test.mjs`, `notes-controller.test.mjs` |
| AC-11 | Audit aksesibilitas dasar: label programatik `Judul`/`Isi`, `required` sesuai kontrak, `aria-invalid`/`aria-describedby` menunjuk id ada, ringkasan error `role="alert"`/`aria-live="assertive"`, status loading/pending `role="status"`/`aria-live="polite"`, `aria-busy`, heading tunggal, dialog modal dengan label/deskripsi, serta focus management/focus trap sesuai source. | `AC-11 aksesibilitas dasar...` | `note-form.test.mjs`, `note-state-components.test.mjs`, `responsive-accessibility.test.mjs` |
| AC-12 | Audit sumber dan runtime membuktikan tidak ada `localStorage`/`sessionStorage`/`document.cookie` untuk token, sesi, atau isi catatan; tidak ada log/window.location; hanya `lib/api/client.ts` dan `lib/api/server.ts` yang memanggil fetch; seluruh alur catatan berjalan dengan getter storage yang melempar error dan request tidak membawa token di URL/header. | `AC-12 tidak ada token/sesi/isi catatan...` | `notes-components.test.mjs`, `notes-detail-api.test.mjs`, `notes-write-api.test.mjs` |
| AC-13 | Tata letak responsif 320px hingga desktop: konten tidak overflow horizontal, `min-w-0`/`break-words`/`[overflow-wrap:anywhere]`, aksi menumpuk pada viewport sempit lalu `sm:flex-row`, dialog `w-full max-w-md` dengan overlay `p-4 overflow-y-auto`, target sentuh kontrol minimal 44px dengan focus ring, tanpa `whitespace-nowrap` atau lebar piksel tetap. | `AC-13 responsif dasar 320px-desktop...` | `notes-card-navigation.test.mjs`, `responsive-accessibility.test.mjs` |

## Konvensi dan batasan

- Semua test memakai test harness yang sudah ada (`tests/helpers/tsx-loader.mjs`
  dan stub Next.js di `tests/helpers/stubs/`); tidak ada dependency baru, tidak
  ada Playwright/browser, dan tidak ada test browser di `make test`/`make check`.
- Test tidak mengubah kontrak API (`docs/api/openapi.yaml`) dan hanya menguji
  perilaku UI terhadap endpoint `GET/POST/PUT/DELETE /api/v1/notes` yang sudah
  ada.
- Test memulihkan `globalThis.fetch`, stub navigasi/headers Next.js, dan
  descriptor `localStorage`/`sessionStorage` di `afterEach`/`finally` agar dapat
  dijalankan berulang secara deterministik.
- Verifikasi gate repo: `make lint`, `make test`, `make check`, dan
  `make openapi-check` (tidak ada perubahan kontrak API pada Story ini).
