// Tests for POST /api/auth/reset-password (completion handler in
// reset-password-complete.js, re-exported by reset-password.js).
//
// Covers: successful reset + full session invalidation, expired-token
// rejection (without burning the token), replay protection on an
// already-used token, the no-existence-oracle guarantee for an unknown
// token, weak-password rejection with no write, and the
// parseJsonObjectBody contract for a null/malformed body.

import { describe, expect, test, beforeAll } from "vitest";
import { createTestEnv, mockUsers, testSessionKey } from "../../test-utils.js";
import { onRequestPost } from "../reset-password-complete.js";
import { hashPassword, verifyPassword } from "../../../utils/crypto.js";
import { hashResetToken } from "../../../utils/tokens.js";

const BASE_URL = "https://example.test/api/auth/reset-password";

// Non-secret unit-test fixtures (the "test" marker keeps secret scanners quiet).
const OLD_PASSWORD = "old-test-Password1!";
const NEW_PASSWORD = "new-test-Password9!";
const WEAK_PASSWORD = "short1!"; // below FIELD_LIMITS.password.min (12)

let oldPasswordHash;

// Compute once for the whole suite to avoid repeating the PBKDF2 rounds per test.
beforeAll(async () => {
  oldPasswordHash = await hashPassword(OLD_PASSWORD);
}, 30_000);

/**
 * Inserts a password_reset_token row and returns the token string.
 * `created_by` is required (NOT NULL FK) — use admin as the issuer, mirroring
 * reset-password-validate.test.js's insertToken helper for its sibling endpoint.
 */
// Stores the token HASHED, as issuance does (#1354), and returns the plaintext
// a user would hold in their link.
async function insertToken(rawDb, { userId = mockUsers.editor.id, used = 0, expired = false } = {}) {
  const token = crypto.randomUUID();
  // Use -2 days (not -1 hour) for expired: SQLite datetime() returns UTC but
  // Node.js parses the space-separated string as local time, so a short offset
  // can appear in the future on UTC-negative machines.
  const expiresExpr = expired ? "datetime('now', '-2 days')" : "datetime('now', '+30 days')";
  rawDb
    .prepare(
      `INSERT INTO password_reset_tokens (user_id, token, created_by, expires_at, used)
       VALUES (?, ?, ?, ${expiresExpr}, ?)`,
    )
    .run(userId, await hashResetToken(token), mockUsers.admin.id, used);
  return token;
}

function insertSession(rawDb, userId) {
  const id = crypto.randomUUID();
  rawDb
    .prepare("INSERT INTO lucia_sessions (id, user_id, expires_at, ip_address, user_agent) VALUES (?, ?, ?, ?, ?)")
    .run(testSessionKey(id), userId, Math.floor(Date.now() / 1000) + 3600, "127.0.0.1", "test-agent");
  return id;
}

