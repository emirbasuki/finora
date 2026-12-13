import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withApi, ok } from "@/server/lib/api-handler";
import { hashApiToken } from "@/server/modules/api-tokens/api-tokens.service";
import {
  APP_ORIGIN,
  TEST_PASSWORD,
  authRoute,
  callMe,
  cookieFrom,
  createAccount,
  createToken,
  db,
  deleteAccount,
  noParams,
  req,
  signIn,
  signOut,
  signUp,
  uniqueEmail,
  withId,
  type TestAccount,
} from "../support/auth-helpers";

const created: string[] = [];
async function newAccount(label: string) {
  const acc = await createAccount(label);
  created.push(acc.userId);
  return acc;
}

afterAll(async () => {
  for (const id of created) await deleteAccount(id);
  await db.$disconnect();
});

type Json = { data?: unknown; error?: unknown };
// Respons uji bentuknya dinamis; cast di satu tempat saja.
async function json(res: Response) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await res.json()) as { data: any; error: any } & Json;
}

describe("registrasi", () => {
  it("membuat user + profil + 30 kategori default dan langsung login", async () => {
    const { res, email, cookie } = await signUp();
    expect(res.status).toBe(200);
    expect(cookie).toContain("finora.session_token=");
    const user = await db.user.findUniqueOrThrow({ where: { email } });
    created.push(user.id);
    expect(await db.userProfile.count({ where: { userId: user.id } })).toBe(1);
    expect(await db.category.count({ where: { userId: user.id } })).toBe(30);
    const me = await callMe({ cookie });
    expect(me.status).toBe(200);
  });

  it("email duplikat ditolak", async () => {
    const acc = await newAccount("dup");
    const { res, cookie } = await signUp(acc.email);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(cookie).toBe("");
    expect(await db.user.count({ where: { email: acc.email } })).toBe(1);
  });

  it("kata sandi < 10 karakter ditolak dan user tidak dibuat", async () => {
    const email = uniqueEmail("short");
    const { res } = await signUp(email, "pendek123");
    expect(res.status).toBe(400);
    expect(await db.user.count({ where: { email } })).toBe(0);
  });

  it("kata sandi > 128 karakter ditolak", async () => {
    const email = uniqueEmail("long");
    const { res } = await signUp(email, "a".repeat(129));
    expect(res.status).toBe(400);
    expect(await db.user.count({ where: { email } })).toBe(0);
  });

  it.skip("ALLOW_REGISTRATION=false menolak pendaftaran (env di-cache saat modul dimuat; tidak praktis diubah saat runtime)", () => {});
});

describe("sign-in dan sign-out", () => {
  let acc: TestAccount;
  beforeAll(async () => {
    acc = await newAccount("signin");
  });

  it("kata sandi salah -> error, tanpa cookie sesi", async () => {
    const { res, cookie } = await signIn(acc.email, "salah-salah-salah");
    expect(res.status).toBe(401);
    expect(cookie).toBe("");
  });

  it("email tidak dikenal -> error, tanpa cookie sesi", async () => {
    const { res, cookie } = await signIn(uniqueEmail("ghost"), TEST_PASSWORD);
    expect(res.status).toBe(401);
    expect(cookie).toBe("");
  });

  it("kata sandi benar -> cookie sesi dan /me 200", async () => {
    const { res, cookie } = await signIn(acc.email, acc.password);
    expect(res.status).toBe(200);
    expect(cookie).toContain("finora.session_token=");
    const me = await callMe({ cookie });
    expect(me.status).toBe(200);
    expect((await json(me)).data.authenticatedVia).toBe("session");
  });

  it("sign-out membatalkan sesi: /me -> 401", async () => {
    const { cookie } = await signIn(acc.email, acc.password);
    expect((await callMe({ cookie })).status).toBe(200);
    const out = await signOut(cookie);
    expect(out.status).toBe(200);
    expect((await callMe({ cookie })).status).toBe(401);
  });
});

