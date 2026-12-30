# Migrations

Migration forward immutable dan berurutan dengan konvensi `NNNNNN_<nama>.up.sql` / `.down.sql`.
Runner (`api/internal/migrate`, dipanggil `make migrate` dan `make migrate-status`) menerapkan
file `*.up.sql` berurutan berdasarkan nomor versi, mencatat versi yang sudah diterapkan di tabel
`schema_migrations`, dan melewati versi applied saat dijalankan ulang.

- File migrasi yang sudah diterapkan tidak boleh diubah; tambahkan file bernomor berikutnya.
- Jangan memakai `CREATE INDEX CONCURRENTLY` agar migrasi tetap atomik dalam transaksi runner.
- Metadata runner (`schema_migrations`) dibuat dari `schema_migrations.sql`; file ini bukan migrasi
  bernaomor dan idempoten (`CREATE TABLE IF NOT EXISTS`).
- Seluruh DDL tabel/index aplikasi hanya boleh berada di direktori ini, bukan di kode runtime server.
