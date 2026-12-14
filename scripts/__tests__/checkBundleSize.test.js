import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { checkInitialJsBudget, initialJsGzipBytes, INITIAL_JS_GZIP_BUDGET_BYTES } from "../check-bundle-size.mjs";

const SCRIPT = fileURLToPath(new URL("../check-bundle-size.mjs", import.meta.url));
let dist;

beforeAll(() => {
  dist = mkdtempSync(path.join(tmpdir(), "bundle-size-"));
  mkdirSync(path.join(dist, "assets"));
  writeFileSync(
    // nosemgrep: unknown-value-with-script-tag -- fixture HTML written to a mkdtemp directory; nothing serves it
    path.join(dist, "index.html"),
    '<script>x</script><script type="module" crossorigin src="/assets/index-abc.js"></script>' +
      '<link rel="modulepreload" crossorigin href="/assets/shared-def.js">' +
      '<link rel="modulepreload" crossorigin href="/assets/index-abc.js">' +
      '<link rel="stylesheet" href="/assets/index.css">',
  );
  // Incompressible bytes, so the gzip size is well above zero and known.
  writeFileSync(path.join(dist, "assets", "index-abc.js"), randomBytes(5000));
  writeFileSync(path.join(dist, "assets", "shared-def.js"), randomBytes(3000));
  writeFileSync(path.join(dist, "assets", "other.js"), randomBytes(900000));
});
afterAll(() => rmSync(dist, { recursive: true, force: true }));

describe("check-bundle-size (#1499)", () => {
  it("measures the entry plus every module index.html preloads, not the biggest file", () => {
    // 5,000 + 3,000 incompressible bytes: the entry counted once although it is
    // also preloaded, the preloaded chunk counted, the unreferenced 900 kB not.
    const bytes = initialJsGzipBytes(dist);
    expect(bytes).toBeGreaterThan(7900);
    expect(bytes).toBeLessThan(8300);
  });

  it("counts a shared chunk the same whether Vite preloads it or folds it into the entry (#1574)", () => {
    const split = mkdtempSync(path.join(tmpdir(), "bundle-size-split-"));
    const folded = mkdtempSync(path.join(tmpdir(), "bundle-size-folded-"));
    try {
      const shared = randomBytes(4000);
      const own = randomBytes(2000);
      mkdirSync(path.join(split, "assets"));
      writeFileSync(
        // nosemgrep: unknown-value-with-script-tag -- fixture HTML written to a mkdtemp directory; nothing serves it
        path.join(split, "index.html"),
        '<script type="module" src="/assets/e.js"></script><link rel="modulepreload" href="/assets/s.js">',
      );
      writeFileSync(path.join(split, "assets", "e.js"), own);
      writeFileSync(path.join(split, "assets", "s.js"), shared);
      mkdirSync(path.join(folded, "assets"));
      // nosemgrep: unknown-value-with-script-tag -- fixture HTML written to a mkdtemp directory; nothing serves it
      writeFileSync(path.join(folded, "index.html"), '<script type="module" src="/assets/e.js"></script>');
      writeFileSync(path.join(folded, "assets", "e.js"), Buffer.concat([own, shared]));
      expect(Math.abs(initialJsGzipBytes(split) - initialJsGzipBytes(folded))).toBeLessThan(100);
    } finally {
      rmSync(split, { recursive: true, force: true });
      rmSync(folded, { recursive: true, force: true });
    }
  });

  it("passes at the measured size and fails once the budget is below it", () => {
    const bytes = initialJsGzipBytes(dist);
    expect(checkInitialJsBudget(dist, bytes).ok).toBe(true);
    expect(checkInitialJsBudget(dist, bytes - 1).ok).toBe(false);
  });

  it("the CLI exits 1 on bloated initial JS", () => {
    const bloated = mkdtempSync(path.join(tmpdir(), "bundle-size-big-"));
    try {
      mkdirSync(path.join(bloated, "assets"));
      // nosemgrep: unknown-value-with-script-tag -- fixture HTML written to a mkdtemp directory; nothing serves it
      writeFileSync(path.join(bloated, "index.html"), '<script type="module" src="/assets/e.js"></script>');
      writeFileSync(path.join(bloated, "assets", "e.js"), randomBytes(INITIAL_JS_GZIP_BUDGET_BYTES + 5000));
      const r = spawnSync("node", [SCRIPT, bloated], { encoding: "utf8" });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("over its gzip budget");
    } finally {
      rmSync(bloated, { recursive: true, force: true });
    }
  });

  it("fails (not skips) when index.html names no module script", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "bundle-size-none-"));
    try {
      writeFileSync(path.join(empty, "index.html"), "<html></html>");
      const r = spawnSync("node", [SCRIPT, empty], { encoding: "utf8" });
      expect(r.status).toBe(1);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it("the real budget leaves the 2026-12-14 measurement (140,330 B) inside it", () => {
    expect(INITIAL_JS_GZIP_BUDGET_BYTES).toBeGreaterThan(140_330);
  });
});
