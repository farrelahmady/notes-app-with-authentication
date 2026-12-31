# Evidence Gate Verifikasi Sandbox

Dokumen ini adalah evidence Task `T4-SANDBOX-GATE`
(`jalankan-gate-verifikasi-sandbox-dan-audit-perubah`) untuk Story
`verifikasi-rilis-preview-dan-smoke-test` pada Epic `pengerasan-dan-rilis`.

## Ringkasan gate

- Status gate sandbox: **LULUS**
- Timestamp evidence: `2026-12-31T01:29:12Z`
- Commit yang diuji: `314f681a8a939f954fd1cbf78de237563c216196`
- Versi aplikasi: `0.1.0`
- Database: PostgreSQL lokal sandbox melalui variabel `DATABASE_URL` (nilai
  variabel tidak dicatat di evidence ini)
- Docker daemon: tidak tersedia dan tidak digunakan
- Browser/Playwright: tidak tersedia dan tidak dijalankan

Seluruh command gate sandbox diselesaikan tanpa Docker, browser, atau akses
lingkungan preview. Gate preview image dan smoke test terhadap URL preview tetap
mengikuti evidence terpisah
`docs/evidence/preview-release-evidence.md` (status saat ini GAGAL/BLOCKED karena
lingkungan preview tidak tersedia).

## Hasil command verifikasi

| Perintah | Status | Ringkasan hasil |
| --- | --- | --- |
| `make lint` | LULUS | `go vet ./...` lulus; `pnpm lint` (`next typegen && tsc --noEmit`) lulus. |
| `make migrate` | LULUS | Migrasi `000001` sampai `000004` diterapkan ke PostgreSQL sandbox. |
| `make test` | LULUS | Seluruh paket Go lulus (termasuk test integrasi PostgreSQL); 252 test web lulus, 0 gagal. |
| `make build` | LULUS | `go build ./...` lulus; `next build` berhasil mengompilasi dan menghasilkan route aplikasi. |
| `make check` | LULUS | `make lint`, `make test`, dan `openapi-check` lulus; `openapi-check: OK (12 operasi, 12 route)`. |

Catatan urutan eksekusi: `make test` membutuhkan skema PostgreSQL, sehingga
`make migrate` dijalankan sebelum run final `make test` dan `make check`. Run
final seluruh command di atas selesai dengan exit code `0`.

## Audit diff dan batas perubahan

Audit `git diff 6ea3070..314f681` terhadap commit dasar Story sebelum T4
menunjukkan hanya enam file artefak Story:

- `docs/technical-design/static-audit-dockerfile-dan-konfigurasi-preview.md`
- `api/cmd/server/preview_config_audit_test.go`
- `docs/runbooks/smoke-test-preview.md`
- `scripts/smoke-preview.mjs`
- `docs/evidence/preview-release-evidence.md`
- `api/cmd/server/preview_evidence_audit_test.go`

Tidak ada perubahan pada `Dockerfile`, `web/Dockerfile`,
`docker-compose.preview.yml`, `Makefile`, `.env.example`, scaffold/monorepo
starter, package manager, lockfile (`pnpm-lock.yaml`, `go.mod`, `go.sum`), atau
file protected (`peo.yaml`, `VERSION`, `AGENTS.md`, `api/AGENTS.md`,
`web/AGENTS.md`, `.env`, `.git/**`, `.peo/**` di luar runtime).

Perubahan Task T4 ini hanya menambahkan dokumen evidence ini dan
`.peo/runtime/execution-report.json`; keduanya dijelaskan di execution report.
Tidak ada perubahan endpoint, field request/response, status code, error
behavior, atau skema database, sehingga `docs/api/openapi.yaml` tidak berubah.

## Scan ketergantungan Docker

- `scripts/smoke-preview.mjs` tidak memuat pemanggilan `child_process`, Docker,
  Docker socket, testcontainers, atau Playwright; `node --check` lulus.
- Tidak ada command Docker atau koneksi ke Docker daemon yang dijalankan selama
  gate sandbox. Target manual `make docker-build` tidak dijalankan.
- Referensi Docker pada dokumen dan test Story hanya berupa dokumentasi batas
  eksekusi serta pemeriksaan statis terhadap konfigurasi yang ada, bukan
  eksekusi perintah Docker.
- Seluruh verifikasi sandbox hanya menjalankan toolchain Go, Node/pnpm, dan
  PostgreSQL lokal.

## Sanitasi evidence

Dokumen ini hanya memuat metadata commit/versi, nama variabel konfigurasi,
ringkasan hasil command, dan status audit. Tidak ada password, cookie, token,
nilai `DATABASE_URL`, kredensial, private key, atau secret lain yang dicatat.

## Pemetaan acceptance criteria

| Kriteria | Status | Bukti |
| --- | --- | --- |
| `make lint`, `make test`, `make build`, `make check`, dan `make migrate` lulus dengan `DATABASE_URL` | TERPENUHI | Tabel hasil command verifikasi. |
| Tidak ada perubahan pada scaffold, tooling dasar, Dockerfile, Makefile, package manager, lockfile, atau file protected | TERPENUHI | Audit diff Story dan batas perubahan Task T4. |
| Semua file yang berubah dijelaskan di execution report | TERPENUHI | `.peo/runtime/execution-report.json`. |
| Tidak ada ketergantungan Docker daemon di sandbox | TERPENUHI | Bagian scan ketergantungan Docker. |