describe("GET /api/v1/me", () => {
  let acc: TestAccount;
  beforeAll(async () => {
    acc = await newAccount("me");
  });

  it("401 tanpa autentikasi", async () => {
    const res = await callMe({});
    expect(res.status).toBe(401);
    expect((await json(res)).error.code).toBe("UNAUTHORIZED");
  });

  it("200 dengan sesi, dan hanya memuat data user sendiri", async () => {
    const res = await callMe({ cookie: acc.cookie });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.data.authenticatedVia).toBe("session");
    expect(JSON.stringify(body)).not.toMatch(/passwordHash|tokenHash/);
  });

  it("200 dengan token valid (authenticatedVia: token)", async () => {
    const { token } = await createToken(acc.cookie);
    const res = await callMe({ bearer: token });
    expect(res.status).toBe(200);
    expect((await json(res)).data.authenticatedVia).toBe("token");
  });

  it("hash tersimpan != plaintext, berupa SHA-256 hex", async () => {
    const { token, id } = await createToken(acc.cookie);
    const row = await db.apiToken.findUniqueOrThrow({ where: { id } });
    expect(row.tokenHash).not.toBe(token);
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.tokenHash).toBe(hashApiToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it.each([
    ["Basic abc", "Basic abc"],
    ["Bearer tanpa token", "Bearer"],
    ["Bearer dengan spasi ganda", "Bearer a b"],
    ["token tanpa skema", "fin_abcdef"],
  ])("401 untuk header Authorization salah format: %s", async (_n, header) => {
    const res = await callMe({ headers: { authorization: header } });
    expect(res.status).toBe(401);
  });

  it("401 untuk token tidak dikenal", async () => {
    expect((await callMe({ bearer: "fin_tidak-dikenal-sama-sekali" })).status).toBe(401);
  });

  it("401 untuk token tanpa prefix fin_ dan token terlalu panjang", async () => {
    expect((await callMe({ bearer: "abc123" })).status).toBe(401);
    expect((await callMe({ bearer: "fin_" + "a".repeat(200) })).status).toBe(401);
  });

  it("header Bearer yang salah tidak jatuh kembali ke cookie sesi", async () => {
    const res = await callMe({ cookie: acc.cookie, bearer: "fin_tidak-dikenal" });
    expect(res.status).toBe(401);
  });

  it("401 untuk token yang dicabut", async () => {
    const { token, id } = await createToken(acc.cookie);
    expect((await callMe({ bearer: token })).status).toBe(200);
    const route = await import("@/app/api/v1/tokens/[id]/route");
    const del = await route.DELETE(req(`/api/v1/tokens/${id}`, { method: "DELETE", cookie: acc.cookie }), withId(id));
    expect(del.status).toBe(204);
    expect((await callMe({ bearer: token })).status).toBe(401);
    const row = await db.apiToken.findUniqueOrThrow({ where: { id } });
    expect(row.revokedAt).not.toBeNull();
  });

  it("401 untuk token kedaluwarsa", async () => {
    const { token, id } = await createToken(acc.cookie);
    await db.apiToken.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await callMe({ bearer: token })).status).toBe(401);
  });

  it("lastUsedAt terisi saat dipakai", async () => {
    const { token, id } = await createToken(acc.cookie);
    expect((await db.apiToken.findUniqueOrThrow({ where: { id } })).lastUsedAt).toBeNull();
    await callMe({ bearer: token });
    expect((await db.apiToken.findUniqueOrThrow({ where: { id } })).lastUsedAt).not.toBeNull();
  });
});

describe("scope token", () => {
  let acc: TestAccount;
  const route = withApi(async ({ principal }) => ok({ via: principal.via }), {
    auth: "session-or-token",
    scopes: ["transactions:write"],
  });
  const tokenOnly = withApi(async ({ principal }) => ok({ via: principal.via }), { auth: "token" });
  const call = (h: typeof route, opts: Parameters<typeof req>[1]) => h(req("/api/test", { origin: null, ...opts }), noParams);

  beforeAll(async () => {
    acc = await newAccount("scope");
  });

  it("token tanpa scope -> 403 dengan details.requiredScopes", async () => {
    const { token } = await createToken(acc.cookie, { scopes: ["transactions:read"] });
    const res = await call(route, { bearer: token });
    expect(res.status).toBe(403);
    expect((await json(res)).error.details.requiredScopes).toEqual(["transactions:write"]);
  });

  it("token dengan scope -> 200", async () => {
    const { token } = await createToken(acc.cookie, { scopes: ["transactions:write"] });
    const res = await call(route, { bearer: token });
    expect(res.status).toBe(200);
    expect((await json(res)).data.via).toBe("token");
  });

  it("sesi dianggap memiliki semua scope -> 200", async () => {
    const res = await call(route, { cookie: acc.cookie });
    expect(res.status).toBe(200);
    expect((await json(res)).data.via).toBe("session");
  });

  it('mode "token" hanya dengan sesi -> 401', async () => {
    expect((await call(tokenOnly, { cookie: acc.cookie })).status).toBe(401);
  });

  it('mode "token" dengan token valid -> 200', async () => {
    const { token } = await createToken(acc.cookie);
    expect((await call(tokenOnly, { bearer: token })).status).toBe(200);
  });
});

