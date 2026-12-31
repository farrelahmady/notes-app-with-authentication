# Audit Statis Dockerfile dan Konfigurasi Preview

Dokumen ini menyimpan hasil audit statis Task
`T1-STATIC-AUDIT`/`audit-statis-dockerfile-dan-konfigurasi-preview-2` untuk
Story `verifikasi-rilis-preview-dan-smoke-test` pada base commit
`6ea30708f598dcaf37efc723457a37fbb9dd9cea`.

Audit dilakukan hanya dengan pembacaan file, pemeriksaan eksistensi path,
pemindaian pola statis, dan verifikasi repo. Tidak ada `docker build`,
`docker run`, `docker compose`, koneksi socket Docker, akses URL preview,
browser, Playwright, atau display yang dijalankan.

## Kesimpulan gate

- **Gate audit statis: LULUS.**
- **Tidak ada temuan blocker terbuka.**
- Butir AC-02 (a)-(d) seluruhnya memenuhi acceptance boundary dengan catatan
  non-blocker yang terdokumentasi di bagian temuan.
- Laporan ini tidak memuat nilai kredensial, kata sandi, token, cookie sesi,
  maupun secret lain.

## Pemetaan cakupan Story

| AC | Cakupan audit | Status |
| --- | --- | --- |
| AC-01 | Hasil verifikasi release preview disimpan sebagai dokumen audit terversi di repositori tanpa ketergantungan Docker daemon atau akses URL preview. | Terpenuhi oleh dokumen ini dan bukti metode statis di bawah. |
| AC-02 (a)-(d) | Pemeriksaan path build context, secret scan, dokumentasi env wajib, dan entrypoint/start command. | Terpenuhi; rincian per butir di bawah. |
| AC-13 | Tidak ada perubahan pada Dockerfile, konfigurasi preview, Makefile, scaffold, lockfile, package manager, atau protected path; temuan tidak diperbaiki di luar scope Task. | Terpenuhi; hanya dokumen audit ini yang ditambahkan ke repositori. |

## Status per butir AC-02

| Butir | Pemeriksaan | Status | Ringkasan bukti |
| --- | --- | --- | --- |
| (a) | Path build context dan path yang dirujuk Dockerfile/konfigurasi preview | **LULUS** | Seluruh build context dan path sumber yang dirujuk ada di struktur starter `api/`, `web/`, dan `docs/`. |
| (b) | Scan statis secret, kata sandi, token, dan connection string berkredensial | **LULUS dengan catatan non-blocker** | Tidak ada secret produksi, token, private key, atau nilai rahasia nyata. Ditemukan nilai kredensial PostgreSQL lokal pra-konfigurasi untuk preview (F-01). |
| (c) | Dokumentasi variabel lingkungan wajib tanpa nilai rahasia | **LULUS dengan catatan non-blocker** | Semua env yang dibutuhkan runtime API/Web preview terdokumentasi atau disediakan konfigurasi preview; tidak ada nilai rahasia yang diwajibkan. Ada drift dokumentasi `.env.example` (F-03). |
| (d) | Entrypoint/start command merujuk artefak aplikasi yang dihasilkan | **LULUS dengan catatan non-blocker** | `migrate` dan `server` Go dijalankan dari binary hasil build; `next start` dijalankan dari artefak build web. Healthcheck API memakai fallback valid (F-04). |

## (a) Path build context dan path yang dirujuk

### Dockerfile API (`Dockerfile`)

- Build context: `.` (root repositori).
- `COPY api/ ./api/`: direktori `api/` ada.
- `go build ./cmd/server`: `api/cmd/server/main.go` ada.
- `go build ./cmd/migrate`: `api/cmd/migrate/main.go` ada.
- `COPY api/migrations/ ./migrations/`: `api/migrations/` ada, berisi
  `schema_migrations.sql` dan migrasi berurutan `000001`-`000004`.
