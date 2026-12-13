import "server-only";
import type { NextRequest } from "next/server";
import { auth } from "@/server/auth/auth";
import { env } from "@/server/env";
import { AppError } from "@/server/lib/errors";
import type { ApiScope } from "@/server/modules/api-tokens/scopes";
import { verifyApiToken } from "@/server/modules/api-tokens/api-tokens.service";

/** Siapa yang memanggil API. Semua query data WAJIB memakai `userId` dari sini. */
export type Principal =
  | { via: "session"; userId: string; sessionId: string }
  | { via: "token"; userId: string; tokenId: string; scopes: ApiScope[] };

/**
 * - "session"          : hanya cookie sesi (UI web). Default.
 * - "token"            : hanya token API (Shortcut/Excel).
 * - "session-or-token" : keduanya; header Authorization diutamakan.
 */
export type AuthMode = "session" | "token" | "session-or-token";

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function bearerToken(req: NextRequest): string | null {
  const header = req.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match?.[1]) throw new AppError("UNAUTHORIZED", "Header Authorization harus berformat: Bearer <token>.");
  return match[1];
}

/**
 * Perlindungan CSRF untuk request berbasis cookie: mutasi harus berasal dari origin aplikasi.
 * Cookie sesi juga SameSite=Lax dan body wajib JSON, jadi ini lapisan tambahan.
 */
function assertSameOrigin(req: NextRequest) {
  if (!UNSAFE_METHODS.has(req.method)) return;
  const appOrigin = new URL(env().BETTER_AUTH_URL).origin;
  const origin = req.headers.get("origin");
  const fetchSite = req.headers.get("sec-fetch-site");
  // Browser modern selalu mengirim salah satu header ini untuk mutasi; bila keduanya
  // tidak ada, asal request tidak bisa dipastikan sehingga ditolak.
  if (!origin && !fetchSite) {
    throw new AppError("FORBIDDEN", "Asal permintaan tidak dapat diverifikasi.");
  }
  if ((origin && origin !== appOrigin) || fetchSite === "cross-site" || fetchSite === "same-site") {
    throw new AppError("FORBIDDEN", "Permintaan lintas situs ditolak.");
  }
}

export async function authenticate(req: NextRequest, mode: AuthMode, scopes: ApiScope[] = []): Promise<Principal> {
  const token = mode === "session" ? null : bearerToken(req);

  if (token) {
    const principal = await verifyApiToken(token);
    const missing = scopes.filter((s) => !principal.scopes.includes(s));
    if (missing.length > 0) {
      throw new AppError("FORBIDDEN", "Token tidak memiliki hak akses untuk operasi ini.", {
        details: { requiredScopes: missing },
      });
    }
    return { via: "token", ...principal };
  }

  if (mode === "token") {
    throw new AppError("UNAUTHORIZED", "Endpoint ini memerlukan token API (Authorization: Bearer <token>).");
  }

  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) throw new AppError("UNAUTHORIZED", "Silakan masuk terlebih dahulu.");
  assertSameOrigin(req);
  return { via: "session", userId: session.user.id, sessionId: session.session.id };
}
