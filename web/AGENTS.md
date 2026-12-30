# web/AGENTS.md

Next.js App Router + TypeScript strict + Tailwind v4.
Gunakan generated API client di `lib/api/`; jangan fetch mentah ke backend aplikasi.
Setiap perubahan endpoint/field yang dikonsumsi UI wajib diselaraskan dengan
`docs/api/openapi.yaml` di root repo; jangan menulis secret di file `.env.*`.