- `MIGRATIONS_DIR=/app/migrations` cocok dengan tujuan `COPY` migrasi.
- Artefak `/out/server` dan `/out/migrate` adalah hasil build stage dan
  disalin ke `/usr/local/bin/server` serta `/usr/local/bin/migrate`.

### Dockerfile Web (`web/Dockerfile`)

- Build context: `./web`.
- `COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./`: ketiga file ada
  di `web/`.
- `COPY . .`: direktori konteks `web/` ada dan memuat `app/`, `lib/`,
  `components/`, `package.json`, serta konfigurasi Next.js.
- `pnpm build` menghasilkan `.next`; stage runner menyalin seluruh `/app`
  hasil build sehingga `.next`, `package.json`, dan `node_modules` tersedia.
- Start command merujuk `node_modules/next/dist/bin/next`; dependency `next`
  tercantum di `web/package.json` dan terkunci di `web/pnpm-lock.yaml`.

### Konfigurasi preview (`docker-compose.preview.yml`)

- Service `api`: `build.context: .` dan `build.dockerfile: Dockerfile` ada.
- Service `web`: `build.context: ./web` dan `build.dockerfile: Dockerfile`
  ada.
- Service `db`, `api`, dan `web` memakai nama service yang konsisten dengan
  host pada konfigurasi koneksi internal Compose.
- Healthcheck API merujuk `/api/v1/health` yang terdaftar di
  `api/internal/app/router.go`; healthcheck Web merujuk `/` yang dirender
  `web/app/page.tsx`.
- Port API/Web dipublikasikan hanya ke `127.0.0.1` dengan port host dinamis;
  service `db` tidak mempublikasikan port ke host.

Tidak ditemukan path yang hilang atau merujuk artefak di luar struktur
starter.

## (b) Scan statis secret

File yang dipindai: `Dockerfile`, `web/Dockerfile`,
`docker-compose.preview.yml`, dan `.env.example`.

Pola yang dicari: penanda kredensial/secret (`password`, `passwd`, `secret`,
`token`, `api_key`, `private_key`, `bearer`, `credential`), URI koneksi
dengan kredensial inline, serta blok private key.

Hasil:

- Tidak ditemukan private key, token, atau secret produksi yang tertanam.
- Tidak ada file `.env` yang terlacak; `.gitignore` mengecualikan `.env` dan
  `.env.local`.
- Satu-satunya hit adalah kredensial PostgreSQL lokal untuk lingkungan
  preview pada `docker-compose.preview.yml` dan nilai contoh lokal di
  `.env.example`. Keduanya hanya berlaku untuk database preview lokal tanpa
  port host, bukan secret nyata. Detail klasifikasi ada di F-01; nilainya
  tidak disalin ke laporan ini.

## (c) Dokumentasi variabel lingkungan wajib

| Variabel | Konsumen | Kewajiban/default | Dokumentasi | Nilai rahasia |
| --- | --- | --- | --- | --- |
| `DATABASE_URL` | `api/cmd/server/main.go`, `api/cmd/migrate/main.go`, `api/internal/migrate/migrate.go` | Wajib untuk API; proses gagal start jika kosong | `.env.example`; disediakan service `api` di `docker-compose.preview.yml` | Tidak; hanya contoh kredensial lokal preview (F-01) |
| `API_PORT` | `api/cmd/server/main.go` | Opsional, default `8080` | `.env.example`; diset di service `api` Compose | Tidak |
| `MIGRATIONS_DIR` | `api/cmd/migrate/main.go` | Opsional, default `migrations`; image API menyetel `/app/migrations` | `Dockerfile` dan `api/cmd/server/dockerfile_test.go` | Tidak |
| `SESSION_TTL` | `api/internal/config/config.go` | Opsional, default `168h`, harus durasi valid `> 0` | `.env.example` (termasuk komentar batas) | Tidak |
| `COOKIE_SECURE` | `api/internal/config/config.go` | Opsional, default `false`, harus boolean | `.env.example` (termasuk komentar HTTPS/production) | Tidak |
| `API_INTERNAL_URL` | `web/lib/api/server.ts` melalui route handler BFF `web/app/api/v1/[...path]/route.ts` | Opsional, default `http://127.0.0.1:8080`; preview Compose menyetel host service `api` | `web/Dockerfile`, service `web` Compose, `web/lib/README.md`; belum tercantum di `.env.example` (F-03) | Tidak |
| `NEXT_PUBLIC_API_URL` | Tidak ada konsumen runtime yang ditemukan; klien memakai path relatif `/api/v1` melalui BFF | Opsional/no-op untuk runtime saat ini | `.env.example` dan stage build `web/Dockerfile` | Tidak |
| `WEB_ORIGIN` | Tidak ada konsumen di API/Web/preview Compose yang ditemukan | Opsional/no-op untuk runtime saat ini | `.env.example` | Tidak |

