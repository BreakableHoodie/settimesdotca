import { describe, it, expect } from "vitest";
import {
  toMinutes,
  normalizeEndMinutes,
  buildIntervals,
  intervalsOverlap,
  computeNewEndTime,
  checkConflicts,
  detectBulkConflicts,
  detectDraftConflicts,
  formatSetRange,
} from "../timeConflicts.js";
import { createTestEnv, insertBand, insertEvent, insertVenue } from "../../api/test-utils.js";

describe("toMinutes", () => {
  it("converts HH:MM to total minutes", () => {
    expect(toMinutes("00:00")).toBe(0);
    expect(toMinutes("01:00")).toBe(60);
    expect(toMinutes("23:59")).toBe(1439);
    expect(toMinutes("18:30")).toBe(1110);
  });
});

describe("normalizeEndMinutes", () => {
  it("returns end unchanged when end > start (same day)", () => {
    expect(normalizeEndMinutes(60, 120)).toBe(120);
  });

  it("adds 24h when end < start (midnight crossing)", () => {
    expect(normalizeEndMinutes(toMinutes("23:30"), toMinutes("00:30"))).toBe(toMinutes("00:30") + 24 * 60);
  });

  // Behaviour change, deliberate. This previously asserted that start === end
  // is a midnight crossing (60 -> 1500), matching the old `<=`. The frontend's
  // copy in `frontend/src/admin/utils/timeUtils.js` has always used `<`, so the
  // two sides disagreed about the same row: the server made a zero-length set
  // conflict with everything at its venue, the admin UI with nothing.
  //
  // `validateSetTimes` now rejects start === end on every write path, so this
  // input cannot reach here from an API call, and production held zero such
  // rows when the rule shipped (283 performances audited). The comparison is
  // aligned anyway so the two implementations cannot drift apart again — which
  // is the actual defect, not either individual reading.
  it("leaves a zero-length span unchanged, matching the frontend", () => {
    expect(normalizeEndMinutes(60, 60)).toBe(60);
  });
});

describe("buildIntervals", () => {
  it("produces one festival-night interval for an evening set", () => {
    expect(buildIntervals("18:00", "19:00")).toEqual([[18 * 60, 19 * 60]]);
  });

  it("counts a start before 06:00 from 24:00, keeping its duration (#1553)", () => {
    expect(buildIntervals("00:30", "01:30")).toEqual([[24 * 60 + 30, 25 * 60 + 30]]);
    expect(buildIntervals("05:00", "07:00")).toEqual([[29 * 60, 31 * 60]]);
    expect(buildIntervals("06:00", "07:00")).toEqual([[6 * 60, 7 * 60]]);
  });

  it("normalizes end for after-midnight sets", () => {
    const intervals = buildIntervals("23:30", "00:30");
    expect(intervals[0][0]).toBe(23 * 60 + 30);
    expect(intervals[0][1]).toBe(24 * 60 + 30); // 00:30 + 24h
  });
});

describe("intervalsOverlap", () => {
  it("detects overlap when intervals share time", () => {
    expect(intervalsOverlap([0, 60], [30, 90])).toBe(true);
  });

  it("returns false for non-overlapping intervals", () => {
    expect(intervalsOverlap([0, 60], [60, 120])).toBe(false);
    expect(intervalsOverlap([60, 120], [0, 60])).toBe(false);
  });

  it("returns false for completely separate intervals", () => {
    expect(intervalsOverlap([0, 30], [60, 90])).toBe(false);
  });
});

describe("detectDraftConflicts", () => {
  const options = { eventDate: "2026-08-01", changedIds: new Set([1]) };

  it("reports only changed-row conflicts and preserves pair shape", () => {
    expect(
      detectDraftConflicts(
        [
          { id: 1, name: "Changed", venue_id: 4, start_time: "20:00", end_time: "21:00" },
          { id: 2, name: "Other", venue_id: 4, start_time: "20:30", end_time: "21:30" },
        ],
        options,
      ),
    ).toEqual([
      {
        a: { id: 1, name: "Changed", startTime: "20:00", endTime: "21:00" },
        b: { id: 2, name: "Other", startTime: "20:30", endTime: "21:30" },
      },
    ]);
  });

  it("handles after-midnight intervals, festival days, and TBD rows", () => {
    const rows = [
      { id: 1, name: "Late", venue_id: 4, start_time: "23:30", end_time: "00:30" },
      { id: 2, name: "Early", venue_id: 4, start_time: "00:00", end_time: "01:30" },
      { id: 3, name: "Other Day", venue_id: 4, performance_date: "2026-08-02", start_time: "23:45", end_time: "00:15" },
      { id: 4, name: "TBD", venue_id: 4, start_time: null, end_time: null },
    ];
    expect(detectDraftConflicts(rows, { eventDate: "2026-08-01", changedIds: new Set([1, 2, 3, 4]) })).toHaveLength(1);
    expect(detectDraftConflicts(rows, { eventDate: "2026-08-01", changedIds: new Set([3]) })).toEqual([]);
  });

  it("treats cancelled rows as free on either side, while active rows still conflict", () => {
    const cancelled = {
      id: 1,
      name: "Cancelled",
      venue_id: 4,
      start_time: "20:00",
      end_time: "21:00",
      is_cancelled: 1,
    };
    const active = { id: 2, name: "Active", venue_id: 4, start_time: "20:00", end_time: "21:00", is_cancelled: 0 };
    expect(detectDraftConflicts([cancelled, active], { eventDate: "2026-08-01", changedIds: new Set([1, 2]) })).toEqual(
      [],
    );
    // BOTH orders. The pair loop checks row `a` and row `b` with separate
    // guards; with only [cancelled, active] the `b`-side guard never ran, and
    // deleting it left every test green (CodeRabbit, cancelled-slot PR).
    expect(detectDraftConflicts([active, cancelled], { eventDate: "2026-08-01", changedIds: new Set([1, 2]) })).toEqual(
      [],
    );
    expect(
      detectDraftConflicts([{ ...cancelled, is_cancelled: 0 }, active], {
        eventDate: "2026-08-01",
        changedIds: new Set([1, 2]),
      }),
    ).toHaveLength(1);
  });
});

