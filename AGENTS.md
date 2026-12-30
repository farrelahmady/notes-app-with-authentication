# AGENTS.md — PEO Generated Application

Instruksi untuk coding agent di repository aplikasi ini.

## Stack
- Backend: Go + chi (`api/`), PostgreSQL, migrasi SQL berurutan di `api/migrations/`.
- Frontend: Next.js App Router (`web/`), TypeScript strict, Tailwind CSS v4.
- Kontrak API: `docs/api/openapi.yaml` adalah kontrak hidup repo ini (sumber kebenaran).

## Perintah standar
`make setup`, `make dev`, `make lint`, `make test`, `make check`, `make build`,
`make migrate`, `make migrate-status`, `make openapi-check`, `make docker-build`.

## Aturan wajib
- Ikuti `TaskContract` dan Technical Design Story. Jika keduanya menyimpang dari
  Application Standard, ikuti Technical Design/TaskContract secara eksplisit.
- TaskContract baru memakai `policy_version: "HYBRID_CHANGE_CONTROL_V1"`.
  Acceptance boundary adalah Story acceptance criteria. Role Task adalah klasifikasi
  ownership (WITHIN_OWNERSHIP/CROSS_BOUNDARY/UNRELATED), bukan hard allowlist;
  perubahan lintas layer boleh selama relevan dengan Story dan dijelaskan alasannya.
- Tulis alasan perubahan per file di `.peo/runtime/execution-report.json` (format
  `{"change_summary": "...", "files": [{"path": "...", "reason": "..."}]}`).
  File tanpa alasan dicatat sebagai `UNDECLARED_CHANGE` dan wajib diperiksa Reviewer.
- Jangan mengubah file protected: `peo.yaml`, `VERSION`, `AGENTS.md`,
  `api/AGENTS.md`, `web/AGENTS.md`, `.env`, `.git/**`, `.peo/**` (di luar runtime).
  `.env.*` boleh diubah tetapi tidak boleh berisi secret; PEO memindai sebelum commit.
- `docs/api/openapi.yaml` BUKAN file protected: setiap penambahan/perubahan/penghapusan
  endpoint, field request/response, status code, atau error behavior WAJIB memperbarui
  `docs/api/openapi.yaml` dan menjalankan `make openapi-check`.
- Frontend hanya memanggil backend lewat generated API client di `web/lib/api/`;
  dilarang memakai `fetch`/`axios` mentah untuk API aplikasi.
- Jangan commit/push/merge; PEO Git Manager yang membuat commit.
- Jangan pernah menulis secret ke repository, log, dokumentasi, atau file `.env.*`.
