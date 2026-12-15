// Stored-token hashing (activation, password reset, session and MFA tokens) and password reset token generation

import { toSqliteDateTime } from "./authAttempts.js";

// Bearer tokens are stored hashed (#1354, #1415), like invite codes and API
// keys: the plaintext exists only in the emailed link. Random tokens have no
// useful dictionary, so an unsalted SHA-256 keeps lookup simple. A submitted
// value is always hashed first, so stored digests and retired values cannot be
// replayed as input.
export const STORED_TOKEN_HASH_PREFIX = "sha256:";

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hashStoredToken(plaintext) {
  return `${STORED_TOKEN_HASH_PREFIX}${await sha256Hex(String(plaintext))}`;
}

export const hashResetToken = hashStoredToken;

export function newActivationToken() {
  return crypto.randomUUID() + crypto.randomUUID().replace(/-/g, "");
}

/**
 * Generate a password reset token with metadata
 * @param {number} userId - User ID requesting reset
 * @param {number} createdBy - Admin user ID initiating reset
 * @returns {Object} Token object with id and expiry
 */
export function generatePasswordResetToken(userId, createdBy) {
  return {
    token: crypto.randomUUID(),
    userId,
    createdBy,
    expiresAt: toSqliteDateTime(new Date(Date.now() + 2 * 60 * 60 * 1000)),
  };
}
