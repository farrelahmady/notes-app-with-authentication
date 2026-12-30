# Harness Integrasi PostgreSQL Dua Pengguna dan Sesi HTTP

Task `harness-integrasi-postgresql-dua-pengguna-dan-sesi` menyediakan fondasi
test integrasi backend reusable di `api/tests/integration_harness_test.go`.
Harness tidak menambah endpoint, field, status code, mekanisme autentikasi
produksi, maupun skema/migrasi; seluruh fixture dibentuk melalui endpoint
produksi yang sudah ada.

## Prasyarat dan kegagalan eksplisit

- Harness membaca `DATABASE_URL` dan terhubung langsung ke PostgreSQL nyata.
  Database harus sudah dimigrasikan dengan `make migrate`.
- Sebelum menulis fixture, harness memeriksa koneksi, keberadaan tabel
  `users`/`sessions`/`notes` beserta kolom kuncinya, dan status seluruh migrasi
  melalui `migrate.Status`.
- `DATABASE_URL` kosong, DSN tidak valid/tidak dapat dihubungi, atau skema yang
  belum diterapkan menghasilkan kegagalan test eksplisit (`t.Fatalf`). Harness
  tidak pernah memakai mock/in-memory, Docker, atau skip diam-diam.

## Fixture reusable

`newIntegrationHarness(t)` menyiapkan:

- `RunID` unik per eksekusi (timestamp + sufiks acak) yang dipakai pada email,
  judul, dan konten fixture.
- `UserA` dan `UserB` unik yang didaftarkan lewat `POST /api/v1/auth/register`
  lalu login lewat `POST /api/v1/auth/login`; sesi diverifikasi melalui
  `GET /api/v1/auth/session`.
- `UserA.Client` dan `UserB.Client` dengan cookie jar `net/http/cookiejar`
  terpisah, ditambah `Anonymous` tanpa cookie sesi.
- `NoteA` dan `NoteB` berupa catatan bertanda unik milik A dan B yang dibuat
  lewat `POST /api/v1/notes`.
- Method `CreateUniqueNote(t, user, label)` untuk catatan bertanda unik
  tambahan, serta `Do`/`DoJSON` pada klien untuk request HTTP terautentikasi.
- `Cleanup(t)` yang menghapus catatan, sesi, dan pengguna fixture secara
  deterministik lalu memverifikasi tidak ada baris tersisa. Cleanup juga
  terdaftar otomatis lewat `t.Cleanup`, aman dipanggil ulang (idempoten), dan
  tetap berjalan bila setup/test gagal di tengah jalan.

Fixture memakai data unik per eksekusi dan membersihkan dirinya sendiri,
sehingga suite aman dijalankan berulang pada `DATABASE_URL` yang sama
(`go test ./tests -run TestIntegrationHarness -count=2`) tanpa bentrok data.

## Self-check harness

`api/tests/integration_harness_selfcheck_test.go` membuktikan:

- Dua pengguna unik A/B terbentuk lewat endpoint autentikasi produksi, memiliki
  dua baris `sessions` dengan digest token berbeda, cookie jar terpisah, dan
  klien anonim tanpa cookie (401 pada endpoint terproteksi).
- Catatan unik milik A dan B tersimpan di PostgreSQL dengan `user_id` yang
  benar dan daftar catatan tetap terisolasi per sesi.
- Cleanup menghapus baris pengguna, sesi, dan catatan fixture.
- Kegagalan eksplisit terjadi untuk `DATABASE_URL` kosong, DSN malformed/tidak
  dapat dihubungi, dan database nyata yang belum dimigrasikan.
- Dua eksekusi berturut-turut pada database yang sama berhasil tanpa bentrok.

## Pola pemakaian untuk test berikutnya

```go
func TestFiturDenganHarness(t *testing.T) {
    h := newIntegrationHarness(t)
    // Gunakan h.UserA.Client / h.UserB.Client / h.Anonymous untuk request HTTP,
    // h.NoteA / h.NoteB sebagai baseline, dan h.CreateUniqueNote untuk data
    // tambahan. Cleanup otomatis berjalan setelah test.
}
```
