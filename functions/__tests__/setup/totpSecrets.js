// A random TOTP secret can give the same 6-digit code on two nearby time
// steps (about once in a million per pair). verifyTotpStep then reports the
// HIGHER matching step, which is correct in production (#1333) but makes a test
// that asserts "the step it matched", "a replay is refused" or "the next code
// works" fail at random (#1552: `expected 59741281 to be 59741280`).
//
// So every test gets secrets from the REAL generator, minus the rare ones whose
// codes repeat anywhere in the steps a test can reach from the moment the
// secret is made. Nothing else about the module changes.
import { createHmac } from "node:crypto";
import { vi } from "vitest";

const STEP_SECONDS = 30;
// From two steps back (the ±1 window around one step back) to past the
// longest a test advances the clock after enrolling: mfa-reenrol jumps the
// 15-minute pending-secret TTL, 30 steps, plus a few single steps.
const STEPS_BEFORE = 2;
const STEPS_AFTER = 40;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Bytes(secret) {
  let bits = "";
  for (const char of secret.replace(/=+$/, "").toUpperCase()) {
    bits += BASE32.indexOf(char).toString(2).padStart(5, "0");
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

// Synchronous RFC 4226 HOTP, because mfa/setup calls generateTotpSecret()
// synchronously. totpSecrets.test.js pins it to the real generateTotpCode.
export function hotpSync(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  // SHA-1 is not a choice here: it is TOTP's HMAC (RFC 6238 default), which
  // authenticator apps and utils/totp.js use; this helper must match them.
  // nosemgrep: crypto-weak-algorithm
  const mac = createHmac("sha1", base32Bytes(secret)).update(counter).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

export function codesRepeatNearNow(secret, nowMs = Date.now()) {
  const step = Math.floor(nowMs / 1000 / STEP_SECONDS);
  const codes = new Set();
  for (let s = step - STEPS_BEFORE; s <= step + STEPS_AFTER; s += 1) {
    const code = hotpSync(secret, s);
    if (codes.has(code)) return true;
    codes.add(code);
  }
  return false;
}

vi.mock("../../utils/totp.js", async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    generateTotpSecret(...args) {
      for (;;) {
        const secret = real.generateTotpSecret(...args);
        if (!codesRepeatNearNow(secret)) return secret;
      }
    },
  };
});
