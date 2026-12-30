# Frontend Session Guard, Logout, dan State 401/404

Dokumen ini mencatat keputusan arsitektur frontend untuk Task
`frontend-session-guard` pada Story E2E dua pengguna, logout, dan sesi
kedaluwarsa.

## Kontrak API yang dipakai

- Middleware (`web/middleware.ts`) hanya fast-path memeriksa keberadaan cookie
  sesi pada `/notes` dan `/notes/:path*`; tanpa cookie diarahkan ke
  `/login?next=<path-aman>&reason=session_required`. Middleware tidak memanggil
  backend, tidak menganggap keberadaan cookie sebagai sesi valid, dan tidak
  pernah me-redirect request `/api/v1`.
- Guard otoritatif ada di protected layout yang memanggil
  `GET /api/v1/auth/me` dengan meneruskan header `Cookie` request, `cache:
  "no-store"`, dan `redirect: "manual"`. Respons 401/invalid dianggap
  `unauthenticated` dan diarahkan fail-closed ke
  `/login?next=<path-aman>&reason=expired`; children terproteksi tidak pernah
  dirender.
- `GET /api/v1/auth/session` dipertahankan sebagai alias kompatibilitas dengan
  perilaku identik dan didokumentasikan deprecated di
  `docs/api/openapi.yaml`. Endpoint kanonik untuk klien baru adalah
  `/api/v1/auth/me`.
- Klien browser tetap memakai `/api/v1` relatif lewat `web/lib/api/client.ts`
  dengan `credentials: "include"`, `cache: "no-store"`, dan `redirect:
  "manual"`.

## Guard dan placeholder

- `web/app/(protected)/layout.tsx` memverifikasi sesi sebelum
  `SessionProvider`/children dirender. Selama konten menunggu, fallback
  `SessionGuardPlaceholder` netral tanpa data ditampilkan; route juga memiliki
  `web/app/(protected)/loading.tsx` dengan placeholder yang sama.
- Setiap 401 dari API mode `session` (termasuk respons non-envelope atau kode
  asing) memicu event `session-expired` satu kali. Bila tidak ada listener
  (mis. halaman di luar provider), klien API melakukan fallback navigasi penuh
  ke login dengan `reason=session`.

## Transisi sesi berakhir dan logout

- `SessionProvider` membersihkan user/state dan membatalkan request yang masih
  berjalan, merender `SessionTransition` non-data berisi pesan netral
  `Sesi tidak valid atau telah berakhir. Silakan masuk kembali. Mengarahkan ke
  halaman masuk...`, lalu memanggil `fullNavigate`
  (`web/lib/auth/browser-navigation.ts`) ke
  `/login?next=<path-aman>&reason=session`.
- `fullNavigate` memakai `location.replace` (fallback `location.assign`) agar
  navigasi benar-benar memuat ulang dokumen dan tidak menyisakan state/cache
  React atau tombol back ke halaman terproteksi.
- `LogoutButton` menonaktifkan tombol, menampilkan label `Keluar…`, memasang
  `aria-busy`, memanggil `POST /api/v1/auth/logout`, membersihkan state sesi
  dan catatan, lalu memakai navigasi penuh ke `/login`. Respons 401 pada logout
  diperlakukan sebagai sesi yang sudah tidak valid; 5xx/network menampilkan
  alert dan tidak mengklaim logout berhasil.
- Halaman login menampilkan banner `role="alert"` dengan copy tetap netral
  (`Sesi tidak valid atau telah berakhir. Silakan masuk kembali.` untuk
  `reason=session` dan `Sesi Anda telah berakhir. Silakan masuk kembali.` untuk
  `reason=expired`). `LoginNoticeRegion` memindahkan fokus ke banner
  (`tabIndex=-1`) untuk pengumuman yang jelas tanpa menghalangi form. Alias
  lama `session_expired` tetap dikenali saat dibaca, tetapi URL yang dihasilkan
  memakai `session`/`expired`.

## State 404 generik

- `NoteNotFoundState` dipakai untuk detail, edit, dan kegagalan aksi hapus
  dengan heading `Catatan tidak ditemukan`, deskripsi
  `Catatan yang Anda cari tidak tersedia.`, dan CTA
  `Kembali ke daftar catatan`.
- State 404 tidak menerima data catatan; reducer/controller menghapus note,
  form values, error detail, dan dialog hapus sehingga DOM/aria tidak memuat
  judul, isi, pemilik, ID, timestamp, atau metadata.

## Verifikasi tanpa browser/Docker

- Gate default tetap `make lint`, `make test`, `make build`, dan
  `make check`. Test frontend memakai `node:test` + render SSR + inspeksi
  source; tidak ada Playwright/browser atau Docker di gate default.
- Test fokus untuk kontrak ini ada di
  `web/tests/session-guard-logout-hardening.test.mjs` dan test yang sudah ada
  pada suite guard/logout/detail.
