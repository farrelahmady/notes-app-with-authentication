# Audit Regresi Akhir Hardening Keamanan dan UI Responsif

Dokumen ini mengonsolidasikan bukti audit Task
`final-regression-verification`/`verifikasi-regresi-lintas-layer-dan-penutupan-temu`
untuk Story `hardening-keamanan-dan-ui-responsif` pada rentang commit
`cb2c470..10b22b30` beserta perubahan penutupan Task ini.

## Hasil verifikasi akhir

Dijalankan dengan PostgreSQL nyata via `DATABASE_URL`, tanpa Docker dan tanpa
browser/Playwright:

| Perintah | Hasil |
| --- | --- |
| `make migrate` | Lulus (`migrate up: no pending migrations`; seluruh migrasi `000001`–`000004` applied). |
| `make lint` | Lulus (`go vet ./...`, `next typegen`, `tsc --noEmit`). |
| `make test` | Lulus: seluruh paket Go termasuk test integrasi PostgreSQL `api/tests`, dan 252 test web (`0` fail, `0` skipped, `0` todo). |
| `make build` | Lulus (`go build ./...`, `next build`; seluruh route dan middleware berhasil dibangun). |
| `make check` | Lulus: lint, test, dan `openapi-check: OK (12 operasi, 12 route)`. |
| `make e2e-test` | Lulus: 12 test E2E lintas-layer (`0` fail, `0` skipped) tanpa browser. |

## Matriks penutupan AC-01 sampai AC-12

