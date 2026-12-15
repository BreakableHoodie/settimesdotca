// Tests for POST /api/admin/auth/login
// Focus: account-enumeration fix (password verified before account-state revealed)
// and confirming the correct requiresActivation behaviour.

import { describe, test, expect, beforeAll } from "vitest";
import { onRequestPost } from "../auth/login.js";
import { createTestDB, createDBEnv, testSessionKey } from "../../test-utils.js";
import { hashPassword } from "../../../utils/crypto.js";

// Non-secret unit-test fixtures (the "test" marker keeps secret scanners quiet).
const TEST_PASSWORD = "correct-test-password";
const WRONG_PASSWORD = "wrong-test-password";

let passwordHash;

// Compute the hash once for the whole suite to avoid repeating 600 k PBKDF2 rounds.
beforeAll(async () => {
  passwordHash = await hashPassword(TEST_PASSWORD);
}, 30_000);

function makeDB(rawDb) {
  return createDBEnv(rawDb);
}

function makeEnv(rawDb) {
  return {
    DB: makeDB(rawDb),
    ENVIRONMENT: "test",
    CSRF_SECRET: "test-csrf-secret",
  };
}

async function postLogin(env, { email, password }) {
  const request = new Request("https://example.test/api/admin/auth/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": "1.2.3.4",
      "User-Agent": "test-agent",
    },
    body: JSON.stringify({ email, password }),
  });
  return onRequestPost({ request, env });
}

function insertUser(
  rawDb,
  {
    email,
    hash,
    isActive = 1,
    activatedAt = "2025-01-01 00:00:00",
    role = "editor",
    totpEnabled = 0,
    totpSecret = null,
  } = {},
) {
  rawDb
    .prepare(
      `INSERT INTO users
         (email, password_hash, role, is_active, activated_at, name, first_name, last_name, totp_enabled, totp_secret)
       VALUES (?, ?, ?, ?, ?, 'Test User', 'Test', 'User', ?, ?)`,
    )
    .run(email, hash, role, isActive, activatedAt, totpEnabled, totpSecret);
}

// ── Item 1: password must be verified before account state is revealed ─────────

describe("login — account-enumeration guard (password-first ordering)", () => {
  test("wrong password for an unactivated account returns 401 WITHOUT requiresActivation", async () => {
    const rawDb = createTestDB();
    insertUser(rawDb, {
      email: "unactivated@test",
      hash: passwordHash,
      isActive: 0,
      activatedAt: null, // not yet activated
    });

    const env = makeEnv(rawDb);
    const response = await postLogin(env, {
      email: "unactivated@test",
      password: WRONG_PASSWORD,
    });

    expect(response.status).toBe(401);
    const body = await response.json();
    // Must NOT reveal account state when password is wrong
    expect(body).not.toHaveProperty("requiresActivation");
    expect(body.error).toBe("Authentication failed");
  });

  test("correct password for an unactivated account returns 401 WITH requiresActivation:true", async () => {
    const rawDb = createTestDB();
    insertUser(rawDb, {
      email: "pending@test",
      hash: passwordHash,
      isActive: 0,
      activatedAt: null,
    });

    const env = makeEnv(rawDb);
    const response = await postLogin(env, {
      email: "pending@test",
      password: TEST_PASSWORD,
    });

    expect(response.status).toBe(401);
    const body = await response.json();
    // Password was proven — safe to hint at activation requirement
    expect(body.requiresActivation).toBe(true);
    expect(body.error).toBe("Authentication failed");
  });

  test("correct password for a deactivated (admin-disabled) account returns 401 WITHOUT requiresActivation", async () => {
    const rawDb = createTestDB();
    insertUser(rawDb, {
      email: "deactivated@test",
      hash: passwordHash,
      isActive: 0,
      // activated_at is set (account was activated, then disabled)
      activatedAt: "2025-06-01 12:00:00",
    });

    const env = makeEnv(rawDb);
    const response = await postLogin(env, {
      email: "deactivated@test",
      password: TEST_PASSWORD,
    });

    expect(response.status).toBe(401);
    const body = await response.json();
    expect(body).not.toHaveProperty("requiresActivation");
    expect(body.error).toBe("Authentication failed");
  });

  test("wrong password for a deactivated account returns 401 WITHOUT requiresActivation", async () => {
    const rawDb = createTestDB();
    insertUser(rawDb, {
      email: "deactivated2@test",
      hash: passwordHash,
      isActive: 0,
      activatedAt: "2025-06-01 12:00:00",
    });

    const env = makeEnv(rawDb);
    const response = await postLogin(env, {
      email: "deactivated2@test",
      password: WRONG_PASSWORD,
    });

    expect(response.status).toBe(401);
    const body = await response.json();
    expect(body).not.toHaveProperty("requiresActivation");
  });

  test("non-existent email returns 401 without requiresActivation (user-not-found path unchanged)", async () => {
    const rawDb = createTestDB();
    const env = makeEnv(rawDb);
    const response = await postLogin(env, {
      email: "nobody@test",
      password: TEST_PASSWORD,
    });

    expect(response.status).toBe(401);
    const body = await response.json();
    expect(body).not.toHaveProperty("requiresActivation");
    expect(body.error).toBe("Authentication failed");
  });
});

