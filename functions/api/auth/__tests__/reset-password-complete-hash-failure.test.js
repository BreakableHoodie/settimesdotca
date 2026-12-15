// #1591: the new password is hashed BEFORE anything is written, so a hash that
// throws (the PBKDF2-cap incident class, CLAUDE.md 'PBKDF2, not bcrypt') leaves
// the token unused and the link still redeemable.
import { describe, expect, test, vi } from "vitest";

const hashControl = vi.hoisted(() => ({ fail: false }));
vi.mock("../../../utils/crypto.js", async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    hashPassword: async (...args) => {
      if (hashControl.fail) throw new Error("NotSupportedError: test hash refusal");
      return real.hashPassword(...args);
    },
  };
});

import { createTestEnv, mockUsers } from "../../test-utils.js";
import { onRequestPost } from "../reset-password-complete.js";
import { hashResetToken } from "../../../utils/tokens.js";

describe("reset completion when hashing fails (#1591)", () => {
  test("answers 500 and burns nothing", async () => {
    const { env, rawDb } = createTestEnv();
    const before = rawDb.prepare("SELECT password_hash FROM users WHERE id = ?").get(mockUsers.editor.id);
    const token = crypto.randomUUID();
    rawDb
      .prepare(
        `INSERT INTO password_reset_tokens (user_id, token, created_by, expires_at, used)
         VALUES (?, ?, ?, datetime('now', '+30 days'), 0)`,
      )
      .run(mockUsers.editor.id, await hashResetToken(token), mockUsers.admin.id);

    hashControl.fail = true;
    let response;
    try {
      response = await onRequestPost({
        request: new Request("https://example.test/api/auth/reset-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token, newPassword: "new-test-Password9!" }),
        }),
        env,
      });
    } finally {
      hashControl.fail = false;
    }

    expect(response.status).toBe(500);
    expect((await response.json()).code).toBe("RESET_FAILED");
    expect(
      rawDb.prepare("SELECT used FROM password_reset_tokens WHERE token = ?").get(await hashResetToken(token)).used,
    ).toBe(0);
    expect(rawDb.prepare("SELECT password_hash FROM users WHERE id = ?").get(mockUsers.editor.id).password_hash).toBe(
      before.password_hash,
    );
  });
});