describe("computeNewEndTime", () => {
  it("preserves duration for same-day sets", () => {
    // 18:00–19:00 is 60 minutes. Shift to 20:00 → should end at 21:00.
    expect(computeNewEndTime("18:00", "19:00", "20:00")).toBe("21:00");
  });

  it("preserves duration for after-midnight sets when shifting earlier", () => {
    // 23:40–00:10 is 30 minutes. Shift to 23:00 → should end at 23:30.
    expect(computeNewEndTime("23:40", "00:10", "23:00")).toBe("23:30");
  });

  it("preserves duration for after-midnight sets when result also crosses midnight", () => {
    // 23:30–00:30 is 60 minutes. Shift to 23:40 → should end at 00:40.
    expect(computeNewEndTime("23:30", "00:30", "23:40")).toBe("00:40");
  });

  it("handles a set that shifts across midnight", () => {
    // 22:00–23:00 is 60 minutes. Shift to 23:30 → should end at 00:30.
    expect(computeNewEndTime("22:00", "23:00", "23:30")).toBe("00:30");
  });
});

// checkConflicts — single create/update conflict check (#540)
//
// Shared by the admin create (bands.js) and update (bands/[id].js) write
// paths. Day-scoped since #540: same venue + clock time on different festival
// days is a distinct slot, not a conflict.

