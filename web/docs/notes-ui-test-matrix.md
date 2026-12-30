# Matriks Test UI Halaman `/notes` (AC-01–AC-09)

Dokumen ini memetakan acceptance criteria Story **UI daftar dan pencarian
catatan** ke automated test frontend. Seluruh test berjalan deterministik dengan
`node:test` dan `react-dom/server`; respons API dimock melalui `globalThis.fetch`
atau `fetchNotes` tanpa jaringan nyata, server backend, browser, Playwright,
display, maupun Docker.

## Suite utama

`web/tests/notes-acceptance.test.mjs` berisi sembilan test yang masing-masing
diberi nama sesuai acceptance criteria:

| AC | Perilaku yang diverifikasi | Test utama | Dukungan test lain |
| --- | --- | --- | --- |
| AC-01 | Pemuatan awal `/notes`: guard-check tidak merender catatan, daftar hanya berisi item dari respons `GET /api/v1/notes`, dan respons kosong menjadi state `Belum ada catatan`. | `AC-01 pemuatan awal /notes...` | `notes-api.test.mjs`, `notes-controller.test.mjs`, `notes-components.test.mjs` |
| AC-02 | Pencarian server-side via `q`: trim, `q` kosong tanpa parameter, panjang 1–100 dan tepat 100 diterima (termasuk 100 emoji sebagai Unicode code point tanpa atribut `maxLength` native), paste lebih dari 100 karakter mempertahankan seluruh input, menampilkan validasi inline, dan tidak mengirim request, `Hapus pencarian` memuat ulang tanpa `q`, dan hasil API tidak difilter di client. | `AC-02 pencarian server-side q...` | `notes-api.test.mjs`, `notes-controller.test.mjs`, `notes-components.test.mjs` |
| AC-03 | State loading: `aria-busy`, `role="status"` `Memuat catatan...`/`Mencari catatan...`, skeleton `aria-hidden`, tombol Cari nonaktif, submit ganda diabaikan, dan hanya satu state yang dirender. | `AC-03 loading...` | `notes-controller.test.mjs`, `notes-components.test.mjs` |
| AC-04 | Error non-401 (400/5xx/jaringan): panel `role="alert"`, pesan aman tanpa HTML/stack trace/detail internal, daftar lama dikosongkan, `Coba lagi` mengulang `q` terakhir, dan 400 menyediakan `Ubah pencarian` yang memfokuskan input. | `AC-04 error non-401...` | `notes-controller.test.mjs`, `notes-components.test.mjs`, `notes-card-navigation.test.mjs` |
| AC-05 | 401 membersihkan daftar, query, input, dan error tanpa error generik; event sesi kedaluwarsa memicu redirect login; setelah login ulang data pengguna aktif dimuat kembali dari awal. | `AC-05 401 membersihkan data...` | `notes-controller.test.mjs`, `session-expiry.test.mjs`, `integration-ac12.test.mjs` |
| AC-06 | Navigasi ke detail `/notes/<id>` dan buat `/notes/new` memakai anchor nyata, label aksesibel unik (`Lihat detail: <judul>`), fokusable keyboard dengan focus ring dan target 44px, form pencarian dapat dioperasikan keyboard, serta tidak ada mutasi data (semua request `GET`). | `AC-06 navigasi detail/buat...` | `notes-card-navigation.test.mjs`, `notes-components.test.mjs` |
| AC-07 | Tata letak responsif 360x800 (padding 16px, satu kolom), 768x1024 (padding 24px, dua kolom), dan 1280x800 (padding 32px, tiga kolom, konten terpusat tanpa overflow horizontal), `min-w-0`, wrapping judul panjang, cuplikan tiga baris, dan kontrol minimal 44px. | `AC-07 tata letak responsif...` | `notes-card-navigation.test.mjs`, `responsive-accessibility.test.mjs` |
| AC-08 | Isolasi dua pengguna: guard menolak akses tanpa sesi, pergantian pengguna membatalkan request lama, respons stale pengguna/permintaan lama diabaikan, logout mereset seluruh state, dan tidak ada data catatan di browser storage. | `AC-08 isolasi data dua pengguna...` | `notes-controller.test.mjs`, `protected-shell.test.mjs`, `integration-ac12.test.mjs` |
| AC-09 | State matrix eksklusif (guard-check, loading, list, empty, search-empty, error, unauthorized), semantik satu `h1`, form pencarian berlabel, landmark `Hasil catatan` dengan `aria-live="polite"`, validasi inline `aria-invalid`/`aria-describedby`, dan tidak ada data fixture di kode produksi. | `AC-09 state matrix eksklusif...` | `notes-components.test.mjs`, `notes-card-navigation.test.mjs` |

## Konvensi dan batasan

- Semua test memakai `tests/helpers/tsx-loader.mjs` dan stub Next.js di
  `tests/helpers/stubs/`; tidak ada dependency browser/Playwright yang
  ditambahkan dan tidak ada test browser di `make test`/`make check`.
- Data contoh hanya berada di file test dan tidak boleh muncul di source
  produksi (`app/`, `components/`, `lib/`); AC-09 memindai source produksi untuk
  memastikan fixture test tidak bocor.
- Test memulihkan `globalThis.fetch` dan stub state global di `afterEach` agar
  dapat dijalankan berulang.
- Verifikasi gate repo: `make lint`, `make test`, `make build`, dan
  `make openapi-check` (tidak ada perubahan kontrak API pada Story ini).