Seluruh variabel yang wajib untuk menjalankan preview Compose sudah
disediakan oleh `docker-compose.preview.yml` atau memiliki default aman di
kode/konfigurasi. Tidak ada variabel wajib yang mensyaratkan nilai rahasia
ditulis ke repositori.

## (d) Entrypoint/start command dan artefak aplikasi

### API

- Stage build menghasilkan `/out/server` dari `./cmd/server` dan
  `/out/migrate` dari `./cmd/migrate`.
- Stage runtime menyalin binary ke `/usr/local/bin/server` dan
  `/usr/local/bin/migrate`, menyalin migrasi ke `/app/migrations`, lalu
  menjalankan `migrate up` sebelum `exec /usr/local/bin/server`.
- `MIGRATIONS_DIR=/app/migrations` menunjuk direktori yang berisi
  `schema_migrations.sql` dan seluruh migrasi; test penjaga
  `api/cmd/server/dockerfile_test.go` lulus.
- Container berjalan sebagai user non-root `peo` dan mengekspos port `8080`,
  selaras dengan default `API_PORT` serta target healthcheck Compose.

### Web

- Stage build menjalankan `pnpm build` dan menghasilkan artefak Next.js.
- Stage runner menyalin `/app` dari stage build, menyetel
  `NODE_ENV=production`, berjalan sebagai user non-root `peo`, dan
  mengekspos port `3000`.
- Start command:
  `node node_modules/next/dist/bin/next start -H 0.0.0.0 -p 3000`.
  Path binary dan port sesuai dependency, `EXPOSE 3000`, serta healthcheck
  Web ke `http://127.0.0.1:3000/`.
- Healthcheck Web memakai `fetch` global Node.js 22 untuk memeriksa halaman
  `/` yang ada.

## Daftar temuan

| ID | Lokasi | Temuan | Klasifikasi | Tindak lanjut |
| --- | --- | --- | --- | --- |
| F-01 | `docker-compose.preview.yml`, `.env.example` | Kredensial PostgreSQL lokal tertulis langsung untuk database preview dan nilai contoh lokal, bukan secret produksi. Database tidak dipublikasikan ke host dan port API/Web hanya loopback. | **Non-blocker** | Diterima untuk preview/smoke lokal. Sebelum lingkungan non-lokal/production, suntikkan kredensial dari secret manager/environment terpisah dan jangan menyalin nilai contoh. Tidak diubah pada Task ini karena konfigurasi preview di luar scope perubahan. |
| F-02 | root repositori dan `web/` | Tidak ada `.dockerignore` di root maupun `web/`. Build context dapat membawa `.git` atau artefak lokal (`node_modules`, `.next`) bila ada di workspace; pada checkout bersih path build tetap valid. | **Non-blocker** | Tambahkan `.dockerignore` terpisah pada Story hardening berikutnya. Tidak menghalangi build preview dari checkout bersih. |
| F-03 | `.env.example`, `web/Dockerfile`, `docker-compose.preview.yml` | Drift dokumentasi env: `API_INTERNAL_URL` belum ada di `.env.example` (hanya di Dockerfile, Compose, dan README web) sedangkan `NEXT_PUBLIC_API_URL`/`WEB_ORIGIN` tidak memiliki konsumen runtime saat ini. Image web standalone juga bergantung pada Compose untuk `API_INTERNAL_URL` runtime. | **Non-blocker** | Preview Compose sudah menyetel `API_INTERNAL_URL` ke service `api` dan kode memiliki default lokal; selaraskan `.env.example` pada perubahan dokumentasi terpisah. |
| F-04 | `docker-compose.preview.yml` healthcheck `api` | Healthcheck mencoba `/health` lebih dulu, padahal route yang terdaftar adalah `/api/v1/health`; fallback kedua valid sehingga healthcheck tetap berhasil. | **Non-blocker** | Hapus probe `/health` yang tidak terpakai pada perubahan konfigurasi terpisah. |
| F-05 | `web/package.json` / `web/Dockerfile` | Versi pnpm tidak dipaku lewat field `packageManager`; `corepack enable` dapat memakai versi default Corepack. Lockfile v9 tetap mengunci dependency aplikasi. | **Non-blocker** | Paku versi pnpm pada perubahan toolchain terpisah; tidak mengubah package manager pada Task ini. |

