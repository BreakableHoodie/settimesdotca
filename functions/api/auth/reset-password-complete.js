// Password reset completion endpoint
// POST /api/auth/reset-password
// Body: { token: string, newPassword: string }
// Returns: { success: true } or error

import { hashPassword, verifyPassword } from "../../utils/crypto.js";
import { validatePassword, FIELD_LIMITS } from "../../utils/validation.js";
import { getClientIP, parseJsonObjectBody } from "../../utils/request.js";
import { fromSqliteDateTime } from "../../utils/authAttempts.js";
import { isDevRequest } from "../../utils/auth.js";
import { hashResetToken } from "../../utils/tokens.js";

export async function onRequestPost(context) {
  const { request, env } = context;
  const { DB } = env;
  const debugId = crypto.randomUUID();

  const withDebug = (payload) => {
    // Only a known dev environment echoes debugId; unset or a variant fails
    // closed (#1273).
    if (isDevRequest(request, env)) {
      return { ...payload, debugId };
    }
    return payload;
  };

  const logDebug = (stage, details) => {
    console.info("[ResetPassword]", stage, { debugId, ...details });
  };
  const logFailure = async (code, details = {}) => {
    try {
      await DB.prepare(
        `
        INSERT INTO auth_audit (action, success, ip_address, user_agent, details)
        VALUES ('password_reset_failed', 0, ?, ?, ?)
      `,
      )
        .bind(
          getClientIP(request),
          request.headers.get("User-Agent") || "unknown",
          JSON.stringify({ code, debugId, ...details }),
        )
        .run();
    } catch (error) {
      console.error("Password reset failure audit error:", { debugId, error });
    }
  };

  try {
    const body = await parseJsonObjectBody(request);
    if (body === null) {
      // Audit before returning. This branch answers with the SAME MISSING_FIELDS response
      // as the token/password check below, so it must leave the same auth_audit trail --
      // otherwise a null, array or scalar body is the one way to attempt a password reset
      // that writes no failure record at all, which is a blind spot in exactly the log
      // someone reads after an incident. hasToken is false by construction here; the body
      // itself is never logged.
      logDebug("missing_fields", { hasToken: false });
      await logFailure("MISSING_FIELDS", { hasToken: false });
      return new Response(
        JSON.stringify(withDebug({ error: "Token and new password are required", code: "MISSING_FIELDS" })),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }
    const { token, newPassword } = body;

    // Strings only, as validate.js requires: hashResetToken would coerce
    // ["<token>"] into the token itself and accept it.
    if (!token || !newPassword || typeof token !== "string") {
      logDebug("missing_fields", { hasToken: Boolean(token) });
      await logFailure("MISSING_FIELDS", { hasToken: Boolean(token) });
      return new Response(
        JSON.stringify(withDebug({ error: "Token and new password are required", code: "MISSING_FIELDS" })),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    // Validate password strength
    const passwordCheck = validatePassword(newPassword, {
      minLength: FIELD_LIMITS.password.min,
      requireUppercase: true,
      requireLowercase: true,
      requireNumber: true,
      requireSpecial: true,
    });
    if (!passwordCheck.valid) {
      logDebug("password_invalid", { reason: passwordCheck.errors[0] });
      await logFailure("PASSWORD_INVALID", { reason: passwordCheck.errors[0] });
      return new Response(
        JSON.stringify({
          ...withDebug({
            error: passwordCheck.errors[0],
            code: "PASSWORD_INVALID",
          }),
        }),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    // Find valid reset token
    const resetToken = await DB.prepare(
      `
      SELECT prt.id, prt.user_id, prt.expires_at, prt.used,
             u.email, u.name, u.is_active, u.password_hash
      FROM password_reset_tokens prt
      JOIN users u ON prt.user_id = u.id
      WHERE prt.token = ? AND prt.used = 0
    `,
    )
      // Stored hashed (#1354): look up the digest of what was submitted.
      .bind(await hashResetToken(token))
      .first();

    if (!resetToken) {
      logDebug("token_invalid", {});
      await logFailure("TOKEN_INVALID");
      return new Response(
        JSON.stringify(withDebug({ error: "Invalid or expired reset token", code: "TOKEN_INVALID" })),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    // Check if token is expired
    if (fromSqliteDateTime(resetToken.expires_at) < new Date()) {
      logDebug("token_expired", { expiresAt: resetToken.expires_at });
      await logFailure("TOKEN_EXPIRED", { expiresAt: resetToken.expires_at });
      return new Response(JSON.stringify(withDebug({ error: "Reset token has expired", code: "TOKEN_EXPIRED" })), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Check if user is active
    if (resetToken.is_active === 0) {
      logDebug("user_inactive", { userId: resetToken.user_id });
      await logFailure("USER_INACTIVE", { userId: resetToken.user_id });
      return new Response(JSON.stringify(withDebug({ error: "User account is inactive", code: "USER_INACTIVE" })), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Prevent password reuse
    if (resetToken.password_hash) {
      const samePassword = await verifyPassword(newPassword, resetToken.password_hash);
      if (samePassword) {
        logDebug("password_reuse", { userId: resetToken.user_id });
        await logFailure("PASSWORD_REUSE", { userId: resetToken.user_id });
        return new Response(
          JSON.stringify({
            ...withDebug({
              error: "New password must be different from the current password",
              code: "PASSWORD_REUSE",
            }),
          }),
          {
            status: 400,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
    }

    // Hash FIRST, before anything is written (#1591): a hash that throws (the
    // PBKDF2-cap incident class) must not burn the token.
    logDebug("hash_start", { userId: resetToken.user_id });
    const passwordHash = await hashPassword(newPassword);
    logDebug("hash_complete", { userId: resetToken.user_id });

    // Every effect commits in ONE batch, or none does (#1591). Before this, the
    // token was claimed, then the password written, then sessions deleted, as
    // separate statements: a failure after the password committed answered
    // "reset failed" while leaving every old session (possibly an attacker's)
    // alive.
    //
    // D1 runs a batch atomically and in order, with no other write between its
    // statements, so every guard below sees the same state. Each effect is
    // conditioned on the token still being unused, and the claim runs LAST: if
    // a concurrent redemption already used the token, every effect matches
    // nothing and the claim reports 0 changes. A rollback (any statement
    // throwing) undoes the claim too, so the user can retry the same link.
    //
    // The guard also re-checks is_active: the JS check above runs before the
    // ~100k-iteration hash, and an admin deactivating a compromised account in
    // that window must not end in a "success" that sets a password.
    const tokenStillUnused =
      "EXISTS (SELECT 1 FROM password_reset_tokens t JOIN users u ON u.id = t.user_id WHERE t.id = ? AND t.used = 0 AND u.is_active = 1)";
    const results = await DB.batch([
      DB.prepare(
        `UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ? AND ${tokenStillUnused}`,
      ).bind(passwordHash, resetToken.user_id, resetToken.id),
      // End every way in that predates the reset: sessions, trusted devices,
      // and any open MFA login challenge (someone past the old password could
      // otherwise finish signing in with a second factor).
      DB.prepare(`DELETE FROM lucia_sessions WHERE user_id = ? AND ${tokenStillUnused}`).bind(
        resetToken.user_id,
        resetToken.id,
      ),
      DB.prepare(`DELETE FROM trusted_devices WHERE user_id = ? AND ${tokenStillUnused}`).bind(
        resetToken.user_id,
        resetToken.id,
      ),
      DB.prepare(`DELETE FROM mfa_challenges WHERE user_id = ? AND ${tokenStillUnused}`).bind(
        resetToken.user_id,
        resetToken.id,
      ),
      // A reset answering a compromise must not leave a second link live.
      DB.prepare(
        `UPDATE password_reset_tokens SET used = 1, used_at = datetime('now')
         WHERE user_id = ? AND id != ? AND used = 0 AND ${tokenStillUnused}`,
      ).bind(resetToken.user_id, resetToken.id, resetToken.id),
      DB.prepare(
        `INSERT INTO auth_audit (action, success, ip_address, user_agent, details)
         SELECT 'password_reset_completed', 1, ?, ?, ? WHERE ${tokenStillUnused}`,
      ).bind(
        getClientIP(request),
        request.headers.get("User-Agent") || "unknown",
        JSON.stringify({ user_id: resetToken.user_id, reset_token_id: resetToken.id }),
        resetToken.id,
      ),
      // The claim, last. Its change count is the verdict for the whole batch.
      DB.prepare(
        `UPDATE password_reset_tokens SET used = 1, used_at = datetime('now') WHERE id = ? AND used = 0
         AND EXISTS (SELECT 1 FROM users WHERE id = password_reset_tokens.user_id AND is_active = 1)`,
      ).bind(resetToken.id),
    ]);

    // Only an EXPLICIT zero means "not applied" (the token was used, or the
    // account deactivated, mid-request): an absent meta must not turn a
    // committed reset into a false failure. The guards, not this check, decide
    // what is written, so a missing meta can at worst mislabel a lost race.
    if (results.at(-1)?.meta?.changes === 0) {
      logDebug("token_already_used", { tokenId: resetToken.id });
      await logFailure("TOKEN_ALREADY_USED", { tokenId: resetToken.id });
      return new Response(
        JSON.stringify(withDebug({ error: "Invalid or expired reset token", code: "TOKEN_INVALID" })),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    logDebug("reset_complete", { userId: resetToken.user_id });
    return new Response(
      JSON.stringify({
        success: true,
        message: "Password has been reset successfully. Please log in with your new password.",
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  } catch (error) {
    console.error("Password reset completion error:", { debugId, error });
    await logFailure("RESET_FAILED", { error: String(error?.message || error) });
    return new Response(JSON.stringify(withDebug({ error: "Failed to reset password", code: "RESET_FAILED" })), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}
