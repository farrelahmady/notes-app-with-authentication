# Contract Test Matriks Endpoint × Status 400/401/404/409

Task `backend-error-contract-tests` melengkapi `api/tests/error_contract_test.go`
sebagai satu berkas contract test terpusat untuk respons error 400/401/404/409
pada router chi dan PostgreSQL nyata via `DATABASE_URL`. Test tidak memakai mock
database, tidak menambah migrasi, dan tidak mengubah skema, cookie, success
envelope, maupun `docs/api/openapi.yaml` (tidak ditemukan deviasi perilaku pada
handler, middleware, router, atau OpenAPI dalam cakupan Story ini).

## Prasyarat dan konvensi

- Setiap test memakai `newStoreTestDB(t)` yang membuat database PostgreSQL
  sementara dari `DATABASE_URL`, menjalankan seluruh migrasi melalui
  `migrate.Up`, dan menghapus database setelah selesai. Tidak ada skip atau
  fallback in-memory.
- Router yang diuji adalah `app.NewRouterWithConfig` dengan middleware request
  ID, recovery JSON, `RequireSession`, handler auth/catatan, dan fallback
  `NotFound`/`MethodNotAllowed` chi.
- Fixture pengguna A/B, cookie sesi, dan catatan dibuat melalui endpoint
  produksi seminimal mungkin hanya agar endpoint terproteksi memiliki ID nyata
  dan pemilik berbeda. Assertion sukses fungsional bukan bagian dari contract
  test ini.
- Respons 401 dan 404 dibandingkan setelah menormalkan hanya `requestId`
  (satu-satunya field yang boleh berbeda); Content-Type, code, message, key
  set, struktur, dan isi details ikut dibandingkan.
- Sesi kedaluwarsa dan sesi sudah logout (revoked) dibuat langsung melalui
  repository untuk menghindari duplikasi lifecycle sesi st-02.

## Assertion envelope terpusat

`assertErrorContract` di `api/tests/error_contract_test.go` memeriksa setiap
respons error:

- status yang diharapkan dan `Content-Type: application/json`;
- body non-kosong dan JSON valid dengan tepat satu key top-level `error`;
- key `error` hanya dari himpunan `code`, `message`, `details`, `requestId`;
- `code` dan `message` non-kosong serta sama dengan konstanta kanonik;
- `details` hanya ada pada 400, wajib non-kosong, berupa map `string -> string`
  dengan key yang diizinkan (`email`, `password`, `title`, `content`, `q`, `id`,
  `body`, `contentType`), dan dilarang pada 401/404/409;
- `requestId` non-kosong, 32 karakter, dan sama dengan header `X-Request-ID`;
- pola terlarang tidak muncul: HTML, goroutine, stack trace/panic/runtime error,
  SQLSTATE/pq/sql, pernyataan SQL, relation/column, PostgreSQL, path file
  `.go`/workspace, alamat internal/localhost/port internal, connection error,
  atau representasi error Go mentah;
- snapshot mengembalikan key set, signature struktur envelope, dan body
  ternormalisasi tanpa `requestId` untuk perbandingan langsung antar-respons.

## Matriks endpoint × status

| Endpoint/operasi | Kondisi | Status/envelope | Bukti di test |
| --- | --- | --- | --- |
| `POST /api/v1/auth/register` | field invalid (`email`, `password`) | 400 `VALIDATION_ERROR`, details aman | bagian "register invalid fields" |
| `POST /api/v1/auth/register` | email duplikat case-insensitive (dua kapital/spasi berbeda) | 409 `EMAIL_ALREADY_EXISTS`; tiga percobaan dibandingkan identik | loop `baseline409` |
| `POST /api/v1/auth/login` | email tidak dikenal vs password salah | 401 `INVALID_CREDENTIALS`; kedua respons dibandingkan identik | `wrongPassword` vs `unknownEmail` |
| Semua endpoint JSON (register, login, create, update PUT/PATCH) | Content-Type salah, body kosong, JSON malformed | 400 `VALIDATION_ERROR` dengan `details.contentType`/`details.body` | matriks decoder JSON |
| `GET/POST /api/v1/auth/me`, `/auth/session`, `/auth/logout`, `/api/v1/notes`, `/api/v1/notes/{id}` (GET/PUT/PATCH/DELETE) | tanpa cookie, cookie asing, sesi kedaluwarsa, sesi sudah logout | 401 `UNAUTHENTICATED`; 9 operasi × 4 kondisi dibandingkan identik | subtest `401 ...` |
| `POST /api/v1/notes`, `PUT/PATCH /api/v1/notes/{id}` | payload invalid (`title` kosong, `content` hilang/NUL) | 400 `VALIDATION_ERROR` details field | matriks create/update invalid |
| `GET /api/v1/notes` | `q` > 100 karakter, UTF-8 invalid, NUL | 400 `VALIDATION_ERROR` details `q` | loop pencarian invalid |
| `GET/PUT/PATCH/DELETE /api/v1/notes/{id}` | format ID invalid | 400 `VALIDATION_ERROR` details hanya `id`, pesan seragam | loop invalid ID |
| `GET/PUT/PATCH/DELETE /api/v1/notes/{id}` | ID valid tidak ada vs milik pengguna lain | 404 `NOT_FOUND` identik (kecuali `requestId`), tanpa details/data catatan | subtest `404 ...` |
| Rute `/api/v1` tidak dikenal (GET/POST) | route tidak terdaftar | 404 `NOT_FOUND` envelope JSON | bagian unknown route |
| Route valid dengan method tidak didukung | DELETE `/api/v1/auth/login` | 405 `method_not_allowed` envelope JSON | bagian method not allowed |
| `GET /api/v1/auth/me` dengan database ditutup | kegagalan internal | 500 `INTERNAL_ERROR` tanpa detail internal | `TestErrorContractInternalErrorSanitizedIntegration` |

