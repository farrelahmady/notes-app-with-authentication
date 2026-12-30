# Notes Repository

Task `notes-repository` menyediakan kontrak `notes.Store` dan implementasi
repository PostgreSQL untuk catatan yang selalu dibatasi kepemilikannya.
Task ini tidak menambah endpoint, route, handler HTTP, atau perubahan kontrak
OpenAPI; handler CRUD catatan dibangun di atas kontrak ini pada task lain.

## Skema dan migrasi

Migrasi immutable `000002_create_users_sessions_notes` sudah menyediakan tabel
`notes` dengan `id` identity `BIGINT`, `user_id BIGINT NOT NULL REFERENCES
users(id) ON DELETE CASCADE`, `title`/`content` `TEXT NOT NULL`, serta
`created_at`/`updated_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`.

Constraint `notes_content_check` pada migrasi fondasi menolak `content` kosong,
padahal kontrak catatan mengizinkan `content` berupa string kosong. Migrasi
immutable berikutnya,
`000003_align_notes_ownership_contract`, menghapus constraint tersebut dan
menambahkan index `notes_user_id_updated_at_id_idx` pada
`(user_id, updated_at DESC, id DESC)` untuk urutan list deterministik. Constraint
`notes_title_check` (judul tidak boleh blank) dan foreign key `notes_user_id_fkey`
tetap dipertahankan.

## Paket `api/internal/notes`

- `notes.Note` adalah baris catatan lengkap: `ID`, `UserID`, `Title`,
  `Content`, `CreatedAt`, `UpdatedAt` (timestamp dinormalisasi ke UTC).
- `notes.Store` adalah kontrak persistensi:
  - `Create(ctx, userID, title, content) (Note, error)`
  - `List(ctx, userID) ([]Note, error)`
  - `Get(ctx, userID, noteID) (Note, error)`
  - `Update(ctx, userID, noteID, title, content) (Note, error)`
  - `Delete(ctx, userID, noteID) (int64, error)`
- `notes.NewPostgresStore(db *sql.DB) *notes.PostgresStore` membungkus pool
  PostgreSQL aplikasi dan mengimplementasikan `notes.Store`.

`userID` selalu berasal dari pemanggil (handler mengambilnya dari sesi), tidak
pernah dari payload. Semua SQL terparameterisasi dan setiap lookup/mutasi
menggunakan `id` dan `user_id` dalam statement yang sama:

- Create: `INSERT ... RETURNING` seluruh kolom.
- List: `WHERE user_id = $1 ORDER BY updated_at DESC, id DESC`, selalu
  mengembalikan slice non-nil (`[]` saat kosong).
- Get: `WHERE id = $1 AND user_id = $2`.
- Update: satu statement `UPDATE ... SET title = $3, content = $4, updated_at =
  now() WHERE id = $1 AND user_id = $2 RETURNING ...`.
- Delete: `DELETE ... WHERE id = $1 AND user_id = $2 RETURNING id`.

Nol baris pada get/update/delete dipetakan ke sentinel `notes.ErrNotFound` tanpa
membedakan ID tidak ada dan catatan milik pengguna lain. Error database lain
dipetakan ke `notes.ErrInternal` tanpa membungkus pesan driver sehingga detail
SQL/constraint tidak bocor.

## Pengujian

`api/tests/notes_repository_integration_test.go` berjalan terhadap PostgreSQL
nyata dari `DATABASE_URL` dengan database sementara dan cleanup deterministik.
Test mencakup persistensi create/list/get/update/delete, konten kosong, karakter
khusus SQL, urutan list `updated_at DESC, id DESC` termasuk tie-breaker `id`,
isolasi dua pengguna (list hanya milik sendiri, get/update/delete catatan
pengguna lain menghasilkan `ErrNotFound` dan tidak mengubah baris), serta
verifikasi langsung `notes.user_id` di PostgreSQL.
