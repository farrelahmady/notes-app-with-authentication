# Audit Kualitas UI Autentikasi dan Area Terproteksi

Dokumen ini mencatat hasil audit Task T6 (`integrasi-lintas-alur-audit-responsif-aksesibilita`)
untuk Story UI autentikasi dan route terproteksi Next.js. Audit dijalankan tanpa browser,
Playwright, display, maupun Docker: DOM dirender melalui `react-dom/server` di test
`node:test`, sedangkan CSS/layout diaudit melalui inspeksi kelas Tailwind dan source
komponen. Keputusan guard route tetap sepenuhnya server-side dan tidak bergantung pada
viewport atau state React.

## Metode dan batasan lingkungan

- Test frontend memakai runner repo (`node --test tests/*.test.mjs`) dengan loader
  `tests/helpers/tsx-loader.mjs` dan stub Next.js deterministik di
  `tests/helpers/stubs/`.
- Test integrasi baru berada di `tests/integration-ac12.test.mjs`; audit DOM/CSS
  berada di `tests/responsive-accessibility.test.mjs`.
- Tidak ada dependency browser atau test browser yang ditambahkan ke `make test` /
  `make check`. Bila nanti diperlukan E2E browser, sediakan target terpisah (misalnya
  `test:e2e`) dan jangan memasukkannya ke gate default.
- Verifikasi gate repo dijalankan tanpa `docker build`, `docker run`, atau
  `docker_build`: `make lint`, `make test`, `make build`, dan `make check`.

## Matriks cakupan AC-12

| Kategori AC-12 | Test utama | Test integrasi/audit baru |
| --- | --- | --- |
| Validasi dan submit ganda form | `auth-form.test.mjs`, `login-form.test.mjs`, `auth-components.test.mjs` | `integration-ac12.test.mjs` (guard single-flight terintegrasi login/registrasi) |
| Pemetaan 400/401/409/5xx/network | `api-client.test.mjs`, `auth-form.test.mjs`, `login-form.test.mjs` | `integration-ac12.test.mjs` (login gagal, registrasi, logout, sesi kedaluwarsa) |
| Redirect aman dan penolakan open redirect | `auth-redirect.test.mjs`, `login-form.test.mjs`, `auth-form.test.mjs` | `integration-ac12.test.mjs` (login, middleware `/notes/%5Cevil.example`, halaman login authenticated) |
| Guard sesi valid/tidak valid/gagal diverifikasi | `session-guard.test.mjs`, `middleware.test.mjs`, `protected-shell.test.mjs` | `integration-ac12.test.mjs` (middleware + protected layout untuk valid, 401, payload invalid, 503, network, tanpa cookie) |
| Sesi kedaluwarsa | `session-expiry.test.mjs` | `integration-ac12.test.mjs` (401 API -> event -> notice login -> login ulang ke `next` aman) |
| Logout sukses/401/gagal | `logout.test.mjs` | `integration-ac12.test.mjs` (logout 2xx/401/5xx/network + notice login) |
| Tidak ada token/password di storage, cookie, URL, DOM error, log | `auth-form.test.mjs`, `login-form.test.mjs`, `auth-components.test.mjs`, `logout.test.mjs`, `session-expiry.test.mjs`, `protected-shell.test.mjs` | `integration-ac12.test.mjs` (spy runtime `localStorage`, `sessionStorage`, `document.cookie`, URL, DOM `FormError`, console + audit source seluruh frontend) |
| Cookie dibawa lewat credentials/forwarding | `api-client.test.mjs`, `api-proxy.test.mjs`, `api-server.test.mjs`, `middleware.test.mjs` | `integration-ac12.test.mjs` (browser credentials -> proxy `Set-Cookie`/`Cookie` -> middleware -> protected layout) |
| Registrasi dan login lintas layar | `register-page.test.mjs`, `login-page.test.mjs` | `integration-ac12.test.mjs` (registrasi -> notice login; login -> redirect) |

## Audit responsif 320x568, 768x1024, 1440x900

Ringkasan hasil inspeksi kelas Tailwind/DOM (diverifikasi otomatis di
`tests/responsive-accessibility.test.mjs`):

| Viewport | Layout auth | Area terproteksi `/notes` | Hasil |
| --- | --- | --- | --- |
| 320x568 | Root `w-full min-h-dvh overflow-x-hidden px-4`; kartu `w-full min-w-0 max-w-md px-5`; lebar kartu 288px dan konten 248px | Root `w-full min-w-0 overflow-x-hidden px-4`; header `flex-col`; tombol logout `w-full min-h-[44px]`; email `break-all` | Tidak ada lebar tetap, horizontal overflow, atau kontrol terpotong; konten dapat digulir vertikal (`overflow-y-auto` / `min-h-dvh`) |
| 768x1024 | Padding naik ke `sm:px-6`/`sm:px-8`; kartu tetap dibatasi `max-w-md` (448px) dan terpusat | Padding `sm:px-6`; header berubah `sm:flex-row sm:items-center sm:justify-between`; tombol logout `sm:w-auto` | Semua kontrol terjangkau; lebar konten mengikuti viewport tanpa overflow |
| 1440x900 | Kartu tetap `max-w-md` 448px terpusat di latar netral | Konten dibatasi `max-w-5xl` (1024px) dan terpusat; header satu baris | Tidak ada regangan berlebih atau overflow horizontal |

