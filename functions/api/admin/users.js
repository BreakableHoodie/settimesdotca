// User management endpoints for admin panel
// GET /api/admin/users - List all users
// POST /api/admin/users - Create new user

import { checkPermission, auditLog } from "./_middleware.js";
import { requireRecentStepUp } from "../../utils/stepUp.js";
import { validateEntity, VALIDATION_SCHEMAS, validationErrorResponse } from "../../utils/validation.js";
import { getClientIP, parseJsonObjectBody } from "../../utils/request.js";
import { sendEmail, isEmailConfigured } from "../../utils/email.js";
import { buildInviteEmail } from "../../utils/emailTemplates.js";
import { getPublicBaseUrl } from "../../utils/publicUrl.js";
import { toSqliteDateTime } from "../../utils/authAttempts.js";
import { generateInviteCode } from "../../utils/inviteCodes.js";

// GET - List all users (admin only)
export async function onRequestGet(context) {
  const { env } = context;
  const { DB } = env;

  try {
    // Check permission (admin only)
    const permCheck = await checkPermission(context, "admin");
    if (permCheck.error) {
      return permCheck.response;
    }

    // Get all users (excluding password hashes)
    const { results: users } = await DB.prepare(
      `
      SELECT
        id,
        email,
        name,
        first_name,
        last_name,
        role,
        is_active,
        created_at,
        last_login,
        activated_at,
        deactivated_at,
        updated_at
      FROM users
      ORDER BY created_at DESC
    `,
    ).all();

    return new Response(
      JSON.stringify({
        users: users.map((u) => ({
          ...u,
          firstName: u.first_name || null,
          lastName: u.last_name || null,
          name: u.name || [u.first_name, u.last_name].filter(Boolean).join(" ") || null,
          isActive: u.is_active === 1, // Convert to camelCase boolean
          // Lets the admin UI tell a pending invitee (never activated) from a
          // revoked invite and from a deactivated account.
          activatedAt: u.activated_at || null,
          deactivatedAt: u.deactivated_at || null,
        })),
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  } catch (error) {
    console.error("Get users error:", error);
    return new Response(JSON.stringify({ error: "Failed to fetch users" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}

// POST - Invite new user (admin only)
export async function onRequestPost(context) {
  const { request, env } = context;
  const { DB } = env;
  const ipAddress = getClientIP(request);

  try {
    // Check permission (admin only)
    const permCheck = await checkPermission(context, "admin");
    if (permCheck.error) {
      return permCheck.response;
    }

    // Creating an account with a role is an identity change (#1324); before
    // any write, token or email.
    const stepUpDenied = await requireRecentStepUp(context);
    if (stepUpDenied) return stepUpDenied;

    const currentUser = permCheck.user;

    // Parse request body
    const body = await parseJsonObjectBody(request);
    if (body === null) {
      return validationErrorResponse("Request body must be a JSON object");
    }

    // Validate input using schema
    const validation = validateEntity(body, VALIDATION_SCHEMAS.userInvite);
    if (!validation.valid) {
      const firstError = Object.values(validation.errors)[0];
      return validationErrorResponse(firstError, { fields: validation.errors });
    }

    const { email, role, firstName, lastName } = validation.sanitized;
    const fullName = [firstName, lastName].filter(Boolean).join(" ").trim();

    // Check if email already exists
    const existingUser = await DB.prepare(
      `
      SELECT id FROM users WHERE email = ?
    `,
    )
      .bind(email)
      .first();

    if (existingUser) {
      return new Response(
        JSON.stringify({
          error: "Email exists",
          message: "A user with this email already exists",
        }),
        {
          status: 409,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    const { plaintext: inviteCode, codeHash, codePrefix } = await generateInviteCode();
    const expiresInDays = 7;
    const expiresAt = toSqliteDateTime(new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000));

    // Create invite code
    const invite = await DB.prepare(
      `
      INSERT INTO invite_codes (code, code_prefix, email, role, created_by_user_id, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)
      RETURNING id, email, role, expires_at, code_prefix
    `,
    )
      .bind(codeHash, codePrefix, email, role, currentUser.userId, expiresAt)
      .first();

    const baseUrl = getPublicBaseUrl(env);
    const inviteUrl = new URL("/admin/signup", baseUrl);
    inviteUrl.hash = new URLSearchParams({ code: inviteCode }).toString();

    let emailResult = { delivered: false, reason: "not_configured" };
    if (isEmailConfigured(env)) {
      const emailPayload = buildInviteEmail({
        inviteUrl: inviteUrl.toString(),
        expiresAt,
        recipientName: fullName || null,
      });

      emailResult = await sendEmail(env, {
        to: email,
        subject: emailPayload.subject,
        text: emailPayload.text,
        html: emailPayload.html,
      });
    }

    // Audit log
    await auditLog(
      env,
      currentUser.userId,
      "user.invited",
      "invite_code",
      invite?.id,
      {
        role,
        expiresAt,
        emailDelivered: emailResult.delivered,
        inviteMode: email ? "email_restricted" : "open",
        nameProvided: Boolean(fullName),
      },
      ipAddress,
    );

    // Return invite details (only expose inviteUrl if email delivery failed)
    const responseBody = {
      success: true,
      invite,
      email: emailResult,
    };
    if (!emailResult.delivered) {
      responseBody.inviteUrl = inviteUrl.toString();
    }
    return new Response(JSON.stringify(responseBody), {
      status: 201,
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Create user error:", error);
    return new Response(JSON.stringify({ error: "Failed to create user" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}
