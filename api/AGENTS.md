# api/AGENTS.md

Go + chi; error envelope `{error:{code,message,details,requestId}}`, response `{data, meta}`.
Migration berurutan di `migrations/`; jangan edit migration yang sudah diterapkan.
Setiap perubahan/penambahan endpoint, field request/response, status code, atau error
behavior wajib disertai pembaruan `docs/api/openapi.yaml` di root repo dan lulus
`make openapi-check`.
