/**
 * Pemanggil REST API Finora dari komponen client (same-origin, cookie sesi).
 * Melempar ApiClientError berisi pesan server yang aman ditampilkan.
 */
export class ApiClientError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

export async function apiFetch<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? "GET",
    headers: init.body === undefined ? undefined : { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    credentials: "same-origin",
    cache: "no-store",
  });

  if (res.status === 204) return undefined as T;

  const payload = (await res.json().catch(() => null)) as
    | { data?: T; error?: { code?: string; message?: string; details?: unknown } }
    | null;

  if (!res.ok) {
    throw new ApiClientError(
      payload?.error?.message ?? "Terjadi kesalahan. Coba lagi.",
      res.status,
      payload?.error?.code,
      payload?.error?.details,
    );
  }
  return payload?.data as T;
}
