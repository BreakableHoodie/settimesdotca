// Public API endpoint for fetching event schedules
// GET /api/schedule?event=current
// GET /api/schedule?event={slug}

import { getPublicDataGateResponse } from "../utils/publicGate.js";
import { normalizeHttpUrl, safeReflectSocialLinks } from "../utils/validation.js";
import { logger } from "../utils/logger.js";
import { publicEventStatusSql, publishedEventStatusSql } from "../utils/eventVisibility.js";
import { afterMidnightLastSql, eventLocalFestivalToday } from "../utils/eventDay.js";
import { venueShortName } from "../utils/venueInk.js";

export async function onRequestGet(context) {
  const { request, env } = context;
  const gate = getPublicDataGateResponse(env);
  if (gate) {
    return gate;
  }
  const url = new URL(request.url);
  const eventParam = url.searchParams.get("event") || "current";

  try {
    const { DB } = env;
    const configuredTtl = Number.parseInt(env.SCHEDULE_CACHE_TTL_SECONDS || "60", 10);
    const cacheTtl = Number.isFinite(configuredTtl) && configuredTtl >= 0 ? configuredTtl : 60;

    let event;

    if (eventParam === "current") {
      // Get the current or next upcoming published event.
      // The Toronto festival day keeps the event visible through 06:00 local time.
      // Deliberately published-only, unlike the slug branch below: that same
      // festival-day cutoff means an event archived on its own final day still
      // matches the date filter, and serving that as tonight's live schedule is wrong.
      const festivalDay = eventLocalFestivalToday();
      event = await DB.prepare(
        `
        SELECT id, name, date, end_date, city, slug, status, ticket_url, poster_url, theme_colors, venue_info, social_links, doors_json, age_restriction, presented_by, reveal_mode
        FROM events
        WHERE ${publishedEventStatusSql()}
          AND COALESCE(end_date, date) >= ?
        ORDER BY date ASC
        LIMIT 1
      `,
      )
        .bind(festivalDay)
        .first();
    } else {
      // Get event by slug — includes archived events for read-only history browsing
      event = await DB.prepare(
        `
        SELECT id, name, date, end_date, city, slug, status, ticket_url, poster_url, theme_colors, venue_info, social_links, doors_json, age_restriction, presented_by, reveal_mode
        FROM events
        WHERE slug = ? AND ${publicEventStatusSql()}
      `,
      )
        .bind(eventParam)
        .first();
    }

    if (!event) {
      return new Response(
        JSON.stringify({
          error: "Event not found",
          message:
            eventParam === "current"
              ? "No published events available"
              : `Event "${eventParam}" not found or not published`,
        }),
        {
          status: 404,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    // Get all performances for this event with venue and band information
    // V2 Schema: performances -> band_profiles + venues
    const bandsResult = await DB.prepare(
      `
      SELECT
        p.id as performance_id,
        b.id as band_id,
        b.name,
        p.start_time as startTime,
        p.end_time as endTime,
        p.performance_date as performanceDate,
        p.notes,
        p.is_cancelled,
        b.social_links,
        b.photo_url,
        b.genre,
        v.name as venue,
        v.latitude as venue_lat,
        v.longitude as venue_lng,
        v.city as venue_city,
        v.ink_color as venue_ink
      FROM performances p
      INNER JOIN band_profiles b ON p.band_profile_id = b.id
      LEFT JOIN venues v ON p.venue_id = v.id
      WHERE p.event_id = ?
        AND (? = 0 OR p.is_announced = 1)
      ORDER BY COALESCE(p.performance_date, ?), ${afterMidnightLastSql()}, p.start_time, v.name
    `,
    )
      .bind(event.id, event.reveal_mode ?? 0, event.date)
      .all();

    const bands = bandsResult.results || [];

    // Format response to match existing bands.json structure
    const formattedBands = bands.map((band) => {
      // Extract time from datetime string or time-only format
      // Handles: "2026-01-17 20:00" -> "20:00" OR "20:00" -> "20:00"
      const extractTime = (datetime) => {
        if (!datetime || datetime === "TBD") return "TBD";
        // If it contains a space, it's a full datetime - extract time part
        if (datetime.includes(" ")) {
          const timePart = datetime.split(" ")[1];
          return timePart ? timePart.substring(0, 5) : "TBD"; // Get HH:MM
        }
        // Otherwise, it's already in time format (HH:MM or HH:MM:SS)
        return datetime.substring(0, 5); // Get HH:MM
      };

      // Parse social links to find a primary URL. A bare handle (e.g. an
      // Instagram handle with no scheme) never worked as an href, so only a
      // real, normalized http(s) URL qualifies here.
      let primaryUrl = null;
      try {
        if (band.social_links) {
          const links = JSON.parse(band.social_links);
          // Prioritize website, then bandcamp, then instagram, etc.
          primaryUrl =
            normalizeHttpUrl(links.website) ||
            normalizeHttpUrl(links.bandcamp) ||
            normalizeHttpUrl(links.instagram) ||
            normalizeHttpUrl(links.facebook) ||
            normalizeHttpUrl(links.spotify) ||
            null;
        }
      } catch (err) {
        // Persisted rows may contain malformed JSON.
        logger.error("schedule: malformed social_links JSON for band", { bandId: band.band_id, error: err });
      }

      return {
        id: `${band.name.toLowerCase().replace(/\s+/g, "-")}-${band.performance_id}`,
        performance_id: band.performance_id,
        band_profile_id: band.band_id,
        name: band.name,
        genre: band.genre || null,
        photo_url: band.photo_url ?? null,
        venue: band.venue ?? null,
        venue_lat: typeof band.venue_lat === "number" ? band.venue_lat : null,
        venue_lng: typeof band.venue_lng === "number" ? band.venue_lng : null,
        venue_city: band.venue_city ?? null,
        // Poster-led stamps (#1248): the name a stamp prints, and its ink.
        venue_short: venueShortName(band.venue),
        venue_ink: band.venue_ink ?? null,
        // Per-set festival day: a performance carries its own performance_date
        // when the event spans multiple days (epic #543); NULL inherits the
        // event's single date, keeping single-day events byte-identical.
        date: band.performanceDate || event.date,
        startTime: extractTime(band.startTime),
        endTime: extractTime(band.endTime),
        url: primaryUrl,
        notes: band.notes || null,
        is_cancelled: band.is_cancelled,
      };
    });

    // "Running late" banners (#1249): each venue's cumulative delay, only while
    // it is above zero. An archived event has nothing running late.
    // A failed banner read must never take down the schedule fans rely on
    // mid-show: degrade to no banner, loudly (Marlowe, #1249 review).
    let delayRows = [];
    if (event.status !== "archived") {
      try {
        const delayResult = await DB.prepare(
          `SELECT d.venue_id, v.name AS venue, d.delay_minutes, d.updated_at
           FROM event_venue_delays d JOIN venues v ON v.id = d.venue_id
           WHERE d.event_id = ? AND d.delay_minutes > 0
           ORDER BY v.name`,
        )
          .bind(event.id)
          .all();
        delayRows = delayResult.results || [];
      } catch (error) {
        console.error("[schedule] venue delays unavailable; serving without banners:", {
          eventId: event.id,
          error: error?.message || error,
        });
      }
    }
    const venueDelays = delayRows.map((row) => ({
      venueId: row.venue_id,
      venue: row.venue,
      minutes: row.delay_minutes,
      updatedAt: row.updated_at,
    }));

    // Include event metadata for frontend display
    const eventMetadata = {
      id: event.id,
      name: event.name,
      date: event.date,
      end_date: event.end_date ?? null,
      city: event.city ?? null,
      slug: event.slug,
      ticket_url: normalizeHttpUrl(event.ticket_url),
      // Read-path sanitization is mandatory, not optional: pre-#616 rows were
      // never write-validated, and a javascript: URL must never reach an
      // <img src> (#655, matches the ticket_url precedent above).
      poster_url: normalizeHttpUrl(event.poster_url),
      is_archived: event.status === "archived",
      theme_colors: event.theme_colors,
      venue_info: event.venue_info,
      social_links: safeReflectSocialLinks(event.social_links, ["instagram", "x", "tiktok"]),
      // Raw pass-through, same as venue_info — the client parses defensively
      // (absent/malformed = no doors info, #569).
      doors_json: event.doors_json ?? null,
      age_restriction: event.age_restriction ?? null,
      presented_by: event.presented_by ?? null,
      reveal_mode: event.reveal_mode ?? 0,
      venue_delays: venueDelays,
    };

    return new Response(
      JSON.stringify({
        bands: formattedBands,
        event: eventMetadata,
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": `public, max-age=${cacheTtl}`,
        },
      },
    );
  } catch (error) {
    console.error("Error fetching schedule:", error);

    return new Response(
      JSON.stringify({
        error: "Database error",
        message: "Failed to fetch event schedule",
      }),
      {
        status: 500,
        headers: { "Content-Type": "application/json" },
      },
    );
  }
}
