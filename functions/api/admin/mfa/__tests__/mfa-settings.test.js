import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestEnv } from "../../../test-utils";
import { generateTotpCode } from "../../../../utils/totp.js";
import { AUTH_ATTEMPT_TYPES } from "../../../../utils/authAttempts.js";
import { isEncryptedTotpSecret } from "../../../../utils/mfaSecrets.js";
import * as mfaStatusHandler from "../status.js";
import * as mfaSetupHandler from "../setup.js";
import * as mfaEnableHandler from "../enable.js";
import * as mfaDisableHandler from "../disable.js";
import * as mfaBackupHandler from "../backup-codes.js";

const buildAuthHeaders = (baseHeaders = {}) => ({
  ...baseHeaders,
  "Content-Type": "application/json",
});

// Enabling MFA revokes every existing session and issues a fresh one (#1253
// review), so a test that keeps going after enable must switch to it.
function adoptSessionFrom(response, headers) {
  const cookie = response.headers.getSetCookie().find((value) => /session_token=/.test(value));
  if (!cookie) throw new Error("enable did not issue a session cookie");
  const sessionId = cookie.split(";")[0].split("=")[1];
  headers.Authorization = `Bearer ${sessionId}`;
}

// A TOTP code is accepted once per time step (#1333), so a test that uses the
// factor twice must let a step pass between the uses.
const advanceOneTotpStep = () => vi.setSystemTime(Date.now() + 30_000);

