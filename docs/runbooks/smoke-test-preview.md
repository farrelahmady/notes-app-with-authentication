# Runbook Smoke Test Preview

Runbook ini menjelaskan cara menjalankan smoke test rilis preview terhadap
endpoint `/api/v1` yang kontraknya mengikuti `docs/api/openapi.yaml`. Artefak
yang dijalankan adalah `scripts/smoke-preview.mjs`: skrip Node.js mandiri tanpa
dependency tambahan, tanpa Docker daemon, tanpa browser, dan tanpa Playwright.

## Prasyarat

- Node.js yang mendukung `fetch` global (Node.js 18 atau lebih baru).
- Akses jaringan ke base URL preview yang menyediakan endpoint `/api/v1`
  (langsung ke API atau melalui origin web yang mem-proxy `/api/v1`).
- Tidak ada database, Docker, atau berkas `.env` yang perlu disiapkan untuk
  menjalankan skrip dari mesin operator.

## Konfigurasi

| Variabel | Wajib | Default | Keterangan |
| --- | --- | --- | --- |
| `PREVIEW_BASE_URL` | Ya | — | Base URL preview, misalnya `https://preview.example.test` atau `http://127.0.0.1:8080`. Skrip menambahkan `/api/v1` bila belum ada di path. URL tidak boleh memuat kredensial, query, atau fragment. |
| `SMOKE_TIMEOUT_MS` | Tidak | `15000` | Batas waktu per request HTTP dalam milidetik (bilangan bulat positif). |
| `SMOKE_EXPECT_COOKIE_SECURE` | Tidak | tidak diperiksa | Isi `true` atau `false` untuk menegakkan keberadaan/ketiadaan atribut `Secure` pada cookie sesi. Atribut `HttpOnly`, `SameSite=Lax`, `Path=/`, dan ketiadaan `Domain` selalu diperiksa. |

Skrip tidak memerlukan kredensial nyata. Setiap eksekusi membuat email
sintetis unik berprefiks `smoke-a-`/`smoke-b-` dan password acak di memori.
Password, nilai cookie, token sesi, dan header sensitif tidak pernah dicetak,
ditulis ke berkas, atau dikirim ke luar request preview.

## Menjalankan

```sh
PREVIEW_BASE_URL="https://preview.example.test" node scripts/smoke-preview.mjs
```

Untuk preview HTTPS yang mengaktifkan `COOKIE_SECURE=true`:

```sh
PREVIEW_BASE_URL="https://preview.example.test" \
SMOKE_EXPECT_COOKIE_SECURE=true \
SMOKE_TIMEOUT_MS=20000 \
node scripts/smoke-preview.mjs
```

Contoh URL langsung ke API lokal tanpa Docker (jika API preview sudah berjalan
di luar sandbox):

```sh
PREVIEW_BASE_URL="http://127.0.0.1:8080" node scripts/smoke-preview.mjs
```

## Cakupan langkah

Setiap langkah mencetak status `PASS`, `FAIL`, atau `SKIP` (fail-fast setelah
kegagalan pertama), diikuti ringkasan jumlah lulus/gagal/dilewati. Exit code
`0` berarti seluruh langkah lulus; exit code `1` berarti ada kegagalan
konfigurasi atau langkah.

