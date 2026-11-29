import { describe, expect, it } from "vitest";
import { normalizeVenueName, venueNameKey } from "../venueName.js";

describe("venue name normalisation (#1538)", () => {
  it("trims and collapses internal whitespace", () => {
    expect(normalizeVenueName("  Stage \t 86  ")).toBe("Stage 86");
  });
  it("keys are case-insensitive beyond ASCII", () => {
    expect(venueNameKey("Foufounes ÉLECTRIQUES")).toBe(venueNameKey("foufounes  électriques "));
  });
  it("different names stay different", () => {
    expect(venueNameKey("Stage 86")).not.toBe(venueNameKey("Stage 68"));
  });
});
