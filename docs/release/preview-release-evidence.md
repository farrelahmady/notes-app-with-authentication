# Template Evidence Rilis Preview

Template terversi untuk mencatat hasil build/deploy image dan smoke test
rilis preview pada Story `verifikasi-rilis-preview-dan-smoke-test`.

- Versi template: `preview-release-evidence-v1`
- Referensi langkah: `docs/smoke/README.md` dan `docs/smoke/preview-smoke.mjs` (T2)
- Referensi audit statis: `docs/dockerfile-preview-static-audit.md` (T1)
- Runbook pengisian: `docs/release/preview-release-runbook.md`

## Aturan pengisian

1. Salin template ini menjadi dokumen evidence terpisah untuk setiap eksekusi
   nyata di lingkungan G6/G7 di luar sandbox. Jangan menimpa template default.
2. Seluruh status default pada template adalah `BLOCKED` atau `UNRUN`. Tidak ada
   hasil eksekusi yang boleh diklaim atau diisi dari dalam sandbox.
3. Isi placeholder `<...>` hanya dari eksekusi nyata yang dapat diaudit.
4. Jangan pernah mencatat password, token, cookie, header `Cookie`/`Set-Cookie`,
   connection string berkredensial, atau secret lain di dokumen ini maupun log
   hasil. Tulis ringkasan aman tanpa nilai sensitif.
5. Status hasil langkah diisi mengikuti aturan gate pada runbook setelah
   eksekusi nyata selesai.

## Identitas rilis dan evidence

| Field | Nilai |
| --- | --- |
| ID evidence | `<id-evidence-unik>` |
| Commit yang diuji | `<commit-sha-40-hex>` |
| Versi aplikasi | `<versi-aplikasi-dari-VERSION>` |
| Gate eksekusi | G6/G7 (di luar sandbox) |
| Operator | `<nama-atau-id-operator>` |
| Waktu mulai evidence (UTC) | `<RFC3339-UTC>` |
| Status gate rilis preview | **BLOCKED** |

## Image dan deployment

| Komponen | Image dan tag | Image digest | Status build | Status deploy |
| --- | --- | --- | --- | --- |
| API | `<registry>/<image-api>:<tag>` | `<sha256-digest>` | BLOCKED | BLOCKED |
| Web | `<registry>/<image-web>:<tag>` | `<sha256-digest>` | BLOCKED | BLOCKED |

## Lingkungan preview dan migrasi database

| Field | Nilai |
| --- | --- |
| URL preview (origin) | `<origin-preview-tanpa-path-query-fragment-dan-kredensial>` |
| Waktu deploy (UTC) | `<RFC3339-UTC>` |
| Migrasi database (`migrate up`) | `<ringkasan-aman-hasil-migrasi>` |
| Status migrasi database | BLOCKED |
| Waktu selesai verifikasi (UTC) | `<RFC3339-UTC>` |
| Ringkasan lingkungan | `<ringkasan-aman-tanpa-kredensial>` |

## Langkah persiapan eksekusi

| ID langkah | Langkah | Status default | Timestamp eksekusi (UTC) | Ringkasan hasil aman | Tindak lanjut |
| --- | --- | --- | --- | --- | --- |
| PREP-01 | Build image API (`Dockerfile`) dan Web (`web/Dockerfile`) dari commit yang diuji | BLOCKED | `<RFC3339-UTC>` | `<ringkasan-aman>` | `<tindak-lanjut-atau-tidak-ada>` |
| PREP-02 | Jalankan migrasi database preview dari versi yang diuji | BLOCKED | `<RFC3339-UTC>` | `<ringkasan-aman>` | `<tindak-lanjut-atau-tidak-ada>` |
| PREP-03 | Deploy API dan Web ke lingkungan preview serta tunggu healthcheck siap | BLOCKED | `<RFC3339-UTC>` | `<ringkasan-aman>` | `<tindak-lanjut-atau-tidak-ada>` |

## Langkah smoke test (selaras T2)

ID dan nama langkah mengikuti keluaran `docs/smoke/preview-smoke.mjs`.
Urutan eksekusi skrip: AC-03, AC-04, AC-05, AC-06, AC-08, AC-07.

