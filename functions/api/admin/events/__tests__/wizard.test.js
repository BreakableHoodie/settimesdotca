import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDBEnv, createTestDB, insertEvent } from "../../../test-utils";
import * as wizardHandler from "../wizard.js";
import { STAMP_INKS } from "../../../../utils/venueInk.js";

vi.mock("../../_middleware.js", () => ({
  checkPermission: async (context) => {
    const { request } = context;
    const role = request.headers.get("x-test-role") || "editor";
    if (role === "viewer") {
      return {
        error: true,
        response: new Response(JSON.stringify({ error: "Forbidden", message: "Editor required" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
      };
    }
    return { error: false, user: { userId: role === "admin" ? 1 : 2, role } };
  },
  auditLog: async () => {},
}));

function makeRequest(body, role = "admin") {
  return new Request("https://example.test/api/admin/events/wizard", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-test-role": role,
    },
    body: JSON.stringify(body),
  });
}

function futureDate() {
  const d = new Date();
  d.setFullYear(d.getFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

const basePayload = () => ({
  event: { name: "Test Fest", date: futureDate(), slug: "test-fest" },
  venues: [{ name: "The Venue", address: "123 Main St" }],
  bands: [{ name: "Band One", venueIndex: 0, startTime: "20:00", endTime: "21:00" }],
});

let rawDb;
let env;

beforeEach(() => {
  rawDb = createTestDB();
  env = { DB: createDBEnv(rawDb) };
});

describe("POST /api/admin/events/wizard - RBAC", () => {
  it("returns 201 for editor users", async () => {
    const res = await wizardHandler.onRequestPost({
      request: makeRequest(basePayload(), "editor"),
      env,
    });
    expect(res.status).toBe(201);
  });

  it("returns 403 for viewer users", async () => {
    const res = await wizardHandler.onRequestPost({
      request: makeRequest(basePayload(), "viewer"),
      env,
    });
    expect(res.status).toBe(403);
  });

  it("returns 201 for admin users", async () => {
    const res = await wizardHandler.onRequestPost({
      request: makeRequest(basePayload()),
      env,
    });
    expect(res.status).toBe(201);
  });
});

describe("POST /api/admin/events/wizard - event validation", () => {
  it("rejects past event date with 400", async () => {
    const payload = basePayload();
    payload.event.date = "2020-01-01";
    const res = await wizardHandler.onRequestPost({
      request: makeRequest(payload),
      env,
    });
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.message).toMatch(/past date/i);
  });

  it("accepts today's date (timezone-safe string comparison)", async () => {
    const payload = basePayload();
    payload.event.slug = "today-fest";
    payload.event.date = new Date().toISOString().slice(0, 10);
    const res = await wizardHandler.onRequestPost({
      request: makeRequest(payload),
      env,
    });
    expect(res.status).toBe(201);
  });

  // The cutoff is the Toronto festival day (#1417). 01:00 UTC on 1 Nov is
  // 21:00 on 31 Oct in Toronto, so a UTC calendar day would refuse tonight's show;
  // 05:00 UTC on 1 Nov is 01:00 in Toronto, still the 31 Oct festival day.
  it.each([
    ["8 PM Toronto, UTC already tomorrow", "2026-11-01T01:00:00Z", "2026-10-31", 201],
    ["1 AM Toronto, still last night's festival day", "2026-11-01T05:00:00Z", "2026-10-31", 201],
    ["the day before the Toronto festival day", "2026-11-01T05:00:00Z", "2026-10-30", 400],
    ["noon Toronto, yesterday's date", "2026-11-01T16:00:00Z", "2026-10-31", 400],
  ])("past-date cutoff: %s", async (_label, nowIso, date, status) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(nowIso));
    try {
      const payload = basePayload();
      payload.event.slug = `cutoff-${status}-${date}`;
      payload.event.date = date;
      const res = await wizardHandler.onRequestPost({ request: makeRequest(payload), env });
      expect(res.status).toBe(status);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects duplicate slug with 409", async () => {
    insertEvent(rawDb, { slug: "test-fest" });
    const res = await wizardHandler.onRequestPost({
      request: makeRequest(basePayload()),
      env,
    });
    expect(res.status).toBe(409);
    const data = await res.json();
    expect(data.error).toMatch(/slug already exists/i);
  });
});

describe("POST /api/admin/events/wizard - venue validation", () => {
  it("rejects non-array venues with 400", async () => {
    const payload = { ...basePayload(), venues: "bad" };
    const res = await wizardHandler.onRequestPost({
      request: makeRequest(payload),
      env,
    });
    expect(res.status).toBe(400);
  });

  it("reuses existing venue by name (find-or-create)", async () => {
    const existingId = rawDb
      .prepare("INSERT INTO venues (name, address) VALUES (?, ?)")
      .run("The Venue", "123 Main St").lastInsertRowid;

    const res = await wizardHandler.onRequestPost({
      request: makeRequest(basePayload()),
      env,
    });
    expect(res.status).toBe(201);
    const data = await res.json();

    // The performance should reference the pre-existing venue, not a new one
    const perf = rawDb.prepare("SELECT * FROM performances WHERE event_id = ?").get(data.event.id);
    expect(perf.venue_id).toBe(existingId);
  });
});

// #1248: the wizard is how editions are usually built, so a venue it creates
// gets a stamp ink like one created on the Venues tab; an existing venue keeps
// the ink it has.
describe("POST /api/admin/events/wizard - venue stamp inks", () => {
  it("gives a venue it creates the least-used ink", async () => {
    rawDb.prepare("INSERT INTO venues (name, ink_color) VALUES (?, ?)").run("Inked", STAMP_INKS[0]);
    const res = await wizardHandler.onRequestPost({ request: makeRequest(basePayload()), env });
    expect(res.status).toBe(201);
    expect(rawDb.prepare("SELECT ink_color FROM venues WHERE name = 'The Venue'").get().ink_color).toBe(STAMP_INKS[1]);
  });

  it("leaves an existing venue's ink alone", async () => {
    rawDb
      .prepare("INSERT INTO venues (name, address, ink_color) VALUES (?, ?, ?)")
      .run("The Venue", "123 Main St", "#123456");
    const res = await wizardHandler.onRequestPost({ request: makeRequest(basePayload()), env });
    expect(res.status).toBe(201);
    expect(rawDb.prepare("SELECT ink_color FROM venues WHERE name = 'The Venue'").get().ink_color).toBe("#123456");
  });
});

describe("POST /api/admin/events/wizard - band validation", () => {
  it("rejects missing startTime with 400", async () => {
    const payload = basePayload();
    delete payload.bands[0].startTime;
    const res = await wizardHandler.onRequestPost({
      request: makeRequest(payload),
      env,
    });
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.message).toMatch(/start time is required/i);
  });

  // #1548: like the Lineup form, a set may have no end. A closing act with no
  // billed end is left blank, never invented.
  it("accepts a set with no end time and stores end_time as NULL", async () => {
    const payload = basePayload();
    delete payload.bands[0].endTime;
    payload.bands.push({ name: "Band Two", venueIndex: 0, startTime: "22:00", endTime: "" });
    const res = await wizardHandler.onRequestPost({ request: makeRequest(payload), env });
    expect(res.status).toBe(201);
    const { event } = await res.json();
    const rows = rawDb
      .prepare("SELECT start_time, end_time FROM performances WHERE event_id = ? ORDER BY start_time")
      .all(event.id);
    expect(rows).toEqual([
      { start_time: "20:00", end_time: null },
      { start_time: "22:00", end_time: null },
    ]);
  });

  it("still validates an end time when one is given", async () => {
    const payload = basePayload();
    payload.bands[0].endTime = "25:99";
    const res = await wizardHandler.onRequestPost({ request: makeRequest(payload), env });
    expect(res.status).toBe(400);
  });

  it("rejects out-of-range venueIndex with 400", async () => {
    const payload = basePayload();
    payload.bands[0].venueIndex = 5;
    const res = await wizardHandler.onRequestPost({
      request: makeRequest(payload),
      env,
    });
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.message).toMatch(/out of range/i);
  });

  it("rejects equal start and end time with 400", async () => {
    const payload = basePayload();
    payload.bands[0].startTime = "21:00";
    payload.bands[0].endTime = "21:00";
    const res = await wizardHandler.onRequestPost({
      request: makeRequest(payload),
      env,
    });
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.message).toMatch(/cannot be the same/i);
  });

  it("rejects midnight crossover exceeding 8 hours with 400", async () => {
    const payload = basePayload();
    payload.bands[0].startTime = "22:00";
    payload.bands[0].endTime = "07:00";
    const res = await wizardHandler.onRequestPost({
      request: makeRequest(payload),
      env,
    });
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.message).toMatch(/after start time/i);
  });

  it("accepts a valid midnight crossover within 8 hours", async () => {
    const payload = basePayload();
    payload.bands[0].startTime = "23:00";
    payload.bands[0].endTime = "01:00";
    const res = await wizardHandler.onRequestPost({
      request: makeRequest(payload),
      env,
    });
    expect(res.status).toBe(201);
  });

  it("names both sets in the conflict, and allows the same slot at another venue", async () => {
    const clash = basePayload();
    clash.bands.push({ name: "Band Two", venueIndex: 0, startTime: "20:30", endTime: "21:30" });
    const res = await wizardHandler.onRequestPost({ request: makeRequest(clash), env });
    expect(res.status).toBe(409);
    const { error } = await res.json();
    expect(error).toContain('"Band Two"');

    const elsewhere = basePayload();
    elsewhere.event.slug = "elsewhere-fest";
    elsewhere.venues.push({ name: "Second Room" });
    elsewhere.bands.push({ name: "Band Two", venueIndex: 1, startTime: "20:30", endTime: "21:30" });
    const ok = await wizardHandler.onRequestPost({ request: makeRequest(elsewhere), env });
    expect(ok.status).toBe(201);
  });

  it("rejects schedule conflicts between bands at the same venue with 409", async () => {
    const payload = basePayload();
    payload.bands.push({
      name: "Band Two",
      venueIndex: 0,
      startTime: "20:30",
      endTime: "21:30",
    });
    const res = await wizardHandler.onRequestPost({
      request: makeRequest(payload),
      env,
    });
    expect(res.status).toBe(409);
    const data = await res.json();
    expect(data.error).toMatch(/conflict/i);
  });
});

