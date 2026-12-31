# Smoke Test Rilis Preview

Skrip terversi `docs/smoke/preview-smoke.mjs` memverifikasi alur utama
aplikasi terhadap base URL preview yang dapat dikonfigurasi. Skrip mengikuti
kontrak `docs/api/openapi.yaml` (base path `/api/v1`, success envelope
`{data, meta.requestId}`, error envelope `{error:{code,message,requestId}}`)
dan tidak membutuhkan dependency, Docker, browser, Playwright, atau display.

## Prasyarat

- Node.js 18 atau lebih baru (memakai `fetch` global dan modul `node:crypto`).
- Origin preview yang melayani endpoint `/api/v1` (origin Web preview melalui
  proxy BFF Next.js, atau origin API jika diekspos langsung).
- Tidak ada nilai rahasia yang perlu disiapkan di repositori. Skrip membuat
  email, password, cookie, dan penanda catatan unik secara acak pada setiap
  eksekusi, lalu menyimpannya hanya di memori proses.

## Konfigurasi lingkungan

| Variabel | Wajib | Keterangan |
| --- | --- | --- |
| `PREVIEW_BASE_URL` | Ya | Origin preview berprotokol `http` atau `https`, tanpa path, query, fragment, atau kredensial. Contoh placeholder: `https://preview.example.com` atau `http://127.0.0.1:3000`. |
| `SMOKE_TIMEOUT_MS` | Tidak | Batas waktu per request dalam milidetik, bilangan bulat `1000`-`120000`; default `15000`. |

Skrip menolak `PREVIEW_BASE_URL` yang kosong, tidak valid, memuat kredensial,
atau memuat path/query/fragment.

## Cara menjalankan

Jalankan dari lingkungan yang memang memiliki akses ke URL preview, bukan dari
sandbox Task:

```sh
PREVIEW_BASE_URL="<origin-preview>" node docs/smoke/preview-smoke.mjs
```

Pemeriksaan sintaks statis tanpa mengeksekusi smoke test:

```sh
node --check docs/smoke/preview-smoke.mjs
```

Exit code: `0` jika seluruh langkah lulus, `1` jika ada langkah gagal, dan `2`
jika konfigurasi tidak valid.

## Cakupan langkah dan pemetaan acceptance criteria

| Langkah | Cakupan | Endpoint `/api/v1` | Assertion utama |
| --- | --- | --- | --- |
| AC-03 | Kesiapan preview | `GET /health` | Status `200`, envelope `data.status="ok"` dan `meta.requestId`. |
| AC-04 | Registrasi dan login pengguna A dan B, akses endpoint terproteksi, atribut cookie | `POST /auth/register`, `POST /auth/login`, `GET /auth/me` | Register `201` tanpa `Set-Cookie`; login `200` dengan tepat satu `Set-Cookie` `session` ber-`Path=/`, `HttpOnly`, `SameSite=Lax`, tanpa `Domain`, `Max-Age` positif, dan `Expires` masa depan; body hanya `id`/`email`; `/auth/me` `200` sesuai sesi; seluruh respons memakai envelope dan `Cache-Control: no-store` sesuai kontrak. |
| AC-05 | Create, list, detail, update, delete catatan dan akses detail setelah delete | `POST /notes`, `GET /notes`, `GET /notes/{id}`, `PUT /notes/{id}`, `DELETE /notes/{id}` | Create `201` (title di-trim, `user_id` dari sesi), list hanya catatan sesi, detail sesuai, update mempertahankan `id`/`user_id`/`created_at`, delete `200` dengan `data.id`, lalu `GET /notes/{id}` menghasilkan `404 NOT_FOUND` envelope standar tanpa data catatan. |
| AC-06 | Pencarian kata kunci unik positif dan negatif dalam sesi yang sama | `GET /notes?q=...` | Kata kunci unik menemukan tepat catatan terkait; kata kunci tidak ada menghasilkan `200` dengan `data: []` tanpa memuat catatan positif. |
| AC-08 | Isolasi IDOR dua pengguna A dan B | `POST /notes` (B), `GET`/`PUT`/`PATCH`/`DELETE /notes/{id}` (A), `GET /notes` (A), `GET /notes/{id}` (B) | B membuat catatan; A mendapat `404 NOT_FOUND` opaque yang identik untuk detail, update, dan delete tanpa `details`, data catatan, atau email B; list A tidak memuat catatan B; catatan B tetap utuh saat dibaca B. |
| AC-07 | Logout dan replay sesi lama | `POST /auth/logout`, `GET /notes`, `GET /auth/me` | Logout `204` body kosong dan cookie penghapus `session` ber-`Path=/`, `HttpOnly`, `SameSite=Lax`, `Max-Age=0`, `Expires` masa lalu, tanpa `Domain`; replay cookie lama dan request tanpa cookie menghasilkan `401 UNAUTHENTICATED` dengan pesan `"Sesi tidak valid atau telah berakhir."` tanpa `details`/data dan envelope konsisten; sesi B tetap aktif. |

Catatan header `X-Request-ID`: nilai `meta.requestId`/`error.requestId` pada
body selalu diwajibkan. Jika origin meneruskan header `X-Request-ID`, nilainya
wajib sama dengan `requestId` body. Proxy BFF Next.js saat ini tidak
meneruskan header tersebut, sehingga pengecekan header bersifat kondisional
agar skrip tetap dapat dijalankan terhadap origin Web preview.

## Pelaporan aman dan data uji

- Setiap langkah mencetak status `PASS`, `FAIL`, atau `SKIP` beserta ringkasan
  akhir; kegagalan hanya memuat alasan aman (status, nama field, atau kode
  error) tanpa body respons mentah.
- Password, token, cookie sesi, dan header cookie tidak pernah ditulis ke
  output, log, atau file. Nilai sensitif yang dibuat saat eksekusi juga
  disaring dari pesan kegagalan.
- Email pengguna memakai pola unik `smoke-<run-id>-<a|b>@example.test`; judul,
  isi, dan kata kunci catatan memakai `<run-id>` unik per eksekusi.
- Karena API tidak menyediakan endpoint hapus pengguna, pengguna uji dan
  sebagian catatan uji unik dapat tertinggal di database preview setelah
  eksekusi; gunakan hanya pada database preview.

## Konvensi reusable

- Smoke test preview adalah artefak verifikasi rilis terpisah dari automated
  test unit/integrasi/E2E dan tidak dijalankan di sandbox Task tanpa akses
  preview.
- Skrip hanya memakai endpoint publik `/api/v1` dan kontrak OpenAPI; jangan
  menambah endpoint bypass khusus smoke test atau menyimpan kredensial di
  repositori.
- Pelaporan langkah wajib memakai allowlist metadata aman dan tidak boleh
  mencetak header `Cookie`, `Set-Cookie`, body autentikasi, password, token,
  atau cookie.
- Untuk memverifikasi preview, boilerplate Docker/Compose tetap menjadi
  tanggung jawab lingkungan preview; skrip ini tidak menjalankan perintah
  Docker dan tidak memerlukan Docker daemon.
