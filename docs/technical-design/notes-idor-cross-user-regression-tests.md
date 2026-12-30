# Suite Integrasi Regresi IDOR Lintas-Pengguna Catatan

Task `idor-cross-user-tests` menambahkan dan memperkuat suite regresi
lintas-pengguna untuk endpoint `/api/v1/notes` tanpa mengubah endpoint, field,
status, skema, atau UI. Seluruh pengujian berjalan terhadap PostgreSQL nyata dari
`DATABASE_URL` dengan skema hasil `make migrate`.

## Konvensi harness

- Suite memakai `newIntegrationHarness(t)` di
  `api/tests/integration_harness_test.go`, yang membangun router produksi
  (`app.NewRouterWithConfig` sama seperti `api/cmd/server`), menjalankan
  `httptest.NewServer`, dan menyediakan dua `http.Client` dengan cookie jar
  terpisah untuk pengguna A dan B.
- Registrasi, login, dan create catatan dilakukan melalui endpoint HTTP nyata;
  test tidak menyuntikkan user ID, session ID, atau token langsung ke context
  atau database.
- Setiap eksekusi memakai email, judul, isi, dan token rahasia unik berbasis
  `RunID`; cleanup note, session, dan user dilakukan deterministik lewat
  `t.Cleanup` tanpa truncate global dan tanpa ketergantungan urutan test.
- Tidak ada mock, in-memory store, SQLite, atau build tag yang men-skip test.
- Verifikasi integritas catatan korban memakai dua jalur independen dari
  operasi mutasi: sesi B melalui API dan query SQL langsung ke `notes`
  (`SELECT id, user_id, title, content, created_at, updated_at`).

## Matriks regresi

- `TestNotesIDORCrossUserMatrixHarnessIntegration` di
  `api/tests/idor_cross_user_test.go` menyiapkan A1, A2, dan B1 melalui endpoint
  create dengan token unik, lalu menjalankan subtest `list`, `search`, `detail`,
  `update`, dan `delete`:
  - list/search sesi A hanya mengembalikan catatan A, dengan jumlah tepat
    sebanyak baris milik A di PostgreSQL, tanpa ID/judul/isi/email B dan tanpa
    metadata jumlah selain `meta.requestId`;
  - detail, update, dan delete A terhadap ID B1 menghasilkan 404 `NOT_FOUND`
    yang identik dengan 404 ID valid yang tidak ada setelah normalisasi
    `requestId` (status, header, `error.code`, `error.message`, envelope, tanpa
    `details` atau data B);
  - setelah setiap percobaan, B1 diverifikasi utuh melalui GET sesi B, list
    sesi B, dan query SQL langsung, termasuk jumlah catatan B yang tidak
    berubah;
  - B tetap dapat membaca B1 setelah seluruh percobaan A.
- `TestNotesIDORCrossUserSearchExistenceIndistinguishabilityIntegration` di
  `api/tests/idor_cross_user_search_regression_test.go` memverifikasi bahwa
  pencarian A untuk token judul/isi milik B menghasilkan respons kosong yang
  identik dengan pencarian token yang tidak ada di database (setelah normalisasi
  `requestId`), tanpa metadata `total`/`count`/pagination, dan tetap
  mempertahankan B1 utuh.

## Audit kontrak

`docs/api/openapi.yaml` sudah mendokumentasikan 404 seragam (`NoteNotFound`)
untuk detail/update/delete catatan serta filter kepemilikan untuk list/search,
sehingga tidak ada gap kontrak yang memerlukan perubahan OpenAPI pada task ini.
