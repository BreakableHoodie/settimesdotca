// The test setup's secret filter (#1552). Its synchronous HOTP must agree with
// the real one, or it would let colliding secrets through, or reject good ones.
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateTotpCode, generateTotpSecret } from "../utils/totp.js";
import { base32Bytes, codesRepeatNearNow, hotpSync } from "./setup/totpSecrets.js";

// Found by search: its codes at 2026-10-17T12:00:00Z and 30 s later are equal,
// the exact collision behind #1552's `expected 59741281 to be 59741280`.
const COLLIDING = "3WDB5V5ZODYBQB3EG5XBEDXJLYHD7FKK";
const T0 = Date.parse("2026-10-17T12:00:00Z");

afterEach(() => vi.restoreAllMocks());

describe("test TOTP secret filter (#1552)", () => {
  it("computes the same codes as the real implementation", async () => {
    // RFC 6238 Appendix B's SHA-1 secret, then random ones.
    const secrets = ["GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", ...Array.from({ length: 5 }, () => generateTotpSecret())];
    for (const secret of secrets) {
      for (const ms of [59_000, 1_111_111_109_000, T0, T0 + 30_000, 20_000_000_000_000]) {
        expect(hotpSync(secret, Math.floor(ms / 30_000))).toBe(await generateTotpCode(secret, ms));
      }
    }
  });

  it("detects the collision #1552 hit", async () => {
    expect(await generateTotpCode(COLLIDING, T0)).toBe(await generateTotpCode(COLLIDING, T0 + 30_000));
    expect(codesRepeatNearNow(COLLIDING, T0)).toBe(true);
  });

  it("generateTotpSecret skips a colliding draw and returns the next real one", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    try {
      const draws = [base32Bytes(COLLIDING), base32Bytes("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP")];
      vi.spyOn(crypto, "getRandomValues").mockImplementation((bytes) => {
        bytes.set(draws.shift());
        return bytes;
      });
      expect(generateTotpSecret()).toBe("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP");
      expect(draws).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
