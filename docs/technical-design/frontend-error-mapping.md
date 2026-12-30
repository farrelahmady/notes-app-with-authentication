# Frontend Error Mapping & ErrorMessage Convention

Dokumen ini mencatat keputusan arsitektur reusable untuk konsistensi error
400/401/404/409 pada frontend Next.js.

## Sumber tunggal

- `web/lib/errors.ts` adalah satu-satunya modul yang memparsing amplop error
  API dan memetakan `(status, code, details, context)` menjadi pesan UI.
- `parseErrorEnvelope(payload)` bersifat ketat: tepat satu key top-level
  `error`; key error hanya `code`, `message`, `details`, `requestId`; `details`
  hanya map string->string; `requestId` non-kosong bila ada. Respons rusak atau
  non-envelope dikembalikan `null` dan tidak pernah disimpan mentah.
- `web/lib/api/errors.ts` hanya menangani transport (`ApiError`, timeout,
  network, parsing amplop sukses/error) dan memakai parser dari `lib/errors.ts`.
  `ApiError.hasEnvelope` membedakan amplop valid dari respons non-envelope.
- `mapError(status, code, details, context)` tidak pernah memakai
  `error.message` dari server. Pemetaan kanonik:
  - `400 VALIDATION_ERROR`: field dikenal dipetakan ke `fieldErrors` dengan
    nilai aman dari `details` (fallback pesan field bila detail kosong/tidak
    aman); `body`/`contentType` menjadi pesan form-level; `id` menjadi
    "Tautan catatan tidak valid."; fallback umum validasi.
  - `401 INVALID_CREDENTIALS` (login): "Email atau password salah." tanpa
    redirect.
  - `401 UNAUTHENTICATED` (endpoint terproteksi): "Sesi tidak valid atau telah
    berakhir. Silakan masuk kembali." dengan sinyal redirect login
    (`requiresRedirect`, `redirectReason: "session"`).
  - `404 NOT_FOUND`: "Data tidak ditemukan." tanpa metadata.
  - `409 EMAIL_ALREADY_EXISTS`: "Email sudah terdaftar." dan field email
    ditandai (form registrasi memfokuskan input email).
  - Respons non-envelope/status tak dikenal: pesan umum tanpa detail respons.
- Mapper domain (`lib/auth/login-flow.ts`, `lib/auth/register-flow.ts`,
  `lib/notes/notes-errors.ts`, `lib/notes/note-errors.ts`) hanya memanggil
  `mapError`; tidak ada halaman yang membangun pesan error ad-hoc.

## Presentasi & aksesibilitas

- `web/components/ErrorMessage.tsx` adalah satu komponen presentasi error
  (`role="alert"`, `aria-live="assertive"`, `aria-atomic="true"`, `min-w-0`,
  `break-words`, dukungan `fieldErrors` dan `fieldLabels`).
- `FormError` adalah alias tipis ke `ErrorMessage` untuk kompatibilitas.
- Input invalid memakai `aria-invalid="true"` dan `aria-describedby` yang
  menunjuk id pesan error field yang ada.
- Halaman login, registrasi, daftar/pencarian, detail/buat/ubah catatan memakai
  `ErrorMessage` yang sama.

## Alur sesi 401 pada catatan

- Hanya amplop kanonik `401 UNAUTHENTICATED` pada mode auth `session` yang
  memicu event sesi terpusat.
- Sebelum redirect, state daftar/detail/edit dibersihkan (`notes = []`,
  `note = null`, `initialValues = ""`, form error/field error kosong) sehingga
  tidak ada judul/isi/daftar catatan yang dirender.
- Redirect memakai `location.replace` (full navigation) ke
  `/login?reason=session&next=<path aman>`; halaman login menampilkan banner
  pesan sesi dari `reason=session` tanpa membawa data API.
- 404 detail/edit memakai state netral `NoteNotFoundState` yang identik untuk
  catatan tidak ada maupun milik pengguna lain, tanpa metadata/aksi mutasi.

## Verifikasi

Test baru/terdampak:

- `web/tests/error-mapping.test.mjs`: parser ketat dan matriks `mapError`.
- `web/tests/error-message.test.mjs`: perilaku `ErrorMessage`, `FormError`,
  dan penandaan field invalid.
- `web/tests/error-ui-integration.test.mjs`: pembersihan state 401, field
  error pencarian 400, dan penggunaan satu modul/komponen.
- Test lama yang mengunci kode `UNAUTHORIZED`, details array, `reason=expired`
  pada alur klien, dan teks 404 lama diperbarui ke kontrak baru tanpa dihapus
  atau di-skip.