## Tindak lanjut dan gate rilis

- Tidak ada temuan **blocker** terbuka.
- Seluruh temuan F-01 sampai F-05 berklasifikasi **non-blocker** dan
  memiliki tindak lanjut yang tidak diperlukan untuk kelulusan gate preview
  lokal saat ini.
- Karena tidak ada blocker, gate audit statis Story dinyatakan **lulus** dan
  dapat dilanjutkan ke verifikasi preview/smoke di lingkungan yang memiliki
  Docker tanpa mengubah konfigurasi pada Task ini.

## Konvensi reusable

- Audit konfigurasi container dilakukan statis: verifikasi setiap `COPY`,
  build output, env, dan `CMD` terhadap path nyata di repositori sebelum
  menjalankan build/preview.
- Nilai default lokal preview tidak boleh dianggap aman untuk lingkungan
  non-lokal; kredensial non-preview wajib disuntikkan dari luar repositori.
- Setiap env runtime baru wajib dicatat di `.env.example` dan konfigurasi
  preview terkait tanpa menyalin nilai rahasia.
- Temuan yang berada di luar scope Task dicatat sebagai non-blocker beserta
  tindak lanjut, bukan diperbaiki dengan mengubah konfigurasi terlarang.

## Verifikasi repo

- Pemeriksaan statis: pembacaan `Dockerfile`, `web/Dockerfile`,
  `docker-compose.preview.yml`, `.env.example`, `Makefile`, sumber konsumen
  env, dan pengecekan eksistensi path dengan perintah file statis.
- Verifikasi repo yang dijalankan: `make setup`, `make migrate`, lalu
  `make check`.
- Hasil `make check`: **lulus** (`go vet ./...`; seluruh test Go termasuk
  integrasi PostgreSQL; `next typegen` dan `tsc --noEmit`; 252 test web lulus
  tanpa skip/todo; `openapi-check: OK (12 operasi, 12 route)`).
- Tidak ada perintah Docker atau akses jaringan ke URL preview yang
  dijalankan selama audit maupun verifikasi.

## Pernyataan ketiadaan ketergantungan Docker/preview

Seluruh pemeriksaan dalam dokumen ini dapat direproduksi melalui pembacaan
file, pemeriksaan path, scan pola teks, dan test repo tanpa Docker daemon,
tanpa socket Docker, tanpa Docker Compose, tanpa akses URL preview, dan tanpa
browser/Playwright/display. Tidak ada perubahan pada `Dockerfile`,
`web/Dockerfile`, `docker-compose.preview.yml`, `Makefile`, scaffold,
lockfile, package manager, `docs/api/openapi.yaml`, atau protected path;
satu-satunya file repositori yang ditambahkan Task ini adalah dokumen audit
ini.
