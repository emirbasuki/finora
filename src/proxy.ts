import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";

/**
 * Pengalihan cepat (optimistic): tanpa cookie sesi → ke /login.
 * Ini BUKAN pemeriksaan keamanan; validasi sesi sesungguhnya ada di layout (app)
 * lewat requireUser() dan di setiap API lewat withApi().
 */
export function proxy(request: NextRequest) {
  const hasSession = Boolean(getSessionCookie(request, { cookiePrefix: "finora" }));
  if (hasSession) return NextResponse.next();

  const login = new URL("/login", request.url);
  const next = request.nextUrl.pathname + request.nextUrl.search;
  if (next !== "/" && next !== "/dashboard") login.searchParams.set("next", next);
  return NextResponse.redirect(login);
}

export const config = {
  // Semua halaman kecuali API, aset Next, file statis, dan halaman auth.
  // Lookahead diakhiri "/" atau "$" agar /registerX atau /apix tidak ikut dikecualikan.
  matcher: [
    "/((?!api/|_next/static/|_next/image|favicon\\.ico$|robots\\.txt$|sitemap\\.xml$|manifest\\.webmanifest$|login(?:/|$)|register(?:/|$)|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
