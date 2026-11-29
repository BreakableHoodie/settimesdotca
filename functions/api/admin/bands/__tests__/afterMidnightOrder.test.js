// #1537 review: the admin lineup re-sorts its rows in JS, which discarded the
// SQL's after-midnight ordering and compared start times as text. Within a
// night, 00:30 must follow 21:00; across a multi-day event, every set of
// night 1 (its 00:30 included) must come before night 2.
import { describe, expect, it } from "vitest";
import { createTestEnv, insertEvent, insertVenue, insertBand } from "../../../test-utils";
import * as bandsHandler from "../../bands.js";

describe("admin lineup order: night first, after-midnight sets last within it (#1537)", () => {
  it("orders a multi-day lineup night 1 21:00, night 1 00:30, night 2 21:00", async () => {
    const { env, rawDb, headers } = createTestEnv({ role: "editor" });
    const ev = insertEvent(rawDb, { name: "Two Nights", slug: "two-nights-1537", date: "2027-02-12" });
    rawDb.prepare("UPDATE events SET end_date = ? WHERE id = ?").run("2027-02-13", ev.id);
    const venue = insertVenue(rawDb, { name: "The Mill" });
    // Inserted in the order a text sort would produce.
    for (const [name, night, start] of [
      ["Night One Late", "2027-02-12", "00:30"],
      ["Night Two Evening", "2027-02-13", "21:00"],
      ["Night One Evening", "2027-02-12", "21:00"],
    ]) {
      const perf = insertBand(rawDb, {
        name,
        event_id: ev.id,
        venue_id: venue.id,
        start_time: start,
        end_time: "23:59",
      });
      rawDb.prepare("UPDATE performances SET performance_date = ? WHERE id = ?").run(night, perf.id);
    }

    const request = new Request(`https://example.test/api/admin/bands?event_id=${ev.id}`, { headers });
    const res = await bandsHandler.onRequestGet({ request, env, data: { user: { role: "editor" } } });
    expect(res.status).toBe(200);
    const { bands } = await res.json();
    expect(bands.map((b) => b.name)).toEqual(["Night One Evening", "Night One Late", "Night Two Evening"]);
  });
});

describe("admin lineup: a day-one set with no stored date sorts with the event's own night (#1537)", () => {
  it("a NULL-dated 00:30 follows an explicitly dated 21:00 on the same night", async () => {
    const { env, rawDb, headers } = createTestEnv({ role: "editor" });
    const ev = insertEvent(rawDb, { name: "Mixed Dates", slug: "mixed-dates-1537", date: "2027-02-12" });
    const venue = insertVenue(rawDb, { name: "The Mill" });
    const late = insertBand(rawDb, {
      name: "Inherited Late",
      event_id: ev.id,
      venue_id: venue.id,
      start_time: "00:30",
      end_time: "01:00",
    });
    const early = insertBand(rawDb, {
      name: "Explicit Evening",
      event_id: ev.id,
      venue_id: venue.id,
      start_time: "21:00",
      end_time: "22:00",
    });
    rawDb.prepare("UPDATE performances SET performance_date = NULL WHERE id = ?").run(late.id);
    rawDb.prepare("UPDATE performances SET performance_date = ? WHERE id = ?").run("2027-02-12", early.id);

    const request = new Request(`https://example.test/api/admin/bands?event_id=${ev.id}`, { headers });
    const res = await bandsHandler.onRequestGet({ request, env, data: { user: { role: "editor" } } });
    const { bands } = await res.json();
    expect(bands.map((b) => b.name)).toEqual(["Explicit Evening", "Inherited Late"]);
  });
});
