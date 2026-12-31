# Evidence Verifikasi Rilis Preview

Dokumen ini adalah evidence Task `T3-PREVIEW-EVIDENCE`
(`jalankan-verifikasi-image-dan-smoke-test-preview-c`) untuk Story
`verifikasi-rilis-preview-dan-smoke-test` pada Epic `pengerasan-dan-rilis`.

## Ringkasan gate

- Status gate rilis: **GAGAL (BLOCKED)**
- Timestamp evidence: `2026-12-31T01:38:33Z` (rework cycle 1)
- Commit yang diuji: TIDAK ADA — belum ada image preview yang dibangun dan
  di-deploy; commit kandidat yang diaudit: `0c8538b9aecc4b83386e6146ee4dcd9f6692aef4`
- Versi aplikasi: `0.1.0`
- Image/tag preview: TIDAK TERSEDIA — belum ada build/deploy image preview yang dapat diaudit
- URL preview: TIDAK TERSEDIA — akses/konfigurasi preview (`PREVIEW_BASE_URL`) tidak diberikan kepada Task
- Artefak smoke test: `scripts/smoke-preview.mjs` (T2-SMOKE-ARTIFACT, commit `9830554`)
- Audit statis prasyarat: `docs/technical-design/static-audit-dockerfile-dan-konfigurasi-preview.md` (T1-STATIC-AUDIT, commit `76ff281`)

Gate rilis **GAGAL** dan tidak boleh diklaim lulus sampai image preview
dibangun dan di-deploy dari commit yang diuji, seluruh langkah smoke test
dijalankan terhadap URL preview yang berwenang, dan evidence baru dicatat.

## Status siklus rework 1

- Review cycle 1 mencatat blocker `F-GATE-BLOCKED` dengan kode
  `PREVIEW_VERIFICATION_BLOCKED` karena evidence sebelumnya mencatat gate GAGAL
  tanpa hasil eksekusi preview.
- Pada siklus rework ini akses preview diperiksa ulang dari sandbox: variabel
  `PREVIEW_BASE_URL` tidak tersedia, tidak ada identitas image/tag hasil
  build/deploy maupun catatan operator/CI preview, dan tidak ada Docker daemon
  atau socket Docker.
- Sesuai TaskContract, sandbox tidak boleh menjalankan perintah Docker dan
  smoke test tidak boleh dijalankan di sandbox sebagai pengganti lingkungan
  preview. Karena itu verifikasi pass tidak dapat dilakukan di sini.
- Evidence ini tidak diisi dengan URL preview, image/tag, atau status `PASS`
  yang tidak nyata. Gate rilis tetap **GAGAL** dan Story tetap terblokir oleh
  `F-PV-01` sampai operator/CI preview menjalankan tindak lanjut pada bagian
  temuan.

## Dasar dan batas eksekusi

- TaskContract mewajibkan verifikasi image dan smoke test dijalankan pada
  lingkungan preview atau CI preview, bukan di sandbox; sandbox tidak memiliki
  Docker daemon dan dilarang menjalankan perintah Docker.
- Tidak ada akses atau konfigurasi lingkungan preview yang diberikan kepada
  Task ini: tidak ada `PREVIEW_BASE_URL`, image/tag hasil build/deploy, maupun
  catatan operator/CI preview tentang commit yang berjalan.
- Karena itu image tidak dapat dibangun/diverifikasi dan smoke test tidak
  dijalankan di sandbox. Seluruh pemeriksaan Task ini bersifat statis terhadap
  artefak di repositori.
- Tidak ada perintah Docker atau koneksi ke socket Docker yang dijalankan.

## Status langkah smoke test

Ringkasan: 0 langkah lulus, 0 langkah gagal saat eksekusi, dan 15 langkah
belum dijalankan (blocked sebelum eksekusi). Tidak ada langkah yang diklaim
lulus.

| Langkah | Cakupan | Status |
| --- | --- | --- |
| `health` | `GET /health` envelope sukses dan status ok | TIDAK DIJALANKAN (BLOCKED) |
| `register-user-a` | Registrasi pengguna A unik tanpa cookie sesi | TIDAK DIJALANKAN (BLOCKED) |
| `register-user-b` | Registrasi pengguna B unik tanpa cookie sesi | TIDAK DIJALANKAN (BLOCKED) |
| `login-user-a` | Login A dan atribut cookie sesi | TIDAK DIJALANKAN (BLOCKED) |
| `login-user-b` | Login B dan atribut cookie sesi | TIDAK DIJALANKAN (BLOCKED) |
| `protected-auth-me` | Akses `GET /auth/me` dengan sesi A | TIDAK DIJALANKAN (BLOCKED) |
| `notes-create` | Create dua catatan milik A | TIDAK DIJALANKAN (BLOCKED) |
| `notes-list` | List catatan hanya milik A | TIDAK DIJALANKAN (BLOCKED) |
| `notes-detail` | Detail catatan A | TIDAK DIJALANKAN (BLOCKED) |
| `notes-update` | Update catatan A mempertahankan id, pemilik, dan `created_at` | TIDAK DIJALANKAN (BLOCKED) |
| `notes-search` | Pencarian positif dan negatif case-insensitive | TIDAK DIJALANKAN (BLOCKED) |
| `notes-delete` | Delete, 404 setelah delete, dan pembersihan catatan uji | TIDAK DIJALANKAN (BLOCKED) |
| `idor-two-users` | Penolakan 404 lintas pengguna tanpa kebocoran data | TIDAK DIJALANKAN (BLOCKED) |
| `logout-session-replay` | Logout, penghapusan cookie, dan penolakan replay sesi | TIDAK DIJALANKAN (BLOCKED) |
| `cleanup-user-b-session` | Logout pengguna B dan pembersihan sesi uji | TIDAK DIJALANKAN (BLOCKED) |