function postReset(env, body) {
  return onRequestPost({
    request: new Request(BASE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.4", "User-Agent": "test-agent" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    env,
  });
}

describe("POST /api/auth/reset-password (completion)", () => {
  test("valid unused unexpired token resets the password and clears every session for that user", async () => {
    const { env, rawDb } = createTestEnv();
    rawDb.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(oldPasswordHash, mockUsers.editor.id);
    const token = await insertToken(rawDb);
    insertSession(rawDb, mockUsers.editor.id);
    insertSession(rawDb, mockUsers.editor.id);

    const response = await postReset(env, { token, newPassword: NEW_PASSWORD });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.success).toBe(true);

    const user = rawDb.prepare("SELECT password_hash FROM users WHERE id = ?").get(mockUsers.editor.id);
    expect(await verifyPassword(NEW_PASSWORD, user.password_hash)).toBe(true);
    expect(await verifyPassword(OLD_PASSWORD, user.password_hash)).toBe(false);

    const sessions = rawDb
      .prepare("SELECT COUNT(*) as c FROM lucia_sessions WHERE user_id = ?")
      .get(mockUsers.editor.id);
    expect(sessions.c).toBe(0);

    const tokenRow = rawDb
      .prepare("SELECT used FROM password_reset_tokens WHERE token = ?")
      .get(await hashResetToken(token));
    expect(tokenRow.used).toBe(1);
  }, 15_000);

  test("an expired token is rejected and is NOT marked used (a rejected attempt must not burn it)", async () => {
    const { env, rawDb } = createTestEnv();
    rawDb.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(oldPasswordHash, mockUsers.editor.id);
    const token = await insertToken(rawDb, { expired: true });

    const response = await postReset(env, { token, newPassword: NEW_PASSWORD });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.code).toBe("TOKEN_EXPIRED");

    const tokenRow = rawDb
      .prepare("SELECT used FROM password_reset_tokens WHERE token = ?")
      .get(await hashResetToken(token));
    expect(tokenRow.used).toBe(0);

    const user = rawDb.prepare("SELECT password_hash FROM users WHERE id = ?").get(mockUsers.editor.id);
    expect(user.password_hash).toBe(oldPasswordHash);
  });

  test("an already-used token is rejected (replay protection)", async () => {
    const { env, rawDb } = createTestEnv();
    rawDb.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(oldPasswordHash, mockUsers.editor.id);
    const token = await insertToken(rawDb, { used: 1 });

    const response = await postReset(env, { token, newPassword: NEW_PASSWORD });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.code).toBe("TOKEN_INVALID");
    expect(body.error).toBe("Invalid or expired reset token");

    const user = rawDb.prepare("SELECT password_hash FROM users WHERE id = ?").get(mockUsers.editor.id);
    expect(user.password_hash).toBe(oldPasswordHash);
  });

  test("refuses a token used between validation and the atomic claim", async () => {
    const { env, rawDb } = createTestEnv();
    rawDb.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(oldPasswordHash, mockUsers.editor.id);
    const token = await insertToken(rawDb);
    const storedToken = await hashResetToken(token);
    const originalPrepare = env.DB.prepare.bind(env.DB);
    let interleaved = false;
    env.DB.prepare = (sql) => {
      if (!interleaved && sql.includes("UPDATE password_reset_tokens")) {
        interleaved = true;
        rawDb
          .prepare("UPDATE password_reset_tokens SET used = 1, used_at = datetime('now') WHERE token = ?")
          .run(storedToken);
      }
      return originalPrepare(sql);
    };

    const response = await postReset(env, { token, newPassword: NEW_PASSWORD });

    expect(interleaved).toBe(true);
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("TOKEN_INVALID");
    expect(rawDb.prepare("SELECT password_hash FROM users WHERE id = ?").get(mockUsers.editor.id).password_hash).toBe(
      oldPasswordHash,
    );
  });

  test("an unknown token gets the identical response shape as an already-used token — no existence oracle", async () => {
    const { env, rawDb } = createTestEnv();
    const usedToken = await insertToken(rawDb, { used: 1 });

    const usedResponse = await postReset(env, { token: usedToken, newPassword: NEW_PASSWORD });
    const unknownResponse = await postReset(env, { token: "never-issued-token", newPassword: NEW_PASSWORD });

    expect(usedResponse.status).toBe(unknownResponse.status);
    const usedBody = await usedResponse.json();
    const unknownBody = await unknownResponse.json();
    expect(usedBody.code).toBe(unknownBody.code);
    expect(usedBody.error).toBe(unknownBody.error);
    // Nothing in the body distinguishes "this token existed and was used" from
    // "this token never existed at all".
    expect(unknownBody).not.toHaveProperty("userId");
    expect(unknownBody).not.toHaveProperty("email");
  });

  test("a new password failing validatePassword is rejected with 400 and writes nothing", async () => {
    const { env, rawDb } = createTestEnv();
    rawDb.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(oldPasswordHash, mockUsers.editor.id);
    const token = await insertToken(rawDb);

    const response = await postReset(env, { token, newPassword: WEAK_PASSWORD });

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.code).toBe("PASSWORD_INVALID");

    const user = rawDb.prepare("SELECT password_hash FROM users WHERE id = ?").get(mockUsers.editor.id);
    expect(user.password_hash).toBe(oldPasswordHash);

    const tokenRow = rawDb
      .prepare("SELECT used FROM password_reset_tokens WHERE token = ?")
      .get(await hashResetToken(token));
    expect(tokenRow.used).toBe(0);
  });

  test("a JSON null body returns 400 MISSING_FIELDS (parseJsonObjectBody contract)", async () => {
    const { env } = createTestEnv();
    const response = await postReset(env, "null");
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.code).toBe("MISSING_FIELDS");
  });

  test("a malformed JSON body returns 400 MISSING_FIELDS (parseJsonObjectBody contract)", async () => {
    const { env } = createTestEnv();
    const response = await postReset(env, "not valid json{{");
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.code).toBe("MISSING_FIELDS");
  });
});

