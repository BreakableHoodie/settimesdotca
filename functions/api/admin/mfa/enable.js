// MFA enable endpoint
// POST /api/admin/mfa/enable
// Body: { code: string }
//
// Also finishes a RE-ENROLMENT (#1318): with 2FA on and a pending secret from
// mfa/setup, the code is checked against the PENDING secret and, on success,
// promoted to totp_secret. With 2FA on and nothing pending it stays refused.

import { checkPermission, auditLog } from "../_middleware.js";
import { AUTH_ATTEMPT_TYPES, checkAuthRateLimit, writeAuthAttempt } from "../../../utils/authAttempts.js";
import { beginMfaGuess, settleQuietly } from "../../../utils/mfaGuessGate.js";
import {
  verifyTotpStep,
  totpStepIsFresh,
  TOTP_CODE_ALREADY_USED,
  generateBackupCodes,
  hashBackupCode,
} from "../../../utils/totp.js";
import { loadTotpSecret } from "../../../utils/mfaSecrets.js";
import { getClientIP, parseJsonObjectBody } from "../../../utils/request.js";
import { initializeLucia } from "../../../utils/auth.js";
import { generateCSRFToken, setCSRFCookie } from "../../../utils/csrf.js";
import { dispatchNotice, notifyMfaEnabled } from "../../../utils/mfaNotice.js";

// How long a re-enrolment's pending secret stays confirmable (#1318 review).
export const PENDING_SECRET_TTL_SECONDS = 15 * 60;

