import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import type { DateOnly } from "@/lib/dates";
import { db } from "@/server/db";
import { createAccountSchema, type AccountTypeValue } from "@/server/modules/accounts/accounts.schema";
import { createAccount } from "@/server/modules/accounts/accounts.service";
import { getAccountBalance } from "@/server/modules/ledger/balances";
import { createTransactionSchema } from "@/server/modules/transactions/transactions.schema";
import { createTransaction } from "@/server/modules/transactions/transactions.service";
import { initializeUserData } from "@/server/modules/users/initialize-user";
import { req } from "./auth-helpers";

export { db };

export const d = (value: string) => value as DateOnly;

/** User untuk uji level service: email acak + profil + 30 kategori bawaan. */
export async function makeUser(label = "fin"): Promise<string> {
  const user = await db.user.create({
    data: { name: `Test ${label}`, email: `${label}-${randomUUID().slice(0, 8)}@finora-test.local` },
  });
  await initializeUserData(db, user.id);
  return user.id;
}

export async function removeUsers(ids: string[]) {
  await db.user.deleteMany({ where: { id: { in: ids } } });
}

/** Id kategori berdasarkan nama (dan nama induk bila subkategori). */
export async function catId(userId: string, name: string, parentName?: string): Promise<string> {
  const row = await db.category.findFirstOrThrow({
    where: { userId, name, parent: parentName ? { name: parentName } : null },
  });
  return row.id;
}

export async function sysCatId(userId: string, systemKey: string): Promise<string> {
  return (await db.category.findUniqueOrThrow({ where: { userId_systemKey: { userId, systemKey } } })).id;
}

export async function mkAccount(
  userId: string,
  name: string,
  opts: {
    type?: AccountTypeValue;
    currency?: string;
    opening?: string;
    openingDate?: string;
  } = {},
) {
  return createAccount(
    userId,
    createAccountSchema.parse({
      name,
      type: opts.type ?? "BANK",
      currency: opts.currency ?? "IDR",
      openingBalance: opts.opening,
      openingDate: opts.openingDate,
    }),
  );
}

/** Memanggil createTransaction dengan input mentah (string) yang diparse skema seperti route. */
export function mkTx(userId: string, raw: Record<string, unknown>, opts?: Parameters<typeof createTransaction>[2]) {
  return createTransaction(userId, createTransactionSchema.parse(raw), opts);
}

export async function balance(userId: string, accountId: string, asOf?: string): Promise<string> {
  return (await getAccountBalance(userId, accountId, asOf as DateOnly | undefined)).toFixed(4);
}

export async function liveTxCount(userId: string) {
  return db.transaction.count({ where: { userId, deletedAt: null } });
}

// ---------------------------------------------------------------------------
// Pemanggilan route handler
// ---------------------------------------------------------------------------

type Handler = (req: NextRequest, segment: { params: Promise<never> }) => Promise<Response>;

export type Actor = { cookie?: string; bearer?: string };

export type CallOpts = Actor & {
  method?: string;
  body?: unknown;
  id?: string;
  /** Segmen dinamis tambahan (mis. txId, priceId); `id` tetap lewat opsi `id`. */
  params?: Record<string, string>;
  origin?: string | null;
  headers?: Record<string, string>;
};

/** Memanggil route handler dan mem-parse JSON-nya (bila ada). */
export async function call(handler: unknown, path: string, opts: CallOpts = {}) {
  const { id, params, ...rest } = opts;
  const request = req(path, rest);
  const segment = { params: Promise.resolve({ ...(id ? { id } : {}), ...params }) } as { params: Promise<never> };
  const res = await (handler as Handler)(request, segment);
  const text = await res.text();
  let json: Json = {};
  try {
    json = text ? (JSON.parse(text) as Json) : {};
  } catch {
    // bukan JSON (mis. unduhan file)
  }
  return { res, status: res.status, json, data: json.data, error: json.error, text };
}

// Bentuk respons uji dinamis; cast di satu tempat saja.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = { data?: any; error?: any };

/** Unggah multipart (field "file") ke route lampiran. */
export async function callUpload(
  handler: unknown,
  path: string,
  actor: Actor & { id?: string },
  file: { name: string; bytes: Uint8Array; type?: string },
) {
  const form = new FormData();
  form.append("file", new File([file.bytes as BlobPart], file.name, { type: file.type ?? "application/octet-stream" }));
  const headers: Record<string, string> = { origin: "http://localhost:3000" };
  if (actor.cookie) headers.cookie = actor.cookie;
  if (actor.bearer) headers.authorization = `Bearer ${actor.bearer}`;
  const request = new NextRequest(`http://localhost:3000${path}`, { method: "POST", headers, body: form });
  const res = await (handler as Handler)(request, { params: Promise.resolve({ id: actor.id }) as Promise<never> });
  const text = await res.text();
  let json: Json = {};
  try {
    json = text ? (JSON.parse(text) as Json) : {};
  } catch {
    // bukan JSON
  }
  return { res, status: res.status, json, data: json.data, error: json.error };
}

export const JPEG = (size = 64) => {
  const b = new Uint8Array(size);
  b.set([0xff, 0xd8, 0xff, 0xe0]);
  return b;
};
export const PNG = () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
export const PDF = () => new TextEncoder().encode("%PDF-1.4\n%%EOF");
export const WEBP = () => new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ");
export const HEIC = () => {
  const b = new Uint8Array(16);
  b.set(new TextEncoder().encode("ftypheic"), 4);
  return b;
};
