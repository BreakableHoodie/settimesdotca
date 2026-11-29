// #1537: the recap and the timeline's Past card.
//   1. After-midnight sets (start before the 06:00 threshold) sort AFTER the
//      evening ones. A bare text compare / ORDER BY put 00:30 ahead of 21:00.
//   2. A cancelled set is not a played set: it counts toward no total, but the
//      lineup still lists it (flagged) so the page can strike it through.
import { describe, expect, it } from "vitest";
import { onRequestGet as recapHandler } from "../[id]/recap.js";
import { onRequestGet as detailsHandler } from "../[id]/details.js";
import { onRequestGet as timelineHandler } from "../timeline.js";
import { createTestEnv, insertEvent, insertVenue, insertBand } from "../../test-utils.js";

function setup(eventOverrides = {}) {
  const { env, rawDb } = createTestEnv();
  env.PUBLIC_DATA_PUBLISH_ENABLED = "true";
  const event = insertEvent(rawDb, {
    name: "Late Night Fest",
    slug: "late-night-1537",
    date: "2026-02-13",
    status: "archived",
    ...eventOverrides,
  });
  return { env, rawDb, event };
}

const cancel = (rawDb, perf) => rawDb.prepare("UPDATE performances SET is_cancelled = 1 WHERE id = ?").run(perf.id);

async function recap(env, slug) {
  const response = await recapHandler({
    request: new Request(`https://example.test/api/events/${slug}/recap`),
    env,
    params: { id: slug },
  });
  expect(response.status).toBe(200);
  return response.json();
}

describe("recap orders after-midnight sets after the evening (#1537)", () => {
  it("00:30 and 05:59 come after 21:00 and 23:50 within one night; 06:00 is an evening set", async () => {
    const { env, rawDb, event } = setup();
    const venue = insertVenue(rawDb, { name: "The Mill" });
    // Inserted in the order a text sort would produce.
    for (const [name, start] of [
      ["Half Past Midnight", "00:30"],
      ["Almost Dawn", "05:59"],
      ["Six AM", "06:00"],
      ["Nine PM", "21:00"],
      ["Ten To Midnight", "23:50"],
    ]) {
      insertBand(rawDb, { name, event_id: event.id, venue_id: venue.id, start_time: start, end_time: "23:59" });
    }
    const payload = await recap(env, event.slug);
    expect(payload.bands.map((b) => b.name)).toEqual([
      "Six AM",
      "Nine PM",
      "Ten To Midnight",
      "Half Past Midnight",
      "Almost Dawn",
    ]);
  });

  it("a night's after-midnight set stays before the NEXT night's evening set", async () => {
    const { env, rawDb, event } = setup({ end_date: "2026-02-14" });
    const venue = insertVenue(rawDb, { name: "The Mill" });
    const lateNight1 = insertBand(rawDb, {
      name: "Night1 Late",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "00:30",
    });
    const evening2 = insertBand(rawDb, {
      name: "Night2 Evening",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "19:00",
    });
    const evening1 = insertBand(rawDb, {
      name: "Night1 Evening",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "21:00",
    });
    const set = rawDb.prepare("UPDATE performances SET performance_date = ? WHERE id = ?");
    set.run("2026-02-13", lateNight1.id);
    set.run("2026-02-13", evening1.id);
    set.run("2026-02-14", evening2.id);
    const payload = await recap(env, event.slug);
    expect(payload.bands.map((b) => b.name)).toEqual(["Night1 Evening", "Night1 Late", "Night2 Evening"]);
  });
});

describe("recap keeps cancelled sets out of every count (#1537)", () => {
  it("total_sets, venue_count, first_timers and returning_acts ignore cancelled sets; the lineup still lists them flagged", async () => {
    const { env, rawDb, event } = setup();
    const played = insertVenue(rawDb, { name: "Played Venue" });
    const cancelledOnly = insertVenue(rawDb, { name: "Cancelled Only Venue" });
    insertBand(rawDb, { name: "Played Act", event_id: event.id, venue_id: played.id, start_time: "20:00" });
    const pulled = insertBand(rawDb, {
      name: "Pulled Act",
      event_id: event.id,
      venue_id: cancelledOnly.id,
      start_time: "21:00",
    });
    cancel(rawDb, pulled);

    const payload = await recap(env, event.slug);
    expect(payload.stats).toMatchObject({ total_sets: 1, venue_count: 1, first_timers: 1, returning_acts: 0 });
    expect(payload.bands).toHaveLength(2);
    const byName = Object.fromEntries(payload.bands.map((b) => [b.name, b]));
    expect(byName["Pulled Act"].is_cancelled).toBe(1);
    expect(byName["Played Act"].is_cancelled).toBe(0);
  });
});

