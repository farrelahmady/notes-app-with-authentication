# Audit Regresi Akhir Story Konsistensi Error 400/401/404/409

Dokumen ini mengonsolidasikan bukti audit Task
`final-regression-audit`/`regresi-akhir-audit-bukti-dan-verifikasi-non-dupli`
atas seluruh perubahan Story `konsistensi-error-400-401-404-409-end-to-end`
(commit `114995a..e25d0b3`). Audit tidak menemukan regresi yang memerlukan
perubahan kode produksi atau kontrak API pada Task ini; satu-satunya perubahan
Task ini adalah dokumentasi audit dan execution report.

## Hasil verifikasi akhir

Dijalankan pada keadaan akhir repo tanpa Docker dan tanpa browser/Playwright:

| Perintah | Hasil |
| --- | --- |
| `make lint` | Lulus (`go vet ./...`, `next typegen`, `tsc --noEmit`). |
| `make test` | Lulus: seluruh paket Go termasuk test integrasi PostgreSQL `api/tests`, dan 248 test web (`0` fail, `0` skipped, `0` todo). |
| `make build` | Lulus: `go build ./...` dan `next build` (semua route berhasil dibangun). |
| `make check` | Lulus: lint, test, dan `openapi-check: OK (12 operasi, 12 route)`. |
| `make e2e-test` | Lulus: 12 test E2E (`error-ui` 5 + `two-users-session` 7), `0` fail/skipped. |

## Audit batas perubahan

- **Protected paths**: `git diff --name-only 114995a..HEAD` tidak memuat
  `peo.yaml`, `VERSION`, `AGENTS.md`, `api/AGENTS.md`, `web/AGENTS.md`, `.env`,
  `.git/**`, maupun `.peo/**`. Tidak ada file protected yang berubah.
- **Skema dan migrasi**: tidak ada perubahan di `api/migrations/`, tidak ada
  file migrasi baru, dan tidak ada DDL runtime baru. Story hanya memakai tabel
  `users`, `sessions`, dan `notes` yang sudah ada.
- **Success envelope dan cookie sesi**: `api/internal/httpapi/response.go`,
  `api/internal/auth/cookie.go`, dan `api/internal/auth/session/session.go`
  tidak berubah dalam rentang Story. Bentuk `{"data":...,"meta":{"requestId":...}}`
  dan atribut cookie sesi tetap sama.
- **Kontrak OpenAPI**: `docs/api/openapi.yaml` memuat skema reusable
  `ErrorResponse` (top-level hanya `error`, `additionalProperties: false`),
  `ErrorBody` (`code`/`message` wajib, `details` map string->string untuk 400,
  `requestId`), enum kode kanonik (`VALIDATION_ERROR`, `UNAUTHENTICATED`,
  `INVALID_CREDENTIALS`, `NOT_FOUND`, `EMAIL_ALREADY_EXISTS`, `INTERNAL_ERROR`,
  `method_not_allowed`), dan response reusable `BadRequest`, `Unauthenticated`,
  `InvalidCredentials`, `NotFound`, `EmailConflict`, `MethodNotAllowed`,
  `InternalServerError`. Status per operasi sesuai matriks Technical Design:
  register 400/409; login 400/401; logout/session 401; list/search 400/401;
  create 400/401; get/update/delete 400/401/404. Seluruh route publik
  terdokumentasi (12 operasi = 12 route).
- **Test tidak dilemahkan/dihapus/di-skip**: tidak ada `.skip`, `.todo`,
  `t.Skip`, atau `SkipNow` pada suite backend maupun frontend. Test lama yang
  berubah hanya diperbarui eksplisit ke kontrak baru (mis. details map
  string->string, pesan kanonik Bahasa Indonesia, ID invalid 400, reason
  `session`, kode `UNAUTHENTICATED`); tidak ada penurunan cakupan assertion.

## Ringkasan temuan dan status

| Sumber | Temuan | Status |
| --- | --- | --- |
| `backend-error-core` | Tidak ada deviasi; paket `api/internal/apierror` menyediakan envelope, constructor, decoder, writer, dan requestId tunggal. | Selesai, tanpa perbaikan lanjutan. |
| `backend-error-rollout` | Handler auth/catatan, middleware sesi, router chi, dan OpenAPI diselaraskan ke `apierror`; test lama yang mengunci details array/pesan Inggris/ID invalid 404 diperbarui eksplisit. | Selesai, terdokumentasi di `error-envelope-rollout.md`. |
| `backend-error-contract-tests` | Matriks endpoint × status 400/401/404/409 terhadap PostgreSQL nyata lulus; tidak ditemukan deviasi handler/OpenAPI. | Selesai, terdokumentasi di `error-contract-tests.md`. |
| `frontend-error-mapping-ui` | Pemetaan terpusat `web/lib/errors.ts` dan `ErrorMessage` terintegrasi; test lama yang mengunci kode `UNAUTHORIZED`, details array, `reason=expired` klien, dan teks 404 lama diperbarui ke kontrak baru. | Selesai, terdokumentasi di `frontend-error-mapping.md`. |
| `frontend-error-ui-tests` | Ditemukan ekspektasi E2E st-02 yang masih memakai pesan lama `"Authentication required"`/`"Note not found"`; diperbaiki ke `"Sesi tidak valid atau telah berakhir."`/`"Data tidak ditemukan."` di `web/tests/e2e/two-users-session.test.mjs`. | Selesai, terdokumentasi di `error-ui-tests.md`. |
| `final-regression-audit` | Verifikasi akhir lint/test/build/check/E2E lulus; tidak ditemukan regresi tersisa dalam cakupan Story. | Ditutup di dokumen ini. |

