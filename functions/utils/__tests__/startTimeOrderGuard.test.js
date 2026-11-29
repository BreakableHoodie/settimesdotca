import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { afterMidnightLastSql, compareStartTimesAfterMidnightLast } from "../eventDay.js";

// Durable guard (#1537): a bare `ORDER BY ... p.start_time` sorts a 00:30 set
// ahead of 21:00. Every ORDER BY on start_time in functions/ must carry
// afterMidnightLastSql() (eventDay.js, which owns the threshold), so the next
// query written copy-paste style cannot reintroduce the bug class.
const FUNCTIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Exempt by name, with the reason: ical.js orders rows only for output
// stability; every VEVENT carries an explicit DTSTART (after-midnight sets on
// the next calendar day), so no consumer relies on this order for correctness.
const EXEMPT = new Set(["api/feeds/ical.js"]);

const ORDER_BY_START_TIME = /ORDER BY\b[^`]*\bstart_time\b/;

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : walk(full);
    return /\.(js|ts)$/.test(entry.name) ? [full] : [];
  });
}

describe("start_time ORDER BY clauses are after-midnight aware (#1537)", () => {
  it("every ORDER BY on start_time in functions/ sorts by night, then afterMidnightLastSql()", () => {
    const offenders = [];
    for (const file of walk(FUNCTIONS_DIR)) {
      const rel = path.relative(FUNCTIONS_DIR, file).split(path.sep).join("/");
      if (EXEMPT.has(rel) || rel === "utils/eventDay.js") continue;
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          // The threshold key alone orders one night correctly, but across a
          // multi-day event it sorts night 2's 21:00 ahead of night 1's 00:30;
          // the festival night (performance_date) must come first.
          if (
            ORDER_BY_START_TIME.test(line) &&
            !(line.includes("afterMidnightLastSql(") && line.includes("performance_date"))
          ) {
            offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });

  it("the scan's own pattern still matches the shape it hunts", () => {
    expect(ORDER_BY_START_TIME.test("      ORDER BY e.date DESC, p.start_time, v.name")).toBe(true);
  });
});

describe("afterMidnightLastSql / compareStartTimesAfterMidnightLast", () => {
  it("builds the CASE from the threshold constant", () => {
    expect(afterMidnightLastSql()).toBe("CASE WHEN p.start_time < '06:00' THEN 1 ELSE 0 END");
    expect(afterMidnightLastSql("x.t")).toContain("x.t <");
  });

  it("sorts evening, then after-midnight, then missing", () => {
    const times = ["00:30", null, "21:00", "05:59", "06:00", "23:50"];
    expect([...times].sort(compareStartTimesAfterMidnightLast)).toEqual([
      "06:00",
      "21:00",
      "23:50",
      "00:30",
      "05:59",
      null,
    ]);
  });
});

describe("compareStartTimesAfterMidnightLast treats an empty start as missing (#1541 review)", () => {
  it('sorts "" last, after an after-midnight start', async () => {
    const { compareStartTimesAfterMidnightLast } = await import("../eventDay.js");
    expect(["", "00:30", "21:00"].sort(compareStartTimesAfterMidnightLast)).toEqual(["21:00", "00:30", ""]);
  });
});
