// Guard (#1581): the site-wide _headers rule pins COOP and CORP, and leaves
// COEP out on purpose. ZAP's 90004 plugin reports all three under one id and
// a rules file can only ignore a whole id, so 90004 is IGNOREd in
// .zap/rules.tsv for the deliberate COEP gap; this test is what still catches
// a COOP or CORP regression, and an accidental `require-corp` (which would
// block every band photo, served from another origin).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HEADERS = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "..", "..", "frontend", "public", "_headers"),
  "utf8",
);

function ruleHeaders(path) {
  const block = HEADERS.split(/\n(?=\S)/).find((b) => b.startsWith(`${path}\n`));
  const headers = new Map();
  for (const line of block.split("\n").slice(1)) {
    const match = line.match(/^\s+([A-Za-z-]+):\s*(.+)$/);
    if (match) headers.set(match[1].toLowerCase(), match[2].trim());
  }
  return headers;
}

describe("_headers cross-origin policies (#1581)", () => {
  const site = ruleHeaders("/*");

  it("isolates the site's browsing context and resources", () => {
    expect(site.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(site.get("cross-origin-resource-policy")).toBe("same-origin");
  });

  it("sets no Cross-Origin-Embedder-Policy, which would block cross-origin band photos", () => {
    expect(site.has("cross-origin-embedder-policy")).toBe(false);
  });
});
