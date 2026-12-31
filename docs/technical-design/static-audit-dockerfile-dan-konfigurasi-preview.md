# Audit Statis Dockerfile dan Konfigurasi Preview

Dokumen ini mencatat hasil audit statis Task `T1-STATIC-AUDIT`
(`audit-statis-dockerfile-dan-konfigurasi-preview`) untuk Story
`verifikasi-rilis-preview-dan-smoke-test` pada Epic `pengerasan-dan-rilis`.
Seluruh pemeriksaan dilakukan secara statis terhadap `Dockerfile`,
`web/Dockerfile`, `docker-compose.preview.yml`, `.env.example`, struktur
`api/`, `web/`, `docs/`, dan `Makefile` tanpa menjalankan Docker daemon,
tanpa perintah Docker, dan tanpa browser/Playwright/display.

## Lingkup dan metode

- Pemeriksaan otomatis ditambahkan sebagai test statis Go di
  `api/cmd/server/preview_config_audit_test.go` dan ikut dijalankan oleh
  `go test ./...` / `make check` tanpa Docker.
- Parse statis Dockerfile (multi-stage, `COPY`, `RUN`, `ENV`, `CMD`), YAML
  Compose, `.env.example`, `web/package.json`, `web/pnpm-lock.yaml`,
  `api/go.mod`, dan `Makefile`.
- Perbandingan setiap path build context terhadap keberadaan file/direktori
  nyata di repositori.
- Pemindaian pola rahasia: private key, token provider/berisiko tinggi, JWT,
  connection string berkredensial, dan assignment literal password/secret/
  token.
- Tidak ada nilai kredensial yang disalin ke laporan ini maupun ke evidence.

## Status acceptance criteria

| Butir | Kriteria yang diaudit | Status | Bukti ringkas |
| --- | --- | --- | --- |
| AC-01 | Path build context, entrypoint/start command, variabel lingkungan wajib preview, dan pemeriksaan tanpa Docker daemon | TERPENUHI | Semua path `COPY`/`go build`/Compose valid; `CMD` API dan web merujuk artefak hasil build; env wajib terdokumentasi; test statis hanya membaca file. |
| AC-02 | Secret scan, tidak ada secret hardcoded, dokumentasi env tanpa nilai rahasia, dan catatan temuan | TERPENUHI dengan catatan non-blocker | Tidak ada private key/token/JWT/secret produksi; kredensial fixture lokal PostgreSQL pada konfigurasi preview lokal terdeteksi dan dicatat sebagai temuan non-blocker tanpa menyalin nilainya. |
| AC-11 | Batas perubahan dan kerahasiaan evidence | TERPENUHI | Tidak ada perubahan Dockerfile, Makefile, `web/Dockerfile`, Compose, `.env.example`, scaffold, lockfile, package manager, atau protected path; tidak ada secret ditulis. |

## Hasil pemeriksaan per area

### 1. Path build context dan Dockerfile

| Area | Pemeriksaan | Hasil |
| --- | --- | --- |
| `Dockerfile` — build | Build context root `.`; `COPY api/ ./api/`; paket build `api/cmd/server` dan `api/cmd/migrate`; `api/go.mod` mendeklarasikan Go 1.25 dan image build `golang:1.25-alpine`. | Valid, semua path ada. |
| `Dockerfile` — runtime | Artefak build `/out/server` dan `/out/migrate` disalin ke `/usr/local/bin/server` dan `/usr/local/bin/migrate`; `COPY api/migrations/ ./migrations/`; `WORKDIR /app`; `ENV MIGRATIONS_DIR=/app/migrations`; `USER peo` ada; `EXPOSE 8080`. | Valid, path dan artefak konsisten. |
| `web/Dockerfile` — build | Build context `./web`; source `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` ada; `pnpm install --frozen-lockfile`; `pnpm build`; dependency `next` terkunci di lockfile. | Valid, semua path ada. |
| `web/Dockerfile` — runtime | `COPY --from=build /app ./`; `CMD` menjalankan `node_modules/next/dist/bin/next start`; `EXPOSE 3000`. | Valid, artefak aplikasi dirujuk. |
| `docker-compose.preview.yml` | Service `db`, `api`, `web`; build context `api` = `.` dengan `Dockerfile` root; build context `web` = `./web` dengan `Dockerfile` di dalamnya; dependency `service_healthy` konsisten. | Valid, semua path ada. |

### 2. Secret scan

| File | Temuan | Tingkat | Tindak lanjut |
| --- | --- | --- | --- |
| `Dockerfile`, `web/Dockerfile` | Tidak ada private key, token, JWT, connection string berkredensial, atau assignment rahasia literal. | Bersih | Tidak ada. |
| `docker-compose.preview.yml`, `.env.example` | Terdeteksi kredensial fixture lokal PostgreSQL untuk service database preview. Nilai tidak disalin ke laporan. Service `db` tidak mempublikasikan port; port `api` dan `web` hanya mengikat `127.0.0.1`; host pada `.env.example` lokal. Tidak ditemukan token/private key/JWT. | Non-blocker untuk preview lokal | Sebelum deployment non-lokal, injeksi kredensial melalui environment/secret manager dan jangan pernah memakai nilai fixture lokal. |

### 3. Dokumentasi variabel lingkungan wajib preview

