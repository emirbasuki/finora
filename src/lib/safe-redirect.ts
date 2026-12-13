/**
 * Validasi parameter ?next= agar tidak bisa dipakai untuk open redirect
 * (mis. ?next=//evil.com atau ?next=https://evil.com). Hanya path internal yang diterima.
 */
export function safeNextPath(next: string | null | undefined, fallback = "/dashboard"): string {
  if (!next || next.length > 500) return fallback;
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f\\]/.test(next)) return fallback;
  if (next.startsWith("/login") || next.startsWith("/register") || next.startsWith("/api/")) return fallback;
  return next;
}
