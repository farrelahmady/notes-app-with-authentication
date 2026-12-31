# Finalisasi Kontrak OpenAPI dan Batas ID int64

Task `REC-003` (`recovery-002-batasi-path-id-ke-int64-finalisasi-op`) menutup
temuan F-004 dan F-001 pada Story `finalisasi-openapi-sesuai-implementasi`.

## Keputusan kontrak

- Keempat parameter path `{id}` pada `GET`, `PUT`, `PATCH`, dan
  `DELETE /notes/{id}` dimodelkan sebagai `type: integer`, `format: int64`,
  `minimum: 1`, dan `maximum: 9223372036854775807`. Constraint machine-readable
  ini hanya menerima int64 positif dan menggantikan pattern
  `^0*[1-9][0-9]*$` yang tidak membatasi overflow.
- Nilai path HTTP tetap berupa string digit desimal. Handler menerima leading
  zeros dan menormalisasikannya melalui `strconv.ParseInt(raw, 10, 64)`;
  non-digit, nol, negatif, dan nilai di luar int64 menghasilkan 400
  `VALIDATION_ERROR` dengan `details.id` seragam untuk keempat operasi.
- ID int64 valid yang tidak ada atau milik pengguna lain menghasilkan 404
  `NOT_FOUND` opaque yang identik tanpa details atau data catatan.
- Parameter query `q` tetap tanpa `maxLength` karena batas 100 code point
  berlaku setelah trim (keputusan REC-002).
- Payload tulis catatan hanya mengenali key persis lowercase `title` dan
  `content`; key case-mismatch ditolak 400 dan field unknown lain diabaikan
  (keputusan REC-001).

## Bukti kontrak

`api/tests/notes_id_int64_contract_integration_test.go` menguji untuk GET, PUT,
PATCH, dan DELETE:

- `9223372036854775807` (int64 maksimum valid) yang tidak ada menghasilkan 404
  `NOT_FOUND` yang identik;
- `9223372036854775808` (max+1) dan `99999999999999999999` menghasilkan 400
  `VALIDATION_ERROR` dengan envelope standar dan hanya `details.id`;
- leading zeros pada ID valid tetap diterima dan dinormalisasi;
- tidak ada mutasi catatan saat request boundary gagal.