describe("admin mfa settings", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns status and setup flow toggles setupPending", async () => {
    const { env, headers, rawDb } = createTestEnv({ role: "admin", mfaEnrolled: false });

    const statusReq = new Request("https://example.test/api/admin/mfa/status", {
      method: "GET",
      headers,
    });
    const statusRes = await mfaStatusHandler.onRequestGet({
      request: statusReq,
      env,
    });
    expect(statusRes.status).toBe(200);
    const statusPayload = await statusRes.json();
    expect(statusPayload.totpEnabled).toBe(false);
    expect(statusPayload.setupPending).toBe(false);

    const setupReq = new Request("https://example.test/api/admin/mfa/setup", {
      method: "POST",
      headers: buildAuthHeaders(headers),
      body: JSON.stringify({}),
    });
    const setupRes = await mfaSetupHandler.onRequestPost({
      request: setupReq,
      env,
    });
    expect(setupRes.status).toBe(200);
    const setupPayload = await setupRes.json();
    expect(setupPayload.secret).toBeTruthy();
    expect(setupPayload.otpauthUrl).toContain("otpauth://totp/");

    const user = rawDb.prepare("SELECT totp_secret, totp_enabled FROM users WHERE id = 1").get();
    expect(user.totp_secret).toBeTruthy();
    expect(isEncryptedTotpSecret(user.totp_secret)).toBe(true);
    expect(user.totp_secret).not.toBe(setupPayload.secret);
    expect(user.totp_enabled).toBe(0);

    const statusReq2 = new Request("https://example.test/api/admin/mfa/status", {
      method: "GET",
      headers,
    });
    const statusRes2 = await mfaStatusHandler.onRequestGet({
      request: statusReq2,
      env,
    });
    const statusPayload2 = await statusRes2.json();
    expect(statusPayload2.setupPending).toBe(true);
  });

  it("enables MFA and issues backup codes", async () => {
    const { env, headers, rawDb } = createTestEnv({ role: "admin", mfaEnrolled: false });
    const setupReq = new Request("https://example.test/api/admin/mfa/setup", {
      method: "POST",
      headers: buildAuthHeaders(headers),
      body: JSON.stringify({}),
    });
    const setupRes = await mfaSetupHandler.onRequestPost({
      request: setupReq,
      env,
    });
    const setupPayload = await setupRes.json();
    rawDb
      .prepare(
        "INSERT INTO trusted_devices (user_id, token, expires_at) VALUES (1, 'success-device', '2099-01-01 00:00:00')",
      )
      .run();

    const code = await generateTotpCode(setupPayload.secret);
    const enableReq = new Request("https://example.test/api/admin/mfa/enable", {
      method: "POST",
      headers: buildAuthHeaders(headers),
      body: JSON.stringify({ code }),
    });
    const enableRes = await mfaEnableHandler.onRequestPost({
      request: enableReq,
      env,
    });
    expect(enableRes.status).toBe(200);
    const enablePayload = await enableRes.json();
    expect(enablePayload.backupCodes?.length).toBeGreaterThan(0);

    const user = rawDb.prepare("SELECT totp_enabled, backup_codes FROM users WHERE id = 1").get();
    expect(user.totp_enabled).toBe(1);
    expect(user.backup_codes).toBeTruthy();
    expect(rawDb.prepare("SELECT COUNT(*) AS n FROM trusted_devices WHERE user_id = 1").get().n).toBe(0);
  });

  it("rolls back MFA enable when trusted-device revocation fails inside the batch", async () => {
    const { env, headers, rawDb } = createTestEnv({ role: "admin", mfaEnrolled: false });
    const setupRes = await mfaSetupHandler.onRequestPost({
      request: new Request("https://example.test/api/admin/mfa/setup", {
        method: "POST",
        headers: buildAuthHeaders(headers),
        body: JSON.stringify({}),
      }),
      env,
    });
    const { secret } = await setupRes.json();
    const secretBeforeEnable = rawDb.prepare("SELECT totp_secret FROM users WHERE id = 1").get().totp_secret;
    rawDb
      .prepare(
        "INSERT INTO trusted_devices (user_id, token, expires_at) VALUES (1, 'enable-device', '2099-01-01 00:00:00')",
      )
      .run();
    const sessionsBefore = rawDb.prepare("SELECT COUNT(*) AS n FROM lucia_sessions WHERE user_id = 1").get().n;
    rawDb.exec(
      "CREATE TRIGGER fail_enable_trusted_delete BEFORE DELETE ON trusted_devices BEGIN SELECT RAISE(ABORT, 'forced trusted-device failure'); END",
    );

    await expect(
      mfaEnableHandler.onRequestPost({
        request: new Request("https://example.test/api/admin/mfa/enable", {
          method: "POST",
          headers: buildAuthHeaders(headers),
          body: JSON.stringify({ code: await generateTotpCode(secret) }),
        }),
        env,
      }),
    ).rejects.toThrow("forced trusted-device failure");

    const user = rawDb.prepare("SELECT totp_enabled, totp_secret FROM users WHERE id = 1").get();
    expect(user.totp_enabled).toBe(0);
    expect(user.totp_secret).toBe(secretBeforeEnable);
    expect(rawDb.prepare("SELECT COUNT(*) AS n FROM trusted_devices WHERE user_id = 1").get().n).toBe(1);
    expect(rawDb.prepare("SELECT COUNT(*) AS n FROM lucia_sessions WHERE user_id = 1").get().n).toBe(sessionsBefore);
  });

  it("does not revoke access when a concurrent enable wins before the batch", async () => {
    const { env, headers, rawDb } = createTestEnv({ role: "admin", mfaEnrolled: false });
    const setupRes = await mfaSetupHandler.onRequestPost({
      request: new Request("https://example.test/api/admin/mfa/setup", {
        method: "POST",
        headers: buildAuthHeaders(headers),
        body: JSON.stringify({}),
      }),
      env,
    });
    const { secret } = await setupRes.json();
    rawDb
      .prepare(
        "INSERT INTO trusted_devices (user_id, token, expires_at) VALUES (1, 'loser-device', '2099-01-01 00:00:00')",
      )
      .run();
    const sessionsBefore = rawDb.prepare("SELECT COUNT(*) AS n FROM lucia_sessions WHERE user_id = 1").get().n;
    const devicesBefore = rawDb.prepare("SELECT COUNT(*) AS n FROM trusted_devices WHERE user_id = 1").get().n;
    const originalBatch = env.DB.batch.bind(env.DB);
    let interleaved = false;
    env.DB.batch = (statements) => {
      if (!interleaved) {
        interleaved = true;
        rawDb
          .prepare("UPDATE users SET totp_enabled = 1, backup_codes = ?, totp_secret = ? WHERE id = 1")
          .run(
            JSON.stringify(["winner-code"]),
            rawDb.prepare("SELECT totp_secret FROM users WHERE id = 1").get().totp_secret,
          );
      }
      return originalBatch(statements);
    };

    const response = await mfaEnableHandler.onRequestPost({
      request: new Request("https://example.test/api/admin/mfa/enable", {
        method: "POST",
        headers: buildAuthHeaders(headers),
        body: JSON.stringify({ code: await generateTotpCode(secret) }),
      }),
      env,
    });

    expect(interleaved).toBe(true);
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("MFA_SETUP_CHANGED");
    expect(rawDb.prepare("SELECT COUNT(*) AS n FROM lucia_sessions WHERE user_id = 1").get().n).toBe(sessionsBefore);
    expect(rawDb.prepare("SELECT COUNT(*) AS n FROM trusted_devices WHERE user_id = 1").get().n).toBe(devicesBefore);
  });

  // A viewer: 2FA stays optional below editor, so a viewer may still turn it
  // off. Admins and editors cannot (#1253, covered below).
  it("regenerates backup codes and disables MFA", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { env, headers, rawDb } = createTestEnv({ role: "viewer" });
    const setupReq = new Request("https://example.test/api/admin/mfa/setup", {
      method: "POST",
      headers: buildAuthHeaders(headers),
      body: JSON.stringify({}),
    });
    const setupRes = await mfaSetupHandler.onRequestPost({
      request: setupReq,
      env,
    });
    const setupPayload = await setupRes.json();

    const code = await generateTotpCode(setupPayload.secret);
    const enableReq = new Request("https://example.test/api/admin/mfa/enable", {
      method: "POST",
      headers: buildAuthHeaders(headers),
      body: JSON.stringify({ code }),
    });
    const enableRes = await mfaEnableHandler.onRequestPost({ request: enableReq, env });
    adoptSessionFrom(enableRes, headers);

    advanceOneTotpStep();
    const regenCode = await generateTotpCode(setupPayload.secret);
    const regenReq = new Request("https://example.test/api/admin/mfa/backup-codes", {
      method: "POST",
      headers: buildAuthHeaders(headers),
      body: JSON.stringify({ code: regenCode }),
    });
    const regenRes = await mfaBackupHandler.onRequestPost({
      request: regenReq,
      env,
    });
    expect(regenRes.status).toBe(200);
    const regenPayload = await regenRes.json();
    expect(regenPayload.backupCodes?.length).toBeGreaterThan(0);

    advanceOneTotpStep();
    const disableCode = await generateTotpCode(setupPayload.secret);
    const disableReq = new Request("https://example.test/api/admin/mfa/disable", {
      method: "POST",
      headers: buildAuthHeaders(headers),
      body: JSON.stringify({ code: disableCode }),
    });
    const disableRes = await mfaDisableHandler.onRequestPost({
      request: disableReq,
      env,
    });
    expect(disableRes.status).toBe(200);

    const disableAttempt = rawDb
      .prepare("SELECT success FROM auth_attempts WHERE user_id = ? AND attempt_type = ? ORDER BY id DESC LIMIT 1")
      .get(3, AUTH_ATTEMPT_TYPES.mfaDisable);
    expect(disableAttempt.success).toBe(1);

    const user = rawDb.prepare("SELECT totp_enabled, totp_secret FROM users WHERE id = 3").get();
    expect(user.totp_enabled).toBe(0);
    expect(user.totp_secret).toBeNull();
  });

  it.each(["admin", "editor"])("refuses to disable MFA for an %s and leaves it enabled (#1253)", async (role) => {
    const { env, headers, rawDb } = createTestEnv({ role, mfaEnrolled: false });
    const userId = role === "admin" ? 1 : 2;
    const setupRes = await mfaSetupHandler.onRequestPost({
      request: new Request("https://example.test/api/admin/mfa/setup", {
        method: "POST",
        headers: buildAuthHeaders(headers),
        body: JSON.stringify({}),
      }),
      env,
    });
    const { secret } = await setupRes.json();
    const enableRes = await mfaEnableHandler.onRequestPost({
      request: new Request("https://example.test/api/admin/mfa/enable", {
        method: "POST",
        headers: buildAuthHeaders(headers),
        body: JSON.stringify({ code: await generateTotpCode(secret) }),
      }),
      env,
    });
    adoptSessionFrom(enableRes, headers);

    const disableRes = await mfaDisableHandler.onRequestPost({
      request: new Request("https://example.test/api/admin/mfa/disable", {
        method: "POST",
        headers: buildAuthHeaders(headers),
        body: JSON.stringify({ code: await generateTotpCode(secret) }),
      }),
      env,
    });
    expect(disableRes.status).toBe(403);
    expect((await disableRes.json()).code).toBe("MFA_REQUIRED_FOR_ROLE");
    const user = rawDb.prepare("SELECT totp_enabled, totp_secret FROM users WHERE id = ?").get(userId);
    expect(user.totp_enabled).toBe(1);
    expect(user.totp_secret).toBeTruthy();
  });

  it("rolls back MFA disable when trusted-device revocation fails inside the batch", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { env, headers, rawDb } = createTestEnv({ role: "viewer" });
    const setupRes = await mfaSetupHandler.onRequestPost({
      request: new Request("https://example.test/api/admin/mfa/setup", {
        method: "POST",
        headers: buildAuthHeaders(headers),
        body: JSON.stringify({}),
      }),
      env,
    });
    const { secret } = await setupRes.json();
    const enableRes = await mfaEnableHandler.onRequestPost({
      request: new Request("https://example.test/api/admin/mfa/enable", {
        method: "POST",
        headers: buildAuthHeaders(headers),
        body: JSON.stringify({ code: await generateTotpCode(secret) }),
      }),
      env,
    });
    adoptSessionFrom(enableRes, headers);
    rawDb
      .prepare(
        "INSERT INTO trusted_devices (user_id, token, expires_at) VALUES (3, 'disable-device', '2099-01-01 00:00:00')",
      )
      .run();
    advanceOneTotpStep();
    rawDb.exec(
      "CREATE TRIGGER fail_disable_trusted_delete BEFORE DELETE ON trusted_devices BEGIN SELECT RAISE(ABORT, 'forced trusted-device failure'); END",
    );

    await expect(
      mfaDisableHandler.onRequestPost({
        request: new Request("https://example.test/api/admin/mfa/disable", {
          method: "POST",
          headers: buildAuthHeaders(headers),
          body: JSON.stringify({ code: await generateTotpCode(secret) }),
        }),
        env,
      }),
    ).rejects.toThrow("forced trusted-device failure");

    const user = rawDb.prepare("SELECT totp_enabled, totp_secret FROM users WHERE id = 3").get();
    expect(user.totp_enabled).toBe(1);
    expect(user.totp_secret).toBeTruthy();
  });

  it("a disable that proved the old factor does not wipe a re-enrolment committed mid-request (#1606)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { env, headers, rawDb } = createTestEnv({ role: "viewer" });
    const setupRes = await mfaSetupHandler.onRequestPost({
      request: new Request("https://example.test/api/admin/mfa/setup", {
        method: "POST",
        headers: buildAuthHeaders(headers),
        body: JSON.stringify({}),
      }),
      env,
    });
    const { secret } = await setupRes.json();
    const enableRes = await mfaEnableHandler.onRequestPost({
      request: new Request("https://example.test/api/admin/mfa/enable", {
        method: "POST",
        headers: buildAuthHeaders(headers),
        body: JSON.stringify({ code: await generateTotpCode(secret) }),
      }),
      env,
    });
    adoptSessionFrom(enableRes, headers);
    advanceOneTotpStep();
    const originalBatch = env.DB.batch.bind(env.DB);
    env.DB.batch = (statements) => {
      rawDb.prepare("UPDATE users SET totp_secret = 'test-reenrolled-secret' WHERE id = 3").run();
      return originalBatch(statements);
    };

    const response = await mfaDisableHandler.onRequestPost({
      request: new Request("https://example.test/api/admin/mfa/disable", {
        method: "POST",
        headers: buildAuthHeaders(headers),
        body: JSON.stringify({ code: await generateTotpCode(secret) }),
      }),
      env,
    });

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("MFA_SETUP_CHANGED");
    const user = rawDb.prepare("SELECT totp_enabled, totp_secret FROM users WHERE id = 3").get();
    expect(user.totp_enabled).toBe(1);
    expect(user.totp_secret).toBe("test-reenrolled-secret");
  });

  // Enable reads the pending secret, verifies the code, then writes. A
  // competing write that commits in between must win (#1253 review). Each
  // test commits it immediately before the named statement executes.
  async function enableWithInterleavedWrite(matchSql, interleave) {
    const { env, headers, rawDb } = createTestEnv({ role: "admin", mfaEnrolled: false });
    const setupRes = await mfaSetupHandler.onRequestPost({
      request: new Request("https://example.test/api/admin/mfa/setup", {
        method: "POST",
        headers: buildAuthHeaders(headers),
        body: JSON.stringify({}),
      }),
      env,
    });
    const { secret } = await setupRes.json();
    const code = await generateTotpCode(secret);

    const prepare = env.DB.prepare.bind(env.DB);
    let interleaved = false;
    env.DB.prepare = (sql) => {
      if (!interleaved && sql.includes(matchSql)) {
        interleaved = true;
        interleave(rawDb);
      }
      return prepare(sql);
    };
    const res = await mfaEnableHandler.onRequestPost({
      request: new Request("https://example.test/api/admin/mfa/enable", {
        method: "POST",
        headers: buildAuthHeaders(headers),
        body: JSON.stringify({ code }),
      }),
      env,
    });
    expect(interleaved).toBe(true);
    return { res, rawDb };
  }

  it("refuses to enrol a secret that a second setup replaced mid-request", async () => {
    const { res, rawDb } = await enableWithInterleavedWrite("SET totp_enabled = 1", (db) =>
      db.prepare("UPDATE users SET totp_secret = 'replaced-by-second-setup' WHERE id = 1").run(),
    );
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("MFA_SETUP_CHANGED");
    const user = rawDb.prepare("SELECT totp_enabled, totp_secret FROM users WHERE id = 1").get();
    expect(user.totp_enabled).toBe(0);
    expect(user.totp_secret).toBe("replaced-by-second-setup");
  });

  it("does not restore a factor an admin reset cleared mid-request", async () => {
    const { res, rawDb } = await enableWithInterleavedWrite("SET totp_enabled = 1", (db) =>
      db.prepare("UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = 1").run(),
    );
    expect(res.status).toBe(409);
    const user = rawDb.prepare("SELECT totp_enabled, totp_secret FROM users WHERE id = 1").get();
    expect(user.totp_enabled).toBe(0);
    expect(user.totp_secret).toBeNull();
  });

  it("drops the new session when a reset lands between enrolment and session issue", async () => {
    const { res, rawDb } = await enableWithInterleavedWrite("UPDATE lucia_sessions SET ip_address", (db) => {
      db.prepare("UPDATE users SET totp_enabled = 0, totp_secret = NULL, backup_codes = NULL WHERE id = 1").run();
    });
    expect(res.status).toBe(409);
    expect(res.headers.getSetCookie().some((v) => /session_token=[^;]/.test(v) && !/Max-Age=0/.test(v))).toBe(false);
    const sessions = rawDb.prepare("SELECT COUNT(*) AS n FROM lucia_sessions WHERE user_id = 1").get();
    expect(sessions.n).toBe(0);
  });

  it("regenerating backup codes does not write an old secret back after a reset", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { env, headers, rawDb } = createTestEnv({ role: "admin", mfaEnrolled: false });
    const setupRes = await mfaSetupHandler.onRequestPost({
      request: new Request("https://example.test/api/admin/mfa/setup", {
        method: "POST",
        headers: buildAuthHeaders(headers),
        body: JSON.stringify({}),
      }),
      env,
    });
    const { secret } = await setupRes.json();
    const enableRes = await mfaEnableHandler.onRequestPost({
      request: new Request("https://example.test/api/admin/mfa/enable", {
        method: "POST",
        headers: buildAuthHeaders(headers),
        body: JSON.stringify({ code: await generateTotpCode(secret) }),
      }),
      env,
    });
    expect(enableRes.status).toBe(200);
    adoptSessionFrom(enableRes, headers);
    advanceOneTotpStep();

    const prepare = env.DB.prepare.bind(env.DB);
    let interleaved = false;
    env.DB.prepare = (sql) => {
      if (!interleaved && sql.startsWith("UPDATE users SET backup_codes = ?, totp_secret = ?")) {
        interleaved = true;
        rawDb.prepare("UPDATE users SET totp_enabled = 0, totp_secret = NULL, backup_codes = NULL WHERE id = 1").run();
      }
      return prepare(sql);
    };
    const res = await mfaBackupHandler.onRequestPost({
      request: new Request("https://example.test/api/admin/mfa/backup-codes", {
        method: "POST",
        headers: buildAuthHeaders(headers),
        body: JSON.stringify({ code: await generateTotpCode(secret) }),
      }),
      env,
    });
    expect(interleaved).toBe(true);
    expect(res.status).toBe(409);
    const user = rawDb.prepare("SELECT totp_enabled, totp_secret, backup_codes FROM users WHERE id = 1").get();
    expect(user).toEqual({ totp_enabled: 0, totp_secret: null, backup_codes: null });
  });
});
