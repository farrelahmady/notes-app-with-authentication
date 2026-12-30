# Unit Test Mapper dan Test UI/E2E Pesan Error

Task `frontend-error-ui-tests` menambahkan bukti otomatis untuk konsistensi
pesan error 400/401/404/409 dan anti-kebocoran data/detail internal pada UI.
Tidak ada framework test baru, tidak ada dependency baru, tidak ada browser/
Playwright/display, dan tidak ada perubahan skema database, migrasi, success
envelope, maupun kontrak API (`docs/api/openapi.yaml` tidak berubah).

## Strategi

- `web/tests/error-mapper-contract.test.mjs`: unit test murni `web/lib/errors.ts`
  dan adapter `web/lib/api/errors.ts` untuk matriks status/kode, details 400,
  fallback non-envelope, status tak dikenal, dan penolakan detail internal.
- `web/tests/error-ui-pages.test.mjs`: test UI deterministik dengan
  `globalThis.fetch` interception, `node:test`, `react-dom/server`, dan
  controller headless yang sama dengan halaman produksi. Meng-assert markup
  aktual (`role="alert"`, `aria-invalid`, teks pesan, state bersih, redirect
  login) serta anti-kebocoran DOM.
- `web/tests/e2e/error-ui.test.mjs`: E2E lintas-layer memakai harness st-02
  (`startE2eHarness` + API Go/Next.js/PostgreSQL nyata) untuk respons 400/401/
  404/409 nyata; transisi 401/non-envelope yang tidak boleh bergantung pada
  lifecycle sesi st-02 disimulasikan lewat intersepsi respons deterministik.
- `web/tests/e2e/two-users-session.test.mjs`: hanya memperbarui ekspektasi
  pesan error envelope ke pesan kanonik Bahasa Indonesia dari backend/OpenAPI.
- `web/package.json`: `test:e2e` menjalankan berkas E2E secara berurutan
  (`--test-concurrency=1`) karena harness st-02 berbagi `DATABASE_URL` dan
  menjalankan migrasi; suite tetap terpisah dari `make test`/`make check`.

## Daftar test baru dan pemetaan AC

Acceptance criteria mengikuti `TaskContract` Story.

| AC | Cakupan | Test |
| --- | --- | --- |
| AC-01 | Unit test mapper mencakup seluruh status dan fallback non-envelope | `mapper 400 VALIDATION_ERROR: details lengkap, tanpa details, body, contentType, dan id`; `mapper 401 INVALID_CREDENTIALS dan UNAUTHENTICATED memetakan pesan serta redirect sesuai konteks`; `mapper 404 NOT_FOUND dan 409 EMAIL_ALREADY_EXISTS memakai pesan kanonik tanpa details`; `mapper fallback non-envelope dan status tak dikenal memakai pesan umum tanpa body mentah`; `mapper menolak detail internal dan tidak menyimpan details non-validasi` |
| AC-02 | Test UI/E2E memverifikasi pesan pada semua halaman alur utama untuk 400/401/404/409 | `halaman login: 400 validasi dan 401 INVALID_CREDENTIALS menampilkan pesan terpetakan`; `halaman registrasi: 400 validasi dan 409 EMAIL_ALREADY_EXISTS menampilkan pesan terpetakan`; `halaman daftar/pencarian: 400 field q mempertahankan input dan membersihkan daftar lama`; `detail dan edit 400 menampilkan pesan validasi aman tanpa metadata atau detail internal`; `detail dan edit 404 identik untuk catatan tidak ada dan milik pengguna lain tanpa metadata`; `E2E error UI: login 400/401 dan registrasi 400/409 memakai respons API nyata`; `E2E error UI: daftar/pencarian 400 nyata dan 401 baca deterministik membersihkan data`; `E2E error UI: detail/edit 404 identik untuk catatan tidak ada dan milik pengguna lain tanpa metadata` |
| AC-03 | Test 401 aksi baca dan tulis memastikan state catatan dibersihkan, redirect login, dan tidak ada data catatan di DOM | `halaman daftar/pencarian: 401 aksi baca membersihkan data, redirect login, dan pesan sesi sama`; `aksi tulis create 401 membersihkan form, redirect login, dan tidak merender data`; `aksi tulis update 401 membersihkan catatan dan input lalu redirect login tanpa data`; `detail dan edit 401 memakai pesan sesi sama, redirect login, dan tidak merender data`; `E2E error UI: daftar/pencarian 400 nyata dan 401 baca deterministik membersihkan data`; `E2E error UI: aksi tulis update 401 membersihkan catatan dan input lalu redirect login` |
| AC-04 | Test memastikan tidak ada detail internal atau JSON mentah yang tampil di DOM | Assertion anti-kebocoran di seluruh test UI/E2E di atas + `mapper menolak detail internal dan tidak menyimpan details non-validasi`; `respons non-envelope dan status tak dikenal menjadi pesan umum tanpa JSON mentah atau detail internal`; `E2E error UI: respons non-envelope deterministik menjadi pesan umum tanpa dump mentah`. Penanda yang diperiksa mencakup stack/panic/goroutine, SQL/SQLSTATE/nama tabel-kolom, path internal/file, kode exception, JSON mentah, dan details non-validasi. |
| AC-05 | Test baru tidak menduplikasi skenario fungsional/IDOR/sesi Epic sebelumnya | Daftar non-duplikasi di bagian bawah dokumen ini |
| AC-06 | `make lint`, `make test`, dan `make check` lulus; tidak ada test di-skip | Seluruh test baru berjalan di `make test` (kecuali E2E yang memang target terpisah `pnpm --dir web run test:e2e`); tidak ada `.skip`/`todo`. Verifikasi: `make lint`, `make test`, `make check`, dan `make e2e-test` lulus. |