// ── Item 2: the MFA challenge branch (lines ~252-344) ───────────────────────

describe("login — MFA challenge branch", () => {
  test("issues the documented challenge shape and stores expires_at in SQLite datetime format", async () => {
    const rawDb = createTestDB();
    insertUser(rawDb, {
      email: "mfa-user@test",
      hash: passwordHash,
      totpEnabled: 1,
      totpSecret: "JBSWY3DPEHPK3PXP", // plaintext (unencrypted) secret is a supported input shape
    });

    const env = makeEnv(rawDb);
    const response = await postLogin(env, { email: "mfa-user@test", password: TEST_PASSWORD });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      mfaRequired: true,
      mfaToken: expect.any(String),
      user: {
        email: "mfa-user@test",
        name: "Test User",
        firstName: "Test",
        lastName: "User",
        role: "editor",
      },
    });

    // Stored as its digest, never the token the client holds (#1488).
    expect(rawDb.prepare("SELECT COUNT(*) AS n FROM mfa_challenges WHERE token = ?").get(body.mfaToken).n).toBe(0);
    const challenge = rawDb.prepare("SELECT * FROM mfa_challenges WHERE token = ?").get(testSessionKey(body.mfaToken));
    expect(challenge).toBeTruthy();
    expect(challenge.used).toBe(0);

    // The SEC-F1 bug class: a T-separated (ISO) expiry sorts differently than
    // SQLite's own datetime('now') in a plain TEXT comparison, which can let
    // an expired challenge pass a "still valid?" check. Pin the exact stored
    // shape, not just that SOME value is present.
    expect(challenge.expires_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(challenge.expires_at).not.toContain("T");
  });

  test("a missing TOTP secret produces a 500 MFA configuration error and creates no challenge row", async () => {
    const rawDb = createTestDB();
    insertUser(rawDb, {
      email: "mfa-missing-secret@test",
      hash: passwordHash,
      totpEnabled: 1,
      totpSecret: "",
    });

    const env = makeEnv(rawDb);
    const response = await postLogin(env, { email: "mfa-missing-secret@test", password: TEST_PASSWORD });

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error).toBe("MFA configuration error");

    const challenges = rawDb.prepare("SELECT COUNT(*) as c FROM mfa_challenges").get();
    expect(challenges.c).toBe(0);
  });

  test("a corrupt encrypted TOTP secret produces a 500 MFA configuration error and creates no challenge row", async () => {
    const rawDb = createTestDB();
    insertUser(rawDb, {
      email: "mfa-corrupt-secret@test",
      hash: passwordHash,
      totpEnabled: 1,
      // "enc-v1:" prefix marks this as encrypted, but decryptTotpSecret()
      // requires TWO ":"-delimited segments after the prefix (iv + ciphertext)
      // and throws "Invalid encrypted TOTP secret format" when only one is present.
      totpSecret: "enc-v1:onlyonesegment",
    });

    const env = makeEnv(rawDb);
    const response = await postLogin(env, { email: "mfa-corrupt-secret@test", password: TEST_PASSWORD });

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error).toBe("MFA configuration error");

    const challenges = rawDb.prepare("SELECT COUNT(*) as c FROM mfa_challenges").get();
    expect(challenges.c).toBe(0);
  });

  test("a non-MFA user creates no challenge row on login", async () => {
    const rawDb = createTestDB();
    insertUser(rawDb, { email: "plain-user@test", hash: passwordHash });

    const env = makeEnv(rawDb);
    const response = await postLogin(env, { email: "plain-user@test", password: TEST_PASSWORD });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.mfaRequired).toBeUndefined();

    const challenges = rawDb.prepare("SELECT COUNT(*) as c FROM mfa_challenges").get();
    expect(challenges.c).toBe(0);
  });
});

