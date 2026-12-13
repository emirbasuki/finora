import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { db } from "@/server/db";
import { AppError, Errors } from "@/server/lib/errors";
import { API_TOKEN_PREFIX, type ApiScope } from "./scopes";
import { MAX_TOKENS_PER_USER, type CreateApiTokenInput } from "./api-tokens.schema";

/**
 * Token API pribadi (iOS Shortcut, Excel Power Query).
 * - Token = "fin_" + 32 byte acak (base64url). Hanya ditampilkan SEKALI saat dibuat.
 * - DB hanya menyimpan SHA-256 dari token. Token berentropi tinggi, jadi hash cepat
 *   tanpa salt sudah aman (tidak bisa di-brute-force), dan memungkinkan lookup langsung.
 */

const LAST_USED_THROTTLE_MS = 60_000;

export function hashApiToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function generateToken(): string {
  return `${API_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export type ApiTokenView = {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
};

const viewSelect = {
  id: true,
  name: true,
  tokenPrefix: true,
  scopes: true,
  lastUsedAt: true,
  expiresAt: true,
  createdAt: true,
} as const;

export async function listApiTokens(userId: string): Promise<ApiTokenView[]> {
  return db.apiToken.findMany({
    where: { userId, revokedAt: null },
    select: viewSelect,
    orderBy: { createdAt: "desc" },
  });
}

export async function createApiToken(
  userId: string,
  input: CreateApiTokenInput,
): Promise<{ token: string; apiToken: ApiTokenView }> {
  const active = await db.apiToken.count({ where: { userId, revokedAt: null } });
  if (active >= MAX_TOKENS_PER_USER) {
    throw Errors.conflict(`Maksimal ${MAX_TOKENS_PER_USER} token aktif. Cabut token yang tidak dipakai.`);
  }

  const token = generateToken();
  const expiresAt = input.expiresInDays === null ? null : new Date(Date.now() + input.expiresInDays * 86_400_000);

  const apiToken = await db.$transaction(async (tx) => {
    const created = await tx.apiToken.create({
      data: {
        userId,
        name: input.name,
        tokenPrefix: token.slice(0, 12),
        tokenHash: hashApiToken(token),
        scopes: input.scopes,
        expiresAt,
      },
      select: viewSelect,
    });
    await tx.auditLog.create({
      data: {
        userId,
        entityType: "api_token",
        entityId: created.id,
        action: "CREATE",
        after: { name: created.name, scopes: created.scopes, expiresAt: created.expiresAt },
      },
    });
    return created;
  });

  return { token, apiToken };
}

export async function revokeApiToken(userId: string, tokenId: string): Promise<void> {
  await db.$transaction(async (tx) => {
    // Filter userId: token milik user lain diperlakukan sama dengan tidak ada (404, bukan 403).
    const result = await tx.apiToken.updateMany({
      where: { id: tokenId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count === 0) throw Errors.notFound("Token");
    await tx.auditLog.create({
      data: { userId, entityType: "api_token", entityId: tokenId, action: "DELETE" },
    });
  });
}

export type TokenPrincipal = { userId: string; tokenId: string; scopes: ApiScope[] };

/**
 * Memverifikasi token dari header Authorization. Melempar UNAUTHORIZED bila token
 * tidak dikenal, dicabut, atau kedaluwarsa, dengan pesan yang sama untuk semua kasus.
 */
export async function verifyApiToken(token: string): Promise<TokenPrincipal> {
  const invalid = () => new AppError("UNAUTHORIZED", "Token API tidak valid atau sudah kedaluwarsa.");
  if (!token.startsWith(API_TOKEN_PREFIX) || token.length > 100) throw invalid();

  const record = await db.apiToken.findUnique({
    where: { tokenHash: hashApiToken(token) },
    select: { id: true, userId: true, scopes: true, revokedAt: true, expiresAt: true, lastUsedAt: true },
  });
  if (!record || record.revokedAt || (record.expiresAt && record.expiresAt.getTime() <= Date.now())) {
    throw invalid();
  }

  if (!record.lastUsedAt || Date.now() - record.lastUsedAt.getTime() > LAST_USED_THROTTLE_MS) {
    // updateMany: tidak melempar bila token dihapus di antara lookup dan update.
    await db.apiToken.updateMany({ where: { id: record.id }, data: { lastUsedAt: new Date() } });
  }

  return { userId: record.userId, tokenId: record.id, scopes: record.scopes as ApiScope[] };
}