| Variabel | Pemakai | Wajib/default | Dokumentasi | Status |
| --- | --- | --- | --- | --- |
| `API_PORT` | `api/cmd/server/main.go` | opsional, default `8080` | `.env.example`, service `api` Compose | Terdokumentasi. |
| `DATABASE_URL` | `api/cmd/server/main.go`, `api/cmd/migrate/main.go` | wajib | `.env.example`, service `api` Compose | Terdokumentasi; nilai Compose adalah fixture lokal, bukan secret produksi. |
| `MIGRATIONS_DIR` | `api/cmd/migrate/main.go` | opsional, default `migrations` | `Dockerfile` runtime (`/app/migrations`) | Terdokumentasi. |
| `SESSION_TTL` | `api/internal/config/config.go` | opsional, default `168h` | `.env.example` | Terdokumentasi. |
| `COOKIE_SECURE` | `api/internal/config/config.go` | opsional, default `false` | `.env.example` | Terdokumentasi. |
| `API_INTERNAL_URL` | `web/lib/api/server.ts` | opsional lokal, wajib diarahkan ke `api` pada preview | service `web` Compose, `web/lib/README.md`, komentar `web/next.config.ts` | Terdokumentasi; belum tercantum di `.env.example` (temuan non-blocker). |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | image `postgres:16-alpine` | wajib untuk service `db` | service `db` Compose | Terdokumentasi; nilai password tidak disalin ke laporan. |
| `NEXT_PUBLIC_API_URL`, `WEB_ORIGIN` | tidak lagi dibaca kode aplikasi saat ini | tidak wajib | `.env.example` | Dokumentasi legacy/drift (temuan non-blocker). |

### 4. Entrypoint, start command, dan healthcheck

- Root `Dockerfile` menjalankan `migrate up` sebelum `exec /usr/local/bin/server`;
  kedua binary berasal dari build stage yang sama dan direktori migrasi
  disalin ke path `MIGRATIONS_DIR`.
- `web/Dockerfile` menjalankan binary Next.js dari `node_modules` hasil
  `pnpm install --frozen-lockfile` dan `pnpm build`.
- Healthcheck Compose: `db` memakai `pg_isready`; `api` memeriksa
  `/api/v1/health` yang terdaftar di `api/internal/app/router.go`; `web`
  memeriksa halaman `/` yang ada di `web/app/page.tsx`.
- `api` healthcheck mencoba `/health` terlebih dahulu sebelum
  `/api/v1/health`; `/health` bukan route terdaftar sehingga fallback yang
  berhasil. Ini dicatat sebagai temuan non-blocker.

### 5. Kemandirian dari Docker daemon

- Test statis baru dan seluruh test/lint/check yang dipanggil `make check`
  hanya membaca file dan menjalankan toolchain Go/Node yang sudah ada; tidak
  ada `docker`, `docker compose`, atau koneksi ke Docker socket.
- Target manual `docker-build` di `Makefile` tetap terpisah dan tidak termasuk
  dependency `check`, `test`, `lint`, `openapi-check`, atau `e2e-test`.
- Tidak ada verifikasi pada Task ini yang membutuhkan Docker daemon, browser,
  Playwright, atau display.

## Daftar temuan

| ID | Temuan | Tingkat | Tindak lanjut | Status |
| --- | --- | --- | --- | --- |
| F-01 | Kredensial fixture lokal PostgreSQL tertanam pada konfigurasi preview lokal (`docker-compose.preview.yml`, `.env.example`), hanya mengikat loopback dan service `db` tidak dipublikasikan. | Non-blocker | Wajib externalisasi kredensial untuk deployment non-lokal; nilai tidak disalin ke laporan. | Tercatat, ditutup untuk preview lokal. |
| F-02 | `API_INTERNAL_URL` belum didokumentasikan di `.env.example`, meskipun sudah diset Compose dan dijelaskan di `web/lib/README.md`. | Non-blocker | Tambahkan dokumentasi env lokal pada perubahan dokumentasi berikutnya. | Tercatat. |
| F-03 | `NEXT_PUBLIC_API_URL` dan `WEB_ORIGIN` masih ada di `.env.example` meskipun tidak dibaca kode aplikasi saat ini. | Non-blocker | Bersihkan dokumentasi env legacy pada perubahan berikutnya. | Tercatat. |
| F-04 | `web/package.json` belum menyematkan `packageManager` meskipun `web/Dockerfile` memakai `corepack enable`. | Non-blocker | Pin versi pnpm pada perubahan tooling terpisah (di luar batas Task ini). | Tercatat. |
| F-05 | Healthcheck `api` memeriksa `/health` terlebih dahulu sebelum `/api/v1/health`. | Non-blocker | Sederhanakan langsung ke `/api/v1/health` pada perubahan konfigurasi berikutnya. | Tercatat. |

Tidak ada temuan blocker yang belum selesai. Gate rilis preview untuk lingkup
audit statis ini: **LULUS**. Jika kelak ditemukan blocker, gate rilis wajib
dinyatakan gagal dan dicatat sebelum rilis.

## Batas perubahan

- Tidak ada perubahan pada `Dockerfile`, `web/Dockerfile`, `Makefile`,
  `docker-compose.preview.yml`, `.env.example`, scaffold, lockfile, package
  manager, atau protected paths.
- Tidak ada perubahan endpoint, field request/response, status code, atau error
  behavior sehingga `docs/api/openapi.yaml` tidak berubah; `make openapi-check`
  tetap dijalankan sebagai bagian `make check`.
- Satu-satunya perubahan repositori adalah test audit statis baru, dokumen
  audit ini, dan execution report runtime `.peo/runtime/execution-report.json`.
- Tidak ada secret yang ditulis ke repositori, laporan, log, atau file `.env.*`.

## Verifikasi yang dijalankan

| Perintah | Hasil |
| --- | --- |
| `cd api && go test -count=1 ./cmd/server` | Lulus; test audit statis Dockerfile, Compose preview, env, secret scan, dan kemandirian Docker lulus. |
| `make check` | Lulus; mencakup `make lint`, `make test`, dan `make openapi-check` tanpa Docker daemon. |