| AC | Kriteria hardening | Bukti utama |
| --- | --- | --- |
| AC-01 | Cookie sesi hanya diterbitkan lewat `Set-Cookie` opaque dengan `Path=/`, `HttpOnly`, `SameSite=Lax`, `Max-Age` sesuai TTL, tanpa `Domain`, dan `Secure` hanya sesuai konfigurasi HTTPS/production; register dan respons gagal tidak membuat cookie. | `api/tests/login_integration_test.go` (`TestLoginSuccessCookieSessionAndTokenHashIntegration`, `TestLoginCookieSecureConfigurationIntegration`), `api/internal/auth/cookie.go`, `api/tests/register_integration_test.go`, `api/tests/session_auth_test.go` (clear cookie logout). |
| AC-02 | Token sesi opaque acak minimal 32 byte, database hanya menyimpan digest SHA-256, token tidak pernah masuk body/URL/Web Storage, dan login membuat sesi baru. | `api/tests/login_integration_test.go`, `api/tests/integration_harness_selfcheck_test.go`, `api/internal/auth/session/session.go`, `web/tests/integration-ac12.test.mjs` (source/storage/URL/DOM/log scan), `web/tests/session-expiry.test.mjs`. |
| AC-03 | Seluruh endpoint terproteksi (`/auth/me`, `/auth/session`, `/auth/logout`, CRUD/search `/notes`) menolak cookie absen, kosong, malformed, oversized, unknown, kedaluwarsa, dan sudah logout dengan 401 JSON `UNAUTHENTICATED` identik, `Cache-Control: no-store`, tanpa `Set-Cookie` dan tanpa redirect. | `api/tests/session_middleware_integration_test.go`, `api/tests/session_auth_test.go`, `api/tests/error_contract_test.go` (matriks 9 endpoint × 4 varian sesi), `api/internal/auth/middleware.go`, `api/internal/app/router.go`. |
| AC-04 | Login membuat sesi baru; logout hanya me-revoke sesi aktif milik principal dan mengirim cookie kedaluwarsa dengan atribut sama; replay cookie lama ditolak 401. | `api/tests/session_auth_test.go` (`TestLogoutRevokesOnlyCurrentSessionAndClearsCookieIntegration`, `TestLogoutClearCookieSecureAttributeIntegration`, `TestLogout...`), `api/tests/two_users_session_test.go`, `web/tests/logout.test.mjs`, `web/tests/integration-ac12.test.mjs`. |
| AC-05 | Password disimpan sebagai hash Argon2id dan diverifikasi constant-time; password plaintext, hash, token, cookie, dan header `Authorization` tidak pernah dikembalikan respons atau dicatat log; DTO memakai allowlist dan error validasi tidak menggemakan nilai input. | `api/tests/secret_redaction_integration_test.go`, `api/internal/logging/request_logger_test.go`, `api/internal/auth/password/password_test.go`, `api/internal/auth/validate_test.go`, `api/internal/auth/handler_test.go`, `api/tests/register_integration_test.go`. |
| AC-06 | Seluruh operasi catatan memakai `user_id` dari sesi di klausa SQL; list/search ter-scope pemilik; catatan milik pengguna lain dan catatan tidak ada menghasilkan 404 identik tanpa data/`details`; spoofing body, query, path, dan header identitas tidak mengubah kepemilikan. | `api/tests/idor_cross_user_test.go`, `api/tests/idor_cross_user_search_regression_test.go`, `api/tests/notes_contract_isolation_integration_test.go`, `api/tests/notes_ownership_header_spoofing_integration_test.go`, `api/tests/error_contract_test.go`, `api/internal/notes/repository.go`. |
| AC-07 | Middleware frontend hanya fast-path keberadaan cookie untuk halaman `/notes/**`, tidak pernah me-redirect `/api/v1`, dan validitas sesi otoritatif diverifikasi server layout via `GET /auth/me` dengan `cache: no-store`; placeholder guard tidak merender data catatan. | `web/tests/middleware.test.mjs`, `web/tests/session-guard.test.mjs`, `web/tests/protected-shell.test.mjs`, `web/tests/notes-components.test.mjs`, `web/tests/integration-ac12.test.mjs`, `web/tests/session-guard-logout-hardening.test.mjs`. |
| AC-08 | Semua respons 401 pada mode sesi frontend membersihkan state/cache catatan, meng-unmount konten terproteksi, lalu redirect ke `/login?reason=...`; logout 204/401 membersihkan state lalu kembali login; `/login` menampilkan notice netral; API client memakai `credentials: include`, `cache: no-store`, dan tanpa Web Storage/`document.cookie`/token di DOM. | `web/tests/session-guard-logout-hardening.test.mjs`, `web/tests/logout.test.mjs`, `web/tests/error-ui-integration.test.mjs`, `web/tests/error-ui-pages.test.mjs`, `web/tests/notes-api.test.mjs`, `web/tests/notes-detail-api.test.mjs`, `web/tests/notes-write-api.test.mjs`, `web/tests/integration-ac12.test.mjs`, `web/tests/api-client.test.mjs`. |
| AC-09 | Layout responsif pada viewport `375x667` dan `1280x800` untuk registrasi, login, daftar, detail, buat/edit, pencarian, dan dialog hapus: container fluid, padding responsif, `min-w-0`, `flex-wrap`/stack mobile, tombol full-width mobile, form satu kolom mobile, search `flex-1 min-w-0`, wrapping konten panjang, dialog `max-height` dengan scroll internal, tanpa lebar piksel tetap/`whitespace-nowrap`/`overflow-x:hidden` global. | `web/tests/responsive-a11y-hardening.test.mjs`, `web/tests/responsive-accessibility.test.mjs`, `web/tests/notes-acceptance.test.mjs` (AC-07), `web/tests/notes-detail-ui-acceptance.test.mjs` (AC-13), `web/tests/notes-card-navigation.test.mjs`. |
| AC-10 | Pesan validasi/error tampil in-flow (bukan absolute/fixed) dengan `role="alert"`/`aria-live`, terhubung ke field via `aria-describedby`/`aria-invalid`; target sentuh utama minimal 44px, focus-visible ring, dialog modal accessible dengan focus trap/Esc dan pemulihan fokus. | `web/tests/responsive-a11y-hardening.test.mjs`, `web/tests/responsive-accessibility.test.mjs`, `web/tests/error-message.test.mjs`, `web/tests/auth-components.test.mjs`, `web/tests/note-detail-delete.test.mjs` (dialog/focus trap), `web/tests/notes-detail-ui-acceptance.test.mjs` (AC-11). |
| AC-11 | Format error 400/401/404/409 konsisten di backend dan pesan UI, tidak ada endpoint/field/status baru, tidak ada perubahan skema; `docs/api/openapi.yaml` sesuai implementasi (security scheme cookie, atribut Set-Cookie, 401/404, `Cache-Control: no-store` pada seluruh respons error) dan `make openapi-check` lulus. | `api/tests/error_contract_test.go`, `api/internal/apierror/error_test.go`, `web/tests/error-mapper-contract.test.mjs`, `web/tests/error-mapping.test.mjs`, `web/tests/error-ui-pages.test.mjs`, `docs/api/openapi.yaml`, `make openapi-check` (12 operasi, 12 route). |
| AC-12 | Seluruh test lama dan baru lulus tanpa regresi; tidak ada test di-skip/dihapus/dilemahkan; tidak ada dependency baru; protected paths tidak berubah; execution report final memuat alasan setiap file; verifikasi Docker dicatat sebagai tanggung jawab preview. | Hasil `make migrate/lint/test/build/check/e2e-test` di atas; audit diff protected paths; `.peo/runtime/execution-report.json`; `web/package.json`/`api/go.mod` tidak berubah. |