describe("timeline Past card counts only sets that played (#1537)", () => {
  it("band_count and a venue's band_count exclude a cancelled set; the set is still listed", async () => {
    const { env, rawDb, event } = setup({ date: "2020-01-01", status: "published", slug: "past-1537" });
    const venue = insertVenue(rawDb, { name: "Blue Room" });
    const onlyCancelledVenue = insertVenue(rawDb, { name: "Dark Room" });
    insertBand(rawDb, { name: "Played One", event_id: event.id, venue_id: venue.id, start_time: "20:00" });
    insertBand(rawDb, { name: "Played Two", event_id: event.id, venue_id: venue.id, start_time: "21:00" });
    const pulled = insertBand(rawDb, {
      name: "Pulled",
      event_id: event.id,
      venue_id: onlyCancelledVenue.id,
      start_time: "22:00",
    });
    cancel(rawDb, pulled);

    const response = await timelineHandler({ request: new Request("https://example.test/api/events/timeline"), env });
    const data = await response.json();
    const found = data.past.find((e) => e.id === event.id);
    expect(found.band_count).toBe(2);
    expect(found.venue_count).toBe(1);
    expect(found.venues.map((v) => [v.name, v.band_count])).toEqual([["Blue Room", 2]]);
    expect(found.bands.map((b) => b.name)).toContain("Pulled");
  });

  it("a band with one cancelled and one live set counts once", async () => {
    const { env, rawDb, event } = setup({ date: "2020-01-01", status: "published", slug: "past-two-sets-1537" });
    const venue = insertVenue(rawDb, { name: "Blue Room" });
    const first = insertBand(rawDb, { name: "Two Sets", event_id: event.id, venue_id: venue.id, start_time: "19:00" });
    insertBand(rawDb, { name: "Two Sets", event_id: event.id, venue_id: venue.id, start_time: "22:00" });
    cancel(rawDb, first);
    const response = await timelineHandler({ request: new Request("https://example.test/api/events/timeline"), env });
    const found = (await response.json()).past.find((e) => e.id === event.id);
    expect(found.band_count).toBe(1);
    expect(found.venues[0].band_count).toBe(1);
  });
});

describe("ORDER BY sweep (#1537): event details", () => {
  it("lists a 00:30 set after the 21:00 set of the same night", async () => {
    const { env, rawDb, event } = setup({ status: "published" });
    const venue = insertVenue(rawDb, { name: "The Mill" });
    insertBand(rawDb, { name: "Late", event_id: event.id, venue_id: venue.id, start_time: "00:30" });
    insertBand(rawDb, { name: "Evening", event_id: event.id, venue_id: venue.id, start_time: "21:00" });
    const response = await detailsHandler({
      request: new Request(`https://example.test/api/events/${event.id}/details`),
      env,
      params: { id: String(event.id) },
    });
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.bands.map((b) => b.name)).toEqual(["Evening", "Late"]);
  });
});

describe("timeline keeps a band's live set as its entry when another of its sets is cancelled (#1537 review)", () => {
  it("cancelled 21:00 then live 00:30: the band entry is the live set, not cancelled", async () => {
    const { env, rawDb, event } = setup({ status: "published", date: "2099-02-13", slug: "rep-1537" });
    const venue = insertVenue(rawDb, { name: "The Mill" });
    const cancelledSet = insertBand(rawDb, {
      name: "Two Sets",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "21:00",
      end_time: "22:00",
    });
    insertBand(rawDb, {
      name: "Two Sets",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "00:30",
      end_time: "01:00",
    });
    cancel(rawDb, cancelledSet);
    const response = await timelineHandler({ request: new Request("https://example.test/api/events/timeline"), env });
    const data = await response.json();
    const ev = [...data.now, ...data.upcoming, ...data.past].find((e) => e.slug === "rep-1537");
    const entry = ev.bands.find((b) => b.name === "Two Sets");
    expect(entry.is_cancelled).toBeFalsy();
    expect(entry.start_time).toBe("00:30");
  });
});

describe("timeline: a band whose live set replaces a cancelled one takes the live set's place (#1541 review)", () => {
  it("A cancelled 21:00, B 23:00, A live 00:30: B comes before A", async () => {
    const { env, rawDb, event } = setup({ status: "published", date: "2099-02-13", slug: "order-1541" });
    const venue = insertVenue(rawDb, { name: "The Mill" });
    const aCancelled = insertBand(rawDb, {
      name: "Band A",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "21:00",
      end_time: "22:00",
    });
    insertBand(rawDb, {
      name: "Band B",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "23:00",
      end_time: "23:30",
    });
    insertBand(rawDb, {
      name: "Band A",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "00:30",
      end_time: "01:00",
    });
    cancel(rawDb, aCancelled);
    const response = await timelineHandler({ request: new Request("https://example.test/api/events/timeline"), env });
    const data = await response.json();
    const ev = [...data.now, ...data.upcoming, ...data.past].find((e) => e.slug === "order-1541");
    expect(ev.bands.map((b) => `${b.name} ${b.start_time}`)).toEqual(["Band B 23:00", "Band A 00:30"]);
  });
});
