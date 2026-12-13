import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import type { z } from "zod";
import { logger, type Logger } from "@/server/lib/logger";
import { AppError, Errors, toAppError, zodIssues } from "@/server/lib/errors";

/**
 * Pembungkus standar untuk semua route handler REST (/api/v1/*):
 * - requestId di header `x-request-id` dan di setiap log
 * - semua error diubah ke bentuk JSON konsisten (lihat errors.ts)
 * - error 5xx dicatat lengkap di log, tetapi detailnya tidak dikirim ke klien
 *
 * Autentikasi (sesi/token API) ditambahkan di Tahap 4 lewat opsi di sini.
 */

type RouteParams = Record<string, string | string[] | undefined>;

export type ApiContext<P extends RouteParams = RouteParams> = {
  req: NextRequest;
  params: P;
  requestId: string;
  log: Logger;
};

type Handler<P extends RouteParams> = (ctx: ApiContext<P>) => Promise<Response>;

export function withApi<P extends RouteParams = RouteParams>(handler: Handler<P>) {
  return async (req: NextRequest, segment: { params: Promise<P> }): Promise<Response> => {
    const requestId = safeRequestId(req.headers.get("x-request-id"));
    const log = logger.child({ requestId, method: req.method, path: req.nextUrl.pathname });
    const started = performance.now();

    let response: Response;
    try {
      const params = segment?.params ? await segment.params : ({} as P);
      response = await handler({ req, params, requestId, log });
    } catch (err) {
      const appError = toAppError(err);
      if (appError.status >= 500) {
        log.error({ err: appError.cause ?? err }, "unhandled error");
      } else {
        log.warn({ code: appError.code }, appError.message);
      }
      response = NextResponse.json(appError.toJSON(), { status: appError.status });
    }

    response.headers.set("x-request-id", requestId);
    response.headers.set("cache-control", "no-store");
    log.info({ status: response.status, ms: Math.round(performance.now() - started) }, "request");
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
const MAX_JSON_BYTES = 1_000_000;

/** Membaca dan memvalidasi body JSON dengan skema Zod. */
export async function parseJson<S extends z.ZodType>(req: NextRequest, schema: S): Promise<z.infer<S>> {
  const contentType = req.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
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

function payloadTooLarge() {
  return new AppError("PAYLOAD_TOO_LARGE", `Body melebihi batas ${MAX_JSON_BYTES / 1_000_000} MB.`);
}

/**
 * Membaca body sebagai teks dengan batas byte. Ditolak lebih awal lewat Content-Length,
 * lalu dihitung per chunk saat streaming, sehingga body raksasa tidak pernah dimuat utuh ke memori.
 */
async function readBodyLimited(req: NextRequest, maxBytes: number): Promise<string> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw payloadTooLarge();
  if (!req.body) return "";

  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel();
      throw payloadTooLarge();
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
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
