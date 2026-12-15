// Admin specific venue operations
// PUT /api/admin/venues/{id} - Update venue
// DELETE /api/admin/venues/{id} - Delete venue

import { checkPermission, auditLog } from "../_middleware.js";
import { auditLogStatement } from "../../../utils/auditLogStatement.js";
import {
  FIELD_LIMITS,
  isValidEmail,
  isValidPhone,
  isValidPostalCode,
  normalizePostalCode,
  sanitizeString,
} from "../../../utils/validation.js";
import { getClientIP, getUrlId, parseJsonObjectBody } from "../../../utils/request.js";
import { formatVenueAddress } from "../../../utils/formatPlace.js";
import { findVenueByName, normalizeVenueName } from "../../../utils/venueName.js";

// PUT - Update venue
export async function onRequestPut(context) {
  const { request, env } = context;
  const { DB } = env;

  // RBAC: Require admin role (venues are structural)
  const permCheck = await checkPermission(context, "admin");
  if (permCheck.error) {
    return permCheck.response;
  }

  const user = permCheck.user;
  const ipAddress = getClientIP(request);

  try {
    const { valid, value: venueId } = getUrlId(request, "venues");

    if (!valid) {
      return new Response(
        JSON.stringify({
          error: "Bad request",
          message: "Invalid venue ID",
        }),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    const body = await parseJsonObjectBody(request);
    if (body === null) {
      return new Response(
        JSON.stringify({ error: "Validation error", message: "Request body must be a JSON object" }),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        },
      );
    }
    const { name, address, address_line1, address_line2, city, region, postal_code, country, phone, contact_email } =
      body;

    // Optional text fields: a present, non-null value must be a string. The
    // length checks below would otherwise let a number or object through.
    const stringFields = [
      ["Address", address],
      ["Street address", address_line1],
      ["Address line 2", address_line2],
      ["City", city],
      ["Province/State", region],
      ["Postal code", postal_code],
      ["Country", country],
    ];
    for (const [label, value] of stringFields) {
      if (value !== undefined && value !== null && typeof value !== "string") {
        return new Response(JSON.stringify({ error: "Validation error", message: `${label} must be a string` }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
    }

    const trimmedName = name ? normalizeVenueName(sanitizeString(name)) : "";

    // Validation
    if (!trimmedName) {
      return new Response(
        JSON.stringify({
          error: "Validation error",
          message: "Venue name is required",
        }),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        },
      );
    }
    if (trimmedName.length > FIELD_LIMITS.venueName.max) {
      return new Response(
        JSON.stringify({
          error: "Validation error",
          message: `Venue name must be no more than ${FIELD_LIMITS.venueName.max} characters`,
        }),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    if (address_line1 && address_line1.length > FIELD_LIMITS.venueAddressLine1.max) {
      return new Response(
        JSON.stringify({
          error: "Validation error",
          message: `Street address must be no more than ${FIELD_LIMITS.venueAddressLine1.max} characters`,
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }
    if (address_line2 && address_line2.length > FIELD_LIMITS.venueAddressLine2.max) {
      return new Response(
        JSON.stringify({
          error: "Validation error",
          message: `Address line 2 must be no more than ${FIELD_LIMITS.venueAddressLine2.max} characters`,
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }
    if (city && city.length > FIELD_LIMITS.venueCity.max) {
      return new Response(
        JSON.stringify({
          error: "Validation error",
          message: `City must be no more than ${FIELD_LIMITS.venueCity.max} characters`,
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }
    if (region && region.length > FIELD_LIMITS.venueRegion.max) {
      return new Response(
        JSON.stringify({
          error: "Validation error",
          message: `Province/State must be no more than ${FIELD_LIMITS.venueRegion.max} characters`,
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }
    if (postal_code && !isValidPostalCode(postal_code)) {
      return new Response(
        JSON.stringify({
          error: "Validation error",
          message: "Postal code must be a valid US ZIP or Canadian postal code",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }
    if (country && country.length > FIELD_LIMITS.venueCountry.max) {
      return new Response(
        JSON.stringify({
          error: "Validation error",
          message: `Country must be no more than ${FIELD_LIMITS.venueCountry.max} characters`,
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }
    if (phone && !isValidPhone(phone)) {
      return new Response(
        JSON.stringify({
          error: "Validation error",
          message: "Phone number must contain only digits and formatting characters",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }
    if (contact_email && !isValidEmail(contact_email)) {
      return new Response(
        JSON.stringify({
          error: "Validation error",
          message: "Contact email must be a valid email address",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }

    // Check if venue exists
    const venue = await DB.prepare(
      `
      SELECT * FROM venues WHERE id = ?
    `,
    )
      .bind(venueId)
      .first();

    if (!venue) {
      return new Response(
        JSON.stringify({
          error: "Not found",
          message: "Venue not found",
        }),
        {
          status: 404,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    // Check if name is already taken by another venue
    if (trimmedName !== venue.name) {
      const existingVenue = await findVenueByName(DB, trimmedName, { excludeId: Number(venueId) });

      if (existingVenue) {
        return new Response(
          JSON.stringify({
            error: "Conflict",
            message: "A venue with this name already exists",
          }),
          {
            status: 409,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
    }

    // Update venue
    const nextAddressLine1 =
      address_line1 !== undefined ? address_line1 || null : address ? address.trim() : venue.address_line1 || null;
    const nextAddressLine2 = address_line2 !== undefined ? address_line2 || null : venue.address_line2 || null;
    const nextCity = city !== undefined ? city || null : venue.city || null;
    const nextRegion = region !== undefined ? region || null : venue.region || null;
    const nextPostal = postal_code !== undefined ? normalizePostalCode(postal_code) : venue.postal_code || null;
    const nextCountry = country !== undefined ? country || null : venue.country || null;

    const formattedAddress =
      formatVenueAddress({
        address_line1: nextAddressLine1,
        address_line2: nextAddressLine2,
        city: nextCity,
        region: nextRegion,
        postal_code: nextPostal,
        country: nextCountry,
      }) || (address ? address.trim() : venue.address || null);

    const result = await DB.prepare(
      `
      UPDATE venues
      SET name = ?,
          address = ?,
          address_line1 = ?,
          address_line2 = ?,
          city = ?,
          region = ?,
          postal_code = ?,
          country = ?,
          phone = ?,
          contact_email = ?
      WHERE id = ?
      RETURNING *
    `,
    )
      .bind(
        trimmedName,
        formattedAddress,
        nextAddressLine1,
        nextAddressLine2,
        nextCity,
        nextRegion,
        nextPostal,
        nextCountry,
        phone !== undefined ? phone || null : venue.phone || null,
        contact_email !== undefined ? contact_email || null : venue.contact_email || null,
        venueId,
      )
      .first();

    // Audit log the update
    await auditLog(
      env,
      user.userId,
      "venue.updated",
      "venue",
      venueId,
      {
        oldName: venue.name,
        newName: name,
        oldAddress: venue.address,
        newAddress: formattedAddress,
      },
      ipAddress,
    );

    return new Response(
      JSON.stringify({
        success: true,
        venue: {
          ...result,
          address: result.address || formattedAddress,
        },
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  } catch (error) {
    console.error("Error updating venue:", error);

    return new Response(
      JSON.stringify({
        error: "Database error",
        message: "Failed to update venue",
      }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      },
    );
  }
}

// DELETE - Delete venue
export async function onRequestDelete(context) {
  const { request, env } = context;
  const { DB } = env;

  // RBAC: Require admin role (venues are structural)
  const permCheck = await checkPermission(context, "admin");
  if (permCheck.error) {
    return permCheck.response;
  }

  const user = permCheck.user;
  const ipAddress = getClientIP(request);

  try {
    const { valid, value: venueId } = getUrlId(request, "venues");

    if (!valid) {
      return new Response(
        JSON.stringify({
          error: "Bad request",
          message: "Invalid venue ID",
        }),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    // Check if venue exists
    const venue = await DB.prepare(
      `
      SELECT * FROM venues WHERE id = ?
    `,
    )
      .bind(venueId)
      .first();

    if (!venue) {
      return new Response(
        JSON.stringify({
          error: "Not found",
          message: "Venue not found",
        }),
        {
          status: 404,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    // Check if venue is used by any bands
    const bandCount = await DB.prepare(
      `
      SELECT COUNT(*) as count FROM performances WHERE venue_id = ?
    `,
    )
      .bind(venueId)
      .first();

    if (bandCount.count > 0) {
      return new Response(
        JSON.stringify({
          error: "Conflict",
          message: `Cannot delete venue. It is used by ${bandCount.count} band(s).`,
        }),
        {
          status: 409,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    await DB.batch([
      DB.prepare(
        `
        DELETE FROM venues WHERE id = ?
      `,
      ).bind(venueId),
      auditLogStatement(
        env,
        user.userId,
        "venue.deleted",
        "venue",
        venueId,
        {
          venueName: venue.name,
          address: venue.address,
        },
        ipAddress,
      ),
    ]);

    return new Response(
      JSON.stringify({
        success: true,
        message: "Venue deleted successfully",
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  } catch (error) {
    console.error("Error deleting venue:", error);

    return new Response(
      JSON.stringify({
        error: "Database error",
        message: "Failed to delete venue",
      }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      },
    );
  }
}
