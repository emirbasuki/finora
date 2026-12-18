import { expect, type APIRequestContext, type Page } from "@playwright/test";

/** Origin dari baseURL: mutasi berbasis cookie wajib berasal dari origin aplikasi (perlindungan CSRF). */
const originOf = (baseURL: string | undefined) => new URL(baseURL ?? "http://localhost:3100").origin;

export function jsonHeaders(baseURL: string | undefined) {
  return { origin: originOf(baseURL), "content-type": "application/json" };
}

/** Membuat akun lewat API (sesi dari storageState). Mengembalikan id. */
export async function createAccountApi(
  request: APIRequestContext,
  baseURL: string | undefined,
  name: string,
  openingBalance = "1000000",
) {
  const res = await request.post("/api/v1/accounts", {
    headers: jsonHeaders(baseURL),
    data: { name, type: "BANK", openingBalance },
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { data: { id: string } }).data.id;
}

/** Mengumpulkan pesan console error dan pelanggaran CSP selama halaman dipakai. */
export function watchConsole(page: Page) {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(`console: ${msg.text()}`);
  });
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  return problems;
}

/** Nama unik per run agar spec tidak saling bergantung pada urutan. */
export const uniqueName = (prefix: string) => `${prefix} ${Date.now().toString(36)}`;
