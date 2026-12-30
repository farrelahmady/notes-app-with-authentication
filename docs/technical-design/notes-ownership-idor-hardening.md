# Penegakan Otorisasi Kepemilikan Catatan dan Paritas 404

Dokumen ini mencatat audit dan keputusan teknis Task
`penegakan-otorisasi-kepemilikan-catatan-dan-parita` pada Story
`hardening-keamanan-dan-ui-responsif`.

## Temuan audit

- **Sumber identitas**: seluruh handler catatan di `api/internal/notes/handler.go`
  mengambil `user_id` hanya dari `auth.PrincipalFromContext` yang diisi
  middleware `auth.RequireSession` setelah validasi cookie sesi aktif. Body
  request, query string, path, dan header tidak pernah dipakai sebagai pemilik.
  `POST /notes` mengabaikan field `id`/`user_id` pada body dan selalu memakai
  pemilik sesi.
- **Query ter-scope**: seluruh operasi di `api/internal/notes/repository.go`
  menerapkan `user_id` di klausa SQL: `INSERT` memakai parameter pemilik sesi,
  `List`/`Search` memfilter `WHERE user_id = $1`, dan `Get`/`Update`/`Delete`
  memakai `WHERE id = $1 AND user_id = $2` dalam satu query tanpa fetch lalu
  bandingkan di memori. `Update` tidak menyentuh kolom `user_id`.
- **Paritas 404**: `ErrNotFound` dari catatan yang tidak ada maupun milik
  pengguna lain dipetakan ke `apierror.NotFoundError()` yang sama pada GET, PUT,
  PATCH, dan DELETE. Envelope `NOT_FOUND` hanya memuat `code`, `message`, dan
  `requestId` tanpa `details`, data catatan, judul, isi, atau petunjuk pemilik.
- **List/search**: `GET /notes` dan `GET /notes?q=...` selalu memakai pemilik
  sesi; pola `ILIKE` di-escape dan di-bind sebagai parameter sehingga kata kunci
  tidak dapat menarik catatan pengguna lain.
- **Kontrak**: `docs/api/openapi.yaml` sudah mendokumentasikan kepemilikan dari
  sesi, pengabaian `id`/`user_id` pada body tulis, serta 404 seragam untuk
  catatan tidak ada dan milik pengguna lain. Tidak ada perubahan endpoint,
  field, status, atau error behavior sehingga kontrak tidak perlu diubah.

## Gap pengujian yang ditutup

Suite sebelumnya sudah menutup IDOR ID langsung, paritas 404, isolasi
list/search, dan spoofing body/query. Gap yang tersisa adalah pembuktian bahwa
header identitas klien (`X-User-ID`, `X-Session-ID`, `X-Owner-ID`) tidak dapat
mengganti pemilik sesi pada endpoint catatan. Test regresi baru di
`api/tests/notes_ownership_header_spoofing_integration_test.go` menjalankan
skenario PostgreSQL nyata dengan cookie jar A dan B:

- create oleh A dengan header identitas B tetap tersimpan atas nama A;
- list dan search oleh A dengan header identitas B tetap hanya mengembalikan
  catatan A walaupun B memiliki catatan dengan kata kunci yang sama;
- GET, PUT, PATCH, dan DELETE oleh A ke ID catatan B dengan header identitas B
  menghasilkan 404 yang identik dengan ID yang tidak ada dan tidak mengubah
  catatan B maupun jumlahnya.

Test ini melengkapi, bukan menduplikasi, matriks IDOR dan isolasi yang sudah
ada; tidak ada perubahan kode produksi karena audit tidak menemukan kebocoran
otorisasi.

## Konvensi reusable

- Setiap operasi catatan wajib menerima `user_id` dari Principal sesi dan
  memasukkannya ke klausa `WHERE`/`INSERT`; dilarang mengambil pemilik dari body,
  query, path, header, atau melakukan fetch lalu membandingkan kepemilikan di
  memori.
- Catatan tidak ada dan catatan milik pengguna lain wajib memakai constructor
  error yang sama (`apierror.NotFoundError`) tanpa data tambahan.
- Test otorisasi baru memakai `newIntegrationHarness(t)` dengan PostgreSQL nyata
  dan cookie jar terpisah; klaim identitas dari luar sesi diuji sebagai vektor
  serangan tanpa menambah endpoint atau bypass produksi.
