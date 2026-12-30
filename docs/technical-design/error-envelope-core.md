# Backend Error Envelope Core

Task `bangun-paket-error-envelope-backend-terpusat` menyediakan fondasi paket
`api/internal/apierror` untuk seluruh respons error JSON. Task ini tidak mengubah
perilaku endpoint, skema database, migrasi, cookie sesi, success envelope, atau
kontrak OpenAPI; rollout handler, middleware, router, dan OpenAPI dilakukan task
lanjutan.

## Bentuk envelope

Semua error memakai bentuk dengan tepat satu key top-level `error`:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Input tidak valid.",
    "details": {"email": "Email tidak valid."},
    "requestId": "..."
  }
}
```

- `ErrorEnvelope` hanya memiliki field `Error` (`json:"error"`).
- `ErrorBody` berisi `code` dan `message` wajib non-kosong, `details` opsional
  bertipe `map[string]string`, dan `requestId` opsional.
- `details` hanya boleh ada pada 400 `VALIDATION_ERROR`. `Write` menghapus
  `details` untuk status selain 400 walaupun caller mengisinya.

## Kode, pesan, dan constructor kanonik

| Status | Code | Message | Constructor |
| --- | --- | --- | --- |
| 400 | `VALIDATION_ERROR` | `Input tidak valid.` | `Validation(details)` |
| 401 | `UNAUTHENTICATED` | `Sesi tidak valid atau telah berakhir.` | `Unauthenticated()` |
| 401 | `INVALID_CREDENTIALS` | `Email atau password salah.` | `InvalidCredentials()` |
| 404 | `NOT_FOUND` | `Data tidak ditemukan.` | `NotFound()` |
| 409 | `EMAIL_ALREADY_EXISTS` | `Email sudah terdaftar.` | `EmailAlreadyExists()` |

`Validation` menyalin map `details` sehingga caller tidak dapat memutasi
envelope setelah dibuat. Constructor 401/404/409 tidak pernah mengisi `details`.

## Writer JSON

`apierror.Write(w, r, status, envelope)` adalah satu-satunya writer error di
paket ini dan selalu:

- menetapkan `Content-Type: application/json` (menimpa header lain);
- menulis JSON envelope, tidak pernah teks/HTML;
- mengambil `requestId` dari context middleware request ID yang sudah ada;
- menghasilkan request ID 32 karakter hex bila middleware tidak aktif dan
  menuliskannya ke body serta header `X-Request-ID`, sehingga body dan header
  selalu sama.

Supaya writer membaca context middleware lama, `api/internal/httpapi/requestid.go`
mendelegasikan `WithRequestID`, `RequestIDFromContext`, dan generator ID ke
`apierror`. Perilaku `RequestID` middleware `httpapi` tidak berubah dan key
context menjadi satu sumber yang sama.

## Decoder JSON terpusat

`apierror.DecodeJSON(r, dst, opts...)` (alias `DecodeJSONObject`) memvalidasi:

- `Content-Type` harus `application/json`; parameter `charset` diperbolehkan.
  Content-Type salah/tidak ada menghasilkan 400 `VALIDATION_ERROR` dengan
  details key `contentType`.
- Body kosong, JSON malformed, body bukan objek JSON, trailing data, dan body
  terlalu besar menghasilkan 400 `VALIDATION_ERROR` dengan details key `body`.
- Tipe field salah menghasilkan 400 `VALIDATION_ERROR` dengan details key nama
  field yang aman (mis. `email`, `password`) atau `body` bila tidak dapat
  ditentukan.
- Pesan error mentah Go (`json: ...`, tipe Go, struct field) dan nilai input
  tidak pernah dimasukkan ke `details`.

Kebijakan unknown field dapat dikonfigurasi:

- Default `RejectUnknownFields` mempertahankan perilaku decoder auth yang ketat:
  unknown field, perbedaan kapitalisasi key, dan key duplikat ditolak dengan 400
  details `body`.
- `WithIgnoreUnknownFields()` mempertahankan perilaku decoder catatan yang
  sengaja mengabaikan field tak dikenal seperti `id` dan `user_id`.

Batas body default 16 KiB (`DefaultMaxBodyBytes`/`MaxJSONBodyBytes`, sama dengan
batas decoder auth). Gunakan `WithMaxBodyBytes(n)` untuk menyesuaikan; nilai
`<= 0` menonaktifkan batas.

## Pengujian

Unit test paket `api/internal/apierror` mencakup serialisasi envelope tepat satu
key top-level, constructor dan status, pengecualian `details` untuk non-400,
requestId dari context dan fallback, serta decoder untuk Content-Type salah,
body kosong, JSON malformed, tipe field salah, unknown field kedua kebijakan,
batas ukuran body, dan sanitasi pesan error. Test kompatibilitas memastikan
`httpapi.WithRequestID` terbaca oleh `apierror.Write`.

Verifikasi task:

```sh
make lint
cd api && go test -count=1 ./internal/apierror
```