describe("POST /api/admin/events/wizard - successful creation", () => {
  it("creates event, venue, band profile, and performance in DB", async () => {
    const res = await wizardHandler.onRequestPost({
      request: makeRequest(basePayload()),
      env,
    });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.success).toBe(true);
    expect(data.event.slug).toBe("test-fest");

    const perf = rawDb.prepare("SELECT * FROM performances WHERE event_id = ?").get(data.event.id);
    expect(perf).toBeTruthy();
    expect(perf.start_time).toBe("20:00");

    const profile = rawDb.prepare("SELECT * FROM band_profiles WHERE id = ?").get(perf.band_profile_id);
    expect(profile.name).toBe("Band One");
  });

  it("creates event without bands when bands array is empty", async () => {
    const payload = { ...basePayload(), bands: [] };
    const res = await wizardHandler.onRequestPost({
      request: makeRequest(payload),
      env,
    });
    expect(res.status).toBe(201);
    const data = await res.json();
    const perfs = rawDb.prepare("SELECT * FROM performances WHERE event_id = ?").all(data.event.id);
    expect(perfs.length).toBe(0);
  });
});

describe("POST /api/admin/events/wizard - error cleanup", () => {
  it("deletes the event row when DB.batch() fails mid-creation", async () => {
    // Wrap the DB env with a batch() that always throws after the event INSERT.
    const failingEnv = {
      DB: {
        ...createDBEnv(rawDb),
        async batch() {
          throw new Error("Simulated batch failure");
        },
      },
    };

    const res = await wizardHandler.onRequestPost({
      request: makeRequest(basePayload()),
      env: failingEnv,
    });

    expect(res.status).toBe(500);

    // The compensating DELETE should have removed the orphan event row.
    const orphan = rawDb.prepare("SELECT id FROM events WHERE slug = ?").get("test-fest");
    expect(orphan).toBeUndefined();
  });
});