## Pemetaan acceptance criteria ke bukti

| AC TaskContract | Bukti |
| --- | --- |
| `make lint`, `make test`, `make build`, `make check` lulus | Tabel hasil verifikasi di atas (dijalankan ulang pada keadaan akhir; `openapi-check` 12/12). |
| Tidak ada perubahan skema database atau migrasi baru | Audit diff: `api/migrations/` tidak berubah dan tidak ada DDL runtime baru; suite `api/tests/migration_integration_test.go` dan test skema lulus. |
| Success envelope dan cookie sesi tidak berubah | Audit diff: `response.go`, `cookie.go`, `session.go` tidak berubah; test API/auth dan E2E cookie/sesi lulus. |
| Seluruh temuan deviasi dalam cakupan tercatat dan diperbaiki | Tabel temuan di atas; `error-envelope-rollout.md`, `error-contract-tests.md`, `frontend-error-mapping.md`, `error-ui-tests.md`. |
| Tidak ada test di-skip, dihapus, atau dilemahkan | Pemindaian `.skip`/`.todo`/`t.Skip` bersih; 248 test web + 12 E2E + seluruh test Go lulus; test yang diganti tetap menguji kontrak baru. |
| Bukti non-duplikasi dan pemetaan test ke AC tersedia | Bagian pemetaan tiap task di `error-contract-tests.md`, `frontend-error-mapping.md`, dan `error-ui-tests.md`, diringkas di bawah. |
| OpenAPI final sesuai implementasi dan seluruh kode error terdokumentasi | `docs/api/openapi.yaml` + `make openapi-check` OK (12 operasi, 12 route); matriks status dan enum kode diverifikasi terhadap constant `apierror` dan perilaku router/handler. |

## Daftar test baru dan non-duplikasi

Test baru/berdampak utama dan detail pemetaannya:

- Backend:
  - `api/internal/apierror/*_test.go`: unit test envelope, constructor, writer,
    requestId, dan decoder JSON terpusat.
  - `api/tests/error_contract_test.go`: matriks endpoint × status
    400/401/404/409 terhadap router chi + PostgreSQL nyata, termasuk 401
    identik lintas kondisi sesi, 404 identik untuk catatan tidak ada vs milik
    pengguna lain, 400 details aman, 409 case-insensitive, 405, dan sanitasi
    500.
  - `docs/technical-design/error-contract-tests.md`: pemetaan AC dan daftar
    skenario Epic sebelumnya yang tidak diduplikasi.
- Frontend:
  - `web/tests/error-mapping.test.mjs`, `web/tests/error-mapper-contract.test.mjs`,
    `web/tests/error-message.test.mjs`, `web/tests/error-ui-integration.test.mjs`,
    `web/tests/error-ui-pages.test.mjs`, `web/tests/e2e/error-ui.test.mjs`:
    parser ketat, `mapError` 400/401/404/409/non-envelope, komponen
    `ErrorMessage`, pembersihan state 401, state 404 netral, dan anti-kebocoran
    detail internal di DOM.
  - `docs/technical-design/frontend-error-mapping.md` dan
    `docs/technical-design/error-ui-tests.md`: pemetaan AC dan daftar
    non-duplikasi.

Non-duplikasi terhadap Epic 1–2/st-01/st-02:

- Registrasi sukses, normalisasi email, hashing, login sukses, cookie
  HttpOnly/SameSite, logout, replay cookie, dan expiry lifecycle tetap di suite
  Epic auth/st-02. Test baru hanya memakai fixture tersebut untuk menguji bentuk
  error 400/401/404/409 dan pemetaan UI; sesi expired/revoked untuk contract
  test dibuat langsung via repository.
- CRUD sukses catatan, pencarian fungsional, revalidasi, dialog hapus, dan
  audit UI responsif/aksesibilitas tetap di suite Epic catatan. Test baru fokus
  pada envelope error dan penyajian pesan, tanpa menguji ulang alur sukses.
- Isolasi/IDOR dua pengguna st-01 tidak diulang; test hanya membandingkan
  respons error 404 yang identik antara catatan tidak ada dan milik pengguna
  lain serta memastikan tidak ada data catatan yang dirender.
- Contract test backend 400/401/404/409 tidak diduplikasi di E2E; E2E hanya
  memverifikasi pemetaan dan presentasi UI memakai respons nyata/intersepsi
  deterministik.
- Suite E2E tetap terpisah dari `make test`/`make check` melalui target
  `make e2e-test` (`pnpm --dir web run test:e2e`) dan tidak membutuhkan
  browser/Playwright/display.
