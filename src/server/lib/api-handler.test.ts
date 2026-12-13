import { NextRequest, NextResponse } from "next/server";
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

// env() membaca process.env saat logger diimpor, jadi atur sebelum impor dinamis.
let mod: typeof import("./api-handler");
let errors: typeof import("./errors");

beforeAll(async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.DATABASE_URL ??= "postgresql://user:pass@localhost:5433/finora_test";
  process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret-0000";
  process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
  mod = await import("./api-handler");
  errors = await import("./errors");
});

const url = "http://localhost/api/v1/x";
const emptySegment = { params: Promise.resolve({}) };

function jsonRequest(body: string, headers: Record<string, string> = { "content-type": "application/json" }) {
  return new NextRequest(url, { method: "POST", body, headers });
}

describe("withPublicApi (pembungkus dasar)", () => {
  it("handler sukses: status, body { data }, header x-request-id dan cache-control", async () => {
    const handler = mod.withPublicApi(async () => mod.ok({ hello: "dunia" }));
    const res = await handler(new NextRequest(url), emptySegment);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { hello: "dunia" } });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("x-request-id baru berbeda untuk tiap request", async () => {
    const handler = mod.withPublicApi(async () => mod.ok(null));
    const a = await handler(new NextRequest(url), emptySegment);
    const b = await handler(new NextRequest(url), emptySegment);
    expect(a.headers.get("x-request-id")).not.toBe(b.headers.get("x-request-id"));
  });

  it("x-request-id dari request dipakai ulang dan diteruskan ke handler", async () => {
    let seen = "";
    const handler = mod.withPublicApi(async ({ requestId }) => {
      seen = requestId;
      return mod.ok({});
    });
    const res = await handler(new NextRequest(url, { headers: { "x-request-id": "abc-123" } }), emptySegment);
    expect(res.headers.get("x-request-id")).toBe("abc-123");
    expect(seen).toBe("abc-123");
  });

  it("params route di-await dan diteruskan", async () => {
    const handler = mod.withPublicApi<{ id: string }>(async ({ params }) => mod.ok({ id: params.id }));
    const res = await handler(new NextRequest(url), { params: Promise.resolve({ id: "42" }) });
    expect(await res.json()).toEqual({ data: { id: "42" } });
  });

  it("created -> 201, noContent -> 204", async () => {
    const c = await mod.withPublicApi(async () => mod.created({ a: 1 }))(new NextRequest(url), emptySegment);
    expect(c.status).toBe(201);
    const n = await mod.withPublicApi(async () => mod.noContent())(new NextRequest(url), emptySegment);
    expect(n.status).toBe(204);
    expect(n.headers.get("cache-control")).toBe("no-store");
  });

  it("handler melempar AppError -> status dan body error", async () => {
    const handler = mod.withPublicApi(async () => {
      throw errors.Errors.notFound("Akun");
    });
    const res = await handler(new NextRequest(url), emptySegment);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "NOT_FOUND", message: "Akun tidak ditemukan." } });
    expect(res.headers.get("x-request-id")).toBeTruthy();
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("handler melempar Error biasa -> 500 tanpa pesan asli", async () => {
    const handler = mod.withPublicApi(async () => {
      throw new Error("koneksi ke db-internal:5432 gagal, password=hunter2");
    });
    const res = await handler(new NextRequest(url), emptySegment);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("db-internal");
    expect(JSON.parse(text)).toEqual({ error: { code: "INTERNAL_ERROR", message: "Terjadi kesalahan pada server." } });
    expect(res.headers.get("x-request-id")).toBeTruthy();
  });

  it("ZodError yang dilempar handler -> 422", async () => {
    const handler = mod.withPublicApi(async () => {
      z.object({ a: z.string() }).parse({});
      return mod.ok(null);
    });
    const res = await handler(new NextRequest(url), emptySegment);
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(body.error.details[0].path).toBe("a");
  });

  it("header kustom dari handler dipertahankan", async () => {
    const handler = mod.withPublicApi(async () => {
      const r = NextResponse.json({ data: 1 });
      r.headers.set("x-custom", "y");
      return r;
    });
    const res = await handler(new NextRequest(url), emptySegment);
    expect(res.headers.get("x-custom")).toBe("y");
  });
});

