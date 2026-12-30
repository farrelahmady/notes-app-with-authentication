# Auth Persistence Repository

Task T-02 menyediakan repository PostgreSQL untuk `users` dan `sessions` agar
handler registrasi/login dapat menyimpan email unik, hash password, digest token
sesi, dan `expires_at` tanpa DDL runtime. Task ini tidak menambah endpoint,
route, atau perubahan kontrak OpenAPI.

## Skema

Skema dari migrasi immutable `000002_create_users_sessions_notes` sudah memenuhi
kontrak minimum, sehingga tidak ada migrasi baru:

- `users.email` disimpan ternormalisasi (`TrimSpace` lalu lowercase) dan
  keunikan case-insensitive ditegakkan oleh unique index
  `users_email_lower_uidx` pada `lower(email)`.
- `sessions.token_hash` bertipe `TEXT` dengan unique index
  `sessions_token_hash_uidx`; `sessions.expires_at` bertipe `TIMESTAMPTZ NOT NULL`
  dan `sessions.user_id` mereferensikan `users(id)` dengan `ON DELETE CASCADE`.

## Paket `api/internal/store`

- `store.New(db *sql.DB) *store.Store` membungkus koneksi PostgreSQL aplikasi.
- `CreateUser(ctx, email, passwordHash) (User, error)` menyimpan email
  ternormalisasi dan hash password, lalu mengembalikan baris user.
- `GetUserByEmail(ctx, email) (User, error)` menormalisasi input dan mencari
  dengan `lower(email) = $1`; hasil tidak ditemukan menjadi `ErrUserNotFound`.
- `CreateSession(ctx, userID, tokenHash, expiresAt) (Session, error)` menerima
  digest SHA-256 32 byte (`[sha256.Size]byte`) dan menyimpannya sebagai hex
  lowercase deterministik di kolom `TEXT token_hash`. Token mentah tidak pernah
  diterima atau disimpan oleh repository.

Semua operasi memakai parameterized SQL. Translasi error domain:

- SQLSTATE `23505` pada `users_email_lower_uidx` menjadi
  `store.ErrEmailAlreadyExists` (dapat dipetakan handler menjadi 409).
- SQLSTATE `23505` pada `sessions_token_hash_uidx` menjadi
  `store.ErrTokenHashAlreadyExists`.
- SQLSTATE `23503` pada `sessions_user_id_fkey` menjadi `store.ErrUserNotFound`.
- Error database lain menjadi `store.ErrInternal` tanpa membungkus pesan driver,
  sehingga SQL, nama constraint, dan detail internal tidak bocor.

## Pengujian

`api/tests/store_integration_test.go` membuat database PostgreSQL sementara dari
`DATABASE_URL`, menerapkan seluruh migrasi melalui `api/internal/migrate`, menguji
create/lookup user, duplikat case-insensitive, insert konkuren, dan persistensi
session (hash tersimpan, token mentah tidak ada, `expires_at` sesuai), lalu
menghapus database sementara agar deterministik dan tidak menyisakan data.
