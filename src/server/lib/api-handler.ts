import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { logger, type Logger } from "@/server/lib/logger";
import { AppError, Errors, toAppError, zodIssues } from "@/server/lib/errors";
import { authenticate, type AuthMode, type Principal } from "@/server/auth/api-auth";
import type { ApiScope } from "@/server/modules/api-tokens/scopes";

/**
 * Pembungkus standar untuk semua route handler REST (/api/v1/*):
 * - autentikasi wajib secara default (sesi cookie); token API hanya bila diizinkan
 * - requestId di header `x-request-id` dan di setiap log
 * - semua error diubah ke bentuk JSON konsisten (lihat errors.ts)
 * - error 5xx dicatat lengkap di log, tetapi detailnya tidak dikirim ke klien
 *
 *   export const GET = withApi(async ({ principal }) => ok(await list(principal.userId)));
 *   export const POST = withApi(handler, { auth: "session-or-token", scopes: ["transactions:write"] });
 *   export const GET = withPublicApi(async () => ok({ status: "ok" }));   // tanpa login
 */

type RouteParams = Record<string, string | string[] | undefined>;

type BaseContext<P extends RouteParams> = {
  req: NextRequest;
  params: P;
  requestId: string;
  log: Logger;
};

export type ApiContext<P extends RouteParams = RouteParams> = BaseContext<P> & { principal: Principal };
export type PublicApiContext<P extends RouteParams = RouteParams> = BaseContext<P>;

export type WithApiOptions = {
  /** Default "session". */
  auth?: AuthMode;
  /** Scope yang wajib dimiliki token API. Sesi web dianggap memiliki semua scope. */
  scopes?: ApiScope[];
};

type RouteHandler<P extends RouteParams> = (req: NextRequest, segment: { params: Promise<P> }) => Promise<Response>;

export function withApi<P extends RouteParams = RouteParams>(
  handler: (ctx: ApiContext<P>) => Promise<Response>,
  options: WithApiOptions = {},
): RouteHandler<P> {
  return wrap<P>(async (base) => {
    const principal = await authenticate(base.req, options.auth ?? "session", options.scopes ?? []);
    base.log = base.log.child({ userId: principal.userId, via: principal.via });
    return handler({ ...base, principal });
  });
}

/** Endpoint tanpa autentikasi. Pakai hanya untuk data yang memang publik (mis. health check). */
export function withPublicApi<P extends RouteParams = RouteParams>(
  handler: (ctx: PublicApiContext<P>) => Promise<Response>,
): RouteHandler<P> {
  return wrap<P>(handler);
}

function wrap<P extends RouteParams>(run: (ctx: BaseContext<P>) => Promise<Response>): RouteHandler<P> {
  return async (req, segment) => {
    const requestId = safeRequestId(req.headers.get("x-request-id"));
    const ctx: BaseContext<P> = {
      req,
      params: {} as P,
      requestId,
      log: logger.child({ requestId, method: req.method, path: req.nextUrl.pathname }),
    };
    const started = performance.now();

    let response: Response;
    try {
      ctx.params = segment?.params ? await segment.params : ({} as P);
      response = await run(ctx);
    } catch (err) {
      const appError = toAppError(err);
      if (appError.status >= 500) {
        ctx.log.error({ err: appError.cause ?? err }, "unhandled error");
      } else {
        ctx.log.warn({ code: appError.code }, appError.message);
      }
      response = NextResponse.json(appError.toJSON(), { status: appError.status });
    }

    response.headers.set("x-request-id", requestId);
    response.headers.set("cache-control", "no-store");
    ctx.log.info({ status: response.status, ms: Math.round(performance.now() - started) }, "request");
    return response;
  };
}

/** Request id dari klien hanya dipakai bila formatnya aman; selain itu dibuat baru. */
function safeRequestId(incoming: string | null): string {
  return incoming && /^[A-Za-z0-9._-]{1,64}$/.test(incoming) ? incoming : randomUUID();
}

