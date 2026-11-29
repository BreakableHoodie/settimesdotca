// #1537 review: /api/schedule orders by the effective night. A day-one set may
// store NULL and inherit the event date; ordering on the raw column put that
// NULL-dated 00:30 ahead of an explicitly dated 21:00 on the same night.
import { describe, expect, it } from "vitest";
import { createTestEnv, insertEvent, insertVenue, insertBand } from "../test-utils";
import * as scheduleHandler from "../schedule.js";

describe("/api/schedule orders day-one sets by the effective night (#1537)", () => {
  it("a NULL-dated 00:30 follows an explicitly dated 21:00", async () => {
    const { env, rawDb } = createTestEnv();
    env.PUBLIC_DATA_PUBLISH_ENABLED = "true";
    const ev = insertEvent(rawDb, { name: "Mixed", slug: "mixed-sched-1537", status: "published", date: "2099-02-12" });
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
    rawDb.prepare("UPDATE performances SET performance_date = ? WHERE id = ?").run("2099-02-12", early.id);

    const res = await scheduleHandler.onRequestGet({
      request: new Request("https://example.test/api/schedule?event=mixed-sched-1537"),
      env,
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.bands.map((b) => b.name)).toEqual(["Explicit Evening", "Inherited Late"]);
  });
});