| Langkah | Cakupan | Endpoint utama dan pemeriksaan |
| --- | --- | --- |
| `health` | Prasyarat preview | `GET /health`: status 200, envelope `{data, meta.requestId}`, `data.status = "ok"`, `requestId` cocok dengan `X-Request-ID`. |
| `register-user-a`, `register-user-b` | AC-04 registrasi | `POST /auth/register`: 201, envelope sukses, `data` hanya `id` dan email ternormalisasi, tanpa `Set-Cookie`. Email dan password unik per eksekusi. |
| `login-user-a`, `login-user-b` | AC-04 login dan cookie sesi | `POST /auth/login`: 200, envelope sukses, tepat satu `Set-Cookie` bernama `session` dengan `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age` positif, `Expires` di masa depan, tanpa `Domain`; `Secure` opsional sesuai konfigurasi. |
| `protected-auth-me` | AC-04 endpoint terproteksi | `GET /auth/me` dengan cookie sesi A: 200 dan `data` hanya `id` serta email pemilik sesi. |
| `notes-create` | AC-05 create | `POST /notes`: 201, envelope sukses, field `Note` lengkap (`id`, `user_id`, `title`, `content`, `created_at`, `updated_at`), `user_id` milik sesi. Dua catatan dibuat; satu memuat kata kunci unik. |
| `notes-list` | AC-05 list | `GET /notes`: 200, array hanya catatan milik sesi A, tepat dua catatan uji. |
| `notes-detail` | AC-05 detail | `GET /notes/{id}`: 200, isi catatan sama dengan hasil create. |
| `notes-update` | AC-05 update | `PUT /notes/{id}`: 200, `id`, `user_id`, dan `created_at` dipertahankan, `title`/`content` berubah. |
| `notes-search` | AC-06 pencarian | `GET /notes?q=...` pada sesi A: kata kunci unik positif (case-insensitive) mengembalikan tepat catatan yang cocok; kata kunci unik negatif mengembalikan `[]`. |
| `notes-delete` | AC-05 delete dan 404 setelah delete | `DELETE /notes/{id}`: 200 `data` hanya `id`; `GET /notes/{id}` sesudahnya 404 `NOT_FOUND` dengan envelope error konsisten tanpa data catatan. Catatan uji kedua dibersihkan lewat delete. |
| `idor-two-users` | AC-08 IDOR dua pengguna | B membuat catatan; list A tidak memuat catatan B; A mencoba detail, update, dan delete catatan B dan ketiganya menghasilkan 404 `NOT_FOUND` tanpa membocorkan judul, isi, atau email B; B masih melihat catatan yang utuh; catatan B dibersihkan. |
| `logout-session-replay` | AC-07 logout dan replay sesi | `POST /auth/logout` A: 204 tanpa body, `Set-Cookie` penghapus (`session=`, `Max-Age=0`, `Expires` lampau, `HttpOnly`, `SameSite=Lax`, `Path=/`, tanpa `Domain`). Replay cookie lama ke `/auth/me` dan `/notes` ditolak 401 `UNAUTHENTICATED` dengan envelope error konsisten, tanpa data catatan. |
| `cleanup-user-b-session` | Kebersihan sesi uji | `POST /auth/logout` B: 204 dan cookie sesi B terhapus. |

Pemeriksaan envelope mencakup `Content-Type: application/json`,
`Cache-Control: no-store` pada respons auth/notes sesuai kontrak, `meta.requestId`
atau `error.requestId` yang sama dengan header `X-Request-ID`, serta bentuk
error `{"error":{"code","message","requestId"}}` tanpa field tambahan.

## Data uji dan pembersihan

- Run id dibuat dari waktu dan byte acak (`crypto.randomBytes`), sehingga email,
  password, kata kunci pencarian, dan judul catatan unik per eksekusi.
- Password dibuat acak di memori dan tidak pernah ditampilkan. Email uji
  berdomain `.test` dan tidak mewakili pengguna nyata.
- Catatan yang dibuat dihapus kembali melalui endpoint delete pemiliknya. User
  uji tetap tersisa karena API tidak menyediakan endpoint hapus user; operator
  preview dapat membersihkannya secara terpisah berdasarkan prefiks
  `smoke-a-`/`smoke-b-` bila diperlukan.
- Jangan pernah menempelkan password, cookie, token, atau nilai `.env` ke
  laporan/evidence. Output skrip hanya memuat nama langkah, status, durasi, dan
  pesan kegagalan yang aman.

## Pemeriksaan statis tanpa preview

Sintaks skrip dapat diverifikasi tanpa Docker, browser, atau akses jaringan:

```sh
node --check scripts/smoke-preview.mjs
```

Pemeriksaan tambahan yang disarankan sebelum commit:

```sh
grep -nE "docker|playwright" scripts/smoke-preview.mjs
grep -nE "postgres(ql)?://|BEGIN (RSA |EC )?PRIVATE KEY|eyJ[A-Za-z0-9_-]+\." scripts/smoke-preview.mjs
```

Kedua perintah tersebut diharapkan tidak menghasilkan output: skrip tidak
memanggil daemon/browser dan tidak memuat connection string maupun token.

Tidak ada perubahan endpoint, field, status code, error behavior, skema
database, UI, scaffold, tooling dasar, package manager, lockfile, maupun
`docs/api/openapi.yaml` yang diperlukan untuk artefak ini.
