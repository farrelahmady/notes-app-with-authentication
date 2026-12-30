# Konvensi transport dan autentikasi frontend

- Browser hanya memanggil API lewat `lib/api/client.ts` (`apiRequest`) atau adapter `lib/api/auth.ts`. Semua panggilan memakai path relatif `/api/v1`, `credentials: "include"`, `cache: "no-store"`, dan tidak pernah menyimpan token/session id/password di storage, URL, atau log.
- Amplop Core Standard: sukses `{ data, meta? }` dibaca dari field `data`; error `{ error: { code, message, details?, requestId? } }` dinormalisasi menjadi `ApiError` (`status`, `code`, `message`, `details?`, `requestId?`, `kind`). Pesan HTML mentah/stack trace tidak pernah menjadi pesan UI.
- Mode auth klien: `none` (login/register, 401 tidak memicu expiry), `session` (401 memicu event `session-expired` terpusat), dan `logout` (401 dianggap logout sukses).
- Route handler BFF `app/api/v1/[...path]/route.ts` meneruskan GET/POST/PUT/PATCH/DELETE ke `API_INTERNAL_URL` saat runtime (default lokal `http://127.0.0.1:8080`), meneruskan query/body/Cookie/Content-Type/Accept, mengembalikan status/body/Content-Type/seluruh `Set-Cookie`, menolak path di luar `/api/v1`, tidak mengikuti redirect upstream, dan selalu `Cache-Control: no-store`.
- Kode server memakai `lib/api/server.ts` / `lib/auth/server.ts` (`verifySession` tri-state fail-closed) dengan Cookie dari request, `cache: "no-store"`, `redirect: "manual"`, dan timeout.
- Sanitasi redirect terpusat di `lib/auth/redirect.ts`: default `/notes`; hanya menerima path relatif same-origin yang diawali satu `/`, menolak URL absolut, `//`, backslash, control character, `/login`, dan `/register`.
