# Runbook Eksekusi Rilis Preview

Runbook lean untuk Actor/PEO yang menjalankan build/deploy image, migrasi
database, dan smoke test preview pada gate **G6/G7 di luar sandbox**.

- Template evidence: `docs/release/preview-release-evidence.md`
- Artefak smoke test T2: `docs/smoke/README.md`, `docs/smoke/preview-smoke.mjs`
- Rujukan audit statis T1: `docs/dockerfile-preview-static-audit.md`

Sandbox Task tidak memiliki Docker daemon maupun akses URL preview. Jangan
menjalankan Docker atau mengakses URL preview di sandbox, dan jangan mengisi
status hasil eksekusi dari sandbox. Seluruh status pada template default adalah
`BLOCKED`/`UNRUN`; belum ada eksekusi preview yang diklaim oleh Task ini.

## Prasyarat di G6/G7

- Checkout bersih pada commit yang diuji; catat SHA commit dan versi aplikasi
  dari `VERSION` pada template evidence.
- Akses Docker/Compose dan jaringan ke lingkungan preview.
- Database preview tersedia untuk migrasi. Untuk lingkungan non-lokal, suntikkan
  kredensial dari secret manager/environment terpisah; jangan menyalin nilai
  kredensial dari file contoh ke evidence atau log (lihat F-01 pada audit T1).
- Salin `docs/release/preview-release-evidence.md` menjadi dokumen evidence
  eksekusi terpisah. Jangan menimpa template default.

## Urutan eksekusi

Gunakan ID langkah berikut agar selaras dengan template evidence, skrip T2, dan
temuan audit T1.

| ID langkah | Aksi | Bukti aman yang dicatat |
| --- | --- | --- |
| PREP-01 | Build image API dari `Dockerfile` dan Web dari `web/Dockerfile` pada commit yang diuji (mis. `docker compose -f docker-compose.preview.yml build` di lingkungan G6/G7). | Image dan tag, digest, timestamp build, hasil sukses/gagal. |
| PREP-02 | Jalankan migrasi database preview dari versi commit yang sama (`migrate up`; image API juga menjalankannya sebelum server start). | Timestamp, status migrasi, ringkasan aman tanpa connection string. |
| PREP-03 | Deploy API dan Web preview (mis. `docker compose -f docker-compose.preview.yml up -d`), tunggu healthcheck siap, dan catat origin preview. | Image/tag yang berjalan, timestamp deploy, origin preview tanpa path/query/fragment/dan kredensial. |
| AC-03 | Jalankan smoke test; langkah pertama memeriksa `GET /api/v1/health`. | Status langkah, timestamp, ringkasan aman. |
| AC-04 | Registrasi, login, envelope, cookie, dan `/auth/me`. | Status langkah, timestamp, ringkasan aman. |
| AC-05 | Create, list, detail, update, delete, dan 404 setelah delete. | Status langkah, timestamp, ringkasan aman. |
| AC-06 | Pencarian kata kunci positif dan negatif dalam sesi yang sama. | Status langkah, timestamp, ringkasan aman. |
| AC-08 | Isolasi IDOR dua pengguna A dan B. | Status langkah, timestamp, ringkasan aman. |
| AC-07 | Logout, cookie dihapus, dan replay sesi ditolak 401. | Status langkah, timestamp, ringkasan aman. |

## Eksekusi smoke test

Jalankan dari lingkungan G6/G7 yang memiliki akses ke origin preview, bukan dari
sandbox:

```sh
PREVIEW_BASE_URL="<origin-preview>" node docs/smoke/preview-smoke.mjs
```

- `PREVIEW_BASE_URL` wajib berupa origin `http`/`https` tanpa path, query,
  fragment, atau kredensial. Batas waktu opsional `SMOKE_TIMEOUT_MS` bernilai
  `1000`-`120000` (default `15000`).
- Urutan langkah keluaran skrip adalah AC-03, AC-04, AC-05, AC-06, AC-08,
  AC-07. Petakan status setiap langkah ke baris template dengan ID yang sama.
- Exit code `0` berarti seluruh langkah lulus; `1` berarti ada langkah gagal;
  `2` berarti konfigurasi tidak valid.
- Jangan menyalin body respons mentah, header `Cookie`/`Set-Cookie`, password,
  token, atau cookie ke evidence, log, commit, atau lampiran. Cukup catat status
  langkah, timestamp, kode error/alas aman, dan ringkasan tanpa nilai sensitif.
- Skrip membuat pengguna dan catatan uji unik pada database preview dan tidak
  menghapus pengguna; gunakan hanya pada database preview.

## Pengisian status dan aturan gate

- Status `PASS` hanya boleh diisi setelah langkah dieksekusi nyata di G6/G7 dan
  hasilnya berhasil. Jangan mengisi `PASS` dari asumsi, review statis, atau
  eksekusi di sandbox.
- Status langkah mengikuti hasil nyata: `PASS` untuk langkah berhasil, `FAIL`
  untuk langkah gagal, dan `SKIP` bila prasyarat sesi tidak tersedia. Langkah
  wajib yang `SKIP` atau belum dieksekusi tidak memenuhi gate.
- Jika satu langkah gagal (exit code `1`) atau konfigurasi tidak valid (exit code
  `2`), **gate rilis preview gagal**. Perbaiki akar masalah, lalu jalankan ulang
  seluruh urutan eksekusi dan buat evidence baru dengan ID serta timestamp baru.
  Jangan mengubah evidence kegagalan lama menjadi `PASS`.
- Catat setiap temuan baru sebagai `EV-F-xx` dengan klasifikasi
  blocker/non-blocker dan tindak lanjut. Temuan F-01 sampai F-05 dari T1 tetap
  dirujuk pada template; jangan menyalin nilai kredensial F-01.
- Perbarui status gate, timestamp, dan ringkasan aman pada evidence. Gate hanya
  dapat dinyatakan lulus bila seluruh langkah wajib memiliki hasil nyata yang
  berhasil.

## Larangan secret

Jangan menulis password, token, cookie, header `Cookie`/`Set-Cookie`, connection
string berkredensial, atau secret lain ke template, evidence, runbook, log,
dokumentasi, maupun file `.env.*`. Gunakan placeholder `<...>` dan ringkasan
aman; bila ragu, jangan salin nilai tersebut.

## Konvensi reusable

- ID langkah smoke test memakai ID acceptance criteria dari skrip T2; jangan
  membuat ID alternatif yang menyimpang dari keluaran skrip.
- Template evidence dipertahankan default `BLOCKED`/`UNRUN`; hasil eksekusi
  ditulis pada salinan evidence per rilis.
- Kegagalan langkah selalu menggagalkan gate dan memerlukan evidence baru
  setelah perbaikan, bukan sekadar edit status.
- Evidence hanya memuat metadata aman (commit, versi, image/tag/digest,
  timestamp, status, ringkasan) tanpa data autentikasi atau secret.
