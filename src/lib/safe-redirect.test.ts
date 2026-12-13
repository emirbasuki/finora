import { describe, expect, it } from "vitest";
import { safeNextPath } from "./safe-redirect";

describe("safeNextPath", () => {
  it("menerima path internal beserta query", () => {
    expect(safeNextPath("/settings?x=1")).toBe("/settings?x=1");
    expect(safeNextPath("/transactions/abc#frag")).toBe("/transactions/abc#frag");
  });

  it("memakai fallback default dan fallback kustom", () => {
    expect(safeNextPath(null)).toBe("/dashboard");
    expect(safeNextPath("//evil.com", "/home")).toBe("/home");
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["string kosong", ""],
    ["protocol-relative", "//evil.com"],
    ["backslash", "/\\evil.com"],
    ["URL absolut", "https://evil.com"],
    ["tanpa slash awal", "settings"],
    ["javascript:", "javascript:alert(1)"],
    ["/login", "/login"],
    ["/login?next=x", "/login?next=/x"],
    ["/register", "/register"],
    ["/api/v1/me", "/api/v1/me"],
    ["karakter kontrol (newline)", "/ok\r\nSet-Cookie: x=1"],
    ["karakter kontrol (tab)", "/a\tb"],
    ["NUL", "/a\u0000b"],
    ["backslash di tengah", "/a\\b"],
    ["lebih dari 500 karakter", "/" + "a".repeat(500)],
  ])("menolak: %s", (_n, input) => {
    expect(safeNextPath(input as string | null | undefined)).toBe("/dashboard");
  });

  it("menerima tepat 500 karakter", () => {
    const p = "/" + "a".repeat(499);
    expect(safeNextPath(p)).toBe(p);
  });
});
