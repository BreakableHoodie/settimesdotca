#!/usr/bin/env node
// Fails the build when the JavaScript a first visit downloads passes its gzip
// budget (#1499). Vite's chunkSizeWarningLimit only warns; this is the
// enforcing half.
//
// It measures INITIAL JS: the module script dist/index.html loads plus every
// module it preloads, because every page (home, band, event, venue, recap)
// pays for all of them. Until 2026-12-14 it measured the entry chunk alone,
// which was only right while Vite left shared code in separate preloaded
// chunks. Vite 8.4 (#1574) folded those chunks into the entry: the entry grew
// from 121,222 to 140,284 B while initial JS FELL from 142,656 B in 8 files to
// 140,330 B in 1, and the old check failed a build that had got smaller.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import path from "node:path";

// Measured 2026-12-14: 140,330 bytes of initial JS with gzipSync level 9.
// Budget is about 10% above that, the same headroom the entry budget had.
// A size is deterministic, unlike a Lighthouse score, so a local measurement
// is valid.
export const INITIAL_JS_GZIP_BUDGET_BYTES = 154_000;

/** The entry module script and every JS module dist/index.html preloads, in order, without duplicates. */
export function initialJsPaths(distDir) {
  const html = readFileSync(path.join(distDir, "index.html"), "utf8");
  const entry = /<script[^>]*type="module"[^>]*src="([^"]+)"/.exec(html);
  if (!entry) throw new Error(`no module <script src> in ${distDir}/index.html`);
  const preloads = [...html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="([^"]+\.js)"/g)].map((m) => m[1]);
  return [...new Set([entry[1], ...preloads])].map((src) => path.join(distDir, src.replace(/^\//, "")));
}

export function initialJsGzipBytes(distDir) {
  return initialJsPaths(distDir).reduce((total, file) => total + gzipSync(readFileSync(file), { level: 9 }).length, 0);
}

/** Returns { ok, bytes, budget, files }; throws when index.html names no module script or a file is missing. */
export function checkInitialJsBudget(distDir, budget = INITIAL_JS_GZIP_BUDGET_BYTES) {
  const files = initialJsPaths(distDir);
  const bytes = initialJsGzipBytes(distDir);
  return { ok: bytes <= budget, bytes, budget, files };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = process.argv[2] ?? fileURLToPath(new URL("../frontend/dist", import.meta.url));
  let result;
  try {
    result = checkInitialJsBudget(dist);
  } catch (err) {
    console.error(`x bundle-size check could not run: ${err.message}`);
    process.exit(1);
  }
  const { ok, bytes, budget, files } = result;
  console.log(`initial JS (${files.length} file(s)): ${bytes} B gzip (budget ${budget})`);
  if (!ok) {
    console.error(
      `x initial JS is ${bytes - budget} B over its gzip budget. Trim it or raise the budget deliberately in scripts/check-bundle-size.mjs.`,
    );
    process.exit(1);
  }
}