Audit tambahan:
- Tidak ada kelas `w-[...px]`/`min-w-[...px]` atau `whitespace-nowrap` pada file UI auth
  dan area terproteksi; `globals.css` tidak menetapkan lebar piksel tetap.
- Input dan tombol memakai `w-full min-w-0` dengan target sentuh `min-h-[44px]`; teks
  panjang/email memakai `break-all`, judul/pesan memakai `break-words`.
- Layout auth dan area terproteksi sama-sama memiliki `overflow-x-hidden`; pada layar
  pendek konten tetap dapat diakses karena tinggi memakai `min-h-dvh`, bukan tinggi tetap.

## Audit aksesibilitas

- **Label terlihat**: semua input email dan password memakai `<label for>` yang
  terhubung ke `id` input; teks label tampil, bukan hanya placeholder. Input memakai
  tipe `email`/`password`, `autocomplete`, dan `inputmode="email"` untuk email.
- **Focus-visible**: input, tombol submit, tombol logout, dan tautan login/register
  memakai `focus-visible:ring-2` dengan `outline-none`.
- **Error field**: `FormField` memasang `aria-invalid="true"` dan
  `aria-describedby` yang menunjuk id hint/error yang benar-benar ada di DOM; pesan error
  memakai `role="alert"`/`aria-live="assertive"`.
- **Error form/notice**: `FormError` memakai `role="alert"` + `aria-live="assertive"` +
  `aria-atomic="true"`. `NoticeBanner` memakai `role="status"`/`aria-live="polite"` untuk
  informasi dan `role="alert"`/`aria-live="assertive"` untuk peringatan sesi.
- **Keterhubungan ringkasan error**: form login/registrasi kini mengarahkan
  `aria-describedby` ke id ringkasan error saat error tampil; tombol logout mengarahkan
  `aria-describedby` ke id pesan error logout saat gagal. Keduanya tetap mempertahankan
  `role="alert"`/`aria-live` dari `FormError`.
- **Loading**: form, field, `SubmitButton`, dan `LogoutButton` memakai `disabled` serta
  `aria-busy="true"` selama request; label tombol berubah menjadi `Masuk…`,
  `Mendaftar…`, atau `Keluar…`.

Perbaikan frontend dari audit ini:
1. `LoginForm.tsx` dan `RegisterForm.tsx`: menambahkan `aria-describedby` form ke id
   ringkasan error agar error form terhubung eksplisit ke form di samping live region.
2. `LogoutButton.tsx`: menambahkan `aria-describedby` tombol ke id error logout saat
   error tampil.

Tidak ditemukan cacat layout/aksesibilitas lain yang memerlukan perubahan struktur
komponen; perilaku guard route tidak diubah.

## Keamanan token, session id, dan password

- Tidak ada `localStorage`, `sessionStorage`, `document.cookie`,
  header `Authorization`/`Bearer`, atau `console.log/info/warn/error` pada seluruh source
  frontend produksi (`app/`, `components/`, `lib/`, `middleware.ts`), diaudit otomatis.
  Satu-satunya akses location adalah helper terpusat
  `lib/auth/browser-navigation.ts` yang dipakai untuk navigasi penuh saat sesi
  berakhir/logout (lihat `docs/technical-design/frontend-session-guard.md`).
- Cookie sesi tetap HttpOnly/SameSite=Lax dari backend; browser hanya mengandalkan
  `credentials: "include"` pada klien `/api/v1`, proxy meneruskan `Cookie`/`Set-Cookie`
  tanpa logging, dan server guard/middleware meneruskan header `Cookie` request.
- Password hanya berada di state input sementara dan body JSON; URL, tujuan redirect,
  DOM error, dan log tidak pernah memuat password, email sebagai query, atau token.
- Pesan error dari server dinormalisasi ke pesan tetap/aman; HTML, stack trace, atau
  detail internal tidak dirender.

## Konvensi reusable

- Test baru mengikuti pola `node:test` + `registerTsxLoader()` dan memulihkan global
  (`fetch`, env `API_INTERNAL_URL`, stub headers/navigation) di `afterEach`.
- Audit UI ditulis sebagai test yang dapat dijalankan ulang tanpa browser: render SSR untuk
  atribut aksesibilitas dan inspeksi source untuk kelas layout serta larangan
  storage/cookie/log/lebar tetap.
- Untuk perubahan UI berikutnya, pertahankan kontrak `min-w-0`/`w-full`/`break-words`,
  `focus-visible:ring-2`, `aria-invalid`/`aria-describedby`, `role`/`aria-live`, dan
  `aria-busy` saat loading; jalankan `make lint`, `make test`, `make build`, `make check`.