| ID langkah | Nama langkah T2 | Status default | Timestamp eksekusi (UTC) | Ringkasan hasil aman | Tindak lanjut |
| --- | --- | --- | --- | --- | --- |
| AC-03 | Kesehatan preview `GET /api/v1/health` | UNRUN | `<RFC3339-UTC>` | `<ringkasan-aman>` | `<tindak-lanjut-atau-tidak-ada>` |
| AC-04 | Registrasi, login, envelope, cookie, dan `/auth/me` | UNRUN | `<RFC3339-UTC>` | `<ringkasan-aman>` | `<tindak-lanjut-atau-tidak-ada>` |
| AC-05 | Create, list, detail, update, delete, dan 404 setelah delete | UNRUN | `<RFC3339-UTC>` | `<ringkasan-aman>` | `<tindak-lanjut-atau-tidak-ada>` |
| AC-06 | Pencarian kata kunci positif dan negatif dalam sesi yang sama | UNRUN | `<RFC3339-UTC>` | `<ringkasan-aman>` | `<tindak-lanjut-atau-tidak-ada>` |
| AC-08 | Isolasi IDOR dua pengguna A dan B | UNRUN | `<RFC3339-UTC>` | `<ringkasan-aman>` | `<tindak-lanjut-atau-tidak-ada>` |
| AC-07 | Logout, cookie dihapus, dan replay sesi ditolak 401 | UNRUN | `<RFC3339-UTC>` | `<ringkasan-aman>` | `<tindak-lanjut-atau-tidak-ada>` |

## Temuan eksekusi dan tindak lanjut

Catat temuan baru dari eksekusi preview dengan ID berurutan `EV-F-01`, `EV-F-02`,
dan seterusnya. Deskripsi wajib aman tanpa nilai sensitif.

| ID temuan | Langkah/komponen | Deskripsi aman | Klasifikasi | Tindak lanjut | Status |
| --- | --- | --- | --- | --- | --- |
| `<EV-F-01>` | `<ID-langkah-atau-komponen>` | `<deskripsi-aman-tanpa-secret>` | `<blocker-atau-non-blocker>` | `<tindak-lanjut>` | BLOCKED |

## Rujukan temuan audit statis T1

Tabel ini hanya rujukan dari `docs/dockerfile-preview-static-audit.md`; bukan
klaim hasil eksekusi preview. Nilai kredensial dari F-01 tidak boleh disalin ke
evidence.

| ID audit | Ringkasan temuan | Klasifikasi T1 | Tindak lanjut | Status verifikasi preview |
| --- | --- | --- | --- | --- |
| F-01 | Kredensial PostgreSQL lokal pra-konfigurasi untuk preview; bukan secret produksi dan nilainya tidak disalin. | Non-blocker | Sebelum lingkungan non-lokal/production, suntikkan kredensial dari secret manager/environment terpisah dan jangan menyalin nilai contoh. | UNRUN |
| F-02 | Tidak ada `.dockerignore` di root maupun `web/`. | Non-blocker | Tambahkan `.dockerignore` pada perubahan hardening terpisah. | UNRUN |
| F-03 | Drift dokumentasi env `API_INTERNAL_URL` dan variabel tanpa konsumen runtime. | Non-blocker | Selaraskan `.env.example` pada perubahan dokumentasi terpisah. | UNRUN |
| F-04 | Healthcheck API mencoba `/health` lebih dulu, dengan fallback valid `/api/v1/health`. | Non-blocker | Hapus probe yang tidak terpakai pada perubahan konfigurasi terpisah. | UNRUN |
| F-05 | Versi pnpm belum dipaku lewat `packageManager`. | Non-blocker | Paku versi pnpm pada perubahan toolchain terpisah. | UNRUN |

## Keputusan gate

| Field | Nilai |
| --- | --- |
| Keputusan gate rilis preview | **BLOCKED** |
| Alasan | Belum ada eksekusi build, deploy, migrasi, dan smoke test nyata di G6/G7; sandbox tidak memiliki Docker daemon maupun akses URL preview. |
| Tindak lanjut | Jalankan `docs/release/preview-release-runbook.md` di G6/G7, lalu perbarui seluruh status berdasarkan hasil nyata. |
| Waktu pembaruan terakhir (UTC) | `<RFC3339-UTC>` |