describe("parseJson", () => {
  const schema = z.object({ name: z.string().min(1), amount: z.string() });

  it("mengembalikan data terparse", async () => {
    const data = await mod.parseJson(jsonRequest(JSON.stringify({ name: "Makan", amount: "1000.0000", extra: 1 })), schema);
    expect(data).toEqual({ name: "Makan", amount: "1000.0000" });
  });

  it("content-type charset tetap diterima", async () => {
    const req = jsonRequest(JSON.stringify({ name: "a", amount: "1" }), { "content-type": "application/json; charset=utf-8" });
    await expect(mod.parseJson(req, schema)).resolves.toBeTruthy();
  });

  it("menolak content-type salah / hilang -> BAD_REQUEST 400", async () => {
    for (const headers of [
      { "content-type": "text/plain" },
      { "content-type": "text/plain; x=application/json" },
      { "content-type": "application/jsonx" },
      {} as Record<string, string>,
    ]) {
      const req = new NextRequest(url, { method: "POST", body: "{}", headers });
      const err = await mod.parseJson(req, schema).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(errors.AppError);
      expect((err as InstanceType<typeof errors.AppError>).code).toBe("BAD_REQUEST");
      expect((err as InstanceType<typeof errors.AppError>).status).toBe(400);
    }
  });

  it("menolak JSON rusak -> BAD_REQUEST", async () => {
    const err = await mod.parseJson(jsonRequest("{nama:"), schema).catch((e: unknown) => e);
    expect((err as InstanceType<typeof errors.AppError>).code).toBe("BAD_REQUEST");
    expect((err as Error).message).toBe("Body bukan JSON yang valid.");
  });

  it("body kosong diperlakukan sebagai undefined -> gagal skema 422", async () => {
    const err = await mod.parseJson(jsonRequest(""), schema).catch((e: unknown) => e);
    expect((err as InstanceType<typeof errors.AppError>).code).toBe("VALIDATION_ERROR");
  });

  it("menolak body > 1 MiB saat streaming -> PAYLOAD_TOO_LARGE 413", async () => {
    const big = JSON.stringify({ name: "x".repeat(1_048_577), amount: "1" });
    const err = (await mod.parseJson(jsonRequest(big), schema).catch((e: unknown) => e)) as InstanceType<
      typeof errors.AppError
    >;
    expect(err.code).toBe("PAYLOAD_TOO_LARGE");
    expect(err.status).toBe(413);
  });

  it("menolak lebih awal lewat Content-Length yang terlalu besar", async () => {
    const req = jsonRequest(JSON.stringify({ name: "a", amount: "1" }), {
      "content-type": "application/json",
      "content-length": "5000000",
    });
    const err = (await mod.parseJson(req, schema).catch((e: unknown) => e)) as InstanceType<typeof errors.AppError>;
    expect(err.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("batas dihitung dalam byte, bukan karakter (UTF-8 multibyte)", async () => {
    // 400.000 karakter "é" = 800.000 byte (lolos); 600.000 = 1.200.000 byte (ditolak).
    const ok = JSON.stringify({ name: "é".repeat(400_000), amount: "1" });
    await expect(mod.parseJson(jsonRequest(ok), schema)).resolves.toMatchObject({ amount: "1" });
    const tooBig = JSON.stringify({ name: "é".repeat(600_000), amount: "1" });
    const err = (await mod.parseJson(jsonRequest(tooBig), schema).catch((e: unknown) => e)) as InstanceType<
      typeof errors.AppError
    >;
    expect(err.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("gagal skema -> 422 dengan details path", async () => {
    const err = (await mod
      .parseJson(jsonRequest(JSON.stringify({ name: "", amount: 5 })), schema)
      .catch((e: unknown) => e)) as InstanceType<typeof errors.AppError>;
    expect(err.code).toBe("VALIDATION_ERROR");
    expect(err.status).toBe(422);
    const paths = (err.details as { path: string }[]).map((d) => d.path).sort();
    expect(paths).toEqual(["amount", "name"]);
  });

  it("end-to-end lewat withPublicApi: JSON gagal skema -> 422 body error", async () => {
    const handler = mod.withPublicApi(async ({ req }) => mod.ok(await mod.parseJson(req, schema)));
    const res = await handler(jsonRequest(JSON.stringify({ name: "ok" })), emptySegment);
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(body.error.details).toEqual([{ path: "amount", message: expect.any(String) }]);
  });
});

describe("parseQuery", () => {
  const schema = z.object({ page: z.coerce.number().int().min(1).default(1), q: z.string().optional() });

  it("memparse query string", () => {
    const req = new NextRequest(`${url}?page=3&q=kopi`);
    expect(mod.parseQuery(req, schema)).toEqual({ page: 3, q: "kopi" });
  });

  it("default dipakai bila query kosong", () => {
    expect(mod.parseQuery(new NextRequest(url), schema)).toEqual({ page: 1 });
  });

  it("gagal skema -> VALIDATION_ERROR 422 dengan details", () => {
    const req = new NextRequest(`${url}?page=0`);
    let err: unknown;
    try {
      mod.parseQuery(req, schema);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(errors.AppError);
    const app = err as InstanceType<typeof errors.AppError>;
    expect(app.status).toBe(422);
    expect((app.details as { path: string }[])[0]!.path).toBe("page");
  });
});

describe("x-request-id dari klien", () => {
  const handler = () => mod.withPublicApi(async () => mod.ok(null));
  it("dipakai ulang bila formatnya aman", async () => {
    const res = await handler()(new NextRequest(url, { headers: { "x-request-id": "req-123_abc.def" } }), emptySegment);
    expect(res.headers.get("x-request-id")).toBe("req-123_abc.def");
  });
  it.each(["a".repeat(65), "spasi tidak boleh", "x;y", "<script>"])("diganti UUID bila tidak aman: %j", async (bad) => {
    const res = await handler()(new NextRequest(url, { headers: { "x-request-id": bad } }), emptySegment);
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });
});