/** Respons sukses. Decimal ter-serialisasi sebagai string lewat toJSON bawaannya. */
export function ok<T>(data: T, init: { status?: number } = {}) {
  return NextResponse.json({ data }, { status: init.status ?? 200 });
}

export function created<T>(data: T) {
  return ok(data, { status: 201 });
}

export function noContent() {
  return new NextResponse(null, { status: 204 });
}

/** Batas ukuran body JSON (1 MB); lampiran diunggah lewat endpoint terpisah. */
const MAX_JSON_BYTES = 1024 * 1024;

/** Membaca dan memvalidasi body JSON dengan skema Zod. */
export async function parseJson<S extends z.ZodType>(req: NextRequest, schema: S): Promise<z.infer<S>> {
  // Bandingkan tipe MIME-nya saja: "text/plain; x=application/json" harus ditolak.
  const mimeType = (req.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (mimeType !== "application/json") {
    throw Errors.badRequest("Content-Type harus application/json.");
  }
  const text = await readBodyLimited(req, MAX_JSON_BYTES);

  let body: unknown;
  try {
    body = text.length ? JSON.parse(text) : undefined;
  } catch {
    throw Errors.badRequest("Body bukan JSON yang valid.");
  }
  return validate(schema, body);
}

function payloadTooLarge(maxBytes = MAX_JSON_BYTES) {
  const mb = Math.floor((maxBytes / 1024 / 1024) * 10) / 10;
  return new AppError("PAYLOAD_TOO_LARGE", `Ukuran data melebihi batas ${mb} MB.`);
}

/**
 * Membaca body sebagai teks dengan batas byte. Ditolak lebih awal lewat Content-Length,
 * lalu dihitung per chunk saat streaming, sehingga body raksasa tidak pernah dimuat utuh ke memori.
 */
async function readBodyLimited(req: NextRequest, maxBytes: number): Promise<string> {
  return new TextDecoder().decode(await readBytesLimited(req, maxBytes));
}

/** Membaca body sampai batas byte; berhenti di tengah (413) tanpa menampung sisa body. */
async function readBytesLimited(req: NextRequest, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw payloadTooLarge(maxBytes);
  if (!req.body) return new Uint8Array();

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel();
      throw payloadTooLarge(maxBytes);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(received);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/**
 * Membaca satu file dari body multipart/form-data (field "file") dengan batas ukuran total.
 * Hanya untuk unggahan; endpoint lain tetap wajib JSON.
 */
export async function parseFileUpload(
  req: NextRequest,
  maxBytes: number,
): Promise<{ name: string; bytes: Uint8Array }> {
  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.split(";")[0]?.trim().toLowerCase() !== "multipart/form-data") {
    throw Errors.badRequest("Content-Type harus multipart/form-data.");
  }
  // Sedikit kelonggaran untuk header multipart di luar isi file.
  const raw = await readBytesLimited(req, maxBytes + 16 * 1024);
  let form: FormData;
  try {
    form = await new Response(raw as BodyInit, { headers: { "content-type": contentType } }).formData();
  } catch {
    throw Errors.badRequest("Body multipart tidak valid.");
  }
  const file = form.get("file");
  if (!(file instanceof File)) throw Errors.validation('Field "file" wajib berisi file.');
  return { name: file.name || "lampiran", bytes: new Uint8Array(await file.arrayBuffer()) };
}

/** Memvalidasi query string dengan skema Zod. */
export function parseQuery<S extends z.ZodType>(req: NextRequest, schema: S): z.infer<S> {
  return validate(schema, Object.fromEntries(req.nextUrl.searchParams));
}

function validate<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError("VALIDATION_ERROR", "Data yang dikirim tidak valid.", { details: zodIssues(result.error) });
  }
  return result.data;
}

/** Validasi segmen [id] di URL. ID bukan UUID diperlakukan sama dengan tidak ada (404). */
export function parseIdParam(value: string | string[] | undefined, what: string): string {
  const parsed = z.uuid().safeParse(value);
  if (!parsed.success) throw Errors.notFound(what);
  return parsed.data;
}