function pendingSecretIsLive(setAt) {
  const stamp = Number(setAt);
  return Number.isFinite(stamp) && stamp > 0 && Date.now() / 1000 - stamp <= PENDING_SECRET_TTL_SECONDS;
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const { DB } = env;
  const ipAddress = getClientIP(request);

  const auth = await checkPermission(context, "viewer");
  if (auth.error) {
    return auth.response;
  }

  const userId = auth.user.userId;
  const body = await parseJsonObjectBody(request);
  if (body === null) {
    return new Response(JSON.stringify({ error: "Bad request", message: "Authentication code is required" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
  const { code } = body;

  if (!code) {
    return new Response(
      JSON.stringify({
        error: "Bad request",
        message: "Authentication code is required",
      }),
      {
        status: 400,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  const user = await DB.prepare(
    "SELECT email, name, totp_secret, totp_pending_secret, totp_pending_set_at, totp_enabled, totp_last_step FROM users WHERE id = ?",
  )
    .bind(userId)
    .first();

  if (!user) {
    return new Response(
      JSON.stringify({
        error: "Not found",
        message: "User not found",
      }),
      {
        status: 404,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  // Enabled with no pending secret: nothing to confirm.
  const reenrolling = Number(user.totp_enabled) === 1 && Boolean(user.totp_pending_secret);
  if (Number(user.totp_enabled) === 1 && !reenrolling) {
    return new Response(
      JSON.stringify({
        error: "Conflict",
        message: "MFA is already enabled for this account",
      }),
      {
        status: 409,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  // The secret the submitted code is checked against: the PENDING one while
  // re-enrolling, never the live one (the old app is not what is being confirmed).
  const candidateSecret = reenrolling ? user.totp_pending_secret : user.totp_secret;
  if (!candidateSecret) {
    return new Response(
      JSON.stringify({
        error: "Bad request",
        message: "MFA setup has not been initiated",
      }),
      {
        status: 400,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  // An abandoned re-enrolment must not stay confirmable: whoever holds the
  // session later could otherwise guess codes against it at leisure.
  if (reenrolling && !pendingSecretIsLive(user.totp_pending_set_at)) {
    return new Response(
      JSON.stringify({
        error: "Bad request",
        code: "MFA_REENROL_EXPIRED",
        message: "This setup has expired. Start again to get a new QR code.",
      }),
      {
        status: 400,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  // Confirming a re-enrolment guesses a code that, if right, replaces the live
  // factor and mints backup codes, so it shares the per-user guess limit with
  // step-up, backup-codes, disable and re-enrolment setup (#1318 review). A
  // first-time enrolment keeps its own limiter: that session already passes
  // through setup with full access.
  let attemptId = null;
  if (reenrolling) {
    const gate = await beginMfaGuess(DB, {
      attemptType: AUTH_ATTEMPT_TYPES.mfaReenrol,
      email: user.email,
      userId,
      ipAddress,
      userAgent: request.headers.get("User-Agent") || "unknown",
      sessionId: context.data?.session?.id,
    });
    if (gate.response) {
      return gate.response;
    }
    attemptId = gate.attemptId;
  }

  // Re-enrolment settles the row the gate wrote up front (never a second
  // row); a first-time enrolment records its attempt here, as it always has.
  const recordFailure = (failureReason) =>
    attemptId
      ? settleQuietly(DB, attemptId, { success: false, failureReason })
      : writeAuthAttempt(DB, {
          attemptType: AUTH_ATTEMPT_TYPES.mfaEnable,
          email: user.email,
          failureReason,
          ipAddress,
          success: false,
          userAgent: request.headers.get("User-Agent") || "unknown",
          userId,
        });

  const rateCheck = reenrolling
    ? { allowed: true }
    : await checkAuthRateLimit(DB, {
        attemptType: AUTH_ATTEMPT_TYPES.mfaEnable,
        ipAddress,
        scope: "user-and-ip",
        userId,
      });
  if (!rateCheck.allowed) {
    return new Response(
      JSON.stringify({
        error: "Too many attempts",
        message: `Too many failed MFA enable attempts. Please try again in ${rateCheck.remainingMinutes} minutes.`,
      }),
      {
        status: 429,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  let totpSecretState;
  try {
    totpSecretState = await loadTotpSecret(candidateSecret, env);
  } catch (error) {
    console.error("[MFA Enable] Failed to decrypt TOTP secret:", error?.message || error);
    if (attemptId) await settleQuietly(DB, attemptId, { success: false, failureReason: "totp_secret_error" });
    return new Response(
      JSON.stringify({
        error: "Server error",
        message: "Failed to verify MFA setup",
      }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  const matchedStep = await verifyTotpStep(totpSecretState?.secret, code);
  // A new secret has its own history: the live secret's last step says nothing
  // about it, so a re-enrolment checks freshness against none.
  const valid = totpStepIsFresh(matchedStep, reenrolling ? null : user.totp_last_step);
  if (matchedStep !== null && !valid) {
    await recordFailure("replayed_code");
    return new Response(JSON.stringify({ error: "Authentication failed", ...TOTP_CODE_ALREADY_USED }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (!valid) {
    await recordFailure("invalid_code");

    return new Response(
      JSON.stringify({
        error: "Authentication failed",
        code: "INVALID_MFA_CODE",
        message: "Invalid authentication code",
      }),
      {
        status: 400,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  const backupCodes = generateBackupCodes();
  const hashedCodes = await Promise.all(backupCodes.map((codeValue) => hashBackupCode(codeValue)));
  const backupCodesJson = JSON.stringify(hashedCodes);

  // `AND totp_enabled = 0`: two concurrent enables with the same code must not
  // both succeed, or the second overwrites the backup codes the first showed.
  // `AND totp_secret = ?` binds enrolment to the secret the code was checked
  // against: a second setup that replaced it, or an admin reset that cleared
  // it, must not be overwritten by this request's stale read.
  const enrolledSecret = totpSecretState?.shouldPersist ? totpSecretState.encryptedSecret : candidateSecret;
  // Re-enrolment promotes the pending secret in ONE write bound to both the
  // live secret and the pending one as read: a reset, a disable, a second
  // setup or a parallel confirm of the same code matches nothing (409).
  const factorUpdate = reenrolling
    ? DB.prepare(
        `UPDATE users
         SET totp_secret = ?, totp_pending_secret = NULL, backup_codes = ?, totp_last_step = ?
         WHERE id = ? AND totp_enabled = 1 AND totp_secret IS ? AND totp_pending_secret = ?`,
      ).bind(enrolledSecret, backupCodesJson, matchedStep, userId, user.totp_secret ?? null, user.totp_pending_secret)
    : DB.prepare(
        `UPDATE users
         SET totp_enabled = 1, totp_pending_secret = NULL, backup_codes = ?, totp_secret = ?, totp_last_step = ?
         WHERE id = ? AND totp_enabled = 0 AND totp_secret = ?
           AND (totp_last_step IS NULL OR totp_last_step < ?)`,
      ).bind(backupCodesJson, enrolledSecret, matchedStep, userId, user.totp_secret, matchedStep);

  // This marker proves that this request's factor UPDATE applied. Without it,
  // a concurrent loser could revoke the winner's fresh access.
  const applied = "EXISTS (SELECT 1 FROM users WHERE id = ? AND backup_codes = ?)";
  const results = await DB.batch([
    factorUpdate,
    DB.prepare(`DELETE FROM trusted_devices WHERE user_id = ? AND ${applied}`).bind(userId, userId, backupCodesJson),
    DB.prepare(`DELETE FROM lucia_sessions WHERE user_id = ? AND ${applied}`).bind(userId, userId, backupCodesJson),
  ]);
  const written = results[0];

  if (written?.meta?.changes === 0) {
    if (attemptId) await settleQuietly(DB, attemptId, { success: false, failureReason: "mfa_changed" });
    return mfaSetupChangedResponse();
  }

  // Tell the account owner (#1318): a password-only attacker who enrols first
  // is otherwise invisible. Queued the moment the factor commits, before any
  // later step can throw, and never awaited into the response: a send failure
  // is logged inside and changes nothing.
  await dispatchNotice(
    context,
    notifyMfaEnabled(env, {
      to: user.email,
      recipientName: user.name,
      ipAddress,
      isReEnrolment: reenrolling,
    }),
  );

  // Every session opened before enrolment was opened with the password alone,
  // and the 2FA gate reads the LIVE totp_enabled, so without this a session
  // an attacker opened with a phished password would gain full access the
  // moment the real owner enrolled (#1253 review). The batch above revoked
  // them all, in the same commit as the factor (#1595); give this request a
  // fresh session, as revoke-all.js does.
  const lucia = context.data?.lucia ?? auth.lucia ?? initializeLucia(DB, request, env);
  const newSession = await lucia.createSession(userId, {});
  await DB.prepare("UPDATE lucia_sessions SET ip_address = ?, user_agent = ?, remember_me = 0 WHERE id = ?")
    .bind(ipAddress, request.headers.get("User-Agent"), newSession.id)
    .run();

  // An admin reset that commits between the enrolment UPDATE and createSession
  // has already deleted every session, so the one just created would outlive
  // it. Re-check the factor now the session exists: a reset that commits
  // later deletes this session in its own batch.
  const stillEnrolled = await DB.prepare("SELECT 1 FROM users WHERE id = ? AND totp_enabled = 1 AND totp_secret = ?")
    .bind(userId, enrolledSecret)
    .first();
  if (!stillEnrolled) {
    await lucia.invalidateSession(newSession.id);
    return mfaSetupChangedResponse();
  }
  const sessionHeaders = new Headers({ "Content-Type": "application/json" });
  sessionHeaders.append("Set-Cookie", lucia.createSessionCookie(newSession.token).serialize());
  sessionHeaders.append("Set-Cookie", setCSRFCookie(generateCSRFToken(request, env, newSession.token), request, env));

  // The factor is live and the new backup codes exist only in this response:
  // failing to RECORD the success must never turn it into a 500.
  if (attemptId) {
    await settleQuietly(DB, attemptId, { success: true });
  } else {
    try {
      await writeAuthAttempt(DB, {
        attemptType: AUTH_ATTEMPT_TYPES.mfaEnable,
        email: user.email,
        ipAddress,
        success: true,
        userAgent: request.headers.get("User-Agent") || "unknown",
        userId,
      });
    } catch (error) {
      console.error("[MFA Enable] Failed to record successful enrolment:", error?.message || error);
    }
  }

  await auditLog(env, userId, "mfa.enabled", "user", userId, { email: user.email, reenrolled: reenrolling }, ipAddress);

  return new Response(
    JSON.stringify({
      success: true,
      backupCodes,
    }),
    {
      status: 200,
      headers: sessionHeaders,
    },
  );
}

function mfaSetupChangedResponse() {
  return new Response(
    JSON.stringify({
      error: "Conflict",
      code: "MFA_SETUP_CHANGED",
      message: "Two-factor setup changed while this request was running. Reload and try again.",
    }),
    { status: 409, headers: { "Content-Type": "application/json" } },
  );
}
