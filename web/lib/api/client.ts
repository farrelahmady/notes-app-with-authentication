// Satu-satunya pintu komunikasi HTTP ke backend aplikasi.
// Generated types/client dari docs/api/openapi.yaml ditambahkan sesuai kontrak.
export async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const baseUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080";
  return fetch(`${baseUrl}/api/v1${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
}