## Temuan verifikasi dan penutupan

| Temuan | Bukti | Tindakan | Status |
| --- | --- | --- | --- |
| Router fallback 404/405 dan respons panic recovery belum menetapkan `Cache-Control: no-store`, padahal kontrak OpenAPI mendeklarasikan `Cache-Control: no-store` pada respons error (`NotFound`, `InternalServerError`, dan reusable error lainnya). | Inspeksi `api/internal/httpapi/router.go`, `api/internal/httpapi/recovery.go`, dan `api/internal/apierror/error.go`; `assertErrorContract` belum memeriksa header tersebut. | Minimal fix: `apierror.Write` (satu-satunya jalur penulisan error) selalu menyetel `Cache-Control: no-store`; `MethodNotAllowed` di OpenAPI diselaraskan; helper `assertErrorContract` kini memverifikasi header `no-store` pada seluruh matriks error termasuk unknown route, 405, dan panic 500. | Ditutup |
| Atribut cookie sesi, penolakan sesi tidak valid, password/rahasia, otorisasi kepemilikan, guard frontend, responsivitas, dan aksesibilitas | Seluruh test pada matriks AC di atas lulus pada PostgreSQL nyata dan suite frontend. | Tidak ada gap test tersisa; tidak ada test duplikat baru yang ditambahkan. | Ditutup, tanpa temuan terbuka |
| Kecocokan OpenAPI dengan perilaku hardening | `make openapi-check: OK (12 operasi, 12 route)`; deskripsi `cookieAuth`, `SessionCookie`/`ClearSessionCookie`, status 400/401/404/409/500, dan header error sesuai implementasi. | Tidak ada perubahan endpoint/field/status; hanya penambahan deklarasi header `Cache-Control: no-store` pada `MethodNotAllowed` untuk menyelaraskan perilaku terpusat. | Ditutup |
| Perubahan di luar acceptance boundary / protected path / rahasia | Audit `git diff` hanya menyentuh `api/internal/apierror/error.go`, `api/tests/error_contract_test.go`, `docs/api/openapi.yaml`, dokumen audit ini, dan execution report runtime. | Tidak ada file protected, tidak ada dependency/migrasi baru, tidak ada secret ditulis. | Ditutup |

## Audit non-duplikasi dan batas perubahan

- Test baru/berdampak pada Task ini hanya penambahan assertion `Cache-Control:
  no-store` pada helper matriks error yang sudah ada
  (`api/tests/error_contract_test.go`); tidak membuat suite duplikat untuk
  cookie, 401, IDOR, redaksi log, guard frontend, atau responsivitas yang sudah
  tercakup Task sebelumnya.
- Tidak ada perubahan skema/migrasi, endpoint, field request/response, status
  code, dependency (`api/go.mod`, `web/package.json`), atau konfigurasi build.
- Protected paths (`peo.yaml`, `VERSION`, `AGENTS.md`, `api/AGENTS.md`,
  `web/AGENTS.md`, `.env`, `.git/**`, `.peo/**` di luar runtime) tidak diubah.
- Verifikasi viewport `375x667` dan `1280x800` dilakukan melalui audit statis
  kelas/layout dan render SSR test repo tanpa browser/Playwright/display sesuai
  batasan lingkungan container; `make e2e-test` terpisah dari `make test` dan
  `make check`.
- Verifikasi image Docker (`make docker-build`) tidak dijalankan di sandbox
  Task dan tetap menjadi tanggung jawab preview.

## Konvensi reusable

- Semua respons error API wajib melewati `apierror.Write`/`WriteError` sehingga
  envelope JSON, `requestId`, `Content-Type`, dan `Cache-Control: no-store`
  konsisten untuk 400/401/404/405/409/500, termasuk fallback router dan panic
  recovery.
- Test kontrak error memakai helper bersama yang memeriksa envelope, status,
  `Content-Type`, `Cache-Control: no-store`, `requestId`, dan anti-kebocoran;
  perluas helper tersebut untuk aturan kontrak baru alih-alih membuat suite
  duplikat.
- Verifikasi akhir Story harus dijalankan dengan PostgreSQL nyata via
  `DATABASE_URL`; Docker/browser tidak dijalankan di sandbox.
