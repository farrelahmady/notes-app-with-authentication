# Hardening Responsivitas dan Aksesibilitas UI

Dokumen ini mencatat hasil audit dan perbaikan Task
`perbaikan-responsivitas-dan-aksesibilitas-alur-uta` untuk alur registrasi,
login, daftar/pencarian catatan, detail, buat/edit, dan dialog hapus pada
viewport mobile `375x667` serta desktop `1280x800`.

## Batas perubahan

- Tidak ada perubahan endpoint, field, status code, perilaku autentikasi, atau
  alur fungsional catatan. `docs/api/openapi.yaml` tidak diubah karena kontrak
  API tetap sama.
- Tidak ada dependency baru, komponen design system baru, atau redesign visual.
- Verifikasi memakai harness repo yang ada (`node:test` + `react-dom/server` /
  audit kelas Tailwind). Tidak ada browser, Playwright, display, atau Docker
  yang dijalankan.

## Temuan dan perbaikan

| Area | Temuan | Perbaikan | Status |
| --- | --- | --- | --- |
| Tautan pindah auth (`/login` ↔ `/register`) | Target sentuh tautan inline di bawah 44px | Tambah `inline-flex min-h-[44px] min-w-0 items-center break-words` pada tautan | Selesai |
| Dialog konfirmasi hapus | Panel belum dibatasi tinggi dan tidak memiliki scroll internal; pada viewport pendek konten panjang mengandalkan scroll overlay | Panel memakai `max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain`; overlay tetap `fixed inset-0 overflow-y-auto p-4` | Selesai |
| Judul/kartu dan query pencarian panjang | Beberapa judul/teks belum memakai `overflow-wrap:anywhere` secara eksplisit | Tambah `[overflow-wrap:anywhere]` pada heading kartu, judul panel state, dan query hasil pencarian kosong | Selesai |
| Textarea catatan | Dapat di-resize horizontal dan berpotensi melebihi container | Tambah `resize-y` pada textarea form catatan | Selesai |
| Input pencarian | Kebutuhan `flex-1 min-w-0` belum eksplisit pada input | Pertahankan wrapper `flex-1 min-w-0` dan tambah `flex-1` pada input | Selesai |
| Error validasi | Sudah in-flow dengan `role="alert"`/`aria-live="assertive"`, tanpa absolute/fixed | Diverifikasi ulang untuk form auth, form catatan, pencarian, state error, dan dialog | Sesuai |

## Checklist viewport

### Mobile `375x667`

| Alur | Pemeriksaan | Status |
| --- | --- | --- |
| Registrasi | Kartu `w-full max-w-md`, padding `px-4`/`px-5`, form satu kolom, label eksplisit, tombol submit full-width, tautan ke login 44px, error in-flow | Lulus |
| Login | Sama dengan registrasi; notice sesi berakhir in-flow `role="alert"`, tautan ke register 44px | Lulus |
| Daftar & pencarian | Header menumpuk (`flex-col`), tombol "Buat catatan" full-width, search input `flex-1 min-w-0`, tombol Cari/Hapus full-width, grid satu kolom, judul/isi membungkus | Lulus |
| Detail catatan | Judul `break-words` + `overflow-wrap:anywhere`, isi `whitespace-pre-wrap` + wrapping, aksi Ubah/Hapus menumpuk full-width, tidak ada overflow horizontal | Lulus |
| Buat/edit catatan | Form satu kolom, label terhubung, error field/form in-flow, tombol Simpan/Batal menumpuk full-width, textarea `resize-y` | Lulus |
| Dialog hapus | `w-full max-w-md`, padding overlay `p-4`, `max-h` viewport + scroll internal, tombol Batal/Hapus full-width, focus trap/Esc tetap berjalan | Lulus |

### Desktop `1280x800`

| Alur | Pemeriksaan | Status |
| --- | --- | --- |
| Registrasi & login | Kartu tetap terpusat `max-w-md`, padding `sm:px-6`/`sm:px-8`, tidak melebar berlebihan | Lulus |
| Daftar & pencarian | Container `max-w-5xl` terpusat dengan padding `lg:px-8`, header satu baris, search input dan tombol sejajar, grid tiga kolom (`xl:grid-cols-3`) | Lulus |
| Detail | Judul dan isi membungkus dalam container `max-w-5xl`, aksi Edit/Hapus sejajar `sm:flex-row sm:w-auto` | Lulus |
| Buat/edit | Form dalam container `max-w-5xl`, tombol Simpan/Batal sejajar `sm:flex-row sm:w-auto`, error tetap in-flow | Lulus |
| Dialog hapus | Panel `max-w-md` terpusat, tinggi dibatasi viewport dengan scroll internal bila konten panjang, tombol sejajar | Lulus |

## Bukti otomatis

- `web/tests/responsive-a11y-hardening.test.mjs`: checklist lintas alur untuk
  kedua viewport, target sentuh minimal 44px, focus-visible, dialog `max-height`
  dengan scroll internal, wrapping konten panjang, error in-flow, serta larangan
  `overflow-x:hidden` global/lebar piksel tetap/`whitespace-nowrap`.
- Test responsif/aksesibilitas yang sudah ada tetap dipertahankan:
  `web/tests/responsive-accessibility.test.mjs`,
  `web/tests/notes-acceptance.test.mjs`,
  `web/tests/notes-detail-ui-acceptance.test.mjs`, dan
  `web/tests/note-detail-delete.test.mjs`.

## Konvensi reusable

- Gunakan container fluid `mx-auto w-full max-w-*` dengan padding responsif
  `px-4 sm:px-6 lg:px-8`; jangan memakai lebar piksel tetap.
- Pasang `min-w-0` pada anak flex/grid, `break-words` +
  `[overflow-wrap:anywhere]` untuk teks panjang, `whitespace-pre-wrap` untuk isi
  catatan, dan `resize-y` untuk textarea.
- Tombol/aksi utama `w-full` di mobile lalu `sm:w-auto` di desktop; target
  sentuh utama minimal `min-h-[44px]` dengan `focus-visible:ring-2`.
- Pesan validasi/error selalu in-flow, memakai `role="alert"`/`aria-live`,
  terhubung ke field/form via `aria-describedby`/`aria-invalid`.
- Dialog modal dibatasi `max-h-[calc(100dvh-2rem)]` dengan scroll internal
  (`overflow-y-auto overscroll-contain`), focus trap, Esc/Batal, dan pemulihan
  fokus.
- Jangan menutupi masalah responsif dengan `overflow-x:hidden` global atau
  ukuran tetap; smoke test viewport harus memakai harness tanpa dependency baru
  dan tidak masuk ke target browser bila browser tidak tersedia.
