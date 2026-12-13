import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AppError, ERROR_STATUS, Errors, toAppError, zodIssues } from "./errors";

describe("AppError", () => {
  it("status mengikuti kode", () => {
    for (const [code, status] of Object.entries(ERROR_STATUS)) {
      expect(new AppError(code as keyof typeof ERROR_STATUS, "x").status).toBe(status);
    }
  });

  it("toJSON berbentuk { error: { code, message } } tanpa details bila kosong", () => {
    const json = new AppError("NOT_FOUND", "Akun tidak ditemukan.").toJSON();
    expect(json).toEqual({ error: { code: "NOT_FOUND", message: "Akun tidak ditemukan." } });
    expect("details" in json.error).toBe(false);
  });

  it("toJSON menyertakan details bila ada", () => {
    const json = new AppError("CONFLICT", "x", { details: { constraint: "k" } }).toJSON();
    expect(json).toEqual({ error: { code: "CONFLICT", message: "x", details: { constraint: "k" } } });
  });

  it("JSON.stringify memakai toJSON (tidak membocorkan stack/cause)", () => {
    const e = new AppError("INTERNAL_ERROR", "Terjadi kesalahan pada server.", { cause: new Error("rahasia") });
    const text = JSON.stringify(e);
    expect(text).not.toContain("rahasia");
    expect(text).not.toContain("stack");
  });

  it("Errors helper", () => {
    expect(Errors.notFound("Akun").message).toBe("Akun tidak ditemukan.");
    expect(Errors.notFound().status).toBe(404);
    expect(Errors.unauthorized().status).toBe(401);
    expect(Errors.forbidden().status).toBe(403);
    expect(Errors.badRequest().status).toBe(400);
    expect(Errors.conflict("dup").code).toBe("CONFLICT");
    expect(Errors.validation("v", [1]).details).toEqual([1]);
  });
});

describe("toAppError()", () => {
  it("ZodError -> VALIDATION_ERROR 422 dengan details", () => {
    const schema = z.object({ name: z.string().min(1), nested: z.object({ n: z.number() }) });
    const result = schema.safeParse({ name: "", nested: { n: "x" } });
    expect(result.success).toBe(false);
    const err = toAppError(result.error);
    expect(err.code).toBe("VALIDATION_ERROR");
    expect(err.status).toBe(422);
    const details = err.details as { path: string; message: string }[];
    expect(details.map((d) => d.path).sort()).toEqual(["name", "nested.n"]);
    for (const d of details) expect(typeof d.message).toBe("string");
    expect(err.cause).toBe(result.error);
  });

  it("zodIssues menggabungkan path dengan titik", () => {
    const r = z.object({ a: z.array(z.object({ b: z.string() })) }).safeParse({ a: [{ b: 1 }] });
    expect(zodIssues(r.error!)[0]!.path).toBe("a.0.b");
  });

  it("AppError diteruskan apa adanya (identitas sama)", () => {
    const original = Errors.forbidden();
    expect(toAppError(original)).toBe(original);
  });

  it("error tak dikenal -> INTERNAL_ERROR 500 dengan pesan generik", () => {
    const original = new Error("password db=hunter2 gagal konek");
    const err = toAppError(original);
    expect(err.code).toBe("INTERNAL_ERROR");
    expect(err.status).toBe(500);
    expect(err.message).toBe("Terjadi kesalahan pada server.");
    expect(JSON.stringify(err.toJSON())).not.toContain("hunter2");
    expect(err.cause).toBe(original);
  });

  it.each([["string biasa"], [null], [undefined], [42], [{ foo: "bar" }]])("nilai non-Error %j -> INTERNAL_ERROR", (v) => {
    expect(toAppError(v).code).toBe("INTERNAL_ERROR");
  });

  describe("error Prisma (bentuk tiruan)", () => {
    const prismaError = (code: string, cause?: object) =>
      Object.assign(new Error("prisma"), {
        name: "PrismaClientKnownRequestError",
        code,
        meta: cause ? { driverAdapterError: { cause } } : undefined,
      });

    it("P2002 -> CONFLICT dengan nama constraint", () => {
      const err = toAppError(prismaError("P2002", { constraint: { index: "users_email_key" } }));
      expect(err.code).toBe("CONFLICT");
      expect(err.details).toEqual({ constraint: "users_email_key" });
    });
    it("P2003 -> CONFLICT", () => {
      expect(toAppError(prismaError("P2003")).code).toBe("CONFLICT");
    });
    it("P2025 -> NOT_FOUND", () => {
      expect(toAppError(prismaError("P2025")).code).toBe("NOT_FOUND");
    });
    it("23514 'ledger:' -> LEDGER_VIOLATION dengan reason tanpa prefix", () => {
      const err = toAppError(prismaError("P2039", { originalCode: "23514", originalMessage: "ledger: transaksi x tidak punya entry" }));
      expect(err.code).toBe("LEDGER_VIOLATION");
      expect(err.details).toEqual({ reason: "transaksi x tidak punya entry" });
    });
    it("23514 lain -> CONSTRAINT_VIOLATION dengan nama constraint", () => {
      const err = toAppError(
        prismaError("P2039", { originalCode: "23514", originalMessage: 'new row violates check constraint "accounts_currency_chk"' }),
      );
      expect(err.code).toBe("CONSTRAINT_VIOLATION");
      expect(err.details).toEqual({ constraint: "accounts_currency_chk" });
    });
    it("kode Prisma lain tanpa originalCode -> INTERNAL_ERROR", () => {
      expect(toAppError(prismaError("P2024")).code).toBe("INTERNAL_ERROR");
    });
    it("objek bernama mirip tapi tanpa code string diabaikan", () => {
      expect(toAppError({ name: "PrismaClientKnownRequestError", code: 5 }).code).toBe("INTERNAL_ERROR");
    });
  });
});

describe("toAppError: error Postgres mentah dan tipe kolom", () => {
  const driverError = (originalCode: string, originalMessage: string) =>
    Object.assign(new Error("driver"), {
      name: "DriverAdapterError",
      cause: { originalCode, originalMessage, kind: "postgres", code: originalCode },
    });

  it("DriverAdapterError mentah (gagal saat COMMIT) dengan pesan ledger -> LEDGER_VIOLATION 422", () => {
    const app = toAppError(driverError("23514", "ledger: transfer abc harus 2 entry"));
    expect(app.code).toBe("LEDGER_VIOLATION");
    expect(app.status).toBe(422);
    expect(app.details).toEqual({ reason: "transfer abc harus 2 entry" });
  });

  it("DriverAdapterError mentah unique/FK -> CONFLICT 409", () => {
    expect(toAppError(driverError("23505", "duplicate key")).code).toBe("CONFLICT");
    expect(toAppError(driverError("23503", "foreign key")).code).toBe("CONFLICT");
  });

  it.each(["22003", "22P02", "22007", "22008"])("kode %s (nilai/format kolom) -> VALIDATION_ERROR 422", (code) => {
    const prismaErr = Object.assign(new Error("x"), {
      name: "PrismaClientKnownRequestError",
      code: "P2039",
      meta: { driverAdapterError: { cause: { originalCode: code, originalMessage: "numeric field overflow" } } },
    });
    const app = toAppError(prismaErr);
    expect(app.code).toBe("VALIDATION_ERROR");
    expect(app.status).toBe(422);
    expect(JSON.stringify(app.toJSON())).not.toContain("numeric field overflow");
  });

  it("DriverAdapterError tanpa kode dikenal -> INTERNAL_ERROR", () => {
    expect(toAppError(driverError("57P01", "admin shutdown")).code).toBe("INTERNAL_ERROR");
  });
});
