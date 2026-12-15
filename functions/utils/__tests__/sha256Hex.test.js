import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hashInviteCode, INVITE_CODE_HASH_PREFIX } from "../inviteCodes.js";
import { hashScheduleVisitor } from "../../api/schedule/build.js";
import { hashStoredToken, newActivationToken, sha256Hex, STORED_TOKEN_HASH_PREFIX } from "../tokens.js";

const ABC_DIGEST = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

describe("sha256Hex", () => {
  it("matches the FIPS 180-2 vectors", async () => {
    await expect(sha256Hex("abc")).resolves.toBe(ABC_DIGEST);
    await expect(sha256Hex("")).resolves.toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });

  it("keeps wrapper prefixes and input material unchanged", async () => {
    await expect(hashStoredToken("abc")).resolves.toBe(`${STORED_TOKEN_HASH_PREFIX}${ABC_DIGEST}`);
    await expect(hashInviteCode("abc")).resolves.toBe(`${INVITE_CODE_HASH_PREFIX}${ABC_DIGEST}`);
    await expect(hashScheduleVisitor("s", 7)).resolves.toBe(await sha256Hex("s|7"));
  });

  it("generates activation tokens with the established shape", () => {
    const first = newActivationToken();
    const second = newActivationToken();
    expect(first).toHaveLength(68);
    expect(first).toMatch(/^[0-9a-f-]+$/);
    expect(second).toHaveLength(68);
    expect(second).toMatch(/^[0-9a-f-]+$/);
    expect(second).not.toBe(first);
  });
});

const currentFile = fileURLToPath(import.meta.url);
const functionsRoot = path.join(path.dirname(currentFile), "../../");
const DIGEST_CALL = 'crypto.subtle.digest("SHA-256"';
const ALLOWED = {
  "utils/tokens.js": "the canonical lowercase-hex helper",
  "utils/apiKeys.js": "API keys require a base64url digest",
  "utils/mfaSecrets.js": "the digest is used as AES key material",
  "utils/totp.js": "backup-code derivation uses salted bytes",
};

function walk(dir) {
  let files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files = files.concat(walk(full));
    else if (entry.isFile() && entry.name.endsWith(".js")) files.push(full);
  }
  return files;
}

function digestSites() {
  const sites = new Map();
  for (const absolutePath of walk(functionsRoot)) {
    const relativePath = path.relative(functionsRoot, absolutePath).split(path.sep).join("/");
    if (relativePath.split("/").includes("__tests__")) continue;
    const source = readFileSync(absolutePath, "utf8");
    const hits = source.split(DIGEST_CALL).length - 1;
    if (hits > 0) sites.set(relativePath, hits);
  }
  return sites;
}

describe("plain SHA-256 digest ownership", () => {
  it("has no lowercase-hex digest outside the shared helper and documented exceptions", () => {
    const offenders = [...digestSites()].filter(([file]) => !Object.hasOwn(ALLOWED, file));
    expect(offenders, "Move plain SHA-256-to-hex callers to sha256Hex in functions/utils/tokens.js").toEqual([]);
  });

  it("keeps every documented exception live", () => {
    const sites = digestSites();
    const stale = Object.keys(ALLOWED).filter((file) => !sites.has(file));
    expect(stale, "Remove allowlist entries when their distinct digest implementation disappears").toEqual([]);
  });
});
