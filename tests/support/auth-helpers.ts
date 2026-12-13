import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { db } from "@/server/db";

export { db };

export const APP_ORIGIN = "http://localhost:3000";
export const TEST_PASSWORD = "kata-sandi-aman-123";

/** Segment kosong untuk route tanpa parameter dinamis. */
export const noParams = { params: Promise.resolve({}) };
export const withId = (id: string) => ({ params: Promise.resolve({ id }) });

export function uniqueEmail(label = "auth") {
  return `${label}-${randomUUID().slice(0, 8)}@finora-test.local`;
}

/** Mengubah header Set-Cookie menjadi header Cookie untuk request berikutnya. */
export function cookieFrom(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0]!)
    .filter((c) => !/=\s*$/.test(c)) // cookie yang dihapus (nilai kosong) dibuang
    .join("; ");
}

type ReqOpts = {
  method?: string;
  cookie?: string;
  bearer?: string;
  body?: unknown;
  /** undefined = origin aplikasi; null = tanpa header Origin. */
  origin?: string | null;
  headers?: Record<string, string>;
};

/** Membangun NextRequest ke aplikasi. Origin default = origin aplikasi. */
export function req(path: string, opts: ReqOpts = {}): NextRequest {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.origin !== null) headers.origin = opts.origin ?? APP_ORIGIN;
  return new NextRequest(`${APP_ORIGIN}${path}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
}

export async function authRoute() {
  return import("@/app/api/auth/[...all]/route");
}

export async function signUp(email = uniqueEmail(), password = TEST_PASSWORD, name = "Tester") {
  const route = await authRoute();
  const res = await route.POST(req("/api/auth/sign-up/email", { method: "POST", body: { name, email, password } }));
  return { res, email, password, cookie: cookieFrom(res) };
}

export async function signIn(email: string, password: string) {
  const route = await authRoute();
  const res = await route.POST(req("/api/auth/sign-in/email", { method: "POST", body: { email, password } }));
  return { res, cookie: cookieFrom(res) };
}

export async function signOut(cookie: string) {
  const route = await authRoute();
  return route.POST(req("/api/auth/sign-out", { method: "POST", cookie, body: {} }));
}

export type TestAccount = { userId: string; email: string; password: string; cookie: string; sessionId: string };

/** Mendaftar user baru lewat endpoint asli dan mengembalikan cookie sesi + id. */
export async function createAccount(label = "auth"): Promise<TestAccount> {
  const { res, email, password, cookie } = await signUp(uniqueEmail(label));
  if (res.status !== 200 || !cookie) throw new Error(`sign-up gagal: ${res.status} ${await res.text()}`);
  const user = await db.user.findUniqueOrThrow({ where: { email } });
  const session = await db.authSession.findFirstOrThrow({ where: { userId: user.id }, orderBy: { createdAt: "desc" } });
  return { userId: user.id, email, password, cookie, sessionId: session.id };
}

export async function deleteAccount(userId: string) {
  await db.user.deleteMany({ where: { id: userId } });
}

export async function createToken(
  cookie: string,
  body: { name?: string; scopes?: string[]; expiresInDays?: number | null } = {},
) {
  const route = await import("@/app/api/v1/tokens/route");
  const res = await route.POST(
    req("/api/v1/tokens", { method: "POST", cookie, body: { name: "Shortcut", scopes: ["transactions:write"], ...body } }),
    noParams,
  );
  const json = (await res.json()) as { data?: { token: string; apiToken: { id: string } } };
  return { res, token: json.data?.token ?? "", id: json.data?.apiToken.id ?? "", json };
}

export async function callMe(opts: { cookie?: string; bearer?: string; headers?: Record<string, string> }) {
  const me = await import("@/app/api/v1/me/route");
  return me.GET(req("/api/v1/me", { ...opts, origin: null }), noParams);
}