describe("a stored token value cannot be redeemed (#1354)", () => {
  test("a token sent as an array is refused, not coerced into the real token", async () => {
    const { env, rawDb } = createTestEnv();
    const token = await insertToken(rawDb);
    const response = await postReset(env, { token: [token], newPassword: NEW_PASSWORD });
    expect(response.status).toBe(400);
    const stored = await hashResetToken(token);
    expect(rawDb.prepare("SELECT used FROM password_reset_tokens WHERE token = ?").get(stored).used).toBe(0);
  });

  test("submitting the DATABASE value (the hash) is rejected and burns nothing", async () => {
    const { env, rawDb } = createTestEnv();
    const token = await insertToken(rawDb);
    const stored = await hashResetToken(token);
    const response = await postReset(env, { token: stored, newPassword: NEW_PASSWORD });
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("TOKEN_INVALID");
    expect(rawDb.prepare("SELECT used FROM password_reset_tokens WHERE token = ?").get(stored).used).toBe(0);
  });
});

// #1591: completion commits every effect in one batch, or none. Before, the
// token was claimed and the password written before the session delete ran, so
// a later failure answered "reset failed" with the password changed and every
// old session alive.
describe("reset completion is all-or-nothing (#1591)", () => {
  const countFor = (rawDb, table) =>
    rawDb.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE user_id = ?`).get(mockUsers.editor.id).c;

  function insertTrustedDevice(rawDb, userId) {
    rawDb
      .prepare("INSERT INTO trusted_devices (user_id, token, expires_at) VALUES (?, ?, datetime('now', '+30 days'))")
      .run(userId, `test-device-${crypto.randomUUID()}`);
  }

  test("a success revokes trusted devices and writes the completion audit row", async () => {
    const { env, rawDb } = createTestEnv();
    rawDb.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(oldPasswordHash, mockUsers.editor.id);
    const token = await insertToken(rawDb);
    insertTrustedDevice(rawDb, mockUsers.editor.id);

    const response = await postReset(env, { token, newPassword: NEW_PASSWORD });

    expect(response.status).toBe(200);
    expect(
      rawDb.prepare("SELECT COUNT(*) AS c FROM trusted_devices WHERE user_id = ?").get(mockUsers.editor.id).c,
    ).toBe(0);
    expect(
      rawDb.prepare("SELECT COUNT(*) AS c FROM auth_audit WHERE action = 'password_reset_completed'").get().c,
    ).toBe(1);
  }, 15_000);

  test("a failure late in the batch rolls back the password, the sessions and the token claim", async () => {
    const { env, rawDb } = createTestEnv();
    rawDb.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(oldPasswordHash, mockUsers.editor.id);
    const token = await insertToken(rawDb);
    insertSession(rawDb, mockUsers.editor.id);
    insertTrustedDevice(rawDb, mockUsers.editor.id);
    // Fails at EXECUTION time, inside the batch, after the password UPDATE and
    // the session DELETE have run (CLAUDE.md 'D1 transactions').
    rawDb.exec(`CREATE TRIGGER test_fail_completion_audit BEFORE INSERT ON auth_audit
      WHEN NEW.action = 'password_reset_completed'
      BEGIN SELECT RAISE(ABORT, 'test: audit insert failed'); END`);
    const before = { sessions: countFor(rawDb, "lucia_sessions"), devices: countFor(rawDb, "trusted_devices") };

    const response = await postReset(env, { token, newPassword: NEW_PASSWORD });

    expect(response.status).toBe(500);
    expect((await response.json()).code).toBe("RESET_FAILED");
    const user = rawDb.prepare("SELECT password_hash FROM users WHERE id = ?").get(mockUsers.editor.id);
    expect(user.password_hash).toBe(oldPasswordHash);
    expect(countFor(rawDb, "lucia_sessions")).toBe(before.sessions);
    expect(countFor(rawDb, "trusted_devices")).toBe(before.devices);
    // Not burned: the user can retry the same link.
    expect(
      rawDb.prepare("SELECT used FROM password_reset_tokens WHERE token = ?").get(await hashResetToken(token)).used,
    ).toBe(0);
  }, 15_000);

  test("a token redeemed between validation and the batch leaves sessions and devices untouched", async () => {
    const { env, rawDb } = createTestEnv();
    rawDb.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(oldPasswordHash, mockUsers.editor.id);
    const token = await insertToken(rawDb);
    const storedToken = await hashResetToken(token);
    insertSession(rawDb, mockUsers.editor.id);
    insertTrustedDevice(rawDb, mockUsers.editor.id);
    const originalBatch = env.DB.batch.bind(env.DB);
    env.DB.batch = (statements) => {
      rawDb
        .prepare("UPDATE password_reset_tokens SET used = 1, used_at = datetime('now') WHERE token = ?")
        .run(storedToken);
      return originalBatch(statements);
    };
    const before = { sessions: countFor(rawDb, "lucia_sessions"), devices: countFor(rawDb, "trusted_devices") };

    const response = await postReset(env, { token, newPassword: NEW_PASSWORD });

    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("TOKEN_INVALID");
    expect(rawDb.prepare("SELECT password_hash FROM users WHERE id = ?").get(mockUsers.editor.id).password_hash).toBe(
      oldPasswordHash,
    );
    expect(countFor(rawDb, "lucia_sessions")).toBe(before.sessions);
    expect(countFor(rawDb, "trusted_devices")).toBe(before.devices);
    expect(
      rawDb.prepare("SELECT COUNT(*) AS c FROM auth_audit WHERE action = 'password_reset_completed'").get().c,
    ).toBe(0);
  }, 15_000);

  test("a reset voids the user's other unused links and clears open MFA challenges", async () => {
    const { env, rawDb } = createTestEnv();
    rawDb.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(oldPasswordHash, mockUsers.editor.id);
    const token = await insertToken(rawDb);
    const otherToken = await insertToken(rawDb);
    const otherUsersToken = await insertToken(rawDb, { userId: mockUsers.admin.id });
    rawDb
      .prepare("INSERT INTO mfa_challenges (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+5 minutes'))")
      // Stored hashed (#1488): the trigger refuses a raw value.
      .run(await hashResetToken(crypto.randomUUID()), mockUsers.editor.id);

    const response = await postReset(env, { token, newPassword: NEW_PASSWORD });

    expect(response.status).toBe(200);
    const usedOf = async (t) =>
      rawDb.prepare("SELECT used FROM password_reset_tokens WHERE token = ?").get(await hashResetToken(t)).used;
    expect(await usedOf(otherToken)).toBe(1);
    // Scoped to this user: someone else's link is untouched.
    expect(await usedOf(otherUsersToken)).toBe(0);
    expect(countFor(rawDb, "mfa_challenges")).toBe(0);
  }, 15_000);

  test("an account deactivated during the hash is refused and nothing is written", async () => {
    const { env, rawDb } = createTestEnv();
    rawDb.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(oldPasswordHash, mockUsers.editor.id);
    const token = await insertToken(rawDb);
    insertSession(rawDb, mockUsers.editor.id);
    const originalBatch = env.DB.batch.bind(env.DB);
    env.DB.batch = (statements) => {
      rawDb.prepare("UPDATE users SET is_active = 0 WHERE id = ?").run(mockUsers.editor.id);
      return originalBatch(statements);
    };
    const before = { sessions: countFor(rawDb, "lucia_sessions") };

    const response = await postReset(env, { token, newPassword: NEW_PASSWORD });

    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("TOKEN_INVALID");
    expect(rawDb.prepare("SELECT password_hash FROM users WHERE id = ?").get(mockUsers.editor.id).password_hash).toBe(
      oldPasswordHash,
    );
    expect(countFor(rawDb, "lucia_sessions")).toBe(before.sessions);
    expect(
      rawDb.prepare("SELECT COUNT(*) AS c FROM auth_audit WHERE action = 'password_reset_completed'").get().c,
    ).toBe(0);
  }, 15_000);

  // A recorded decision, not an accident: only an explicit meta.changes === 0
  // is "not applied". The SQL guards decide what is written either way.
  test("a batch result with no meta is read as committed", async () => {
    const { env, rawDb } = createTestEnv();
    rawDb.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(oldPasswordHash, mockUsers.editor.id);
    const token = await insertToken(rawDb);
    const originalBatch = env.DB.batch.bind(env.DB);
    env.DB.batch = async (statements) => (await originalBatch(statements)).map(() => ({}));

    const response = await postReset(env, { token, newPassword: NEW_PASSWORD });

    expect(response.status).toBe(200);
    const user = rawDb.prepare("SELECT password_hash FROM users WHERE id = ?").get(mockUsers.editor.id);
    expect(await verifyPassword(NEW_PASSWORD, user.password_hash)).toBe(true);
  }, 15_000);
});
