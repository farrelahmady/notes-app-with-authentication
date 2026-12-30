# Auth Security Primitives

Task T-01 menyediakan komponen reusable untuk registrasi dan login tanpa
mendaftarkan endpoint atau mengubah skema database.

## Paket

- `api/internal/auth`: normalisasi email (`TrimSpace` lalu lowercase), validasi
  email maksimal 254 byte, dan validasi password 8–1024 code point Unicode
  dengan batas 4096 byte tanpa trim. Error validasi memakai amplop
  `VALIDATION_ERROR` dari `api/internal/httpapi` dan tidak menggemakan input.
- `api/internal/auth/password`: hashing dan verifikasi Argon2id format PHC
  (`$argon2id$v=19$m=19456,t=2,p=1$...`) dengan salt acak 16 byte per hash,
  parameter dibaca dari hash saat verifikasi, dan perbandingan constant-time.
- `api/internal/auth/session`: generator token opaque 32 byte (`crypto/rand`)
  dalam base64url tanpa padding, digest SHA-256 32 byte, dan perhitungan
  `expires_at` UTC dari TTL.
- `api/internal/config`: parsing `SESSION_TTL` (durasi Go, default `168h`, wajib
  `> 0`) dan `COOKIE_SECURE` (boolean, default `false`).

## Konvensi

- Parameter Argon2id dan ukuran token adalah konstanta keamanan, bukan
  konfigurasi lingkungan.
- Nilai `SESSION_TTL` dan `COOKIE_SECURE` didokumentasikan di `.env.example`.
- Token mentah, password, dan hash tidak pernah dicatat ke log atau disertakan
  dalam pesan error.