// #1606: the 2FA decision is made on the factor as read BEFORE the PBKDF2
// verify. If the owner enrols in that window, a password-only login must not
// end with a session (the full access enrolment exists to deny), and must not
// sign the owner out on its way to failing.
describe("login — factor changed mid-login (#1606)", () => {
  const RECHECK_SQL = "SELECT 1 FROM users WHERE id = ? AND totp_enabled IS ?";

  function enrolOnRecheck(env, rawDb, userId, whichCall) {
    const originalPrepare = env.DB.prepare.bind(env.DB);
    let calls = 0;
    env.DB.prepare = (sql) => {
      if (sql.includes(RECHECK_SQL)) {
        calls += 1;
        if (calls === whichCall) {
          rawDb
            .prepare("UPDATE users SET totp_enabled = 1, totp_secret = 'test-enrolled-secret' WHERE id = ?")
            .run(userId);
        }
      }
      return originalPrepare(sql);
    };
    return () => calls;
  }

  function insertOwnerSession(rawDb, userId) {
    rawDb
      .prepare("INSERT INTO lucia_sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
      .run(testSessionKey(crypto.randomUUID()), userId, Math.floor(Date.now() / 1000) + 3600);
  }

  const sessionCount = (rawDb, userId) =>
    rawDb.prepare("SELECT COUNT(*) AS c FROM lucia_sessions WHERE user_id = ?").get(userId).c;

  test("enrolment before the first re-check: 409, no session issued, the owner's session kept", async () => {
    const rawDb = createTestDB();
    insertUser(rawDb, { email: "enrols-early@test", hash: passwordHash });
    const userId = rawDb.prepare("SELECT id FROM users WHERE email = ?").get("enrols-early@test").id;
    insertOwnerSession(rawDb, userId);
    const env = makeEnv(rawDb);
    const calls = enrolOnRecheck(env, rawDb, userId, 1);

    const response = await postLogin(env, { email: "enrols-early@test", password: TEST_PASSWORD });

    expect(calls()).toBe(1);
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("SIGN_IN_STATE_CHANGED");
    expect(response.headers.get("Set-Cookie")).toBeNull();
    expect(sessionCount(rawDb, userId)).toBe(1);
  });

  test("enrolment after the session is created: 409 and the new session is withdrawn", async () => {
    const rawDb = createTestDB();
    insertUser(rawDb, { email: "enrols-late@test", hash: passwordHash });
    const userId = rawDb.prepare("SELECT id FROM users WHERE email = ?").get("enrols-late@test").id;
    const env = makeEnv(rawDb);
    const calls = enrolOnRecheck(env, rawDb, userId, 2);

    const response = await postLogin(env, { email: "enrols-late@test", password: TEST_PASSWORD });

    expect(calls()).toBe(2);
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("SIGN_IN_STATE_CHANGED");
    expect(response.headers.get("Set-Cookie")).toBeNull();
    expect(sessionCount(rawDb, userId)).toBe(0);
  });

  test("an unchanged factor still signs in", async () => {
    const rawDb = createTestDB();
    insertUser(rawDb, { email: "steady@test", hash: passwordHash });
    const userId = rawDb.prepare("SELECT id FROM users WHERE email = ?").get("steady@test").id;
    const env = makeEnv(rawDb);

    const response = await postLogin(env, { email: "steady@test", password: TEST_PASSWORD });

    expect(response.status).toBe(200);
    expect(sessionCount(rawDb, userId)).toBe(1);
  });

  test("a password reset during the password check: 409, no session, the owner's session kept", async () => {
    const rawDb = createTestDB();
    insertUser(rawDb, { email: "reset-mid-login@test", hash: passwordHash });
    const userId = rawDb.prepare("SELECT id FROM users WHERE email = ?").get("reset-mid-login@test").id;
    insertOwnerSession(rawDb, userId);
    const env = makeEnv(rawDb);
    const originalPrepare = env.DB.prepare.bind(env.DB);
    env.DB.prepare = (sql) => {
      if (sql.includes(RECHECK_SQL)) {
        rawDb.prepare("UPDATE users SET password_hash = 'test-hash-after-reset' WHERE id = ?").run(userId);
      }
      return originalPrepare(sql);
    };

    const response = await postLogin(env, { email: "reset-mid-login@test", password: TEST_PASSWORD });

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("SIGN_IN_STATE_CHANGED");
    expect(sessionCount(rawDb, userId)).toBe(1);
  });

  test("the opportunistic rehash never overwrites a password reset that landed mid-login", async () => {
    // A hash below DEFAULT_ITERATIONS, built in the stored format, so login
    // takes the rehash path.
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(TEST_PASSWORD), "PBKDF2", false, [
      "deriveBits",
    ]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations: 50_000, hash: "SHA-256" },
      key,
      256,
    );
    const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
    const lowIterationHash = `pbkdf2$50000$${b64(salt)}$${b64(bits)}`;

    const rawDb = createTestDB();
    insertUser(rawDb, { email: "rehash-race@test", hash: lowIterationHash });
    const userId = rawDb.prepare("SELECT id FROM users WHERE email = ?").get("rehash-race@test").id;
    const env = makeEnv(rawDb);
    const originalPrepare = env.DB.prepare.bind(env.DB);
    let rehashSeen = false;
    env.DB.prepare = (sql) => {
      if (sql.startsWith("UPDATE users SET password_hash = ?")) {
        rehashSeen = true;
        rawDb.prepare("UPDATE users SET password_hash = 'test-hash-after-reset' WHERE id = ?").run(userId);
      }
      return originalPrepare(sql);
    };

    const response = await postLogin(env, { email: "rehash-race@test", password: TEST_PASSWORD });

    expect(rehashSeen).toBe(true);
    expect(rawDb.prepare("SELECT password_hash FROM users WHERE id = ?").get(userId).password_hash).toBe(
      "test-hash-after-reset",
    );
    expect(response.status).toBe(409);
    expect(sessionCount(rawDb, userId)).toBe(0);
  }, 15_000);

  test("a 2FA user: a reset during the password check leaves no challenge to complete", async () => {
    const rawDb = createTestDB();
    insertUser(rawDb, {
      email: "mfa-reset-mid-login@test",
      hash: passwordHash,
      totpEnabled: 1,
      totpSecret: "JBSWY3DPEHPK3PXP",
    });
    const userId = rawDb.prepare("SELECT id FROM users WHERE email = ?").get("mfa-reset-mid-login@test").id;
    const env = makeEnv(rawDb);
    const originalPrepare = env.DB.prepare.bind(env.DB);
    env.DB.prepare = (sql) => {
      if (sql.includes(RECHECK_SQL)) {
        rawDb.prepare("UPDATE users SET password_hash = 'test-hash-after-reset' WHERE id = ?").run(userId);
      }
      return originalPrepare(sql);
    };

    const response = await postLogin(env, { email: "mfa-reset-mid-login@test", password: TEST_PASSWORD });

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("SIGN_IN_STATE_CHANGED");
    expect(rawDb.prepare("SELECT COUNT(*) AS c FROM mfa_challenges WHERE user_id = ?").get(userId).c).toBe(0);
  });

  test("a 2FA user whose legacy secret is re-encrypted during login still gets a challenge", async () => {
    // The re-encryption changes totp_secret's bytes, not the factor: the
    // re-check must compare against the value this request wrote.
    const rawDb = createTestDB();
    insertUser(rawDb, {
      email: "mfa-reencrypt@test",
      hash: passwordHash,
      totpEnabled: 1,
      totpSecret: "JBSWY3DPEHPK3PXP",
    });
    const env = { ...makeEnv(rawDb), MFA_TOTP_ENCRYPTION_KEY: "test-totp-encryption-key" };

    const response = await postLogin(env, { email: "mfa-reencrypt@test", password: TEST_PASSWORD });

    expect(response.status).toBe(200);
    expect((await response.json()).mfaRequired).toBe(true);
    const stored = rawDb.prepare("SELECT totp_secret FROM users WHERE email = ?").get("mfa-reencrypt@test").totp_secret;
    expect(stored).not.toBe("JBSWY3DPEHPK3PXP");
  });
});
