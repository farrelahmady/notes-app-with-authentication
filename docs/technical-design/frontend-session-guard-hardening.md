# Hardening Guard Sesi Frontend, Pembersihan 401, dan Logout Tanpa Web Storage

Dokumen ini mencatat audit dan keputusan teknis Task `frontend-session-guard`
pada Story `hardening-keamanan-dan-ui-responsif`.

## Temuan audit

- **Middleware**: `web/middleware.ts` sebelumnya memanggil backend
  `GET /api/v1/auth/me` pada setiap request halaman `/notes/**`. Sesuai
  Technical Design, middleware kini hanya fast-path memeriksa keberadaan
  cookie sesi: tanpa cookie diarahkan ke
  `/login?next=<path-aman>&reason=session_required`; dengan cookie request
  diteruskan ke protected layout tanpa memanggil backend. Keberadaan cookie
  tidak pernah dianggap sesi valid, dan matcher/guard tidak pernah
  me-redirect endpoint `/api/v1`.
- **Validasi sesi**: `web/app/(protected)/layout.tsx` tetap menjadi guard
  otoritatif server-side yang memanggil `verifySession` ke
  `GET /api/v1/auth/me` dengan `cache: "no-store"`, `redirect: "manual"`, dan
  meneruskan header `Cookie`. Children terproteksi tidak dirender sebelum
  status `authenticated`; selama menunggu, fallback
  `SessionGuardPlaceholder` netral tanpa data catatan ditampilkan.
- **Transport API**: `web/lib/api/client.ts` selalu memakai path relatif
  `/api/v1`, `credentials: "include"`, `cache: "no-store"`, dan
  `redirect: "manual"`; `web/lib/api/server.ts` selalu memakai
  `cache: "no-store"` dan `redirect: "manual"`. Tidak ada akses
  `document.cookie`, `localStorage`, `sessionStorage`, header
  `Authorization`/`Bearer`, token di DOM/body, atau logging rahasia pada source
  frontend produksi.
- **Penanganan 401**: klien API sebelumnya hanya memicu transisi sesi untuk
  amplop kanonik `401 UNAUTHENTICATED`. Sekarang setiap respons `401` pada mode
  `session` (termasuk non-envelope/kode asing dari proxy/gateway) dianggap sesi
  berakhir: event `session-expired` dipancarkan sekali, `SessionProvider`
  membersihkan user/state catatan dan membatalkan request berjalan, DOM
  terproteksi di-unmount, `SessionTransition` netral dirender, lalu navigasi
  penuh (`location.replace`, fallback `location.assign`) diarahkan ke
  `/login?reason=session&next=<path-aman>`. Login/register memakai mode `none`
  sehingga `401 INVALID_CREDENTIALS` tidak memicu transisi sesi. Mapper domain
  (`mapError`, `mapNotesError`, `mapNoteError`) juga memetakan semua `401`
  konteks terproteksi menjadi `unauthorized`.
- **Logout**: `LogoutButton` + `submitLogout` memanggil
  `POST /api/v1/auth/logout` lewat klien terpusat dengan mode `logout`. `204`
  maupun `401` (termasuk non-envelope) diperlakukan sebagai sesi berakhir:
  state dibersihkan lebih dulu lalu navigasi penuh ke `/login`. `5xx`/network
  mempertahankan state dan menampilkan pesan tetap yang aman.
- **State 404**: detail/edit catatan yang tidak ada maupun milik pengguna lain
  memakai satu komponen `NoteNotFoundState` dengan heading
  `Catatan tidak ditemukan`, deskripsi `Catatan yang Anda cari tidak tersedia.`,
  dan CTA `Kembali ke daftar catatan`; reducer/controller menghapus note, form
  values, error, dan dialog sehingga tidak ada kebocoran judul, isi, pemilik,
  timestamp, atau detail server.
- **Kontrak API**: tidak ada perubahan endpoint, field, status, atau perilaku
  API. `docs/api/openapi.yaml` sudah sesuai (cookie `HttpOnly`/`SameSite=Lax`,
  envelope `401`/`404` seragam, `Cache-Control: no-store`) sehingga tidak
  diubah.

## Konvensi reusable

- Middleware halaman terproteksi hanya boleh melakukan fast-path berbasis
  keberadaan cookie; validasi sesi otoritatif selalu lewat API di server
  layout, bukan di middleware. Jangan pernah memasukkan `/api/v1` ke guard
  redirect halaman.
- Semua panggilan API browser wajib lewat `lib/api/client.ts` dengan
  `credentials: "include"` dan `cache: "no-store"`; fetch server-side wajib
  memakai `lib/api/server.ts` dengan `cache: "no-store"` dan `redirect:
  "manual"`. Dilarang membaca/menulis token sesi di Web Storage, `document.cookie`,
  body respons, DOM, atau log.
- Setiap `401` pada operasi terautentikasi harus berujung pada pembersihan
  state/DOM dan redirect login netral melalui event/controller terpusat; jangan
  menampilkan data catatan lama atau detail error mentah.
- Semua state 404 catatan memakai satu komponen dan salinan seragam
  `Catatan tidak ditemukan` tanpa data atau metadata kepemilikan.
- Test frontend memakai `node:test` + render SSR + mock fetch/inspeksi source;
  tidak ada browser/Playwright/Docker di gate default. Verifikasi viewport
  dilakukan statis melalui kelas layout fluid pada 375x667 dan 1280x800.

## Bukti verifikasi

- `web/tests/middleware.test.mjs`: fast-path tanpa backend, cookie diteruskan
  ke layout, `/api/v1` tidak pernah di-redirect, header `next` tersanitasi.
- `web/tests/session-guard-logout-hardening.test.mjs`: 401 non-envelope/kode
  asing memicu sesi berakhir, logout 204/401 membersihkan state lalu redirect,
  state 404 generik `Catatan tidak ditemukan`, dan source tanpa Web Storage.
- `web/tests/integration-ac12.test.mjs`: integrasi middleware fast-path +
  protected layout, 401 terpusat, logout, cookie forwarding, dan audit source
  seluruh frontend produksi.
- `web/tests/responsive-accessibility.test.mjs`: audit layout fluid dan
  aksesibilitas termasuk viewport 375x667 dan 1280x800.
- Gate repo: `make lint`, `make test`, `make build`, `make check`, dan
  `make openapi-check` dijalankan tanpa Docker/browser.
