# Laporan Gate Verifikasi Sandbox

Laporan gate verifikasi sandbox untuk Story
`verifikasi-rilis-preview-dan-smoke-test`, Task
`T4-STATIC-TEST-GATE`/`tambahkan-audit-statis-otomatis-dan-jalankan-gate`
pada base commit `20beecd2dbf15db0ad1a94b0209f9232b976d7d7`.

Seluruh verifikasi dijalankan di dalam sandbox Task dengan PostgreSQL
ephemeral melalui variabel lingkungan `DATABASE_URL`. Nilai `DATABASE_URL`
tidak dicatat di laporan ini. Sandbox tidak memiliki Docker daemon, akses URL
preview, browser, Playwright, maupun display; verifikasi berjalan tanpa Docker
dan tanpa akses URL preview.

## Ringkasan hasil command gate

| Command | Hasil | Ringkasan bukti |
| --- | --- | --- |
| `make lint` | Lulus | `go vet ./...` pada `api`; `next typegen && tsc --noEmit` pada `web`. |
| `make test` | Lulus | Seluruh test Go termasuk test integrasi PostgreSQL dan audit statis `api/tests/static_audit_test.go`; seluruh test web lulus. |
| `make build` | Lulus | `go build ./...` pada `api`; `next build` pada `web` berhasil membangun seluruh route. |
| `make check` | Lulus | `make lint`, `make test`, dan `make openapi-check` lulus (`openapi-check: OK (12 operasi, 12 route)`). |
| `make migrate` | Lulus | `migrate up: no pending migrations`; seluruh migrasi `000001`-`000004` berstatus applied. |
| `make migrate-status` | Lulus | `latest: 000004 add_session_revocation_and_index applied`. |

## Audit statis otomatis

Audit statis terversi berada di `api/tests/static_audit_test.go` dan dijalankan
melalui mekanisme test yang ada (`make test` / `make check`) tanpa mengubah
`Makefile`. Test hanya membaca file repositori dan tidak melakukan panggilan
jaringan, tidak mengeksekusi smoke test preview, dan tidak mengimpor paket
jaringan atau eksekusi proses.

| Pemeriksaan statis | Cakupan | Hasil |
| --- | --- | --- |
| Kelengkapan artefak Task | Keberadaan dan isi `T1-STATIC-AUDIT`, `T2-SMOKE-SCRIPT`, `T3-EVIDENCE-RUNBOOK`, dan `T4-STATIC-TEST-GATE`. | Lulus |
| Kelengkapan langkah smoke test | Registrasi/login A dan B, CRUD catatan, pencarian positif/negatif, logout dan replay cookie 401, IDOR dua pengguna (GET/PUT/PATCH/DELETE 404 identik), serta endpoint `/auth/me` dan `/health` pada `docs/smoke/preview-smoke.mjs` dan README. | Lulus |
| Scan secret artefak Story | Pola private key, URI berkredensial, bearer token, token cloud/JWT, header cookie bernilai, dan nilai env rahasia pada dokumen `docs/smoke`, `docs/release`, serta audit T1. | Lulus, tidak ada temuan secret |
| Larangan Docker/preview di sandbox | Smoke script tidak memiliki `child_process` atau perintah Docker; laporan gate tidak memiliki command Docker/curl/preview; runbook menempatkan eksekusi preview di G6/G7 di luar sandbox. | Lulus |
| Template evidence default | Semua status default `BLOCKED`/`UNRUN`; tidak ada klaim kelulusan smoke test preview pada `docs/release/preview-release-evidence.md`. | Lulus |
| Isolasi test offline | Import test audit statis diperiksa AST: tanpa `net`, `net/http`, atau `os/exec`. | Lulus |

## Audit perubahan dan artefak Task

| Task | File nyata yang dihasilkan/diubah | Status |
| --- | --- | --- |
| `T1-STATIC-AUDIT` | `docs/dockerfile-preview-static-audit.md` | Ada dan non-kosong |
| `T2-SMOKE-SCRIPT` | `docs/smoke/preview-smoke.mjs`, `docs/smoke/README.md` | Ada dan non-kosong |
| `T3-EVIDENCE-RUNBOOK` | `docs/release/preview-release-evidence.md`, `docs/release/preview-release-runbook.md` | Ada dan non-kosong |
| `T4-STATIC-TEST-GATE` | `api/tests/static_audit_test.go`, `docs/release/sandbox-verification-gate.md` | Ada dan non-kosong |

Audit diff dan `.peo/runtime/execution-report.json`:

- Setiap Task pada Story memiliki minimal satu perubahan file nyata; tidak ada
  Task no-op.
- Seluruh file berubah pada Task ini tercatat di execution report beserta
  alasannya: test audit statis, laporan gate ini, dan execution report itu
  sendiri.
- Protected path tidak berubah: `peo.yaml`, `VERSION`, `AGENTS.md`,
  `api/AGENTS.md`, `web/AGENTS.md`, `.env`, `.git/**`, dan `.peo/**` di luar
  runtime.
- Scaffold/monorepo starter, `Dockerfile`, `web/Dockerfile`,
  `docker-compose.preview.yml`, `Makefile`, definisi command dasar, package
  manager, dan lockfile (`api/go.mod`, `api/go.sum`, `web/package.json`,
  `web/pnpm-lock.yaml`, `web/pnpm-workspace.yaml`) tidak berubah.
- `docs/api/openapi.yaml` tidak berubah karena Task ini tidak mengubah
  endpoint, field, status code, atau perilaku error API; `make openapi-check`
  tetap lulus.

## Konfirmasi batas sandbox dan secret

- Seluruh verifikasi dijalankan tanpa Docker dan tanpa akses URL preview.
  Tidak ada eksekusi perintah Docker/Compose, build image, atau akses URL
  preview di sandbox; verifikasi hanya memakai test/command repo dan
  PostgreSQL lokal melalui `DATABASE_URL`.
- Status smoke test preview: **BLOCKED**. Preview belum dieksekusi karena
  sandbox tidak memiliki Docker daemon maupun akses URL preview; eksekusi
  nyata mengikuti `docs/release/preview-release-runbook.md` di gate G6/G7 di
  luar sandbox. Laporan ini tidak mengklaim kelulusan smoke test preview.
- Tidak ada secret, password, token, cookie, header cookie, atau connection
  string berkredensial yang ditulis ke laporan ini maupun log gate.

## Konvensi reusable

- Audit statis rilis ditambahkan sebagai test Go di area test yang sudah
  dijalankan `make test`/`make check`, bukan dengan mengubah `Makefile`.
- Test audit statis wajib murni membaca file (tanpa jaringan, proses eksternal,
  Docker, atau akses preview) dan memeriksa artefak Story secara eksplisit.
- Laporan gate sandbox selalu memisahkan status verifikasi sandbox dari status
  smoke test preview; eksekusi preview hanya boleh diklaim dari gate G6/G7 di
  luar sandbox.
- Setiap file berubah wajib dicatat di `.peo/runtime/execution-report.json`
  dengan alasan yang dapat diaudit.