## Skenario Epic sebelumnya yang tidak diduplikasi

- **Epic autentikasi/sesi dan st-02**: registrasi sukses, normalisasi email,
  login sukses, cookie HttpOnly/SameSite, logout, replay cookie setelah logout,
  sesi kedaluwarsa via PostgreSQL, dan guard redirect lifecycle tidak diuji
  ulang. Test baru hanya memakai fixture pengguna harness dan menguji kegagalan
  login/registrasi 400/401/409 serta pemetaan pesannya; 401 aksi catatan memakai
  intersepsi respons deterministik, bukan lifecycle logout/expiry.
- **Epic catatan/CRUD dan matriks UI st-05**: create/update/delete sukses,
  pencarian fungsional, revalidasi daftar, dialog hapus, tata letak responsif,
  dan audit aksesibilitas tetap di suite lama. Test baru fokus pada penyajian
  pesan error 400/401/404/409 dan anti-kebocoran DOM.
- **st-01 IDOR dua pengguna**: isolasi data, pencarian lintas pengguna, dan
  penolakan mutasi lintas pengguna tidak diulang. Test 404 detail/edit hanya
  membandingkan presentasi UI yang identik antara catatan tidak ada dan catatan
  pengguna lain, tanpa memverifikasi/mengubah data.
- **Contract test backend 400/401/404/409**: matriks endpoint × status di
  `api/tests/error_contract_test.go` tetap menjadi bukti kontrak backend. Test
  E2E baru memakai respons nyata backend hanya untuk memverifikasi pemetaan dan
  presentasi UI.
- **Test UI lama**: `error-mapping.test.mjs`, `error-message.test.mjs`, dan
  `error-ui-integration.test.mjs` tetap dipertahankan; test baru melengkapi
  pemetaan per halaman, intersepsi deterministik, dan bukti E2E tanpa menghapus
  atau melewati test lama.

## Temuan dan deviasi

- Tidak ditemukan deviasi kode produksi UI dalam cakupan Story: pemetaan
  pesan, pembersihan state 401, redirect login `reason=session`, state 404
  netral, dan anti-kebocoran DOM sudah sesuai kontrak.
- Ditemukan ekspektasi test E2E st-02 yang masih memakai pesan lama
  `"Authentication required"` dan `"Note not found"` padahal backend/OpenAPI
  sudah memakai pesan kanonik `"Sesi tidak valid atau telah berakhir."` dan
  `"Data tidak ditemukan."`. Ekspektasi diperbarui di
  `web/tests/e2e/two-users-session.test.mjs`; tidak ada perubahan perilaku API.
- Tidak ada perubahan `docs/api/openapi.yaml` karena tidak ada perubahan
  endpoint, field, status, atau error behavior.