// #1538: a venue is the same venue whatever the case or spacing of its name.
// The wizard must reuse it untouched (editors cannot edit existing venues) and
// create a new row, trimmed and inked, only for a genuinely new name.
describe("POST /api/admin/events/wizard - venue name matching (#1538)", () => {
  const venueCount = () => rawDb.prepare("SELECT COUNT(*) AS n FROM venues").get().n;

  it("reuses existing venues for case and whitespace variants, leaving them unchanged", async () => {
    const horse = rawDb
      .prepare("INSERT INTO venues (name, address, ink_color) VALUES (?, ?, ?)")
      .run("The Iron Horse", "48 King St W", STAMP_INKS[2]).lastInsertRowid;
    const stage = rawDb
      .prepare("INSERT INTO venues (name, address, ink_color) VALUES (?, ?, ?)")
      .run("Stage 86", "86 Erb St W", STAMP_INKS[3]).lastInsertRowid;
    const payload = {
      event: { name: "Test Fest", date: futureDate(), slug: "test-fest" },
      venues: [
        { name: "the iron horse", address: "somewhere else" },
        { name: "  Stage   86 ", address: "elsewhere" },
      ],
      bands: [
        { name: "Band One", venueIndex: 0, startTime: "20:00", endTime: "21:00" },
        { name: "Band Two", venueIndex: 1, startTime: "20:00", endTime: "21:00" },
      ],
    };
    const res = await wizardHandler.onRequestPost({ request: makeRequest(payload), env });
    expect(res.status).toBe(201);
    const data = await res.json();

    expect(venueCount()).toBe(2);
    const perfs = rawDb
      .prepare("SELECT venue_id FROM performances WHERE event_id = ? ORDER BY id")
      .all(data.event.id)
      .map((p) => p.venue_id);
    expect(perfs).toEqual([Number(horse), Number(stage)]);
    expect(rawDb.prepare("SELECT name, address, ink_color FROM venues WHERE id = ?").get(horse)).toEqual({
      name: "The Iron Horse",
      address: "48 King St W",
      ink_color: STAMP_INKS[2],
    });
  });

  it("two variants of one new name in the same request create a single venue", async () => {
    const payload = {
      event: { name: "Test Fest", date: futureDate(), slug: "test-fest" },
      venues: [{ name: "Brand New Room" }, { name: "brand  new room" }],
      bands: [{ name: "Band One", venueIndex: 1, startTime: "20:00", endTime: "21:00" }],
    };
    const res = await wizardHandler.onRequestPost({ request: makeRequest(payload), env });
    expect(res.status).toBe(201);
    expect(venueCount()).toBe(1);
  });

  it("refuses overlapping sets entered under two spellings of one venue, before writing anything", async () => {
    const payload = {
      event: { name: "Test Fest", date: futureDate(), slug: "test-fest" },
      venues: [{ name: "Brand New Room" }, { name: "brand  new room" }],
      bands: [
        { name: "Band One", venueIndex: 0, startTime: "20:00", endTime: "21:00" },
        { name: "Band Two", venueIndex: 1, startTime: "20:30", endTime: "21:30" },
      ],
    };
    const res = await wizardHandler.onRequestPost({ request: makeRequest(payload), env });
    expect(res.status).toBe(409);
    expect(venueCount()).toBe(0);
    expect(rawDb.prepare("SELECT COUNT(*) AS n FROM events").get().n).toBe(0);
  });

  it("refuses a set with no end time that overlaps another set's hour, writing nothing (#1550)", async () => {
    const payload = {
      event: { name: "Test Fest", date: futureDate(), slug: "test-fest" },
      venues: [{ name: "Brand New Room" }],
      bands: [
        { name: "Band One", venueIndex: 0, startTime: "20:00", endTime: "21:00" },
        { name: "Band Two", venueIndex: 0, startTime: "20:30" },
      ],
    };
    const res = await wizardHandler.onRequestPost({ request: makeRequest(payload), env });
    expect(res.status).toBe(409);
    expect(venueCount()).toBe(0);
    expect(rawDb.prepare("SELECT COUNT(*) AS n FROM events").get().n).toBe(0);
  });

  it("still creates a genuinely new venue, with an ink and a trimmed, single-spaced name", async () => {
    rawDb.prepare("INSERT INTO venues (name) VALUES (?)").run("The Iron Horse");
    const payload = {
      event: { name: "Test Fest", date: futureDate(), slug: "test-fest" },
      venues: [{ name: "  Brand   New Room  ", address: "1 New St" }],
      bands: [{ name: "Band One", venueIndex: 0, startTime: "20:00", endTime: "21:00" }],
    };
    const res = await wizardHandler.onRequestPost({ request: makeRequest(payload), env });
    expect(res.status).toBe(201);
    expect(venueCount()).toBe(2);
    const created = rawDb.prepare("SELECT name, ink_color FROM venues WHERE id = 2").get();
    expect(created.name).toBe("Brand New Room");
    expect(STAMP_INKS).toContain(created.ink_color);
  });
});