describe("checkConflicts", () => {
  function fixture() {
    const { env, rawDb } = createTestEnv();
    const event = insertEvent(rawDb, {
      name: "Conflict Check Event",
      slug: "conflict-check-event",
      date: "2026-08-01",
    });
    const venue = insertVenue(rawDb, { name: "Conflict Check Venue" });
    return { env, rawDb, event, venue };
  }

  it("returns a conflict entry with type conflict for the exact same time", async () => {
    const { env, rawDb, event, venue } = fixture();
    insertBand(rawDb, {
      name: "Existing Set",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "20:00",
      end_time: "21:00",
    });

    const conflicts = await checkConflicts(env.DB, {
      eventId: event.id,
      venueId: venue.id,
      startTime: "20:00",
      endTime: "21:00",
      eventDate: event.date,
    });

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      name: "Existing Set",
      startTime: "20:00",
      endTime: "21:00",
      type: "conflict",
    });
    expect(conflicts[0].id).toBeTypeOf("number");
  });

  it("returns type overlap for a non-exact overlap", async () => {
    const { env, rawDb, event, venue } = fixture();
    insertBand(rawDb, {
      name: "Existing Set",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "20:00",
      end_time: "21:00",
    });

    const conflicts = await checkConflicts(env.DB, {
      eventId: event.id,
      venueId: venue.id,
      startTime: "20:30",
      endTime: "21:30",
      eventDate: event.date,
    });

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].type).toBe("overlap");
  });

  it("scopes to venue and event", async () => {
    const { env, rawDb, event, venue } = fixture();
    const otherVenue = insertVenue(rawDb, { name: "Other Venue" });
    const otherEvent = insertEvent(rawDb, {
      name: "Other Event",
      slug: "other-event",
      date: "2026-08-01",
    });
    insertBand(rawDb, {
      name: "Elsewhere Set",
      event_id: otherEvent.id,
      venue_id: otherVenue.id,
      start_time: "20:00",
      end_time: "21:00",
    });

    const conflicts = await checkConflicts(env.DB, {
      eventId: event.id,
      venueId: venue.id,
      startTime: "20:00",
      endTime: "21:00",
      eventDate: event.date,
    });

    expect(conflicts).toEqual([]);
  });

  it("ignores the excluded performance (self during update)", async () => {
    const { env, rawDb, event, venue } = fixture();
    const existing = insertBand(rawDb, {
      name: "Self",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "20:00",
      end_time: "21:00",
    });

    const conflicts = await checkConflicts(env.DB, {
      eventId: event.id,
      venueId: venue.id,
      startTime: "20:00",
      endTime: "21:00",
      excludePerformanceId: existing.id,
      eventDate: event.date,
    });

    expect(conflicts).toEqual([]);
  });

  it("different festival days at the same venue and time do NOT conflict (#540)", async () => {
    const { env, rawDb, event, venue } = fixture();
    const day1 = insertBand(rawDb, {
      name: "Day One Set",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    rawDb.prepare("UPDATE performances SET performance_date=? WHERE id=?").run("2026-08-01", day1.id);

    const conflicts = await checkConflicts(env.DB, {
      eventId: event.id,
      venueId: venue.id,
      startTime: "20:00",
      endTime: "21:00",
      performanceDate: "2026-08-02",
      eventDate: event.date,
    });

    expect(conflicts).toEqual([]);
  });

  it("NULL performance_date on both sides falls back to event date and still conflicts (single-day)", async () => {
    const { env, rawDb, event, venue } = fixture();
    insertBand(rawDb, {
      name: "Single Day Set",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "20:00",
      end_time: "21:00",
    });

    const conflicts = await checkConflicts(env.DB, {
      eventId: event.id,
      venueId: venue.id,
      startTime: "20:00",
      endTime: "21:00",
      eventDate: event.date,
    });

    expect(conflicts).toHaveLength(1);
  });

  it("treats a cancelled stored set as a free slot, with an active positive control", async () => {
    const { env, rawDb, event, venue } = fixture();
    const existing = insertBand(rawDb, {
      name: "Cancelled Set",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    rawDb.prepare("UPDATE performances SET is_cancelled = 1 WHERE id = ?").run(existing.id);
    expect(
      await checkConflicts(env.DB, {
        eventId: event.id,
        venueId: venue.id,
        startTime: "20:00",
        endTime: "21:00",
        eventDate: event.date,
      }),
    ).toEqual([]);
    rawDb.prepare("UPDATE performances SET is_cancelled = 0 WHERE id = ?").run(existing.id);
    expect(
      await checkConflicts(env.DB, {
        eventId: event.id,
        venueId: venue.id,
        startTime: "20:00",
        endTime: "21:00",
        eventDate: event.date,
      }),
    ).toHaveLength(1);
  });
});

describe("cancelled bulk conflict rows", () => {
  it("treats cancelled stored and batch rows as free, with active positive controls", async () => {
    const { env, rawDb } = createTestEnv();
    const event = insertEvent(rawDb, { name: "Bulk Cancel Event", slug: "bulk-cancel-event", date: "2026-08-01" });
    const source = insertVenue(rawDb, { name: "Bulk Source" });
    const target = insertVenue(rawDb, { name: "Bulk Target" });
    const moving = insertBand(rawDb, {
      name: "Moving",
      event_id: event.id,
      venue_id: source.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    const occupant = insertBand(rawDb, {
      name: "Occupant",
      event_id: event.id,
      venue_id: target.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    rawDb.prepare("UPDATE performances SET is_cancelled = 1 WHERE id = ?").run(occupant.id);
    expect(
      await detectBulkConflicts(env, { action: "move_venue", bandIds: [moving.id], params: { venue_id: target.id } }),
    ).toEqual([]);
    rawDb.prepare("UPDATE performances SET is_cancelled = 0 WHERE id = ?").run(occupant.id);
    expect(
      (await detectBulkConflicts(env, { action: "move_venue", bandIds: [moving.id], params: { venue_id: target.id } }))
        .length,
    ).toBeGreaterThan(0);

    rawDb.prepare("UPDATE performances SET is_cancelled = 1 WHERE id = ?").run(moving.id);
    expect(
      await detectBulkConflicts(env, { action: "move_venue", bandIds: [moving.id], params: { venue_id: target.id } }),
    ).toEqual([]);
    rawDb.prepare("UPDATE performances SET is_cancelled = 0 WHERE id = ?").run(moving.id);
    expect(
      (await detectBulkConflicts(env, { action: "move_venue", bandIds: [moving.id], params: { venue_id: target.id } }))
        .length,
    ).toBeGreaterThan(0);
  });

  // The pairwise and change_time loops each guard row `a` and row `b`
  // separately. A test that only ever cancels one of them, or only exercises
  // move_venue's stored-row loop, leaves the rest deletable with every test
  // green -- six of twelve guards were, until this block (mutation sweep).
  function bulkFixture() {
    const { env, rawDb } = createTestEnv();
    const event = insertEvent(rawDb, { name: "Bulk Pairs", slug: `bulk-pairs-${Math.random()}`, date: "2026-08-01" });
    const v1 = insertVenue(rawDb, { name: "V1" });
    const v2 = insertVenue(rawDb, { name: "V2" });
    const target = insertVenue(rawDb, { name: "Target" });
    const mk = (name, venue, start, end) =>
      insertBand(rawDb, { name, event_id: event.id, venue_id: venue.id, start_time: start, end_time: end });
    const setCancelled = (row, v) =>
      rawDb.prepare("UPDATE performances SET is_cancelled = ? WHERE id = ?").run(v, row.id);
    return { env, v1, v2, target, mk, setCancelled };
  }

  it("move_venue: a cancelled batch member never pairs, in either position", async () => {
    const { env, v1, v2, target, mk, setCancelled } = bulkFixture();
    const first = mk("First", v1, "20:00", "21:00");
    const second = mk("Second", v2, "20:00", "21:00");
    const move = () =>
      detectBulkConflicts(env, {
        action: "move_venue",
        bandIds: [first.id, second.id],
        params: { venue_id: target.id },
      });
    expect((await move()).length).toBeGreaterThan(0); // control: both active clash at the target
    setCancelled(first, 1);
    expect(await move()).toEqual([]); // cancelled row in position A
    setCancelled(first, 0);
    setCancelled(second, 1);
    expect(await move()).toEqual([]); // cancelled row in position B
  });

  it("change_time: a cancelled row never conflicts with a stored set, on either side", async () => {
    const { env, v1, mk, setCancelled } = bulkFixture();
    const moving = mk("Moving", v1, "18:00", "19:00");
    const stored = mk("Stored", v1, "20:00", "21:00");
    const retime = () =>
      detectBulkConflicts(env, { action: "change_time", bandIds: [moving.id], params: { start_time: "20:00" } });
    expect((await retime()).length).toBeGreaterThan(0); // control
    setCancelled(stored, 1);
    expect(await retime()).toEqual([]); // cancelled stored occupant
    setCancelled(stored, 0);
    setCancelled(moving, 1);
    expect(await retime()).toEqual([]); // cancelled batch member
  });

  it("change_time: a cancelled batch member never pairs, in either position", async () => {
    const { env, v1, mk, setCancelled } = bulkFixture();
    const first = mk("First", v1, "18:00", "19:00");
    const second = mk("Second", v1, "22:00", "23:00");
    const retime = () =>
      detectBulkConflicts(env, {
        action: "change_time",
        bandIds: [first.id, second.id],
        params: { start_time: "20:00" },
      });
    expect((await retime()).length).toBeGreaterThan(0); // control: both land on 20:00 at one venue
    setCancelled(first, 1);
    expect(await retime()).toEqual([]);
    setCancelled(first, 0);
    setCancelled(second, 1);
    expect(await retime()).toEqual([]);
  });
});

// detectBulkConflicts — festival-day scoping (#551)
//
// #540 day-scoped the single create/update conflict check (checkConflicts, now
// in this file). detectBulkConflicts (bulk move_venue /
// change_time) was left out of that scope: it matched purely on
// event_id + venue_id + clock overlap, so a multi-day event's bulk move/retime
// would false-conflict against a different festival day. These tests cover
// both action branches (move_venue, change_time) across both comparison sites
// (batch member vs. existing performance, and pairwise within the batch).

describe("detectBulkConflicts — festival-day scoping (#551)", () => {
  function multiDayFixture() {
    const { env, rawDb } = createTestEnv();
    const event = insertEvent(rawDb, {
      name: "Multi Day Event 551",
      slug: "multi-day-event-551",
      date: "2026-08-01",
      end_date: "2026-08-02",
      status: "draft",
    });
    const venueA = insertVenue(rawDb, { name: "Source Venue 551" });
    const venueB = insertVenue(rawDb, { name: "Target Venue 551" });
    return { env, rawDb, event, venueA, venueB };
  }

  function setPerformanceDate(rawDb, performanceId, date) {
    rawDb.prepare("UPDATE performances SET performance_date=? WHERE id=?").run(date, performanceId);
  }

  it("move_venue: different performance_date at same venue/time → no conflict", async () => {
    const { env, rawDb, event, venueA, venueB } = multiDayFixture();

    const moving = insertBand(rawDb, {
      name: "Day Two Mover",
      event_id: event.id,
      venue_id: venueA.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    setPerformanceDate(rawDb, moving.id, "2026-08-02");

    const existing = insertBand(rawDb, {
      name: "Day One Resident",
      event_id: event.id,
      venue_id: venueB.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    setPerformanceDate(rawDb, existing.id, "2026-08-01");

    const conflicts = await detectBulkConflicts(env, {
      action: "move_venue",
      bandIds: [moving.id],
      params: { venue_id: venueB.id },
    });
    expect(conflicts).toEqual([]);
  });

  it("move_venue: same performance_date at same venue/time → conflict still detected", async () => {
    const { env, rawDb, event, venueA, venueB } = multiDayFixture();

    const moving = insertBand(rawDb, {
      name: "Day One Mover",
      event_id: event.id,
      venue_id: venueA.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    setPerformanceDate(rawDb, moving.id, "2026-08-01");

    const existing = insertBand(rawDb, {
      name: "Day One Resident",
      event_id: event.id,
      venue_id: venueB.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    setPerformanceDate(rawDb, existing.id, "2026-08-01");

    const conflicts = await detectBulkConflicts(env, {
      action: "move_venue",
      bandIds: [moving.id],
      params: { venue_id: venueB.id },
    });
    expect(conflicts.length).toBeGreaterThan(0);
    expect(conflicts[0].severity).toBe("error");
  });

  it("move_venue: NULL performance_date on both sides falls back to event date (single-day, still conflicts)", async () => {
    const { env, rawDb } = createTestEnv();
    const event = insertEvent(rawDb, {
      name: "Single Day Event 551",
      slug: "single-day-event-551",
      date: "2026-08-01",
      status: "draft",
    });
    const venueA = insertVenue(rawDb, { name: "Single Source Venue" });
    const venueB = insertVenue(rawDb, { name: "Single Target Venue" });

    // performance_date is left NULL on both — single-day event, byte-identical
    // to pre-#551 behavior (both sides fall back to the same event date).
    const moving = insertBand(rawDb, {
      name: "Single Day Mover",
      event_id: event.id,
      venue_id: venueA.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    insertBand(rawDb, {
      name: "Single Day Resident",
      event_id: event.id,
      venue_id: venueB.id,
      start_time: "20:00",
      end_time: "21:00",
    });

    const conflicts = await detectBulkConflicts(env, {
      action: "move_venue",
      bandIds: [moving.id],
      params: { venue_id: venueB.id },
    });
    expect(conflicts.length).toBeGreaterThan(0);
  });

  it("change_time: different performance_date at same venue/time → no conflict", async () => {
    const { env, rawDb, event, venueA } = multiDayFixture();

    const changing = insertBand(rawDb, {
      name: "Day Two Changer",
      event_id: event.id,
      venue_id: venueA.id,
      start_time: "18:00",
      end_time: "19:00",
    });
    setPerformanceDate(rawDb, changing.id, "2026-08-02");

    const existing = insertBand(rawDb, {
      name: "Day One Resident At Venue A",
      event_id: event.id,
      venue_id: venueA.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    setPerformanceDate(rawDb, existing.id, "2026-08-01");

    // Shift the Day-Two set's start onto the Day-One resident's clock slot.
    const conflicts = await detectBulkConflicts(env, {
      action: "change_time",
      bandIds: [changing.id],
      params: { start_time: "20:00" },
    });
    expect(conflicts).toEqual([]);
  });

  it("change_time: same performance_date at same venue/time → conflict still detected", async () => {
    const { env, rawDb, event, venueA } = multiDayFixture();

    const changing = insertBand(rawDb, {
      name: "Day One Changer",
      event_id: event.id,
      venue_id: venueA.id,
      start_time: "18:00",
      end_time: "19:00",
    });
    setPerformanceDate(rawDb, changing.id, "2026-08-01");

    const existing = insertBand(rawDb, {
      name: "Day One Resident At Venue A",
      event_id: event.id,
      venue_id: venueA.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    setPerformanceDate(rawDb, existing.id, "2026-08-01");

    const conflicts = await detectBulkConflicts(env, {
      action: "change_time",
      bandIds: [changing.id],
      params: { start_time: "20:00" },
    });
    expect(conflicts.length).toBeGreaterThan(0);
    expect(conflicts[0].severity).toBe("error");
  });

  it("move_venue pairwise: two batch members at same venue/time but different performance_date → no conflict", async () => {
    const { env, rawDb, event, venueB } = multiDayFixture();
    const venueSource = insertVenue(rawDb, { name: "Pairwise Source Venue 551" });

    const memberDay1 = insertBand(rawDb, {
      name: "Pairwise Day One",
      event_id: event.id,
      venue_id: venueSource.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    setPerformanceDate(rawDb, memberDay1.id, "2026-08-01");

    const memberDay2 = insertBand(rawDb, {
      name: "Pairwise Day Two",
      event_id: event.id,
      venue_id: venueSource.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    setPerformanceDate(rawDb, memberDay2.id, "2026-08-02");

    // Both batch members move to the same target venue at the same clock
    // time. venueB has no existing performances, so only the pairwise check
    // could report a conflict here — and it must not, since they're on
    // different festival days.
    const conflicts = await detectBulkConflicts(env, {
      action: "move_venue",
      bandIds: [memberDay1.id, memberDay2.id],
      params: { venue_id: venueB.id },
    });
    expect(conflicts).toEqual([]);
  });

  it("move_venue pairwise: two batch members at same venue/time with same performance_date → conflict detected", async () => {
    const { env, rawDb, event, venueB } = multiDayFixture();
    const venueSource = insertVenue(rawDb, { name: "Pairwise Source Venue 551b" });

    const memberA = insertBand(rawDb, {
      name: "Pairwise Same Day A",
      event_id: event.id,
      venue_id: venueSource.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    setPerformanceDate(rawDb, memberA.id, "2026-08-01");

    const memberB = insertBand(rawDb, {
      name: "Pairwise Same Day B",
      event_id: event.id,
      venue_id: venueSource.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    setPerformanceDate(rawDb, memberB.id, "2026-08-01");

    const conflicts = await detectBulkConflicts(env, {
      action: "move_venue",
      bandIds: [memberA.id, memberB.id],
      params: { venue_id: venueB.id },
    });
    expect(conflicts.length).toBeGreaterThan(0);
  });

  it("change_time pairwise: two batch members at same venue with different performance_date → no conflict", async () => {
    const { env, rawDb, event, venueA } = multiDayFixture();

    const memberDay1 = insertBand(rawDb, {
      name: "CT Pairwise Day One",
      event_id: event.id,
      venue_id: venueA.id,
      start_time: "18:00",
      end_time: "19:00",
    });
    setPerformanceDate(rawDb, memberDay1.id, "2026-08-01");

    const memberDay2 = insertBand(rawDb, {
      name: "CT Pairwise Day Two",
      event_id: event.id,
      venue_id: venueA.id,
      start_time: "19:00",
      end_time: "20:00",
    });
    setPerformanceDate(rawDb, memberDay2.id, "2026-08-02");

    // Both shift to the same new start_time, landing at the same venue/clock
    // slot — but different festival days must not conflict.
    const conflicts = await detectBulkConflicts(env, {
      action: "change_time",
      bandIds: [memberDay1.id, memberDay2.id],
      params: { start_time: "20:00" },
    });
    expect(conflicts).toEqual([]);
  });
});

// detectBulkConflicts — batches spanning MULTIPLE events (#1130)
//
// The bulk PATCH/DELETE path validates `band_ids` only as an id array capped at
// 200, with NO event_id constraint, so a selection spanning several events is
// legal. move_venue used to issue one sequential query PER distinct event; it
// now issues one query for all of them and groups in JS.
//
// These tests exist because the existing suite passed under both shapes: every
// other fixture here seeds a single event, so nothing could tell a per-event
// loop from a batched query.

describe("detectBulkConflicts — batches spanning multiple events (#1130)", () => {
  it("detects conflicts in EVERY event of a multi-event batch, not just the first", async () => {
    const { env, rawDb } = createTestEnv();
    const target = insertVenue(rawDb, { name: "Shared Target 1130" });
    const source = insertVenue(rawDb, { name: "Source 1130" });

    const eventA = insertEvent(rawDb, { name: "Event A 1130", slug: "evt-a-1130", date: "2026-08-01" });
    const eventB = insertEvent(rawDb, { name: "Event B 1130", slug: "evt-b-1130", date: "2026-08-02" });

    // One mover per event, both at the same clock time, both moving to `target`.
    const moverA = insertBand(rawDb, {
      name: "Mover A",
      event_id: eventA.id,
      venue_id: source.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    const moverB = insertBand(rawDb, {
      name: "Mover B",
      event_id: eventB.id,
      venue_id: source.id,
      start_time: "20:00",
      end_time: "21:00",
    });

    // An occupant already at `target` in EACH event, overlapping the movers.
    insertBand(rawDb, {
      name: "Occupant A",
      event_id: eventA.id,
      venue_id: target.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    insertBand(rawDb, {
      name: "Occupant B",
      event_id: eventB.id,
      venue_id: target.id,
      start_time: "20:00",
      end_time: "21:00",
    });

    const conflicts = await detectBulkConflicts(env, {
      action: "move_venue",
      bandIds: [moverA.id, moverB.id],
      params: { venue_id: target.id },
    });

    const names = conflicts.map((c) => c.message).join(" | ");
    // Both events must be represented. A per-event loop that only ran for the
    // first event would report Occupant A and miss Occupant B entirely.
    expect(names, `both events must contribute a conflict, got: ${names}`).toContain("Occupant A");
    expect(names, `both events must contribute a conflict, got: ${names}`).toContain("Occupant B");
  });

  it("returns no conflict for an event in the batch that has no occupant", async () => {
    const { env, rawDb } = createTestEnv();
    const target = insertVenue(rawDb, { name: "Empty Target 1130" });
    const source = insertVenue(rawDb, { name: "Source2 1130" });

    const eventA = insertEvent(rawDb, { name: "Event C 1130", slug: "evt-c-1130", date: "2026-08-01" });
    const eventB = insertEvent(rawDb, { name: "Event D 1130", slug: "evt-d-1130", date: "2026-08-02" });

    const moverA = insertBand(rawDb, {
      name: "Mover C",
      event_id: eventA.id,
      venue_id: source.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    const moverB = insertBand(rawDb, {
      name: "Mover D",
      event_id: eventB.id,
      venue_id: source.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    // Only event A has an occupant at the target.
    insertBand(rawDb, {
      name: "Occupant C",
      event_id: eventA.id,
      venue_id: target.id,
      start_time: "20:00",
      end_time: "21:00",
    });

    const conflicts = await detectBulkConflicts(env, {
      action: "move_venue",
      bandIds: [moverA.id, moverB.id],
      params: { venue_id: target.id },
    });

    // Event B has no occupant, so its mover must produce nothing — this is the
    // case the "seed every requested event with []" line exists for; without it
    // the lookup returns undefined.
    const forB = conflicts.filter((c) => c.band_id === moverB.id);
    expect(forB, `event with no occupant must yield no conflict, got ${JSON.stringify(forB)}`).toEqual([]);
    expect(conflicts.some((c) => c.band_id === moverA.id)).toBe(true);
  });
});

describe("detectBulkConflicts — D1's 100-parameter ceiling (#1131 review)", () => {
  // A legal batch: MAX_BULK_BAND_IDS is 200 and nothing constrains band_ids to
  // one event, so 50 performances across 50 events is ordinary input.
  //
  // Binding venue_id + every event id + every band id is 1 + 2N parameters --
  // 101 here, which D1 rejects outright, so the bulk route answered 500 before
  // touching anything. The pre-batched code had the same ceiling at 99 bands.
  //
  // This test is the reason the exclusion moved out of SQL and the event ids are
  // chunked: it fails with a parameter error if either is undone.
  it("handles 50 performances across 50 events without exceeding the bind limit", async () => {
    const { env, rawDb } = createTestEnv();
    const source = insertVenue(rawDb, { name: "Ceiling Source" });
    const target = insertVenue(rawDb, { name: "Ceiling Target" });

    const movers = [];
    for (let i = 0; i < 50; i += 1) {
      const event = insertEvent(rawDb, {
        name: `Ceiling Event ${i}`,
        slug: `ceiling-evt-${i}`,
        date: "2026-08-01",
      });
      movers.push(
        insertBand(rawDb, {
          name: `Ceiling Mover ${i}`,
          event_id: event.id,
          venue_id: source.id,
          start_time: "20:00",
          end_time: "21:00",
        }),
      );
      // An occupant at the target in each event, so every one of the 50 must be
      // seen -- a chunking bug that dropped a chunk would lose conflicts here.
      insertBand(rawDb, {
        name: `Ceiling Occupant ${i}`,
        event_id: event.id,
        venue_id: target.id,
        start_time: "20:00",
        end_time: "21:00",
      });
    }

    const conflicts = await detectBulkConflicts(env, {
      action: "move_venue",
      bandIds: movers.map((m) => m.id),
      params: { venue_id: target.id },
    });

    // Every mover conflicts with its own event's occupant. Fewer means a chunk
    // was dropped.
    expect(conflicts.length).toBe(50);
    const ids = new Set(conflicts.map((c) => c.band_id));
    expect(ids.size, "each mover must be reported exactly once").toBe(50);
  });

  // 150 ids, not 100. MAX_BULK_BAND_IDS is 200, and the query that loads the
  // batch binds ONE PARAMETER PER ID -- so it breaks at 101. A fixture of exactly
  // 100 sits at the limit and cannot detect it, which is how that third site
  // survived a sweep of the two action branches (#1131 review).
  //
  // THE CEILING ITSELF, asserted by counting binds rather than by running the
  // query -- because running it cannot fail here. The unit harness is
  // better-sqlite3, whose variable limit is ~32766; D1's is 100. A 101-parameter
  // query passes locally and 500s in production, so an execution test is
  // VACUOUS for this property. Verified: reinstating the 1+2N binding leaves the
  // 50-event test above green.
  //
  // Counting the arguments actually passed to .bind() is the only assertion here
  // that can fail for the right reason.
  it("never binds more than 100 parameters in one query — D1's ceiling", async () => {
    const { env, rawDb } = createTestEnv();
    const source = insertVenue(rawDb, { name: "Bind Source" });
    const target = insertVenue(rawDb, { name: "Bind Target" });

    const movers = [];
    for (let i = 0; i < 150; i += 1) {
      const event = insertEvent(rawDb, {
        name: `Bind Event ${i}`,
        slug: `bind-evt-${i}`,
        date: "2026-08-01",
      });
      movers.push(
        insertBand(rawDb, {
          name: `Bind Mover ${i}`,
          event_id: event.id,
          venue_id: source.id,
          start_time: "20:00",
          end_time: "21:00",
        }),
      );
    }

    const bindCounts = [];
    const realPrepare = env.DB.prepare.bind(env.DB);
    env.DB.prepare = (sql) => {
      const stmt = realPrepare(sql);
      const realBind = stmt.bind.bind(stmt);
      stmt.bind = (...args) => {
        bindCounts.push(args.length);
        return realBind(...args);
      };
      return stmt;
    };

    await detectBulkConflicts(env, {
      action: "move_venue",
      bandIds: movers.map((m) => m.id),
      params: { venue_id: target.id },
    });
    // change_time is the SIBLING path and had the identical ceiling: it bound
    // venue + event + every band id, so 99 bands was 101 parameters. The review
    // flagged move_venue only; this covers both.
    await detectBulkConflicts(env, {
      action: "change_time",
      bandIds: movers.map((m) => m.id),
      params: { start_time: "21:00" },
    });

    expect(bindCounts.length, "no query ran, so this proves nothing").toBeGreaterThan(0);
    const worst = Math.max(...bindCounts);
    expect(worst, `largest bind was ${worst} parameters; D1 rejects above 100`).toBeLessThanOrEqual(100);
  });

  // The batch's own members are excluded so they are compared pairwise instead
  // of against themselves. That exclusion moved from SQL to JS; this asserts it
  // still happens.
  it("never reports a batch member as its own conflict", async () => {
    const { env, rawDb } = createTestEnv();
    const source = insertVenue(rawDb, { name: "Self Source" });
    const target = insertVenue(rawDb, { name: "Self Target" });
    const event = insertEvent(rawDb, { name: "Self Event", slug: "self-evt", date: "2026-08-01" });

    const a = insertBand(rawDb, {
      name: "Self A",
      event_id: event.id,
      venue_id: target.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    const b = insertBand(rawDb, {
      name: "Self B",
      event_id: event.id,
      venue_id: source.id,
      start_time: "20:00",
      end_time: "21:00",
    });

    const conflicts = await detectBulkConflicts(env, {
      action: "move_venue",
      bandIds: [a.id, b.id],
      params: { venue_id: target.id },
    });

    const messages = conflicts.map((c) => c.message).join(" | ");
    expect(messages, `a batch member must not appear as an existing occupant: ${messages}`).not.toContain(
      "Self A" + '" at the new venue',
    );
  });
});

// A set with a start and no end occupies one hour for conflict detection (#1550).
describe("open-ended sets count as one hour (#1550)", () => {
  const opts = (ids) => ({ eventDate: "2026-08-01", changedIds: new Set(ids) });
  const row = (id, start, end, extra = {}) => ({
    id,
    name: `Set ${id}`,
    venue_id: 4,
    start_time: start,
    end_time: end,
    ...extra,
  });

  it("detectDraftConflicts: open-ended 20:30 conflicts with 20:00-21:00", () => {
    const found = detectDraftConflicts([row(1, "20:30", null), row(2, "20:00", "21:00")], opts([1, 2]));
    expect(found).toHaveLength(1);
    expect(found[0].a.endTime).toBeNull();
  });

  it("detectDraftConflicts: open-ended 21:00 only touches 20:00-21:00", () => {
    expect(detectDraftConflicts([row(1, "21:00", null), row(2, "20:00", "21:00")], opts([1, 2]))).toEqual([]);
    expect(detectDraftConflicts([row(1, "21:00", ""), row(2, "20:00", "21:00")], opts([1, 2]))).toEqual([]);
  });

  it("detectDraftConflicts: two open-ended sets 45 minutes apart conflict", () => {
    expect(detectDraftConflicts([row(1, "20:00", null), row(2, "20:45", null)], opts([1, 2]))).toHaveLength(1);
  });

  it("detectDraftConflicts: open-ended 23:30 reaches past midnight and conflicts with 00:15-01:00", () => {
    expect(detectDraftConflicts([row(1, "23:30", null), row(2, "00:15", "01:00")], opts([1, 2]))).toHaveLength(1);
  });

  it("detectDraftConflicts: a cancelled open-ended set never conflicts", () => {
    const rows = [row(1, "20:30", null, { is_cancelled: 1 }), row(2, "20:00", "21:00")];
    expect(detectDraftConflicts(rows, opts([1, 2]))).toEqual([]);
  });

  it("detectDraftConflicts: a set with no start is still skipped", () => {
    expect(detectDraftConflicts([row(1, null, null), row(2, "20:00", "21:00")], opts([1, 2]))).toEqual([]);
  });

  it("buildIntervals gives an open end one hour", () => {
    expect(buildIntervals("20:30", null)).toEqual([[1230, 1290]]);
    expect(buildIntervals("05:30", null)).toEqual([[1770, 1830]]);
  });

  it("detectDraftConflicts: 05:30 and 06:15 on one festival night never meet, open-ended or not (#1553)", () => {
    expect(detectDraftConflicts([row(1, "05:30", null), row(2, "06:15", "07:00")], opts([1, 2]))).toEqual([]);
    expect(detectDraftConflicts([row(1, "05:30", "06:30"), row(2, "06:00", "07:00")], opts([1, 2]))).toEqual([]);
  });

  it("detectDraftConflicts: sets either side of midnight still meet; so do two after-midnight sets", () => {
    expect(detectDraftConflicts([row(1, "23:30", "00:30"), row(2, "00:00", "01:00")], opts([1, 2]))).toHaveLength(1);
    expect(detectDraftConflicts([row(1, "05:00", null), row(2, "05:45", "06:30")], opts([1, 2]))).toHaveLength(1);
  });

  it("computeNewEndTime keeps an open-ended set open-ended", () => {
    expect(computeNewEndTime("20:00", null, "21:00")).toBeNull();
    expect(computeNewEndTime("20:00", "", "21:00")).toBeNull();
  });

  it("formatSetRange names an open end instead of printing null", () => {
    expect(formatSetRange("20:00", "21:00")).toBe("20:00-21:00");
    expect(formatSetRange("20:30", null)).toBe("20:30, no end time");
  });

  it("checkConflicts: an open-ended candidate overlaps a stored 20:00-21:00 set", async () => {
    const { env, rawDb } = createTestEnv();
    const event = insertEvent(rawDb, { name: "Open Check", slug: "open-check", date: "2026-08-01" });
    const venue = insertVenue(rawDb, { name: "Open Venue" });
    insertBand(rawDb, {
      name: "Stored",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    const base = { eventId: event.id, venueId: venue.id, eventDate: event.date };
    const hit = await checkConflicts(env.DB, { ...base, startTime: "20:30", endTime: null });
    expect(hit).toHaveLength(1);
    expect(hit[0].type).toBe("overlap");
    expect(await checkConflicts(env.DB, { ...base, startTime: "21:00", endTime: null })).toEqual([]);
  });

  it("checkConflicts: a stored open-ended row blocks a candidate, and an identical open slot is an exact conflict", async () => {
    const { env, rawDb } = createTestEnv();
    const event = insertEvent(rawDb, { name: "Open Check 2", slug: "open-check-2", date: "2026-08-01" });
    const venue = insertVenue(rawDb, { name: "Open Venue 2" });
    insertBand(rawDb, {
      name: "Stored Open",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "20:00",
      end_time: null,
    });
    const base = { eventId: event.id, venueId: venue.id, eventDate: event.date };
    const hit = await checkConflicts(env.DB, { ...base, startTime: "20:30", endTime: "21:30" });
    expect(hit).toHaveLength(1);
    expect(hit[0]).toMatchObject({ name: "Stored Open", endTime: null, type: "overlap" });
    const same = await checkConflicts(env.DB, { ...base, startTime: "20:00", endTime: "" });
    expect(same[0].type).toBe("conflict");
  });

  it("detectBulkConflicts change_time: an open-ended member moved onto an occupied hour conflicts", async () => {
    const { env, rawDb } = createTestEnv();
    const event = insertEvent(rawDb, { name: "Open Bulk", slug: "open-bulk", date: "2026-08-01" });
    const venue = insertVenue(rawDb, { name: "Open Bulk Venue" });
    const moving = insertBand(rawDb, {
      name: "Mover",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "18:00",
      end_time: null,
    });
    insertBand(rawDb, {
      name: "Occupant",
      event_id: event.id,
      venue_id: venue.id,
      start_time: "20:00",
      end_time: "21:00",
    });
    const found = await detectBulkConflicts(env, {
      action: "change_time",
      bandIds: [moving.id],
      params: { start_time: "20:30" },
    });
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain("20:00-21:00");
    expect(found[0].message).not.toContain("null");
    const exact = await detectBulkConflicts(env, {
      action: "change_time",
      bandIds: [moving.id],
      params: { start_time: "20:00" },
    });
    expect(exact).toHaveLength(1);
  });

  it("detectBulkConflicts move_venue: an open-ended occupant is named without 'null'", async () => {
    const { env, rawDb } = createTestEnv();
    const event = insertEvent(rawDb, { name: "Open Move", slug: "open-move", date: "2026-08-01" });
    const source = insertVenue(rawDb, { name: "Open Source" });
    const target = insertVenue(rawDb, { name: "Open Target" });
    const moving = insertBand(rawDb, {
      name: "Mover",
      event_id: event.id,
      venue_id: source.id,
      start_time: "20:30",
      end_time: "21:30",
    });
    insertBand(rawDb, {
      name: "Occupant",
      event_id: event.id,
      venue_id: target.id,
      start_time: "20:00",
      end_time: null,
    });
    const found = await detectBulkConflicts(env, {
      action: "move_venue",
      bandIds: [moving.id],
      params: { venue_id: target.id },
    });
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain("no end time");
    expect(found[0].message).not.toContain("null");
  });
});
