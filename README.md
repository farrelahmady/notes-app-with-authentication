# Generated Application

Starter aplikasi PEO (Go chi + Next.js + PostgreSQL) — versi `0.1.0`.

## Menjalankan
1. `make setup`
2. Salin `.env.example` menjadi `.env` dan lengkapi nilainya.
3. `make migrate`
4. `make dev` (API + Web)

## Perintah
`make lint`, `make test`, `make openapi-check`, `make check`, `make build`,
`make migrate-status`, `make docker-build`.

## Kontrak API
`docs/api/openapi.yaml` adalah kontrak hidup repo ini. Setiap perubahan endpoint, field
request/response, status code, atau error behavior wajib memperbarui file tersebut dan
lulus `make openapi-check` (bagian dari `make check`).