describe("proteksi CSRF (sesi)", () => {
  let acc: TestAccount;
  let profile: typeof import("@/app/api/v1/profile/route");
  beforeAll(async () => {
    acc = await newAccount("csrf");
    profile = await import("@/app/api/v1/profile/route");
  });
  const patch = (opts: Parameters<typeof req>[1]) =>
    profile.PATCH(req("/api/v1/profile", { method: "PATCH", cookie: acc.cookie, body: { name: "Baru" }, ...opts }), noParams);

  it("Origin asing -> 403 dan data tidak berubah", async () => {
    const res = await patch({ origin: "http://evil.example", body: { name: "Diretas" } });
    expect(res.status).toBe(403);
    expect((await db.user.findUniqueOrThrow({ where: { id: acc.userId } })).name).not.toBe("Diretas");
  });

  it("Origin benar -> 200", async () => {
    const res = await patch({ origin: APP_ORIGIN, body: { name: "Nama Baru" } });
    expect(res.status).toBe(200);
  });

  it("tanpa Origin tapi sec-fetch-site: cross-site -> 403", async () => {
    expect((await patch({ origin: null, headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
  });

  it("sec-fetch-site: same-site -> 403", async () => {
    expect((await patch({ origin: null, headers: { "sec-fetch-site": "same-site" } })).status).toBe(403);
  });

  it("tanpa Origin dan tanpa sec-fetch-site -> 403 (asal tidak bisa diverifikasi)", async () => {
    expect((await patch({ origin: null })).status).toBe(403);
  });

  it("sec-fetch-site: same-origin tanpa Origin -> 200", async () => {
    expect((await patch({ origin: null, headers: { "sec-fetch-site": "same-origin" } })).status).toBe(200);
  });

  it("GET tidak diperiksa origin-nya", async () => {
    expect((await callMe({ cookie: acc.cookie, headers: { origin: "http://evil.example" } })).status).toBe(200);
  });

  it("tanpa login -> 401 (bukan 403) walau Origin asing", async () => {
    const res = await profile.PATCH(
      req("/api/v1/profile", { method: "PATCH", origin: "http://evil.example", body: { name: "x" } }),
      noParams,
    );
    expect(res.status).toBe(401);
  });
});

describe("manajemen token", () => {
  let acc: TestAccount;
  let tokens: typeof import("@/app/api/v1/tokens/route");
  beforeAll(async () => {
    acc = await newAccount("tokmgmt");
    tokens = await import("@/app/api/v1/tokens/route");
  });
  const post = (body: unknown, extra: Parameters<typeof req>[1] = {}) =>
    tokens.POST(req("/api/v1/tokens", { method: "POST", cookie: acc.cookie, body, ...extra }), noParams);

  it("sesi membuat token: plaintext sekali, awalan fin_, tercatat di audit_logs", async () => {
    const { res, token, id } = await createToken(acc.cookie, { name: "Excel" });
    expect(res.status).toBe(201);
    expect(token.startsWith("fin_")).toBe(true);
    const audit = await db.auditLog.findMany({ where: { userId: acc.userId, entityType: "api_token", entityId: id } });
    expect(audit.map((a) => a.action)).toEqual(["CREATE"]);
    expect(JSON.stringify(audit)).not.toContain(token);
  });

  it("daftar token tidak pernah memuat tokenHash atau plaintext", async () => {
    const { token } = await createToken(acc.cookie);
    const res = await tokens.GET(req("/api/v1/tokens", { cookie: acc.cookie, origin: null }), noParams);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toMatch(/tokenHash/i);
    expect(text).not.toContain(token);
    expect(text).toContain("tokenPrefix");
  });

  it("pencabutan menulis audit DELETE", async () => {
    const { id } = await createToken(acc.cookie);
    const route = await import("@/app/api/v1/tokens/[id]/route");
    await route.DELETE(req(`/api/v1/tokens/${id}`, { method: "DELETE", cookie: acc.cookie }), withId(id));
    const audit = await db.auditLog.findMany({ where: { entityId: id }, orderBy: { createdAt: "asc" } });
    expect(audit.map((a) => a.action)).toEqual(["CREATE", "DELETE"]);
  });

  it("token Bearer (semua scope) tidak bisa membuat token -> 401", async () => {
    const { token } = await createToken(acc.cookie, {
      scopes: ["transactions:write", "transactions:read", "accounts:read", "reconciliation:write", "reports:read"],
    });
    const before = await db.apiToken.count({ where: { userId: acc.userId } });
    const res = await tokens.POST(
      req("/api/v1/tokens", { method: "POST", bearer: token, origin: null, body: { name: "x", scopes: ["reports:read"] } }),
      noParams,
    );
    expect(res.status).toBe(401);
    expect(await db.apiToken.count({ where: { userId: acc.userId } })).toBe(before);
  });

  it("token Bearer tidak bisa melihat daftar token -> 401", async () => {
    const { token } = await createToken(acc.cookie);
    const res = await tokens.GET(req("/api/v1/tokens", { bearer: token, origin: null }), noParams);
    expect(res.status).toBe(401);
  });

  it("token Bearer tidak bisa mengubah profil -> 401", async () => {
    const { token } = await createToken(acc.cookie);
    const profile = await import("@/app/api/v1/profile/route");
    const res = await profile.PATCH(req("/api/v1/profile", { method: "PATCH", bearer: token, body: { name: "x" } }), noParams);
    expect(res.status).toBe(401);
  });

  it.each([
    ["nama kosong", { name: "   ", scopes: ["reports:read"] }],
    ["nama > 60 karakter", { name: "n".repeat(61), scopes: ["reports:read"] }],
    ["scopes kosong", { name: "ok", scopes: [] }],
    ["scope tidak dikenal", { name: "ok", scopes: ["admin:all"] }],
    ["expiresInDays tidak diizinkan", { name: "ok", scopes: ["reports:read"], expiresInDays: 7 }],
    ["tanpa scopes", { name: "ok" }],
  ])("validasi: %s -> 422", async (_n, body) => {
    const res = await post(body);
    expect(res.status).toBe(422);
    expect((await json(res)).error.code).toBe("VALIDATION_ERROR");
  });

  it("body bukan JSON / Content-Type salah -> 400", async () => {
    const res = await tokens.POST(
      new (await import("next/server")).NextRequest(`${APP_ORIGIN}/api/v1/tokens`, {
        method: "POST",
        headers: { cookie: acc.cookie, origin: APP_ORIGIN, "content-type": "text/plain" },
        body: "x",
      }),
      noParams,
    );
    expect(res.status).toBe(400);
  });

  it("scopes duplikat dirapikan", async () => {
    const { json: j } = await createToken(acc.cookie, { scopes: ["reports:read", "reports:read"] });
    expect(j.data).toBeDefined();
    expect((j.data as unknown as { apiToken: { scopes: string[] } }).apiToken.scopes).toEqual(["reports:read"]);
  });

  it("expiresInDays: null -> tidak kedaluwarsa", async () => {
    const { id } = await createToken(acc.cookie, { expiresInDays: null });
    expect((await db.apiToken.findUniqueOrThrow({ where: { id } })).expiresAt).toBeNull();
  });

  it("token aktif ke-21 -> 409; mencabut satu membuka slot lagi", async () => {
    const lim = await newAccount("limit");
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) {
      const r = await createToken(lim.cookie, { name: `t${i}` });
      expect(r.res.status).toBe(201);
      ids.push(r.id);
    }
    const over = await createToken(lim.cookie, { name: "ke-21" });
    expect(over.res.status).toBe(409);
    expect(await db.apiToken.count({ where: { userId: lim.userId } })).toBe(20);

    const route = await import("@/app/api/v1/tokens/[id]/route");
    await route.DELETE(req(`/api/v1/tokens/${ids[0]}`, { method: "DELETE", cookie: lim.cookie }), withId(ids[0]!));
    expect((await createToken(lim.cookie, { name: "pengganti" })).res.status).toBe(201);
  });
});

describe("isolasi antar user", () => {
  let a: TestAccount;
  let b: TestAccount;
  let aToken: { token: string; id: string };
  beforeAll(async () => {
    a = await newAccount("iso-a");
    b = await newAccount("iso-b");
    aToken = await createToken(a.cookie, { name: "milik-A" });
  });

  it("B tidak melihat token A di daftarnya", async () => {
    const tokens = await import("@/app/api/v1/tokens/route");
    await createToken(b.cookie, { name: "milik-B" });
    const res = await tokens.GET(req("/api/v1/tokens", { cookie: b.cookie, origin: null }), noParams);
    const body = await json(res);
    const names = body.data.map((t: { name: string }) => t.name);
    expect(names).toEqual(["milik-B"]);
    expect(body.data.some((t: { id: string }) => t.id === aToken.id)).toBe(false);
  });

  it("B mencabut token A -> 404 dan token A tetap berfungsi", async () => {
    const route = await import("@/app/api/v1/tokens/[id]/route");
    const res = await route.DELETE(
      req(`/api/v1/tokens/${aToken.id}`, { method: "DELETE", cookie: b.cookie }),
      withId(aToken.id),
    );
    expect(res.status).toBe(404);
    expect((await callMe({ bearer: aToken.token })).status).toBe(200);
    expect((await db.apiToken.findUniqueOrThrow({ where: { id: aToken.id } })).revokedAt).toBeNull();
    expect(await db.auditLog.count({ where: { entityId: aToken.id, action: "DELETE" } })).toBe(0);
  });

  it("B mencabut sesi A -> 404 dan sesi A tetap berfungsi", async () => {
    const route = await import("@/app/api/v1/sessions/[id]/route");
    const res = await route.DELETE(
      req(`/api/v1/sessions/${a.sessionId}`, { method: "DELETE", cookie: b.cookie }),
      withId(a.sessionId),
    );
    expect(res.status).toBe(404);
    expect((await callMe({ cookie: a.cookie })).status).toBe(200);
  });

  it("/me B tidak pernah mengembalikan data A (sesi maupun token)", async () => {
    const bToken = await createToken(b.cookie);
    for (const res of [await callMe({ cookie: b.cookie }), await callMe({ bearer: bToken.token })]) {
      const text = await res.text();
      expect(text).toContain(b.userId);
      expect(text).not.toContain(a.userId);
      expect(text).not.toContain(a.email);
    }
  });

  it("id bukan UUID di path -> 404", async () => {
    const tokenRoute = await import("@/app/api/v1/tokens/[id]/route");
    const sessionRoute = await import("@/app/api/v1/sessions/[id]/route");
    const t = await tokenRoute.DELETE(req("/api/v1/tokens/bukan-uuid", { method: "DELETE", cookie: b.cookie }), withId("bukan-uuid"));
    const s = await sessionRoute.DELETE(req("/api/v1/sessions/1' OR 1=1", { method: "DELETE", cookie: b.cookie }), withId("1' OR 1=1"));
    expect(t.status).toBe(404);
    expect(s.status).toBe(404);
  });

  it("UUID valid tapi tidak ada -> 404", async () => {
    const route = await import("@/app/api/v1/tokens/[id]/route");
    const id = "00000000-0000-4000-8000-000000000000";
    expect((await route.DELETE(req(`/api/v1/tokens/${id}`, { method: "DELETE", cookie: b.cookie }), withId(id))).status).toBe(404);
  });

  it("token B tidak bisa mencabut sesi (hanya sesi web) -> 401", async () => {
    const bToken = await createToken(b.cookie);
    const route = await import("@/app/api/v1/sessions/[id]/route");
    const res = await route.DELETE(
      req(`/api/v1/sessions/${a.sessionId}`, { method: "DELETE", bearer: bToken.token }),
      withId(a.sessionId),
    );
    expect(res.status).toBe(401);
  });

  it("tanpa login tidak bisa mencabut token -> 401", async () => {
    const route = await import("@/app/api/v1/tokens/[id]/route");
    const res = await route.DELETE(req(`/api/v1/tokens/${aToken.id}`, { method: "DELETE" }), withId(aToken.id));
    expect(res.status).toBe(401);
  });

  it("menghapus user menghapus token dan sesinya (cascade)", async () => {
    const c = await createAccount("cascade");
    const { id } = await createToken(c.cookie);
    await deleteAccount(c.userId);
    expect(await db.apiToken.count({ where: { id } })).toBe(0);
    expect(await db.authSession.count({ where: { userId: c.userId } })).toBe(0);
  });
});

describe("manajemen sesi", () => {
  let acc: TestAccount;
  beforeAll(async () => {
    acc = await newAccount("sess");
  });
  const revoke = async (cookie: string, id: string) => {
    const route = await import("@/app/api/v1/sessions/[id]/route");
    return route.DELETE(req(`/api/v1/sessions/${id}`, { method: "DELETE", cookie }), withId(id));
  };
  const sessionIdOf = async (userId: string, notIn: string[]) =>
    (await db.authSession.findFirstOrThrow({ where: { userId, id: { notIn } } })).id;

  it("mencabut sesi lain milik sendiri -> 204 dan cookie sesi itu 401", async () => {
    const other = await signIn(acc.email, acc.password);
    const otherId = await sessionIdOf(acc.userId, [acc.sessionId]);
    expect((await callMe({ cookie: other.cookie })).status).toBe(200);
    const res = await revoke(acc.cookie, otherId);
    expect(res.status).toBe(204);
    expect((await callMe({ cookie: other.cookie })).status).toBe(401);
    expect((await callMe({ cookie: acc.cookie })).status).toBe(200);
  });

  it("mencabut sesi saat ini -> 400 dan sesi tetap hidup", async () => {
    const res = await revoke(acc.cookie, acc.sessionId);
    expect(res.status).toBe(400);
    expect((await callMe({ cookie: acc.cookie })).status).toBe(200);
  });

  it("change-password dengan revokeOtherSessions mematikan sesi lain, sesi saat ini tetap hidup", async () => {
    const u = await newAccount("chpw");
    const other = await signIn(u.email, u.password);
    expect((await callMe({ cookie: other.cookie })).status).toBe(200);

    const route = await authRoute();
    const newPassword = "kata-sandi-baru-456";
    const res = await route.POST(
      req("/api/auth/change-password", {
        method: "POST",
        cookie: u.cookie,
        body: { currentPassword: u.password, newPassword, revokeOtherSessions: true },
      }),
    );
    expect(res.status).toBe(200);

    expect((await callMe({ cookie: other.cookie })).status).toBe(401);
    // Better Auth dapat menerbitkan sesi baru; pakai cookie baru bila ada, kalau tidak cookie lama.
    const fresh = cookieFrom(res) || u.cookie;
    expect((await callMe({ cookie: fresh })).status).toBe(200);

    expect((await signIn(u.email, u.password)).res.status).toBe(401);
    expect((await signIn(u.email, newPassword)).res.status).toBe(200);
  });

  it("change-password dengan kata sandi lama salah ditolak", async () => {
    const u = await newAccount("chpw2");
    const route = await authRoute();
    const res = await route.POST(
      req("/api/auth/change-password", {
        method: "POST",
        cookie: u.cookie,
        body: { currentPassword: "salah-salah-salah", newPassword: "kata-sandi-baru-456" },
      }),
    );
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await signIn(u.email, u.password)).res.status).toBe(200);
  });

  it("change-password dengan kata sandi baru < 10 karakter ditolak", async () => {
    const u = await newAccount("chpw3");
    const route = await authRoute();
    const res = await route.POST(
      req("/api/auth/change-password", {
        method: "POST",
        cookie: u.cookie,
        body: { currentPassword: u.password, newPassword: "pendek" },
      }),
    );
    expect(res.status).toBe(400);
  });
});
