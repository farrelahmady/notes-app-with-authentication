# Test Kontrak CRUD dan Isolasi Kepemilikan/IDOR Catatan

Task `test-kontrak-crud-dan-isolasi-kepemilikan-idor` menambahkan suite test
kontrak end-to-end untuk endpoint `/api/v1/notes` di atas harness integrasi dua
pengguna (`api/tests/integration_harness_test.go`). Suite berada di
`api/tests/notes_contract_isolation_integration_test.go` dan tidak mengubah
kontrak API, autentikasi produksi, skema, atau migrasi.

## Prasyarat dan konvensi

- Setiap test memanggil `newIntegrationHarness(t)`, sehingga memakai PostgreSQL
  nyata dari `DATABASE_URL` yang sudah dimigrasikan dengan `make migrate`, dua
  pengguna unik A/B dengan cookie jar terpisah, catatan unik `NoteA`/`NoteB`,
  serta cleanup otomatis yang idempoten.
- Test tidak memakai mock, in-memory, skip, atau Docker; data unik per eksekusi
  membuat suite aman dijalankan berulang pada database yang sama.
- Helper `notesContractAssertSuccess` memverifikasi status, header
  (`Content-Type: application/json`, `Cache-Control: no-store`, `X-Request-ID`,
  tanpa `Set-Cookie`), envelope `{data, meta}` dengan `meta.requestId` saja, dan
  proyeksi `Note` yang tepat enam field sesuai `docs/api/openapi.yaml`.
- Helper `notesContractAssertNotFound` memverifikasi status 404, header JSON,
  envelope `{error}` yang hanya memuat `code`, `message`, dan `requestId`,
  nilai `NOT_FOUND` / `"Note not found"`, tanpa `details` atau data catatan,
  serta menolak kebocoran judul, isi, email, ID, atau penanda internal.
- Snapshot 404 menormalkan hanya nilai `requestId` di body (`"<requestId>"`)
  agar perbandingan 404 lintas pengguna dan ID tidak ada mencakup status,
  Content-Type, Cache-Control, code, message, dan bentuk body identik.
- Perubahan data diverifikasi langsung ke PostgreSQL melalui `loadStoredNote`,
  termasuk `user_id`, judul, isi, `created_at`, dan `updated_at`.

## Cakupan acceptance

- `TestNotesContractCRUDOwnerHarnessIntegration`: daftar awal pemilik, create
  201 (title ter-trim, content verbatim, envelope benar), list, detail, update
  200 yang terbaca kembali lewat detail/list/DB, delete 200 `{id}`, item hilang
  dari list, baris terhapus dari DB, dan detail ID tersebut menghasilkan 404.
- `TestNotesContractOwnershipIsolationHarnessIntegration`: kepemilikan create
  diambil dari sesi A meski payload merujuk `id`/`user_id` milik B; list A dan B
  hanya memuat catatan masing-masing; payload update yang merujuk B tidak
  mengalihkan kepemilikan dan tidak mengubah baris catatan B.
- `TestNotesContractIDORForeignUserHarnessIntegration`: sesi B menerima 404
  untuk detail, update, dan delete catatan A; catatan A tetap ada dengan judul
  dan isi semula setelah setiap percobaan.
- `TestNotesContractUniformNotFoundHarnessIntegration`: 404 catatan milik
  pengguna lain identik dengan 404 ID yang tidak ada (GET/PUT/DELETE, sesi B
  maupun A) setelah normalisasi `requestId`, tanpa kebocoran data, dan tidak
  mengubah catatan A/B.