## Temuan dan tindak lanjut

| ID | Temuan | Tingkat | Tindak lanjut | Status |
| --- | --- | --- | --- | --- |
| F-PV-01 | Lingkungan preview/CI yang berwenang tidak tersedia: tidak ada URL preview, image/tag, atau catatan build/deploy operator/CI. Sandbox tidak memiliki Docker daemon dan TaskContract melarang eksekusi image maupun smoke test di sandbox. | Blocker | Operator/CI preview wajib membangun image dari commit yang diuji, men-deploy-nya, mencatat image/tag dan URL preview, lalu menjalankan seluruh langkah smoke test terhadap URL tersebut dan menghasilkan evidence baru. | Terbuka — gate rilis GAGAL |
| F-PV-02 | Tidak ada eksekusi perintah Docker atau koneksi socket Docker di sandbox; verifikasi Task ini hanya pemeriksaan statis. | Terkendali | Tidak ada. | Tertutup |

Langkah tindak lanjut untuk eksekusi ulang:

1. Operator/CI preview membangun image dari commit yang diuji dan mencatat
   identitas image/tag beserta timestamp build/deploy.
2. Operator/CI preview men-deploy image tersebut, mencatat URL preview, dan
   memastikan commit yang berjalan sama dengan commit yang diuji.
3. Operator/CI preview menjalankan `PREVIEW_BASE_URL="<url preview>"
   node scripts/smoke-preview.mjs` dengan `SMOKE_EXPECT_COOKIE_SECURE` dan
   `SMOKE_TIMEOUT_MS` sesuai konfigurasi preview.
4. Output smoke test yang telah disanitasi dicatat sebagai evidence baru
   dengan run/berkas terpisah, memuat status seluruh 15 langkah.
5. Bila ada satu langkah gagal atau blocker lain, gate rilis tetap GAGAL dan
   temuan beserta tindak lanjutnya wajib dicatat pada evidence baru tersebut.

## Sanitasi evidence

- Evidence hanya memuat metadata commit/versi, nama variabel konfigurasi,
  nama langkah, status, serta temuan dan tindak lanjut.
- Tidak ada nilai password, cookie, token, kredensial, connection string,
  private key, atau secret lain yang ditulis ke dokumen ini.
- Pemindaian statis terhadap evidence untuk pola URL berkredensial, private
  key, token/JWT berisiko tinggi, dan assignment rahasia literal tidak
  menemukan temuan.
- Skrip smoke test tidak dijalankan di sandbox; kredensial sintetis yang
  dibuat skrip hanya hidup di memori saat eksekusi di lingkungan preview.

## Verifikasi yang dijalankan

| Perintah | Hasil |
| --- | --- |
| `node --check scripts/smoke-preview.mjs` | Lulus; sintaks skrip smoke test valid. |
| `cd api && go test -count=1 ./cmd/server` | Lulus; termasuk audit statis evidence preview. |
| `make check` | Lulus; mencakup `make lint`, `make test`, dan `make openapi-check` tanpa Docker, browser, atau akses preview. |
| Pemeriksaan statis ketersediaan preview di sandbox | `PREVIEW_BASE_URL`, identitas image/tag, catatan operator/CI preview, dan socket Docker tidak ditemukan; tidak ada perintah Docker yang dijalankan. |

## Pemetaan acceptance criteria

| Kriteria | Status | Bukti |
| --- | --- | --- |
| Evidence memuat minimal commit/versi, image/tag, URL preview, timestamp, daftar langkah dengan status, serta ringkasan temuan dan tindak lanjut | TERPENUHI SEBAGIAN | Seluruh field wajib terdokumentasi, tetapi nilai image/tag dan URL preview TIDAK TERSEDIA karena blocker F-PV-01 dan bukan diklaim ada. |
| Semua langkah smoke test lulus; jika tidak, gate rilis gagal dan tidak boleh diklaim lulus | TERPENUHI | Tidak ada langkah yang diklaim lulus; gate rilis dinyatakan GAGAL (BLOCKED). |
| Evidence tidak memuat password, cookie, token, atau secret | TERPENUHI | Bagian sanitasi evidence dan audit statis secret scan pada test evidence. |
| Tidak ada Docker daemon atau perintah Docker yang dijalankan di sandbox | TERPENUHI | Seluruh verifikasi hanya membaca file dan menjalankan toolchain Go/Node tanpa Docker. |
| Commit, image/tag, dan URL preview konsisten dengan lingkungan preview yang diuji | TIDAK DAPAT DIBUKTIKAN | Tidak ada lingkungan preview yang dapat diakses; tercatat sebagai blocker F-PV-01 dan gate rilis GAGAL. |

## Batas perubahan

- Tidak ada perubahan pada `Dockerfile`, `web/Dockerfile`,
  `docker-compose.preview.yml`, `Makefile`, `.env.example`, scaffold, lokasi
  lockfile, package manager, protected paths, endpoint, field request/response,
  status code, error behavior, `docs/api/openapi.yaml`, skema database, maupun
  UI.
- Perubahan kumulatif Task T3 pada branch ini mencakup dokumen evidence ini
  dan test audit statis evidence di `api/cmd/server/preview_evidence_audit_test.go`.
  Siklus rework 1 hanya memperbarui dokumen evidence ini dan execution report
  runtime `.peo/runtime/execution-report.json`.
- Tidak ada secret yang ditulis ke repositori, laporan, log, atau file
  `.env.*`.
