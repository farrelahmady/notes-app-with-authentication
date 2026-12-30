# Determinisme Suite Test Integrasi PostgreSQL

Task `integrasikan-suite-persistensi-postgresql-dan-ekse` mengintegrasikan seluruh
suite test kontrak/isolasi catatan ke dalam runner repo (`make test`) dan
memastikan suite deterministik terhadap PostgreSQL nyata.

## Konvensi suite

- Semua test integrasi berada di `api/tests` dengan paket `tests`, sehingga
  otomatis terdeteksi oleh `cd api && go test ./...` dan target `make api-test`
  (`go test -count=1 ./...`) yang dipanggil `make test`. Opsi `-count=1`
  memastikan `make test` selalu mengeksekusi ulang test terhadap PostgreSQL dan
  tidak memakai hasil cache Go. Tidak ada langkah manual selain `make migrate`.
- Test memakai PostgreSQL nyata dari `DATABASE_URL`. Database utama harus sudah
  dimigrasikan dengan `make migrate`; test repository/API yang membutuhkan
  isolasi penuh membuat database sementara melalui `newStoreTestDB` dan tetap
  menjalankan migrasi repo yang sama. Tidak ada mock, in-memory store, Docker
  daemon, atau `t.Skip`.
- Setiap test memakai data unik (`RunID` berbasis timestamp + sufiks acak atau
  `randomSuffix`) dan membersihkan fixture secara deterministik lewat
  `t.Cleanup`/cleanup idempoten. Cleanup hanya menghapus baris milik fixture
  (email/ID fixture), tidak menyentuh data lain, dan memverifikasi tidak ada
  baris fixture tersisa.
- Test tidak bergantung pada urutan eksekusi atau sisa data eksekusi
  sebelumnya: setiap test memakai database sementara atau pengguna/catatan unik
  sendiri, dan pencarian/daftar selalu dibatasi pemilik sesi.

## Persistensi dan kegagalan eksplisit

`api/tests/suite_determinism_integration_test.go` menambahkan verifikasi khusus:

- `TestSuitePersistenceAcrossFreshServerIntegration` membuat catatan melalui
  server pertama, lalu membuka koneksi database, router, dan server HTTP baru
  di atas PostgreSQL yang sama. Detail, daftar, pencarian, update, dan delete
  dibaca kembali melalui server baru dan diverifikasi juga dengan query
  PostgreSQL langsung, termasuk sesi opaque yang tersimpan.
- `TestSuiteExplicitFailureWhenDatabaseUnavailableIntegration` menjalankan
  test integrasi nyata di proses anak dengan `DATABASE_URL` kosong, DSN
  malformed, PostgreSQL tidak dapat dihubungi, dan database nyata yang belum
  dimigrasikan. Semua kasus wajib gagal eksplisit dengan pesan jelas dan tidak
  menghasilkan `--- SKIP`.
- `TestSuiteRepeatableRunsPreserveUnrelatedDataIntegration` menjalankan dua
  siklus hidup harness pada database yang sama yang sudah berisi pengguna dan
  catatan tidak terkait. Data tidak terkait tetap utuh, fixture terisolasi,
  dan cleanup menyisakan nol baris fixture.

## Verifikasi repo

```sh
export DATABASE_URL='postgresql://<user>:<password>@localhost:5432/app'
make migrate
make test
make test   # eksekusi kedua pada database yang sama tanpa pembersihan manual
```

Kegagalan eksplisit dapat diperiksa dengan menjalankan suite tanpa database
valid, misalnya:

```sh
cd api
DATABASE_URL= go test ./tests -count=1
DATABASE_URL='postgresql://127.0.0.1:1/app?sslmode=disable&connect_timeout=1' go test ./tests -count=1
```

Suite harus berstatus gagal dengan pesan yang menyebut `DATABASE_URL`, koneksi,
atau `make migrate`, tanpa test ter-skip.

Task ini tidak mengubah endpoint, field, status code, envelope error,
autentikasi produksi, skema/migrasi, maupun UI; `docs/api/openapi.yaml` tidak
berubah dan `make openapi-check` tetap lulus.
