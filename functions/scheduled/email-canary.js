// Detect broken production account email delivery (#1599). Resend's test
// address simulates delivery without an inbox, and this sends at most one
// email per scheduled run.
import { isEmailConfigured, sendEmail } from "../utils/email.js";
import { logger } from "../utils/logger.js";

export const EMAIL_CANARY_RECIPIENT = "delivered@resend.dev";

export async function emailCanary(event, env) {
  const provider = (env.EMAIL_PROVIDER || "").toLowerCase();
  if (provider !== "resend") {
    const reason = "email-canary: provider is not resend";
    logger.error("email canary failed", { reason });
    return { failures: [reason] };
  }

  if (!isEmailConfigured(env)) {
    const reason = "email-canary: email not configured";
    logger.error("email canary failed", { reason });
    return { failures: [reason] };
  }

  const timestamp = new Date(event?.scheduledTime ?? Date.now()).toISOString();
  const text = `settimes.ca email canary at ${timestamp}`;
  const result = await sendEmail(env, {
    to: EMAIL_CANARY_RECIPIENT,
    subject: "settimes.ca email canary",
    text,
    html: `<p>${text}</p>`,
  });

  if (!result.delivered) {
    const reason = result.reason || "not delivered";
    const failure = `email-canary: ${reason}`;
    logger.error("email canary failed", { reason });
    return { failures: [failure] };
  }

  logger.info("email canary delivered", { recipient: EMAIL_CANARY_RECIPIENT });
  return { failures: [] };
}
