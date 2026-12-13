import { describe, expect, it } from "vitest";
import { hashApiToken } from "./api-tokens.service";

describe("hashApiToken", () => {
  it("deterministik, hex SHA-256 64 karakter", () => {
    const h = hashApiToken("fin_contoh");
    expect(h).toBe(hashApiToken("fin_contoh"));
    expect(h).toMatch(/^[0-9a-f]{64}$/);
  });

  it("nilai known-answer SHA-256", () => {
    expect(hashApiToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("input berbeda menghasilkan hash berbeda dan hash != plaintext", () => {
    expect(hashApiToken("fin_a")).not.toBe(hashApiToken("fin_b"));
    expect(hashApiToken("fin_a")).not.toBe("fin_a");
  });
});