Perbandingan langsung yang dilakukan:

- seluruh respons 401 lintas kondisi sesi dan endpoint: code/message/details/key
  set/struktur identik;
- struktur seluruh respons 400 lintas endpoint: `details` selalu objek
  `string -> string` non-kosong dan hanya memakai key yang diizinkan;
- seluruh respons 409 lintas percobaan duplikat: code/message/key set/struktur
  identik tanpa details;
- respons 404 GET/PUT/PATCH/DELETE untuk ID tidak ada dan milik pengguna lain:
  status, code, message, key set, struktur, dan body ternormalisasi identik,
  tanpa data catatan, email, atau details;
- pesan `details.id` seragam untuk semua format ID invalid dan method.

## Daftar test dan pemetaan AC

Nomor AC mengikuti acceptance criteria Story/Kontrak Task untuk cakupan backend
error 400/401/404/409.

| AC | Cakupan | Test/bagian |
| --- | --- | --- |
| AC-01 | Envelope error tunggal, Content-Type JSON, code/message kanonik, requestId | `TestErrorContractMatrixIntegration` + helper `assertErrorContract` |
| AC-02 | 400 `VALIDATION_ERROR` dari validasi field, decoder JSON, query invalid, ID invalid, dengan details map string aman dan struktur konsisten | bagian 400 dan `assertValidationStructuresConsistent` |
| AC-03 | 401 `UNAUTHENTICATED` identik untuk semua kegagalan sesi; 401 `INVALID_CREDENTIALS` identik untuk login gagal | subtest `401 ...` dan bagian invalid credentials |
| AC-04 | 404 `NOT_FOUND` opaque untuk catatan tidak ada vs milik pengguna lain dan rute `/api/v1` tidak dikenal | subtest `404 ...` dan bagian unknown route |
| AC-05 | 409 `EMAIL_ALREADY_EXISTS` case-insensitive identik antar-percobaan | loop `baseline409` |
| AC-06 | Tidak ada detail internal atau data catatan pada body error | helper pola terlarang, marker 404, dan `TestErrorContractInternalErrorSanitizedIntegration` |
| AC-07 | OpenAPI/handler tidak menyimpang dari perilaku yang diuji; `make openapi-check` lulus | verifikasi `make check` dan catatan temuan tanpa deviasi |
| AC-14 | Contract test matriks berjalan terhadap PostgreSQL nyata dan `make lint`/`make test`/`make check` lulus | `TestErrorContractMatrixIntegration`, `TestErrorContractInternalErrorSanitizedIntegration`, perintah verifikasi |

## Skenario Epic sebelumnya yang tidak diduplikasi

- Registrasi sukses dan normalisasi email (Epic auth/registrasi): test ini hanya
  memakai registrasi unik sebagai fixture; tidak menguji kontrak success
  envelope, normalisasi email, atau hashing.
- Login sukses, cookie, dan lifecycle sesi st-02: test ini hanya login untuk
  memperoleh cookie fixture; tidak menguji logout sukses/clear cookie,
  ekspiry/refresh, redirect, atau rotasi sesi. Sesi kedaluwarsa/logout dibuat
  langsung lewat repository untuk menguji bentuk 401.
- CRUD sukses catatan (Epic notes/CRUD): create sukses hanya membuat ID fixture;
  pengecekan akhir detail pemilik adalah post-condition agar request invalid
  tidak mengubah data, bukan suite CRUD sukses.
- Pencarian fungsional (trim, batas 100 valid, hasil, urutan, empty state): test
  ini hanya menguji bentuk 400 untuk `q` invalid.
- Alur IDOR dua pengguna st-01: test ini hanya membandingkan respons error 404
  untuk ID milik pengguna lain vs ID tidak ada sesuai Story; tidak mengulang
  suite isolasi data/pencarian atau verifikasi mutasi lintas pengguna st-01.
- Skenario UI/E2E dan lifecycle redirect sesi berada di suite terpisah dan
  tidak dijalankan di sini.

## Temuan

Tidak ditemukan deviasi 400/401/404/409 pada handler, middleware, router, atau
`docs/api/openapi.yaml` saat contract test dijalankan; tidak ada perubahan kode
produksi atau kontrak API yang diperlukan pada Task ini.
