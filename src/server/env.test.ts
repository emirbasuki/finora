import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const BASE = {
  DATABASE_URL: "postgresql://u:p@localhost:5433/db",
  BETTER_AUTH_SECRET: "x".repeat(40),
  BETTER_AUTH_URL: "http://localhost:3000",
};

let saved: NodeJS.ProcessEnv;

beforeEach(() => {
  saved = { ...process.env };
  vi.resetModules();
});
afterEach(() => {
  process.env = saved;
});

async function load(vars: Record<string, string | undefined>) {
  process.env = { ...BASE, ...vars } as unknown as NodeJS.ProcessEnv;
  const mod = await import("./env");
  return mod.env;
}

describe("env()", () => {
  it("ALLOW_REGISTRATION default: true di development, false di production", async () => {
    expect((await load({ NODE_ENV: "development" }))().ALLOW_REGISTRATION).toBe(true);
    vi.resetModules();
    expect((await load({ NODE_ENV: "production" }))().ALLOW_REGISTRATION).toBe(false);
  });

  it("ALLOW_REGISTRATION eksplisit dihormati", async () => {
    expect((await load({ NODE_ENV: "production", ALLOW_REGISTRATION: "true" }))().ALLOW_REGISTRATION).toBe(true);
    vi.resetModules();
    expect((await load({ NODE_ENV: "development", ALLOW_REGISTRATION: "false" }))().ALLOW_REGISTRATION).toBe(false);
  });

  it("menolak secret contoh dari .env.example di production", async () => {
    const env = await load({ NODE_ENV: "production", BETTER_AUTH_SECRET: "ganti-dengan-string-acak-minimal-32-karakter" });
    expect(() => env()).toThrow(/BETTER_AUTH_SECRET/);
  });

  it("menolak secret pendek", async () => {
    const env = await load({ BETTER_AUTH_SECRET: "pendek" });
    expect(() => env()).toThrow(/minimal 32/);
  });

  it("AUTH_TRUSTED_PROXIES & AUTH_IP_HEADERS diurai dari daftar koma", async () => {
    const e = (await load({ AUTH_TRUSTED_PROXIES: "127.0.0.1, 10.0.0.0/24,", AUTH_IP_HEADERS: "x-real-ip" }))();
    expect(e.AUTH_TRUSTED_PROXIES).toEqual(["127.0.0.1", "10.0.0.0/24"]);
    expect(e.AUTH_IP_HEADERS).toEqual(["x-real-ip"]);
    vi.resetModules();
    const d = (await load({}))();
    expect(d.AUTH_TRUSTED_PROXIES).toEqual([]);
    expect(d.AUTH_IP_HEADERS).toEqual(["x-forwarded-for"]);
  });

  it("CRON_SECRET opsional, tetapi minimal 32 karakter bila diisi", async () => {
    expect((await load({}))().CRON_SECRET).toBeUndefined();
    vi.resetModules();
    expect((await load({ CRON_SECRET: "c".repeat(32) }))().CRON_SECRET).toBe("c".repeat(32));
    vi.resetModules();
    const env = await load({ CRON_SECRET: "pendek" });
    expect(() => env()).toThrow(/CRON_SECRET minimal 32/);
  });

  const R2 = {
    STORAGE_DRIVER: "r2",
    R2_ACCOUNT_ID: "a".repeat(32),
    R2_ACCESS_KEY_ID: "key",
    R2_SECRET_ACCESS_KEY: "secret",
    R2_BUCKET: "finora-attachments",
  };

  it("STORAGE_DRIVER default local; r2 butuh kredensial R2 lengkap", async () => {
    expect((await load({}))().STORAGE_DRIVER).toBe("local");
    vi.resetModules();
    expect((await load(R2))().STORAGE_DRIVER).toBe("r2");
    vi.resetModules();
    const env = await load({ STORAGE_DRIVER: "r2" });
    expect(() => env()).toThrow(/R2_ACCESS_KEY_ID[\s\S]*R2_SECRET_ACCESS_KEY[\s\S]*R2_BUCKET/);
    vi.resetModules();
    const bad = await load({ ...R2, R2_ACCOUNT_ID: "bukan-hex" });
    expect(() => bad()).toThrow(/R2_ACCOUNT_ID/);
  });

  it("r2 dengan R2_ENDPOINT tidak butuh R2_ACCOUNT_ID", async () => {
    const { R2_ACCOUNT_ID: _omit, ...rest } = R2;
    void _omit;
    const e = (await load({ ...rest, R2_ENDPOINT: "http://localhost:9000" }))();
    expect(e.R2_ENDPOINT).toBe("http://localhost:9000");
  });

  it("production di Vercel: STORAGE_DRIVER=db tanpa kredensial tambahan diterima", async () => {
    const prod = { NODE_ENV: "production", VERCEL: "1", BETTER_AUTH_URL: "https://finora.vercel.app", CRON_SECRET: "c".repeat(32) };
    expect((await load({ ...prod, STORAGE_DRIVER: "db" }))().STORAGE_DRIVER).toBe("db");
  });

  it("production di Vercel: wajib STORAGE_DRIVER db/r2 dan CRON_SECRET", async () => {
    const prod = { NODE_ENV: "production", VERCEL: "1", BETTER_AUTH_URL: "https://finora.vercel.app" };
    const a = await load(prod);
    expect(() => a()).toThrow(/STORAGE_DRIVER[\s\S]*CRON_SECRET/);
    vi.resetModules();
    const b = await load({ ...prod, ...R2 });
    expect(() => b()).toThrow(/CRON_SECRET/);
    vi.resetModules();
    const ok = (await load({ ...prod, ...R2, CRON_SECRET: "c".repeat(32) }))();
    expect(ok.STORAGE_DRIVER).toBe("r2");
  });

  it("production tanpa VERCEL boleh STORAGE_DRIVER=local", async () => {
    expect((await load({ NODE_ENV: "production" }))().STORAGE_DRIVER).toBe("local");
  });

  it("production: BETTER_AUTH_URL harus https kecuali localhost/127.0.0.1", async () => {
    const bad = await load({ NODE_ENV: "production", BETTER_AUTH_URL: "http://finora.example.com" });
    expect(() => bad()).toThrow(/BETTER_AUTH_URL/);
    vi.resetModules();
    expect((await load({ NODE_ENV: "production", BETTER_AUTH_URL: "http://localhost:3100" }))().NODE_ENV).toBe("production");
    vi.resetModules();
    expect((await load({ NODE_ENV: "production", BETTER_AUTH_URL: "http://127.0.0.1:3100" }))().NODE_ENV).toBe("production");
    vi.resetModules();
    expect((await load({ NODE_ENV: "production", BETTER_AUTH_URL: "https://finora.vercel.app" }))().NODE_ENV).toBe("production");
    vi.resetModules();
    expect((await load({ NODE_ENV: "development", BETTER_AUTH_URL: "http://finora.example.com" }))().NODE_ENV).toBe("development");
  });
});
