# E2E Lintas-Layer Dua Pengguna, Logout, dan Sesi Kedaluwarsa

Task `e2e-two-users-session` menambahkan automated E2E lintas-layer yang
menjalankan API chi-golang dan UI Next.js nyata di atas PostgreSQL tanpa Docker
dan tanpa ketergantungan browser headless. Suite dijalankan terpisah lewat
`pnpm --dir web run test:e2e` (`web/package.json`) dan tidak dimasukkan ke
`make test`/`make check`.

## Arsitektur harness

- `web/tests/e2e/harness.mjs` membaca `DATABASE_URL`, menjalankan migrasi
  idempoten `go run ./cmd/migrate up`, menyalakan `go run ./cmd/server` dan
  `next dev` pada port loopback acak yang dipilih dari port bebas, lalu menunggu
  `/api/v1/health` dan `/login` siap.
- API dijalankan dengan `API_PORT`, `DATABASE_URL`, `SESSION_TTL=1h`, dan
  `COOKIE_SECURE=false`; Next dijalankan dengan `API_INTERNAL_URL` menunjuk ke
  port API acak sehingga proxy `/api/v1` dan middleware guard memakai backend
  nyata.
- Harness mendaftarkan dan login dua pengguna unik berprefiks
  `e2e-<run-id>` melalui endpoint registrasi/login existing (melewati proxy
  Next.js), memverifikasi `GET /api/v1/auth/me`, lalu membuat minimal satu
  catatan seed per pengguna melalui `POST /api/v1/notes`.
- `web/tests/e2e/session-client.mjs` menyediakan `SessionClient` dengan cookie
  jar in-memory terisolasi per instance, selalu mengirim `credentials: include`,
  `cache: no-store`, dan `redirect: manual`, menyimpan/menghapus cookie dari
  `Set-Cookie`, menangkap cookie sesi untuk replay, serta helper auth/notes dan
  request UI/API. Nilai cookie, token, dan password tidak pernah masuk pesan
  error/diagnostik.
- Migrasi dijalankan otomatis oleh harness, sehingga `make migrate` tetap dapat
  dijalankan sebelumnya secara idempoten.

## Isolasi, expiry, dan cleanup

- Dua `SessionClient` A/B merepresentasikan dua browser context terisolasi.
  Setiap request lintas-pengguna diuji terhadap API langsung dan proxy
  `/api/v1` same-origin milik UI; route UI `/notes`, detail, dan edit diperiksa
  HTML-nya tidak memuat judul, isi, atau email pengguna lain.
- Logout diuji melalui endpoint same-origin yang dipanggil `LogoutButton`
  (`POST /api/v1/auth/logout` lewat proxy Next.js): respons 204, cookie
  penghapus, `sessions.revoked_at` terisi, replay cookie lama 401, dan UI
  `/notes` mengarahkan ke `/login?reason=expired` tanpa data catatan.
- Sesi kedaluwarsa disimulasikan deterministik lewat `UPDATE sessions SET
  expires_at = now() - interval '1 minute'` pada baris sesi test berdasarkan
  hash token. Tidak ada endpoint/flag bypass produksi dan tidak ada penantian
  TTL nyata.
- `cleanup()` dipanggil di hook `after`: menghapus `notes`, `sessions`, lalu
  `users` hanya untuk ID/email/prefix pengguna test, memverifikasi tidak ada
  baris test tersisa, dan memverifikasi jumlah baris `users`/`sessions`/`notes`
  non-test kembali ke baseline sebelum fixture dibuat. Proses API/Next dihentikan
  sebagai process group dan koneksi PostgreSQL ditutup.

## Konvensi reusable

- Test E2E baru sebaiknya memakai `startE2eHarness()` dan
  `SessionClient` agar tidak menduplikasi manajemen proses, cookie jar, atau
  cleanup. Jangan menambah endpoint bypass khusus test.
- Assertion UI dilakukan pada respons HTTP/HTML dan redirect tanpa bergantung
  pada styling atau browser. Assertion API memeriksa envelope
  `{error:{code,message,requestId}}`, status, `Content-Type`, `Cache-Control`,
  dan ketiadaan data pengguna lain.
- Test tidak menduplikasi cakupan registrasi/login dasar, CRUD, atau pencarian
  Epic sebelumnya; fokusnya pada isolasi dua sesi, otorisasi lintas-pengguna,
  logout, expiry, dan konsistensi error envelope.
