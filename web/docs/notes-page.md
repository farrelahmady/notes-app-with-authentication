# Halaman `/notes`: Daftar dan Pencarian Catatan

Route `/notes` tetap berada di bawah guard berlapis yang sudah ada: middleware
`/notes` memverifikasi sesi lebih dulu, `app/(protected)/layout.tsx` melakukan
verifikasi ulang server-side, dan `SessionProvider` tidak merender children saat
user kosong. Halaman tidak menambah mekanisme autentikasi baru.

## Transport dan data

- `lib/api/notes.ts` adalah satu-satunya adapter data catatan. `listNotes`
  memanggil `apiRequest` dengan method `GET`, path `/notes`, dan `authMode:
  "session"` sehingga cookie sesi, `credentials: "include"`, `cache: "no-store"`,
  dan penanganan 401 terpusat dipakai ulang.
- Parameter `q` di-trim sebelum dikirim; nilai kosong atau hanya spasi tidak
  menghasilkan parameter query. Batas 100 karakter dihitung dalam Unicode code
  point agar selaras dengan kontrak OpenAPI `GET /api/v1/notes`.
- Respons sukses divalidasi ketat terhadap bentuk `Note`. Payload rusak menjadi
  error aman, bukan data kosong atau data fabrikasi. Daftar dari API dirender
  apa adanya tanpa filter client-side; pencarian selalu server-side.

## State machine dan controller

`lib/notes/notes-state.ts` mendefinisikan satu state machine dengan fase
`guard-check`, `loading`, `list`, `empty`, `search-empty`, `error`, dan
`unauthorized`. Setiap aksi async membawa `requestId`; reducer mengabaikan hasil
yang bukan milik permintaan terbaru.

`lib/notes/notes-controller.ts` mengorkestrasi efek samping:

- `activateUser(userId)` mereset state pengguna lalu memuat daftar tanpa `q`.
- `deactivateUser()` membatalkan request berjalan dan mereset daftar, `q`, error,
  loading, dan input (dipakai saat logout atau pergantian pengguna).
- `submitSearch(rawInput)` mengabaikan submit ganda selama loading, menolak
  input lebih dari 100 karakter dengan validasi inline tanpa request, lalu
  mengirim `q` hasil trim (atau tanpa `q` bila kosong).
- `clearSearch()` mengosongkan input dan memuat ulang daftar lengkap.
- `retry()` mengulang permintaan dengan parameter terakhir (`lastQuery`).
- Request baru membatalkan request sebelumnya; respons lama yang datang
  terlambat diabaikan karena `requestId`/identitas pengguna tidak cocok.
- Respons 401 memetakan ke fase `unauthorized`: daftar, `q`, dan error
  dibersihkan. Klien API sudah memicu event `session-expired` sehingga
  `SessionProvider` membersihkan sesi dan mengarahkan ke login; setelah login
  ulang halaman memuat data pengguna aktif dari awal.
- Error non-401 dipetakan ke pesan aman (tanpa HTML/stack trace/detail internal)
  dan mengosongkan daftar lama. Status 400 menandai `refocusSearch` untuk aksi
  "Ubah pencarian".

`NotesPageContent` membuat satu controller per mount, berlangganan lewat
`useSyncExternalStore`, dan meneruskan sinyal abort dari `SessionProvider`
(`getSignal`). Tidak ada data catatan yang disimpan di browser storage.

## Komponen UI

- `NotesPageHeader`: `h1` "Catatan Saya" dan tautan "Buat catatan" ke
  `/notes/new`.
- `NotesSearchForm`: form `role="search"`, label terlihat "Cari catatan", input
  dengan `autocomplete="off"` tanpa atribut native `maxLength` (karena batas
  native dihitung dalam UTF-16 code unit), tombol Cari yang nonaktif selama
  loading, tombol "Hapus pencarian" saat input berisi, helper/penghitung, dan
  validasi inline. Panjang 100 karakter dihitung dalam Unicode code point dan
  divalidasi eksplisit saat perubahan input maupun submit di controller/reducer,
  sehingga 100 emoji diterima utuh dan paste lebih dari 100 karakter ditolak
  tanpa dipotong atau mengirim permintaan.
- `NotesResultsRegion`: landmark `section` berlabel "Hasil catatan" dengan
  `aria-busy` saat guard-check/loading dan `aria-live="polite"`; hanya satu state
  yang dirender (guard-check, loading, daftar, kosong, hasil pencarian kosong,
  error, atau kosong untuk unauthorized).
- `StatePanel`: panel bersama untuk state kosong, hasil pencarian kosong, dan
  error (`role="alert"`).
- `NotesGrid`: daftar semantik `<ul>` untuk kartu catatan dengan grid responsif
  satu kolom di bawah `md`, dua kolom mulai `md` (768px), dan tiga kolom mulai
  `xl` (1280px), memakai `min-w-0` dan tanpa lebar piksel tetap.
- `NoteCard`: item `<li>` berisi `<article>` untuk satu catatan dari respons API.
  Judul adalah anchor nyata ke `/notes/<id>` yang membungkus penuh
  (`overflow-wrap:anywhere`), cuplikan isi maksimal tiga baris, metadata
  `Diperbarui` bila timestamp valid, dan tautan `Lihat detail` terpisah dengan
  nama aksesibel `Lihat detail: <judul>`. Semua tautan dan aksi memiliki target
  sentuh minimal 44px, focus ring `focus-visible`, dan tidak bergantung pada
  hover.

## Pengujian

- `web/tests/notes-api.test.mjs`: URL/method/query/credentials, parsing ketat,
  tanpa filter client-side, 401 event.
- `web/tests/notes-controller.test.mjs`: validasi 100 karakter, state matrix,
  loading/submit ganda, error + retry parameter terakhir, stale response,
  pergantian pengguna, 401 cleanup + redirect + login ulang.
- `web/tests/notes-components.test.mjs`: SSR semua state, aksesibilitas, label,
  `aria-busy`/`aria-live`/`role=alert`, tautan nyata, layout responsif, dan audit
  source tanpa storage/console/raw fetch.
- `web/tests/notes-card-navigation.test.mjs`: navigasi judul/detail/buat,
  nama aksesibel unik, keyboard/focus ring/target sentuh 44px, larangan aksi
  hover-only, serta struktur grid dan wrapping pada 360x800, 768x1024, dan
  1280x800.
- `web/tests/notes-acceptance.test.mjs`: suite penerimaan per AC-01 sampai
  AC-09 yang menggabungkan controller, API client, mock `fetch`
  deterministik, SSR komponen, dan pemeriksaan source; lihat pemetaan lengkap
  di `web/docs/notes-ui-test-matrix.md`.
