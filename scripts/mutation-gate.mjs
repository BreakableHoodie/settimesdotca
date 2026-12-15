#!/usr/bin/env node
/**
 * mutation-gate — converts prose invariants into executable proof.
 *
 * Why this exists
 * ----------------
 * This repo has a documented, recurring "vacuous test" defect class: tests
 * that pass against BOTH the correct and the broken implementation. The
 * worst instance (docs/field-notes/testing-gates.md): deleting
 * `AND verified = 1` from either band-announcement recipient query left all
 * 1,169 backend tests green, because ten test files all seeded
 * `verified = 1` — no fixture could distinguish a gated query from an
 * ungated one.
 *
 * CLAUDE.md documents many invariants in prose and asks contributors to
 * "verify by mutation" by hand. Nothing enforced that, so it decayed. This
 * script automates it: for each documented invariant, it applies the exact
 * one-line source mutation that would break it, runs the named test file(s),
 * and requires them to go RED. A mutation that does not go red is a real
 * vacuous-test gap — reported loudly, not swallowed.
 *
 * Scope: `functions/` by default, `frontend/` with `stack: "frontend"`. A
 * frontend entry's `file` and `tests` are relative to `frontend/`, and vitest
 * is launched from there, so the frontend's own config (jsdom, resolution,
 * `include`) applies unchanged. Everything else (find-exactly-once, require
 * red, verified restore, dirty-tree refusal, KNOWN_SURVIVING) is the same
 * engine and the same table, not a second script (#1416).
 *
 * Algorithm, per mutation:
 *   1. Read the target file.
 *   2. Assert `find` occurs EXACTLY ONCE. Zero occurrences or more than one
 *      is a GATE FAILURE, not a skip — patterns drift as code changes, and a
 *      gate whose patterns silently no-op reports all-green while testing
 *      nothing (see: `lint-md` missing from `.PHONY`, Makefile history).
 *   3. Write the mutated content.
 *   4. Run ONLY the listed test file(s) via `npx vitest run <files>`.
 *   5. Expect a NON-ZERO exit code. Zero (tests still pass against the
 *      broken code) is a SURVIVING MUTANT — a real vacuous-test finding,
 *      reported loudly with the invariant, file, and tests named.
 *   6. Restore the original content in a `finally`, then verify the restore
 *      both in-process (byte comparison) and via `git diff --quiet`. A
 *      restore that fails to verify exits non-zero immediately with a loud,
 *      specific message — leaving a mutated source file on disk silently is
 *      worse than any test failure this script could report.
 *
 * Refuses to run at all on a dirty working tree (scoped to the files this
 * table touches): the gate cannot tell its own mutation apart from a real
 * edit already in progress, and a crash mid-run could then destroy it.
 *
 * Usage
 * -----
 *   node scripts/mutation-gate.mjs
 *   make mutation-gate
 *
 * Exit codes:
 *   0  every mutation was caught (or is a documented KNOWN_SURVIVING gap)
 *   1  a gate failure (pattern drift), a genuine surviving mutant, or a
 *      restore that failed to verify
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.join(__dirname, "..");

// ============================================================================
// The mutation table — one entry per documented invariant.
//
// `find` MUST be unique within `file` (verified at run time, not just when
// this table was written — code drifts). `replace` is the exact one-line (or
// small) mutation that breaks the invariant. `tests` is the minimal set of
// test files that should go red.
//
// Every `find` string below was verified unique in its file at the time this
// table was written (2026-08-31) via a byte-exact `indexOf` scan, not `grep`
// (grep's own regex metacharacters would misreport strings containing `(`,
// `.`, `?`, all of which appear below).
// ============================================================================

/** @typedef {{ id: string, invariant: string, file: string, find: string, replace: string, tests: string[], stack?: "frontend" }} Mutation
 * `stack: "frontend"` makes `file` and `tests` relative to `frontend/` and runs vitest from there. */

/** @type {Mutation[]} */
export const MUTATIONS = [
  {
    id: "jsonld-after-midnight-stays-on-festival-night",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' — performance_date is the festival night; a 00:35 set stays in that night's subEvent",
    file: "functions/event/[slug].js",
    find: "  const day = row.performance_date || event.date;\n  return festivalDays.includes(day) ? day : event.date;",
    replace:
      "  const day = (startHour(row.start_time) ?? 9) < 6 ? festivalDays[0] : row.performance_date || event.date;\n  return festivalDays.includes(day) ? day : event.date;",
    tests: ["functions/event/__tests__/slug.test.js"],
  },
  {
    id: "jsonld-after-midnight-end-is-next-calendar-day",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' — an end that wraps past midnight is on the next calendar day (23:50-00:20)",
    file: "functions/event/[slug].js",
    find: "        ? end < start\n          ? nextCalendarDay(startDate)\n          : startDate",
    replace: "        ? end < start\n          ? startDate\n          : startDate",
    tests: ["functions/event/__tests__/slug.test.js"],
  },
  {
    id: "jsonld-pre-0600-start-is-next-morning",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' — a festival-night time before 06:00 falls on the next calendar morning (05:00-07:00 ends the next day)",
    file: "functions/event/[slug].js",
    find: "  return Number(time.slice(0, 2)) < AFTER_MIDNIGHT_THRESHOLD_HOUR ? nextCalendarDay(night) : night;",
    replace: "  return night;",
    tests: ["functions/event/__tests__/slug.test.js"],
  },
  {
    id: "jsonld-unknown-final-end-omits-enddate",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' — an unknown end on the latest-starting set means no endDate, never an earlier set's end",
    file: "functions/event/[slug].js",
    find: "  if (lastStart && (!lastStartEndsKnown || lastStart > latestEnd.key)) return null;",
    replace: "  if (false) return null;",
    tests: ["functions/event/__tests__/slug.test.js"],
  },
  {
    id: "jsonld-utc-offset-from-the-time",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' — the UTC offset is the one at that wall-clock time, not the date's noon (spring-forward night)",
    file: "functions/event/[slug].js",
    find: "  return time ? `${date}T${time}:00${torontoUtcOffsetAt(date, time)}` : date;",
    replace: '  return time ? `${date}T${time}:00${torontoUtcOffsetAt(date, "12:00")}` : date;',
    tests: ["functions/event/__tests__/slug.test.js"],
  },
  {
    id: "jsonld-tied-latest-starts-all-need-an-end",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' — every set tied for the latest start needs a known end, independent of row order",
    file: "functions/event/[slug].js",
    find: "        lastStartEndsKnown = lastStartEndsKnown && Boolean(endKey);",
    replace: "        lastStartEndsKnown = lastStartEndsKnown;",
    tests: ["functions/event/__tests__/slug.test.js"],
  },
  {
    id: "jsonld-first-night-ignores-later-nights",
    invariant: "CLAUDE.md 'After-midnight band sorting' — the event's start is chosen from first-night sets only",
    file: "functions/event/[slug].js",
    find: "(row) => (row.performance_date || event.date) === event.date",
    replace: "(row) => true",
    tests: ["functions/event/__tests__/slug.test.js"],
  },
  {
    id: "catch-all-delegates-home",
    invariant:
      "CLAUDE.md 'SSR owns identity meta and JSON-LD' — the catch-all hands / to index.js, or the splat 404s the home page (#1446)",
    file: "functions/[[path]].js",
    find: '  if (path === "/") return serveHome(context);',
    replace: "  if (false) return serveHome(context);",
    tests: ["functions/__tests__/notFound.test.js"],
  },
  {
    id: "venue-db-error-serves-shell-not-404",
    invariant:
      "CLAUDE.md 'SSR owns identity meta and JSON-LD' — a transient D1 error serves the shell, never a 404 that would drop a real page (#1446)",
    file: "functions/venue/[id].js",
    find: '    console.error("SSR venue lookup failed:", id, err);\n    return env.ASSETS.fetch(request);',
    replace: '    console.error("SSR venue lookup failed:", id, err);\n    return serveNotFound(context);',
    tests: ["functions/__tests__/notFound.test.js"],
  },
  {
    id: "api-gate-is-case-insensitive",
    invariant:
      "CLAUDE.md 'Routes match case-insensitively; path checks must too' — /API/ is the API: the middleware gate uses the normalised path (#1446)",
    file: "functions/_middleware.js",
    find: "  if (!isApiRoute(request)) {",
    replace: '  if (!url.pathname.startsWith("/api/")) {',
    tests: ["functions/__tests__/middlewareApiCaseInsensitive.test.js"],
  },
  {
    id: "unknown-api-path-is-json-404",
    invariant:
      "CLAUDE.md 'SSR owns identity meta and JSON-LD' — an /api path no handler owns answers a JSON 404, not the SPA shell with 200 (#1491)",
    file: "functions/[[path]].js",
    find: "  if (isApiRoute(context.request)) {",
    replace: "  if (false) {",
    tests: ["functions/__tests__/notFound.test.js"],
  },
  {
    id: "band-missing-entity-is-404",
    invariant:
      "CLAUDE.md 'SSR owns identity meta and JSON-LD' — a band id that does not exist answers 404 with noindex, not a soft-404 200 shell (#1446)",
    file: "functions/band/[id].js",
    find: "  if (!band) return serveNotFound(context);",
    replace: "  if (!band) return env.ASSETS.fetch(request);",
    tests: ["functions/band/__tests__/id.slug-redirect.test.js"],
  },
  {
    id: "band-slug-empty-key-never-matches",
    invariant:
      "CLAUDE.md 'SSR owns identity meta and JSON-LD' — a punctuation-only slug never 301s to a row whose name also normalizes to empty",
    file: "functions/band/[id].js",
    find: "(name_normalized = ? AND ? <> '')",
    replace: "(name_normalized = ? AND (? <> '' OR 1))",
    tests: ["functions/band/__tests__/id.slug-redirect.test.js"],
  },
  {
    id: "band-slug-exact-name-fallback",
    invariant:
      "CLAUDE.md 'SSR owns identity meta and JSON-LD' — a band whose name normalizes to empty (\"!!!\") still resolves from its exact name, as the band API finds it",
    file: "functions/band/[id].js",
    find: 'OR LOWER(TRIM(name)) = LOWER(?)) AND ${publicRevealedPerformanceExistsSql("bp", "id", "band_profile_id")} LIMIT 1',
    replace:
      'OR (LOWER(TRIM(name)) = LOWER(?) AND 0)) AND ${publicRevealedPerformanceExistsSql("bp", "id", "band_profile_id")} LIMIT 1',
    tests: ["functions/band/__tests__/id.slug-redirect.test.js"],
  },
  {
    id: "catch-all-unknown-path-is-404",
    invariant:
      "CLAUDE.md 'SSR owns identity meta and JSON-LD' — an unknown top-level path answers 404 with noindex through the catch-all (#1446)",
    file: "functions/[[path]].js",
    find: "  return serveNotFound(context);",
    replace: "  return context.env.ASSETS.fetch(context.request);",
    tests: ["functions/__tests__/notFound.test.js"],
  },
  {
    id: "page-route-error-is-html-500",
    invariant:
      "CLAUDE.md 'SSR owns identity meta and JSON-LD' — a thrown error on a page route answers an HTML 500 with noindex, not raw JSON (#1446)",
    file: "functions/_middleware.js",
    find: "  if (isPage && wantsHtml) {",
    replace: "  if (false && isPage && wantsHtml) {",
    tests: ["functions/__tests__/middlewarePageError.test.js"],
  },
  {
    id: "case-insensitive-route-path-decisions",
    invariant:
      "CLAUDE.md 'Routes match case-insensitively; path checks must too' — path-based security decisions normalize Pages route paths before comparison",
    file: "functions/utils/routePath.js",
    find: "  const path = new URL(urlOrRequest?.url ?? urlOrRequest).pathname.toLowerCase();",
    replace: "  const path = new URL(urlOrRequest?.url ?? urlOrRequest).pathname;",
    tests: ["functions/api/admin/__tests__/api-key-auth.test.js", "functions/utils/__tests__/rateLimit.test.js"],
  },
  {
    id: "route-path-strips-trailing-slash",
    invariant:
      "CLAUDE.md 'Routes match case-insensitively; path checks must too' — /foo/ routes like /foo, so a trailing slash must not escape a path-based limit",
    file: "functions/utils/routePath.js",
    find: "  return trimTrailingSlashes(path);",
    replace: "  return path;",
    tests: ["functions/utils/__tests__/rateLimit.test.js", "functions/utils/__tests__/csrf.test.js"],
  },
  {
    id: "api-keys-identity-management-read-only",
    invariant:
      "CLAUDE.md 'API keys' — identity-management resources are readable by keys but key mutations cannot create or change identities",
    file: "functions/api/admin/_middleware.js",
    find: '    if (matchesPrefix([path, ...keyPaths], KEY_READ_ONLY_PREFIXES, true) && !["GET", "HEAD"].includes(request.method)) {',
    replace: "    if (false) {",
    tests: ["functions/api/admin/__tests__/api-key-auth.test.js"],
  },
  {
    id: "api-key-denylist-non-canonical-paths",
    invariant:
      "CLAUDE.md 'API keys' — the key denylist is checked against every normalised spelling of the path, so %69nvite-codes, //users and bands%2f..%2fapi-keys are refused, not left to the router (#1327)",
    file: "functions/api/admin/_middleware.js",
    find: "    if (!keyPaths || matchesPrefix([path, ...keyPaths], KEY_FORBIDDEN_PREFIXES, true)) {",
    replace: "    if (matchesPrefix([path], KEY_FORBIDDEN_PREFIXES, true)) {",
    tests: ["functions/api/admin/__tests__/api-key-auth.test.js"],
  },
  {
    id: "api-key-maintenance-denied",
    invariant:
      "CLAUDE.md 'API keys (#744)', request path — /api/admin/maintenance/ (retention and session cleanups) is session-only at every key role (#1331)",
    file: "functions/api/admin/_middleware.js",
    find: '  "/api/admin/maintenance",',
    replace: "",
    tests: [
      "functions/api/admin/__tests__/api-key-auth.test.js",
      "functions/api/admin/__tests__/apiKeySelfService.test.js",
    ],
  },
  {
    id: "api-key-audit-log-denied",
    invariant:
      "CLAUDE.md 'API keys (#744)', request path — /api/admin/audit-log (every user's IP, api_key.request rows) is session-only at every key role (#1331)",
    file: "functions/api/admin/_middleware.js",
    find: '  "/api/admin/audit-log",',
    replace: "",
    tests: ["functions/api/admin/__tests__/api-key-auth.test.js"],
  },
  {
    id: "api-key-reachability-scan-users-read-only",
    invariant:
      "CLAUDE.md 'API keys (#744)', request path — the behavioural scan fails when a route that writes an account or credential table is key-reachable (#1331); here /api-keys loses its mutation refusal",
    file: "functions/api/admin/_middleware.js",
    find: 'const KEY_READ_ONLY_PREFIXES = ["/api/admin/users", "/api/admin/api-keys"];',
    replace: 'const KEY_READ_ONLY_PREFIXES = ["/api/admin/users"];',
    tests: ["functions/api/admin/__tests__/apiKeySelfService.test.js"],
  },
  {
    id: "schedule-builds-hash-session",
    invariant:
      "CLAUDE.md 'Schedule builds are per-event pseudonyms, anonymised 30 days after the event (#1245)' — schedule builds never persist the raw schedule session id",
    file: "functions/api/schedule/build.js",
    find: ").bind(eventId, performanceId, visitorHash),",
    replace: ").bind(eventId, performanceId, userSession),",
    tests: ["functions/api/schedule/__tests__/build.test.js"],
  },
  {
    id: "share-visitor-code-is-keyed",
    invariant:
      "CLAUDE.md 'Metrics & Analytics' — share-link visitor codes use keyed HMAC rather than a reversible plain hash",
    file: "functions/utils/visitorDedupe.js",
    find: '  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(material));',
    replace: '  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));',
    tests: ["functions/utils/__tests__/visitorDedupe.test.js"],
  },
  {
    id: "share-visitor-code-derives-purpose-key",
    invariant:
      "CLAUDE.md 'Metrics & Analytics' — share-link visitor codes use an HKDF-derived key rather than the raw CSRF_SECRET",
    file: "functions/utils/visitorDedupe.js",
    find: "  const key = await getDerivedKey(secret);",
    replace:
      '  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);',
    tests: ["functions/utils/__tests__/visitorDedupe.test.js"],
  },
  {
    id: "share-visitor-code-missing-secret-no-fallback",
    invariant:
      "CLAUDE.md 'Metrics & Analytics' — a missing CSRF_SECRET records no share-link visitor code rather than falling back to an unkeyed value",
    file: "functions/utils/visitorDedupe.js",
    find: '  if (typeof secret !== "string" || secret.length === 0) return undefined;',
    replace: '  if (typeof secret !== "string" || secret.length === 0) return "unkeyed";',
    tests: ["functions/utils/__tests__/visitorDedupe.test.js", "functions/api/schedule/__tests__/share-get.test.js"],
  },
  {
    id: "schedule-builds-retention-window",
    invariant:
      "CLAUDE.md 'Schedule builds are per-event pseudonyms, anonymised 30 days after the event (#1245)' — recent events remain pseudonymous until 30 days after conclusion",
    file: "functions/scheduled/anonymize-schedule-builds.js",
    find: "export const SCHEDULE_BUILD_ANONYMIZATION_DAYS = 30;",
    replace: "export const SCHEDULE_BUILD_ANONYMIZATION_DAYS = 0;",
    tests: ["functions/scheduled/__tests__/anonymize-schedule-builds.test.js"],
  },
  {
    id: "schedule-builds-anonymiser-per-event-isolation",
    invariant:
      "CLAUDE.md 'Schedule builds are per-event pseudonyms, anonymised 30 days after the event (#1245)' — one failing event must not stop anonymisation of the rest",
    file: "functions/scheduled/anonymize-schedule-builds.js",
    find: 'console.error("[scheduled] Failed to anonymise schedule builds for event", event.id, error);',
    replace: "throw error;",
    tests: ["functions/scheduled/__tests__/anonymize-schedule-builds.test.js"],
  },
  {
    id: "schedule-builds-anonymiser-label-collision-guard",
    invariant:
      "CLAUDE.md 'Schedule builds are per-event pseudonyms, anonymised 30 days after the event (#1245)' — a label already in use is never reused for a different builder",
    file: "functions/scheduled/anonymize-schedule-builds.js",
    find: "AND NOT EXISTS (SELECT 1 FROM schedule_builds WHERE event_id = ? AND visitor_hash = ?)`,",
    replace: "AND NOT EXISTS (SELECT 1 WHERE 0 AND ? IS ?)`,",
    tests: ["functions/scheduled/__tests__/anonymize-schedule-builds.test.js"],
  },
  {
    id: "sitemap-upcoming-event-priority",
    invariant:
      "CLAUDE.md 'The sitemap is the event-discovery signal — spend it (#1158)' — an upcoming event outranks a concluded one",
    file: "functions/sitemap.xml.js",
    // Mutates ONLY the upcoming branch. Flattening both to a single value was
    // a weaker test: it was caught by the ordering assertion alone, so it never
    // exercised the case that actually erodes the signal -- quietly demoting
    // the live event a notch while leaving the concluded one alone.
    find: '<priority>${upcoming ? "1.0" : "0.5"}</priority>',
    replace: '<priority>${upcoming ? "0.9" : "0.5"}</priority>',
    tests: ["functions/__tests__/sitemap.test.js"],
  },
  {
    id: "sitemap-band-lastmod-ignores-stats-stamped-updated-at",
    invariant:
      "CLAUDE.md 'The sitemap is the event-discovery signal — spend it (#1158)' — a band's lastmod never reads band_profiles.updated_at, which the daily stats job stamps on every row",
    file: "functions/sitemap.xml.js",
    find: "COALESCE(bp.created_at, '')",
    replace: "COALESCE(bp.updated_at, bp.created_at, '')",
    tests: ["functions/__tests__/sitemap.test.js"],
  },
  {
    id: "sitemap-upcoming-event-changefreq",
    invariant:
      "CLAUDE.md 'The sitemap is the event-discovery signal — spend it (#1158)' — an upcoming event is crawled daily, not weekly",
    file: "functions/sitemap.xml.js",
    find: '<changefreq>${upcoming ? "daily" : "monthly"}</changefreq>',
    replace: '<changefreq>${upcoming ? "weekly" : "monthly"}</changefreq>',
    tests: ["functions/__tests__/sitemap.test.js"],
  },
  {
    id: "resend-reused-key-never-counts-as-delivered",
    invariant:
      "CLAUDE.md 'Email is account mail only' — a reused Resend idempotency key cannot prove a send, so it must never count as delivered",
    file: "functions/utils/email.js",
    find: 'return { delivered: false, reason: "idempotency_payload_mismatch" };',
    replace: "return { delivered: true };",
    tests: ["functions/utils/__tests__/email.test.js"],
  },
  {
    id: "recipient-cap-resend-activation",
    invariant:
      "CLAUDE.md 'Public senders cap emails per recipient' — POST /api/auth/resend-activation checks the per-address allowance before rotating the token",
    file: "functions/api/auth/resend-activation.js",
    find: "const cap = await allowEmailToRecipient(DB, email);",
    replace: "const cap = { allowed: true };",
    tests: ["functions/utils/__tests__/recipientEmailCap.test.js"],
  },
  {
    id: "recipient-cap-retention-like-swap",
    invariant:
      "CLAUDE.md 'Public senders cap emails per recipient' — the retention prune treats email-recipient keys and ordinary keys by different predicates (LIKE vs NOT LIKE)",
    file: "functions/api/admin/maintenance/retention.js",
    find: "key NOT LIKE '${RECIPIENT_KEY_PREFIX}%' AND",
    replace: "key LIKE '${RECIPIENT_KEY_PREFIX}%' AND",
    tests: ["functions/utils/__tests__/recipientEmailCap.test.js"],
  },
  {
    id: "recipient-cap-key-hashed",
    invariant:
      "CLAUDE.md 'Public senders cap emails per recipient' — the rate_limits key is a digest of the address, never the raw address",
    file: "functions/utils/recipientEmailCap.js",
    find: "`${RECIPIENT_KEY_PREFIX}${hash}`",
    replace: "`${RECIPIENT_KEY_PREFIX}${String(email).trim().toLowerCase()}`",
    tests: ["functions/utils/__tests__/recipientEmailCap.test.js"],
  },
  {
    id: "recipient-cap-counter-outlives-prune",
    invariant:
      "CLAUDE.md 'Public senders cap emails per recipient' — the retention job keeps a recipient counter for its whole 24 h window, or the cap resets itself",
    file: "functions/utils/recipientEmailCap.js",
    find: "RECIPIENT_EMAIL_WINDOW_SECONDS + 60 * 60;",
    replace: "1800;",
    tests: ["functions/utils/__tests__/recipientEmailCap.test.js"],
  },
  {
    id: "after-midnight-threshold-server",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' — AFTER_MIDNIGHT_THRESHOLD_HOUR is 6 (server canonical home); sets before this hour belong to the previous festival day",
    file: "functions/utils/eventDay.js",
    find: "AFTER_MIDNIGHT_THRESHOLD_HOUR = 6",
    replace: "AFTER_MIDNIGHT_THRESHOLD_HOUR = 0",
    tests: ["functions/utils/__tests__/eventDay.test.js"],
  },
  {
    id: "archive-race-predicate",
    invariant:
      "CLAUDE.md 'Public event visibility' — archiving carries `AND status IN ('draft','published')` so a concurrent archive between read and write cannot be silently overwritten (archive.js)",
    file: "functions/api/admin/events/[id]/archive.js",
    find: "AND status IN ('draft', 'published')",
    replace: "",
    tests: ["functions/api/admin/events/__tests__/events.test.js"],
  },
  {
    id: "patch-race-predicate-dynamic",
    invariant:
      "CLAUDE.md 'Public event visibility' — PATCH's status guard is built dynamically (statusGuardSql), so it is the site a `SET status` grep misses; it must still carry the concurrent-archive predicate",
    file: "functions/api/admin/events/[id].js",
    // A JS ternary, not SQL inside a template literal — the other three sites
    // are raw SQL, so this find string is a different shape by necessity. It is
    // also the site CLAUDE.md warns is invisible to the obvious grep, which is
    // exactly why leaving it unpinned was the wrong two-of-four to have.
    find: "const statusGuardSql = patchesStatus ? \" AND status IN ('draft', 'published')\" : \"\";",
    replace: 'const statusGuardSql = "";',
    tests: ["functions/api/admin/events/__tests__/events.test.js"],
  },
  {
    id: "put-toggle-race-predicate",
    invariant:
      "CLAUDE.md 'Public event visibility' — the PUT publish-toggle carries the same concurrent-archive predicate as archive.js and publish.js",
    file: "functions/api/admin/events/[id].js",
    find: "WHERE id = ? AND status IN ('draft', 'published')",
    replace: "WHERE id = ?",
    tests: ["functions/api/admin/events/__tests__/events.test.js"],
  },
  {
    id: "publish-race-predicate",
    invariant: "CLAUDE.md 'Public event visibility' — same race predicate on the publish route (POST .../publish)",
    file: "functions/api/admin/events/[id]/publish.js",
    find: "AND status IN ('draft', 'published')",
    replace: "",
    tests: ["functions/api/admin/events/__tests__/events.test.js"],
  },
  {
    id: "reset-password-session-invalidation",
    invariant:
      "CLAUDE.md 'Security Notes' — session invalidation on password reset: lucia.invalidateUserSessions equivalent must actually clear every session for that user",
    file: "functions/api/auth/reset-password-complete.js",
    find: "DELETE FROM lucia_sessions WHERE user_id = ? AND ${tokenStillUnused}`",
    replace: "DELETE FROM lucia_sessions WHERE user_id = ? AND 0 AND ${tokenStillUnused}`",
    tests: ["functions/api/auth/__tests__/reset-password-complete.test.js"],
  },
  {
    id: "api-key-role-never-creator",
    invariant:
      "CLAUDE.md 'API keys' — context.data.user.role is the KEY's role, never its creator's; getting this backwards makes every key an admin key",
    file: "functions/api/admin/_middleware.js",
    find: "email: key.creator_email ?? null,\n        role: key.role,",
    replace: 'email: key.creator_email ?? null,\n        role: "admin",',
    tests: ["functions/api/admin/__tests__/api-key-auth.test.js"],
  },
  {
    id: "verify-api-key-active-user",
    invariant:
      "CLAUDE.md 'API keys' — verifyApiKey's INNER JOIN requires the creator's users.is_active = 1, a backstop for a deactivation path that forgets to revoke keys explicitly",
    file: "functions/utils/apiKeys.js",
    find: "WHERE k.key_hash = ? AND u.is_active = 1",
    replace: "WHERE k.key_hash = ?",
    tests: ["functions/api/admin/api-keys/__tests__/api-keys.test.js"],
  },
  {
    id: "activation-signup-stores-hash",
    invariant:
      "CLAUDE.md 'Activation tokens are stored hashed' \u2014 signup stores the digest, never the token in the emailed link (#1482)",
    file: "functions/api/admin/auth/signup.js",
    find: "        activationTokenHash,\n        activationExpires,",
    replace: "        activationToken,\n        activationExpires,",
    tests: ["functions/api/admin/auth/__tests__/signup.test.js"],
  },
  {
    id: "activation-resend-stores-hash",
    invariant:
      "CLAUDE.md 'Activation tokens are stored hashed' \u2014 resend-activation stores the digest, never the emailed token (#1482)",
    file: "functions/api/auth/resend-activation.js",
    find: ".bind(activationTokenHash, activationExpires, user.id)",
    replace: ".bind(activationToken, activationExpires, user.id)",
    tests: ["functions/api/auth/__tests__/activate.test.js"],
  },
  {
    id: "activation-lookup-binds-hash",
    invariant:
      "CLAUDE.md 'Activation tokens are stored hashed' \u2014 activate hashes the submitted token before the lookup, so the stored value is never redeemable (#1482)",
    file: "functions/api/auth/activate.js",
    find: "      .bind(tokenHash)\n      .first();",
    replace: "      .bind(token)\n      .first();",
    tests: ["functions/api/auth/__tests__/activate.test.js"],
  },
  {
    id: "activation-null-expiry-fails-closed-js",
    invariant:
      "CLAUDE.md 'Activation tokens are stored hashed' \u2014 a token with no expiry is refused, not treated as never expiring (#1482)",
    file: "functions/api/auth/activate.js",
    find: "    if (!expiresAt || expiresAt < new Date()) {",
    replace: "    if (user.activation_token_expires_at && (!expiresAt || expiresAt < new Date())) {",
    tests: ["functions/api/auth/__tests__/activate.test.js"],
  },
  {
    id: "activation-null-expiry-fails-closed-sql",
    invariant:
      "CLAUDE.md 'Activation tokens are stored hashed' \u2014 the claim UPDATE refuses a NULL expiry too, independent of the JS check (#1482)",
    file: "functions/api/auth/activate.js",
    find: "        AND datetime(activation_token_expires_at) >= datetime('now')",
    replace:
      "        AND (activation_token_expires_at IS NULL OR datetime(activation_token_expires_at) >= datetime('now'))",
    tests: ["functions/api/auth/__tests__/activate.test.js"],
  },
  {
    id: "activation-claim-refuses-deactivated",
    invariant:
      "CLAUDE.md 'Activation tokens are stored hashed' \u2014 the claim UPDATE refuses a deactivated invitee even when the lookup passed (#1482)",
    file: "functions/api/auth/activate.js",
    find: "        AND is_active = 0\n        AND deactivated_at IS NULL\n",
    replace: "        AND is_active = 0\n",
    tests: ["functions/api/auth/__tests__/activate.test.js"],
  },
  {
    id: "resend-refuses-deactivated",
    invariant:
      "CLAUDE.md 'Activation tokens are stored hashed' \u2014 resend-activation mints no token and sends no email for a deactivated invitee (#1482)",
    file: "functions/api/auth/resend-activation.js",
    find: "    if (user.deactivated_at) {",
    replace: "    if (false) {",
    tests: ["functions/api/auth/__tests__/resend-activation.test.js"],
  },
  {
    id: "resend-token-write-pinned-to-read-state",
    invariant:
      "CLAUDE.md 'Activation tokens are stored hashed' \u2014 resend-activation's token UPDATE is pinned to the state it read, so a concurrent deactivate stores nothing (#1482)",
    file: "functions/api/auth/resend-activation.js",
    find: "        AND deactivated_at IS NULL\n    `,",
    replace: "    `,",
    tests: ["functions/api/auth/__tests__/resend-activation.test.js"],
  },
  {
    id: "resend-no-email-when-write-not-applied",
    invariant:
      "CLAUDE.md 'Activation tokens are stored hashed' \u2014 resend-activation sends no email when its token write matched no row (#1482)",
    file: "functions/api/auth/resend-activation.js",
    find: "    if (writeResult?.meta?.changes === 0) {",
    replace: "    if (false) {",
    tests: ["functions/api/auth/__tests__/resend-activation.test.js"],
  },
  {
    id: "toggle-refuses-pending-invitee",
    invariant:
      "CLAUDE.md 'Activation tokens are stored hashed' \u2014 toggle-status refuses a never-activated invitee instead of activating them without the emailed link (#1482)",
    file: "functions/api/admin/users/[id]/toggle-status.js",
    find: "    if (Number(targetUser.is_active) === 0 && !targetUser.activated_at) {",
    replace: "    if (false) {",
    tests: ["functions/api/admin/users/__tests__/deactivatedInvitee.test.js"],
  },
  {
    id: "patch-deactivation-clears-activation-token",
    invariant:
      "CLAUDE.md 'Activation tokens are stored hashed' \u2014 PATCH deactivation clears the activation token (#1482)",
    file: "functions/api/admin/users/[id].js",
    find: '        updates.push("activation_token = NULL");',
    replace: "        void 0;",
    tests: ["functions/api/admin/users/__tests__/deactivatedInvitee.test.js"],
  },
  {
    id: "patch-reactivation-clears-deactivated-at",
    invariant: "CLAUDE.md 'Activation tokens are stored hashed' \u2014 PATCH activation clears deactivated_at (#1482)",
    file: "functions/api/admin/users/[id].js",
    find: '        updates.push("deactivated_at = NULL");',
    replace: "        void 0;",
    tests: ["functions/api/admin/users/__tests__/deactivatedInvitee.test.js"],
  },
  {
    id: "patch-activation-records-activated-at",
    invariant:
      "CLAUDE.md 'Activation tokens are stored hashed' \u2014 an admin PATCH activation records activated_at, so toggle-status does not mistake the account for a pending invitee (#1482)",
    file: "functions/api/admin/users/[id].js",
    find: "updates.push(\"activated_at = COALESCE(activated_at, datetime('now'))\");",
    replace: "void 0;",
    tests: ["functions/api/admin/users/__tests__/deactivatedInvitee.test.js"],
  },
  {
    id: "toggle-deactivation-clears-activation-token",
    invariant:
      "CLAUDE.md 'Activation tokens are stored hashed' \u2014 toggle-status deactivation clears the activation token (#1482)",
    file: "functions/api/admin/users/[id]/toggle-status.js",
    find: "activation_token = CASE WHEN ? = 0 THEN NULL ELSE activation_token END,",
    replace: "activation_token = CASE WHEN ? = 0 THEN activation_token ELSE activation_token END,",
    tests: ["functions/api/admin/users/__tests__/deactivatedInvitee.test.js"],
  },
  {
    id: "toggle-deactivation-stamps-deactivated-at",
    invariant:
      "CLAUDE.md 'Activation tokens are stored hashed' \u2014 toggle-status deactivation stamps deactivated_at (#1482)",
    file: "functions/api/admin/users/[id]/toggle-status.js",
    find: "deactivated_at = CASE WHEN ? = 0 THEN datetime('now') ELSE NULL END,",
    replace: "deactivated_at = CASE WHEN ? = 0 THEN NULL ELSE NULL END,",
    tests: ["functions/api/admin/users/__tests__/deactivatedInvitee.test.js"],
  },
  {
    id: "toggle-reactivation-clears-deactivated-at",
    invariant:
      "CLAUDE.md 'Activation tokens are stored hashed' \u2014 toggle-status reactivation clears deactivated_at (#1482)",
    file: "functions/api/admin/users/[id]/toggle-status.js",
    find: "deactivated_at = CASE WHEN ? = 0 THEN datetime('now') ELSE NULL END,",
    replace: "deactivated_at = CASE WHEN ? = 0 THEN datetime('now') ELSE deactivated_at END,",
    tests: ["functions/api/admin/users/__tests__/deactivatedInvitee.test.js"],
  },
  {
    id: "session-lookup-binds-hash",
    invariant:
      "CLAUDE.md 'Session ids and MFA challenges are stored hashed' — validateSession hashes the cookie before the lookup, so only the raw token authenticates and a stored digest replayed as a cookie does not (#1488)",
    file: "functions/utils/auth.js",
    find: "        .bind(sessionKey)\n        .first();",
    replace: "        .bind(sessionToken)\n        .first();",
    tests: ["functions/api/admin/__tests__/sessionIdsHashed.test.js", "functions/utils/__tests__/auth.test.js"],
  },
  {
    id: "session-creation-stores-hash",
    invariant:
      "CLAUDE.md 'Session ids and MFA challenges are stored hashed' — createSession stores the digest of the cookie token, never the token (#1488)",
    file: "functions/utils/auth.js",
    find: "      const id = await hashSessionToken(token);",
    replace: "      const id = token;",
    tests: ["functions/api/admin/__tests__/sessionIdsHashed.test.js", "functions/utils/__tests__/auth.test.js"],
  },
  {
    id: "mfa-challenge-stored-hashed",
    invariant:
      "CLAUDE.md 'Session ids and MFA challenges are stored hashed' — login stores the MFA challenge token's digest; the raw token goes only to the client (#1488)",
    file: "functions/api/admin/auth/login.js",
    find: ".bind(await hashStoredToken(mfaToken), user.id, ipAddress, userAgent, expiresAt)",
    replace: ".bind(mfaToken, user.id, ipAddress, userAgent, expiresAt)",
    tests: ["functions/api/admin/__tests__/sessionIdsHashed.test.js"],
  },
  {
    id: "mfa-challenge-lookup-binds-hash",
    invariant:
      "CLAUDE.md 'Session ids and MFA challenges are stored hashed' — MFA verify hashes the submitted challenge token before the lookup, so a stored digest is not redeemable (#1488)",
    file: "functions/api/admin/auth/mfa/verify.js",
    find: ".bind(await hashStoredToken(mfaToken))",
    replace: ".bind(mfaToken)",
    tests: ["functions/api/admin/__tests__/sessionIdsHashed.test.js", "functions/api/admin/auth/__tests__/mfa.test.js"],
  },
  {
    id: "session-csrf-bound-to-cookie-token",
    invariant:
      "CLAUDE.md 'Session ids and MFA challenges are stored hashed' — the middleware binds a fresh CSRF token to the raw cookie token, the value csrf.js reads back, never the stored digest (#1488)",
    file: "functions/api/admin/_middleware.js",
    find: "      const csrfToken = generateCSRFToken(request, env, sessionId);",
    replace: "      const csrfToken = generateCSRFToken(request, env, session.id);",
    tests: ["functions/api/admin/__tests__/sessionIdsHashed.test.js"],
  },
  {
    id: "reset-token-stored-hashed",
    invariant:
      "CLAUDE.md 'Password reset tokens are stored hashed' \u2014 the issuer stores the hash, never the token in the emailed link (#1354)",
    file: "functions/api/admin/users/[id]/reset-password.js",
    find: ".bind(userId, tokenHash, user.userId",
    replace: ".bind(userId, resetToken.token, user.userId",
    tests: ["functions/api/admin/users/__tests__/reset-password.test.js"],
  },
  {
    id: "reset-complete-lookup-binds-hash",
    invariant:
      "CLAUDE.md 'Password reset tokens are stored hashed' \u2014 completion hashes the submitted token, so the stored value is never redeemable (#1354)",
    file: "functions/api/auth/reset-password-complete.js",
    find: "      .bind(await hashResetToken(token))",
    replace: "      .bind(token)",
    tests: ["functions/api/auth/__tests__/reset-password-complete.test.js"],
  },
  {
    id: "reset-validate-lookup-binds-hash",
    invariant:
      "CLAUDE.md 'Password reset tokens are stored hashed' \u2014 validation hashes the submitted token before the lookup (#1354)",
    file: "functions/api/auth/reset-password/validate.js",
    find: "      .bind(await hashResetToken(token))",
    replace: "      .bind(token)",
    tests: ["functions/api/auth/__tests__/reset-password-validate.test.js"],
  },
  {
    id: "reset-issue-checks-email-before-side-effects",
    invariant:
      "CLAUDE.md 'Password reset tokens are stored hashed' \u2014 with email unconfigured the issuer mints nothing and signs nobody out (#1353)",
    file: "functions/api/admin/users/[id]/reset-password.js",
    find: '    if (!isEmailConfigured(env)) {\n      console.error("[ResetPassword] Email not configured");',
    replace: '    if (false) {\n      console.error("[ResetPassword] Email not configured");',
    tests: ["functions/api/admin/users/__tests__/reset-password.test.js"],
  },
  {
    id: "reset-issue-withdraws-undelivered-token",
    invariant:
      "CLAUDE.md 'Password reset tokens are stored hashed' \u2014 a token whose email failed is withdrawn, not left live (#1353)",
    file: "functions/api/admin/users/[id]/reset-password.js",
    find: '        await DB.prepare("DELETE FROM password_reset_tokens WHERE token = ? AND used = 0").bind(tokenHash).run();',
    replace: "        void tokenHash;",
    tests: ["functions/api/admin/users/__tests__/reset-password.test.js"],
  },
  {
    id: "venue-delay-skips-cancelled-sets",
    invariant: "CLAUDE.md 'Venue running late' \u2014 a running-late shift never moves a cancelled set (#1249)",
    file: "functions/utils/venueDelay.js",
    find: "    if (performance.is_cancelled) continue;",
    replace: "",
    tests: ["functions/api/admin/events/__tests__/venue-delay.test.js"],
  },
  {
    id: "venue-delay-skips-started-sets",
    invariant:
      "CLAUDE.md 'Venue running late' \u2014 a set that has started on the Toronto festival clock is never moved (#1249)",
    file: "functions/utils/venueDelay.js",
    find: "    if (hasStarted(performance, eventDate, now)) continue;",
    replace: "",
    tests: ["functions/api/admin/events/__tests__/venue-delay.test.js"],
  },
  {
    id: "venue-delay-refuses-crossing-6am",
    invariant:
      "CLAUDE.md 'Venue running late' \u2014 a shift across 06:00 into another festival day is refused, not applied (#1249)",
    file: "functions/utils/venueDelay.js",
    find: "    if (startCrosses || endCrosses) {",
    replace: "    if (false) {",
    tests: ["functions/api/admin/events/__tests__/venue-delay.test.js"],
  },
  {
    id: "venue-delay-claim-blocks-stacked-shifts",
    invariant:
      "CLAUDE.md 'Venue running late' \u2014 set UPDATEs apply only under this request's claim, so simultaneous shifts never stack (#1249)",
    file: "functions/api/admin/events/[id]/venues/[venueId]/delay.js",
    find: "           WHERE id = ? AND event_id = ? AND venue_id = ? AND ${CLAIMED_SQL}`,",
    replace: "           WHERE id = ? AND event_id = ? AND venue_id = ? AND (? OR ? OR ? OR 1)`,",
    tests: ["functions/api/admin/events/__tests__/venue-delay.test.js"],
  },
  {
    id: "venue-delay-claim-requires-unchanged-sets",
    invariant:
      "CLAUDE.md 'Venue running late' \u2014 the claim requires the venue's sets exactly as read, so a concurrent edit is never overwritten (#1249)",
    file: "functions/api/admin/events/[id]/venues/[venueId]/delay.js",
    find: "claimStatement(env, { eventId, venueId, delay, totalMinutes, nonce, userId, snapshot })",
    replace: "claimStatement(env, { eventId, venueId, delay, totalMinutes, nonce, userId, snapshot: null })",
    tests: ["functions/api/admin/events/__tests__/venue-delay.test.js"],
  },
  {
    id: "invite-list-returns-no-code",
    invariant:
      "CLAUDE.md 'Invite codes are stored hashed' — GET /api/admin/invite-codes projects no `code` column; a stolen admin session must not read an unused invite (#1334)",
    file: "functions/api/admin/invite-codes.js",
    find: "        ic.code_prefix,\n        ic.email,",
    replace: "        ic.code,\n        ic.code_prefix,\n        ic.email,",
    tests: ["functions/api/admin/invite-codes/__tests__/invite-codes.test.js"],
  },
  {
    id: "invite-signup-lookup-binds-hash",
    invariant:
      "CLAUDE.md 'Invite codes are stored hashed' — signup hashes the submitted code before the SELECT, so the plaintext matches and a submitted sha256:/retired: value matches nothing (#1334)",
    file: "functions/api/admin/auth/signup.js",
    find: "      .bind(inviteCodeHash)\n      .first();",
    replace: "      .bind(inviteCode)\n      .first();",
    tests: ["functions/api/admin/invite-codes/__tests__/invite-codes.test.js"],
  },
  {
    id: "invite-open-check-requires-unused-used-at",
    invariant:
      "CLAUDE.md 'Invite codes are stored hashed' — signup treats an invite as open only while used_at IS NULL too, because deleting the user nulls used_by_user_id and would reopen it",
    file: "functions/api/admin/auth/signup.js",
    find: "      AND used_by_user_id IS NULL\n      AND used_at IS NULL\n",
    replace: "      AND used_by_user_id IS NULL\n",
    tests: ["functions/api/admin/invite-codes/__tests__/invite-codes.test.js"],
  },
  {
    id: "invite-signup-claim-binds-hash",
    invariant:
      "CLAUDE.md 'Invite codes are stored hashed' — the claim UPDATE matches the digest too, so a redeemed invite is actually marked used (#1334)",
    file: "functions/api/admin/auth/signup.js",
    find: ").bind(activationTokenHash, inviteCodeHash, activationTokenHash),",
    replace: ").bind(activationTokenHash, inviteCode, activationTokenHash),",
    tests: ["functions/api/admin/invite-codes/__tests__/invite-codes.test.js"],
  },
  {
    id: "invite-users-route-stores-hash",
    invariant:
      "CLAUDE.md 'Invite codes are stored hashed' — POST /api/admin/users stores the digest, never the plaintext it emails (#1334)",
    file: "functions/api/admin/users.js",
    find: ".bind(codeHash, codePrefix, email, role, currentUser.userId, expiresAt)",
    replace: ".bind(inviteCode, codePrefix, email, role, currentUser.userId, expiresAt)",
    tests: ["functions/api/admin/invite-codes/__tests__/invite-codes.test.js"],
  },
  {
    id: "public-event-visibility-gate",
    invariant:
      "CLAUDE.md 'Public event visibility is status, never is_published' — publicEventStatusSql() must gate to published/archived only, never draft",
    file: "functions/utils/eventVisibility.js",
    find: "return `${columnRef(alias)} IN ('published', 'archived')`;",
    replace: "return `${columnRef(alias)} IN ('draft', 'published', 'archived')`;",
    tests: ["functions/api/events/__tests__/public.test.js"],
  },
  {
    id: "schedule-current-cutoff-is-toronto-festival-day",
    invariant:
      "CLAUDE.md 'Server-side' (today/now is Toronto-local) — /api/schedule?event=current stays eligible through 06:00 Toronto festival day, not a UTC hour offset",
    file: "functions/api/schedule.js",
    find: "AND COALESCE(end_date, date) >= ?\n        ORDER BY date ASC\n        LIMIT 1\n      `,\n      )\n        .bind(festivalDay)",
    replace:
      "AND COALESCE(end_date, date) >= date('now', '-6 hours')\n        ORDER BY date ASC\n        LIMIT 1\n      `,\n      )",
    tests: ["functions/api/__tests__/schedule-reveal.test.js"],
  },
  {
    id: "public-event-cutoff-is-toronto-festival-day",
    invariant:
      "CLAUDE.md 'Server-side' (today/now is Toronto-local) — /api/events/public uses the Toronto festival day cutoff rather than a UTC hour offset",
    file: "functions/api/events/public.js",
    find: "if (upcoming) {\n      query += ` AND COALESCE(e.end_date, e.date) >= ?`;\n      params.push(festivalDay);\n    }",
    replace: "if (upcoming) {\n      query += ` AND COALESCE(e.end_date, e.date) >= date('now', '-6 hours')`;\n    }",
    tests: ["functions/api/events/__tests__/public.test.js"],
  },
  {
    id: "reveal-mode-is-announced-gate",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — public reads must guard with (reveal_mode = 0 OR is_announced = 1); this is one of 8 files carrying the gate, picked as the representative for v1",
    file: "functions/api/schedule.js",
    find: "AND (? = 0 OR p.is_announced = 1)",
    replace: "AND (? = 0 OR 1 = 1)",
    tests: ["functions/api/__tests__/schedule-reveal.test.js"],
  },
  {
    id: "sitemap-profile-reveal-gate",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — sitemap profile URLs require a public performance past the reveal gate",
    file: "functions/sitemap.xml.js",
    find: 'WHERE ${publicRevealedPerformanceExistsSql("bp", "id", "band_profile_id")}',
    replace: "WHERE 1 = 1",
    tests: ["functions/__tests__/sitemap.test.js"],
  },
  {
    id: "ssr-band-profile-reveal-gate",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — SSR band slugs do not redirect an unannounced-only artist",
    file: "functions/band/[id].js",
    find: ')) AND ${publicRevealedPerformanceExistsSql("bp", "id", "band_profile_id")} LIMIT 1',
    replace: ")) AND 1 = 1 LIMIT 1",
    tests: ["functions/band/__tests__/id.slug-redirect.test.js"],
  },
  {
    id: "ssr-venue-profile-reveal-gate",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — SSR venue pages 404 when every performance is unannounced",
    file: "functions/venue/[id].js",
    find: 'WHERE v.id = ? AND ${publicRevealedPerformanceExistsSql("v", "id", "venue_id")}',
    replace: "WHERE v.id = ? AND 1 = 1",
    tests: ["functions/venue/__tests__/id.locality.test.js"],
  },
  {
    id: "ssr-band-page-reveal-gate",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — the SSR band page never names an unannounced-only artist in its title or JSON-LD",
    file: "functions/band/[id].js",
    find: 'WHERE bp.id = ? AND ${publicRevealedPerformanceExistsSql("bp", "id", "band_profile_id")}',
    replace: "WHERE bp.id = ? AND 1 = 1",
    tests: ["functions/band/__tests__/id.slug-redirect.test.js"],
  },
  {
    id: "ssr-band-title-uses-hometown",
    invariant:
      "CLAUDE.md 'SSR owns identity meta and JSON-LD' — an out-of-region band title uses its factual hometown, never Waterloo Region",
    file: "functions/band/[id].js",
    find: "  const title = buildBandTitle(band);",
    replace: "  const title = `${band.name} in Waterloo Region | SetTimes`;",
    tests: ["functions/band/__tests__/id.band-meta.test.js"],
  },
  {
    id: "band-lineup-count-public-status",
    invariant:
      "CLAUDE.md 'SSR owns identity meta and JSON-LD' — the band page's lineup count uses public (published/archived) editions only",
    file: "functions/band/[id].js",
    find: '             AND ${publicEventStatusSql("e")}\n             AND ${revealedPerformanceSql("e", "p")}) AS played_editions_count,',
    replace: '             AND ${revealedPerformanceSql("e", "p")}) AS played_editions_count,',
    tests: ["functions/band/__tests__/id.band-meta.test.js"],
  },
  {
    id: "band-latest-edition-public-status",
    invariant:
      "CLAUDE.md 'SSR owns identity meta and JSON-LD' — the band page's latest edition name uses public (published/archived) editions only",
    file: "functions/band/[id].js",
    find: '             AND ${publicEventStatusSql("e")}\n             AND ${revealedPerformanceSql("e", "p")}\n           ORDER BY',
    replace: '             AND ${revealedPerformanceSql("e", "p")}\n           ORDER BY',
    tests: ["functions/band/__tests__/id.band-meta.test.js"],
  },
  {
    id: "ssr-band-edition-count-reveal-cancel-gate",
    invariant:
      "CLAUDE.md 'SSR owns identity meta and JSON-LD' — edition counts include only public, revealed, non-cancelled performances",
    file: "functions/band/[id].js",
    find: '             AND p.is_cancelled = 0\n             AND ${publicEventStatusSql("e")}\n             AND ${revealedPerformanceSql("e", "p")}) AS played_editions_count,',
    replace: "             AND 1 = 1) AS played_editions_count,",
    tests: ["functions/band/__tests__/id.band-meta.test.js"],
  },
  {
    id: "sitemap-venue-reveal-gate",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — sitemap venue URLs require a public performance past the reveal gate",
    file: "functions/sitemap.xml.js",
    find: 'WHERE ${publicRevealedPerformanceExistsSql("v", "id", "venue_id")}',
    replace: "WHERE 1 = 1",
    tests: ["functions/__tests__/sitemap.test.js"],
  },
  {
    id: "reveal-exists-helper-checks-announcement",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — the shared reveal predicate hides an unannounced set on a reveal-mode event",
    file: "functions/utils/eventVisibility.js",
    find: "OR ${performanceAlias}.is_announced = 1)",
    replace: "OR 1 = 1)",
    tests: [
      "functions/__tests__/sitemap.test.js",
      "functions/band/__tests__/id.slug-redirect.test.js",
      "functions/utils/__tests__/eventVisibility.test.js",
    ],
  },
  {
    id: "artists-directory-reveal-gate",
    invariant: "CLAUDE.md 'Pulling a band from a live lineup' — the artist directory excludes unannounced-only artists",
    file: "functions/api/artists.js",
    find: 'AND ${revealedPerformanceSql("e", "p")}',
    replace: "AND 1 = 1",
    tests: ["functions/api/__tests__/artists.test.js"],
  },
  {
    id: "venues-directory-reveal-gate",
    invariant: "CLAUDE.md 'Pulling a band from a live lineup' — the venue directory excludes unannounced-only venues",
    file: "functions/api/venues.js",
    find: 'AND ${revealedPerformanceSql("e", "p")}',
    replace: "AND 1 = 1",
    tests: ["functions/api/__tests__/venues.test.js"],
  },
  {
    id: "band-stats-id-reveal-gate",
    invariant: "CLAUDE.md 'Pulling a band from a live lineup' — band stats by id 404s an unannounced-only band",
    file: "functions/api/bands/stats/[name].js",
    find: 'WHERE bp.id = ? AND ${publicRevealedPerformanceExistsSql("bp", "id", "band_profile_id")}',
    replace: "WHERE bp.id = ? AND 1 = 1",
    tests: ["functions/api/__tests__/reveal-gate-round2.test.js"],
  },
  {
    id: "band-stats-name-reveal-gate",
    invariant: "CLAUDE.md 'Pulling a band from a live lineup' — band stats by name 404s an unannounced-only band",
    file: "functions/api/bands/stats/[name].js",
    find: 'OR LOWER(TRIM(bp.name)) = LOWER(?))\n           AND ${publicRevealedPerformanceExistsSql("bp", "id", "band_profile_id")}',
    replace: "OR LOWER(TRIM(bp.name)) = LOWER(?))\n           AND 1 = 1",
    tests: ["functions/api/__tests__/reveal-gate-round2.test.js"],
  },
  {
    id: "artists-shuffle-reveal-gate",
    invariant: "CLAUDE.md 'Pulling a band from a live lineup' — artist shuffle excludes unannounced-only artists",
    file: "functions/api/artists/shuffle.js",
    find: 'AND ${revealedPerformanceSql("e", "p")}',
    replace: "AND 1 = 1",
    tests: ["functions/api/__tests__/reveal-gate-round2.test.js"],
  },
  {
    id: "artists-one-of-one-reveal-gate",
    invariant: "CLAUDE.md 'Pulling a band from a live lineup' — one-of-one genres exclude unannounced-only artists",
    file: "functions/api/artists/one-of-one.js",
    find: 'AND ${revealedPerformanceSql("e", "p")}',
    replace: "AND 1 = 1",
    tests: ["functions/api/__tests__/reveal-gate-round2.test.js"],
  },
  {
    id: "venue-detail-reveal-gate",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — venue detail 404s when every performance is unannounced",
    file: "functions/api/venues/[id].js",
    find: 'WHERE v.id = ? AND ${publicRevealedPerformanceExistsSql("v", "id", "venue_id")}',
    replace: "WHERE v.id = ? AND 1 = 1",
    tests: ["functions/api/__tests__/reveal-gate-round2.test.js"],
  },
  {
    id: "stage-mates-profile-reveal-gate",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — stage-mates 404s when the requested band is unannounced-only",
    file: "functions/api/bands/[name]/stage-mates.js",
    find: 'WHERE bp.id = ? AND ${publicRevealedPerformanceExistsSql("bp", "id", "band_profile_id")}',
    replace: "WHERE bp.id = ? AND 1 = 1",
    tests: ["functions/api/__tests__/reveal-gate-round2.test.js"],
  },
  {
    id: "stage-mates-name-reveal-gate",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — stage-mates by name 404s an unannounced-only band like a missing one",
    file: "functions/api/bands/[name]/stage-mates.js",
    find: 'WHERE (bp.name_normalized = ? OR LOWER(TRIM(bp.name)) = LOWER(?))\n              AND ${publicRevealedPerformanceExistsSql("bp", "id", "band_profile_id")}',
    replace: "WHERE (bp.name_normalized = ? OR LOWER(TRIM(bp.name)) = LOWER(?))\n              AND 1 = 1",
    tests: ["functions/api/__tests__/reveal-gate-round2.test.js"],
  },
  {
    id: "stats-public-band-total-reveal-gate",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — the public bands total counts only public, revealed sets, so booking a secret act moves no number (#1471)",
    file: "functions/api/stats/public.js",
    find: 'bp.is_active = 1 AND ${publicRevealedPerformanceExistsSql("bp", "id", "band_profile_id")}',
    replace: "bp.is_active = 1",
    tests: ["functions/api/__tests__/reveal-gate-round2.test.js", "functions/api/stats/__tests__/public.test.js"],
  },
  {
    id: "stats-public-venue-total-reveal-gate",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — the public venues total counts only public, revealed sets, so booking a secret act moves no number (#1471)",
    file: "functions/api/stats/public.js",
    find: 'FROM venues v WHERE ${publicRevealedPerformanceExistsSql("v", "id", "venue_id")}',
    replace: "FROM venues v WHERE 1 = 1",
    tests: ["functions/api/__tests__/reveal-gate-round2.test.js", "functions/api/stats/__tests__/public.test.js"],
  },
  {
    id: "stats-public-performance-total-reveal-gate",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — the public performances total counts only public, revealed sets, so booking a secret act moves no number (#1471)",
    file: "functions/api/stats/public.js",
    find: 'WHERE ${publicEventStatusSql("e")} AND ${revealedPerformanceSql("e", "p")}',
    replace: 'WHERE ${publicEventStatusSql("e")} AND 1 = 1',
    tests: ["functions/api/__tests__/reveal-gate-round2.test.js", "functions/api/stats/__tests__/public.test.js"],
  },
  {
    id: "public-events-count-reveal-gate",
    invariant: "CLAUDE.md 'Pulling a band from a live lineup' — public event counts exclude unannounced performances",
    file: "functions/api/events/public.js",
    find: 'LEFT JOIN performances p ON p.event_id = e.id AND ${revealedPerformanceSql("e", "p")}',
    replace: "LEFT JOIN performances p ON p.event_id = e.id AND 1 = 1",
    tests: ["functions/api/__tests__/reveal-gate-round2.test.js"],
  },
  {
    id: "public-events-genre-reveal-gate",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — public event genre filtering excludes unannounced performances",
    file: "functions/api/events/public.js",
    find: 'AND ${revealedPerformanceSql("e", "p2")}',
    replace: "AND 1 = 1",
    tests: ["functions/api/__tests__/reveal-gate-round2.test.js"],
  },
  {
    id: "public-stats-top-bands-reveal-gate",
    invariant: "CLAUDE.md 'Pulling a band from a live lineup' — public top bands exclude unannounced-only artists",
    file: "functions/api/stats/public.js",
    find: '            WHERE bp.is_active = 1\n              AND ${publicRevealedPerformanceExistsSql("bp", "id", "band_profile_id")}',
    replace: "            WHERE bp.is_active = 1\n              AND 1 = 1",
    tests: ["functions/api/__tests__/reveal-gate-round2.test.js"],
  },
  {
    id: "ical-no-fabricated-start-time",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — the iCal feed never invents a time for an unscheduled set (#1079)",
    file: "functions/api/feeds/ical.js",
    find: "if (!band.start_time) continue;",
    replace: "",
    tests: ["functions/api/feeds/__tests__/ical.test.js"],
  },
  {
    id: "ical-end-time-derived-not-constant",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — a missing end_time is a one-hour DURATION, never a constant that can precede the start (#1079, #1261)",
    file: "functions/api/feeds/ical.js",
    find: "const endTime = band.end_time;",
    replace: 'const endTime = band.end_time || "21:00";',
    tests: ["functions/api/feeds/__tests__/ical.test.js"],
  },
  {
    id: "planned-count-privacy-floor",
    invariant:
      "CLAUDE.md 'Schedule builds are per-event pseudonyms, anonymised 30 days after the event (#1245)' — an artist page never shows a planned count under PLANNED_COUNT_MIN (#1246)",
    file: "functions/utils/plannedCount.js",
    find: "count < PLANNED_COUNT_MIN",
    replace: "count < 0",
    tests: [
      "functions/api/bands/__tests__/stats-planned-count.test.js",
      "functions/utils/__tests__/plannedCount.test.js",
    ],
  },
  {
    id: "outbound-fetch-fixed-address-only",
    invariant:
      "CLAUDE.md 'Outbound requests go only to fixed addresses (SSRF)' — every server fetch targets a hard-coded https URL or env.ASSETS",
    file: "functions/utils/email.js",
    find: 'response = await fetch("https://api.resend.com/emails", {',
    replace: 'response = await fetch(globalThis.RESEND_OVERRIDE || "https://api.resend.com/emails", {',
    tests: ["functions/utils/__tests__/outboundFetchGuard.test.js"],
  },
  {
    id: "retention-auth-attempts-30-days",
    invariant:
      "CLAUDE.md 'Retention windows are a published promise' — login attempts (emails, IPs) are deleted after 30 days, as the privacy policy states",
    file: "functions/api/admin/maintenance/retention.js",
    find: "DELETE FROM auth_attempts WHERE created_at < datetime('now', '-30 days')",
    replace: "DELETE FROM auth_attempts WHERE created_at < datetime('now', '-3000 days')",
    tests: ["functions/api/admin/maintenance/__tests__/retentionWindows.test.js"],
  },
  {
    id: "retention-invite-email-30-days",
    invariant:
      "CLAUDE.md 'Retention windows are a published promise' — an invitee's email is cleared 30 days after the invite is used, expired or revoked, as the privacy policy states",
    file: "functions/api/admin/maintenance/retention.js",
    find: "OR datetime(expires_at) < datetime('now', '-30 days')",
    replace: "OR datetime(expires_at) < datetime('now', '-3000 days')",
    tests: ["functions/api/admin/maintenance/__tests__/retentionWindows.test.js"],
  },
  {
    id: "retention-invite-email-used-30-days",
    invariant:
      "CLAUDE.md 'Retention windows are a published promise' — a used invite's email is cleared 30 days after used_at",
    file: "functions/api/admin/maintenance/retention.js",
    find: "datetime(used_at) < datetime('now', '-30 days')",
    replace: "datetime(used_at) < datetime('now', '-3000 days')",
    tests: ["functions/api/admin/maintenance/__tests__/retentionWindows.test.js"],
  },
  {
    id: "retention-invite-email-revoked-30-days",
    invariant:
      "CLAUDE.md 'Retention windows are a published promise' — a revoked invite's email is cleared once the invite is 30 days old",
    file: "functions/api/admin/maintenance/retention.js",
    find: "is_active = 0 AND datetime(created_at) < datetime('now', '-30 days')",
    replace: "is_active = 0 AND datetime(created_at) < datetime('now', '-3000 days')",
    tests: ["functions/api/admin/maintenance/__tests__/retentionWindows.test.js"],
  },
  {
    id: "retention-api-key-request-90-days",
    invariant:
      "CLAUDE.md 'Retention windows are a published promise' — api_key.request audit rows are pruned at 90 days, the rest of audit_log at 1 year",
    file: "functions/api/admin/maintenance/retention.js",
    find: "action = 'api_key.request' AND created_at < datetime('now', '-90 days')",
    replace: "action = 'api_key.request' AND created_at < datetime('now', '-9000 days')",
    tests: ["functions/api/admin/maintenance/__tests__/retentionWindows.test.js"],
  },
  {
    id: "scheduled-retention-failure-is-visible",
    invariant:
      "CLAUDE.md 'Retention windows are a published promise' — a failed retention step turns the daily scheduled run red",
    file: "functions/scheduled/aggregate-stats.js",
    find: 'failures.push("retention");',
    replace: "void 0;",
    tests: ["functions/api/internal/__tests__/run-scheduled.test.js"],
  },
  {
    id: "time-validation-range-not-just-shape",
    invariant:
      "CLAUDE.md 'Time validation is shape AND range' — admin write paths bound hours/minutes via isValidTime, never an inline shape regex (#1089)",
    file: "functions/api/admin/bands.js",
    find: "(startTime && !isValidTime(startTime).valid)",
    replace: "(startTime && !/^\\d{2}:\\d{2}$/.test(startTime))",
    tests: ["functions/api/admin/bands/__tests__/bands.test.js"],
  },
  {
    id: "time-validation-range-put-performance",
    invariant:
      "CLAUDE.md 'Time validation is shape AND range' — the PUT performance path bounds hours/minutes too (#1089)",
    file: "functions/api/admin/bands/[id].js",
    find: 'startTime !== undefined && startTime !== "" && !isValidTime(startTime).valid',
    replace: 'startTime !== undefined && startTime !== "" && !/^\\d{2}:\\d{2}$/.test(startTime)',
    tests: ["functions/api/admin/bands/__tests__/bands.test.js"],
  },
  {
    id: "time-validation-range-put-profile",
    invariant: "CLAUDE.md 'Time validation is shape AND range' — the profile PUT path bounds hours/minutes too (#1089)",
    file: "functions/utils/bandProfileResource.js",
    find: 'startTime !== undefined && startTime !== "" && !isValidTime(startTime).valid',
    replace: 'startTime !== undefined && startTime !== "" && !/^\\d{2}:\\d{2}$/.test(startTime)',
    tests: ["functions/api/admin/bands/__tests__/bands.test.js"],
  },
  {
    id: "schedule-save-final-state",
    invariant:
      "CLAUDE.md 'Multi-row schedule saves check the FINAL state (#1161)' — a swap is validated against the merged draft, not each row against stored times",
    file: "functions/api/admin/events/[id]/schedule.js",
    // Reproduces the ORIGINAL bug: each changed row checked against the
    // others' stored values. A plain "check the stored rows" mutation is NOT
    // caught by the swap test (stored-vs-stored is always clean for a swap);
    // this per-row form is what the swap test exists to catch.
    find: "const conflicts = detectDraftConflicts(finalRows, { eventDate: event.date, changedIds: ids });",
    replace:
      "const conflicts = changes.flatMap((c) => detectDraftConflicts(performances.map((p) => (p.id === c.id ? { ...p, start_time: c.startTime, end_time: c.endTime, venue_id: c.venueId } : p)), { eventDate: event.date, changedIds: new Set([c.id]) }));",
    tests: ["functions/api/admin/events/__tests__/schedule.test.js"],
  },
  {
    id: "uncancel-conflict-check",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — un-cancelling into a slot a replacement now holds is refused, never double-booked",
    file: "functions/api/admin/bands/[id].js",
    find: "if (hasCancelled && isCancelled === 0 && performance.is_cancelled === 1) {",
    replace: "if (false) {",
    tests: ["functions/api/admin/bands/__tests__/cancel-toggle.test.js"],
  },
  {
    id: "cancelled-rows-never-conflict-draft-b-side",
    invariant:
      "CLAUDE.md 'Multi-row schedule saves check the FINAL state (#1161)' — a cancelled row is free when it is the SECOND row of a pair, not only the first",
    file: "functions/utils/timeConflicts.js",
    // Survived every test until the pair was also asserted in [active,
    // cancelled] order -- the a-side guard masked it (CodeRabbit).
    find: "if (b.is_cancelled || b.venue_id == null || !b.start_time || a.venue_id !== b.venue_id) continue;",
    replace: "if (b.venue_id == null || !b.start_time || a.venue_id !== b.venue_id) continue;",
    tests: ["functions/utils/__tests__/timeConflicts.test.js"],
  },
  {
    id: "cancelled-rows-never-conflict-draft",
    invariant:
      "CLAUDE.md 'Multi-row schedule saves check the FINAL state (#1161)' — cancelled rows never conflict on either side of a draft schedule check",
    file: "functions/utils/timeConflicts.js",
    find: "if (a.is_cancelled || a.venue_id == null || !a.start_time) continue;",
    replace: "if (a.venue_id == null || !a.start_time) continue;",
    tests: ["functions/utils/__tests__/timeConflicts.test.js"],
  },
  {
    id: "open-ended-set-counts-as-one-hour-server",
    invariant:
      "CLAUDE.md 'Multi-row schedule saves check the FINAL state (#1161)' — a set with a start and no end occupies its first hour in every server conflict check (#1550)",
    file: "functions/utils/timeConflicts.js",
    find: "const endMinutes = end ? toMinutes(end) : startMinutes + IMPLIED_SET_MINUTES;",
    replace: "const endMinutes = end ? toMinutes(end) : startMinutes;",
    tests: ["functions/utils/__tests__/timeConflicts.test.js"],
  },
  {
    id: "open-ended-set-counts-as-one-hour-client",
    invariant:
      "CLAUDE.md 'Multi-row schedule saves check the FINAL state (#1161)' — the admin client counts a set with a start and no end as one hour, like the server (#1550)",
    file: "src/admin/utils/timeUtils.js",
    find: "const endMinutes = endTime ? parseTimeToMinutes(endTime) : startMinutes + DEFAULT_SET_DURATION_MS / 60000",
    replace: "const endMinutes = endTime ? parseTimeToMinutes(endTime) : startMinutes",
    tests: ["src/admin/utils/__tests__/timeUtils.test.js"],
    stack: "frontend",
  },
  {
    id: "conflict-intervals-on-festival-night-axis-server",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' — conflict detection places a pre-06:00 start after midnight, so 05:30 and 06:15 on one festival night never meet and 23:30-00:30 meets 00:00-01:00 (#1553)",
    file: "functions/utils/timeConflicts.js",
    find: "const festivalStart = startMinutes < AFTER_MIDNIGHT_THRESHOLD_HOUR * 60 ? startMinutes + 24 * 60 : startMinutes;",
    replace: "const festivalStart = startMinutes;",
    tests: ["functions/utils/__tests__/timeConflicts.test.js"],
  },
  {
    id: "conflict-intervals-on-festival-night-axis-client",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' — the admin client places a pre-06:00 start after midnight for conflict detection, like the server (#1553)",
    file: "src/admin/utils/timeUtils.js",
    find: "startMinutes < AFTER_MIDNIGHT_THRESHOLD_MINUTES ? startMinutes + MINUTES_PER_DAY : startMinutes",
    replace: "startMinutes",
    tests: ["src/admin/utils/__tests__/timeUtils.test.js"],
    stack: "frontend",
  },
  {
    id: "schedule-save-archive-race",
    invariant:
      "CLAUDE.md 'Multi-row schedule saves check the FINAL state (#1161)' — an event archived mid-request is not written to",
    file: "functions/api/admin/events/[id]/schedule.js",
    find: "result?.meta?.changes === 0",
    replace: "result?.meta?.changes === -1",
    tests: ["functions/api/admin/events/__tests__/schedule.test.js"],
  },
  {
    id: "schedule-save-audit-predicate",
    invariant:
      "CLAUDE.md 'Multi-row schedule saves check the FINAL state (#1161)' — the audit row shares the UPDATE's status predicate, so a concurrent publish toggle cannot leave a change unattributed",
    file: "functions/api/admin/events/[id]/schedule.js",
    find: 'where: { id: eventId, status: ["draft", "published"] }',
    replace: "where: { id: eventId, status: event.status }",
    tests: ["functions/api/admin/events/__tests__/schedule.test.js"],
  },
  {
    id: "schedule-save-absent-meta",
    invariant:
      "CLAUDE.md 'Multi-row schedule saves check the FINAL state (#1161)' — only an explicit meta.changes === 0 means not applied",
    file: "functions/api/admin/events/[id]/schedule.js",
    find: "updateResults.some((result) => result?.meta?.changes === 0)",
    replace: "updateResults.some((result) => !result?.meta?.changes)",
    tests: ["functions/api/admin/events/__tests__/schedule.test.js"],
  },
  {
    id: "homepage-links-only-current-events",
    invariant:
      "CLAUDE.md 'The sitemap is the event-discovery signal — spend it (#1158)' — the homepage links only published events that have not concluded",
    file: "functions/index.js",
    find: "WHERE ${publishedEventStatusSql()} AND NOT ${concludedEventSql()}",
    replace: "WHERE ${publishedEventStatusSql()} AND (? IS NOT NULL)",
    tests: ["functions/__tests__/homepage.test.js"],
  },
  {
    id: "hub-links-respect-reveal-gate",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — the hub link lists never name an act or venue whose only sets are unannounced on a reveal-mode event (#1447)",
    file: "functions/utils/crawlableLinks.js",
    find: 'const REVEAL_GATE = revealedPerformanceSql("e", "p");',
    replace: 'const REVEAL_GATE = "(1 = 1)";',
    tests: ["functions/__tests__/crawlableHubLinks.test.js"],
  },
  {
    id: "hub-history-recap-only-when-concluded",
    invariant:
      "CLAUDE.md 'The sitemap is the event-discovery signal — spend it (#1158)' — /history links a recap only once the edition has concluded, the sitemap's rule (#1447)",
    file: "functions/utils/crawlableLinks.js",
    find: "    if (e.is_concluded) items.push(",
    replace: "    if (true) items.push(",
    tests: ["functions/__tests__/crawlableHubLinks.test.js"],
  },
  {
    id: "hub-artists-links-dropped",
    invariant:
      "CLAUDE.md 'The sitemap is the event-discovery signal — spend it (#1158)' — /artists server-renders its artist links (#1447)",
    file: "functions/utils/crawlableLinks.js",
    find: 'const HUB_LOADERS = { "/history": historyLinks, "/artists": artistLinks, "/venues": venueLinks };',
    replace: 'const HUB_LOADERS = { "/history": historyLinks, "/venues": venueLinks };',
    tests: ["functions/__tests__/crawlableHubLinks.test.js"],
  },
  {
    id: "band-venue-links-respect-reveal-gate",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — a band or venue page never links an edition, venue or artist reached only through an unannounced set on a reveal-mode event (#1494)",
    file: "functions/utils/crawlableLinks.js",
    find: "AND ${REVEAL_GATE} AND p.is_cancelled = 0`;",
    replace: "AND (1 = 1) AND p.is_cancelled = 0`;",
    tests: ["functions/__tests__/crawlableBandVenueLinks.test.js"],
  },
  {
    id: "band-venue-links-public-events-only",
    invariant:
      "CLAUDE.md 'Public event visibility is `status`, never `is_published` (#800) — history, guards still live' — band and venue page links name only public (published or archived) editions, never a draft (#1494)",
    file: "functions/utils/crawlableLinks.js",
    find: 'const PUBLIC_SET = `${publicEventStatusSql("e")} AND',
    replace: "const PUBLIC_SET = `(1 = 1) AND",
    tests: ["functions/__tests__/crawlableBandVenueLinks.test.js"],
  },
  {
    id: "band-venue-links-skip-cancelled-sets",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — a cancelled set is not played: band and venue page links and the venue's edition count ignore it (#1494)",
    file: "functions/utils/crawlableLinks.js",
    find: "AND ${REVEAL_GATE} AND p.is_cancelled = 0`;",
    replace: "AND ${REVEAL_GATE}`;",
    tests: ["functions/__tests__/crawlableBandVenueLinks.test.js"],
  },
  {
    id: "event-jsonld-price-zero",
    invariant:
      "CLAUDE.md 'SSR owns identity meta and JSON-LD' — a stored free-event price is emitted as 0 rather than omitted by a truthiness check",
    file: "functions/event/[slug].js",
    find: "const hasTicketPrice = Number.isFinite(event.ticket_price);",
    replace: "const hasTicketPrice = Boolean(event.ticket_price);",
    tests: ["functions/event/__tests__/slug.test.js"],
  },
  {
    id: "event-jsonld-organizer-url-omission",
    invariant:
      "CLAUDE.md 'SSR owns identity meta and JSON-LD' — a presenter URL is included only when the presenter exists and the URL sanitizes",
    file: "functions/event/[slug].js",
    find: "...(safePresentedByUrl || isSetTimesOrganizer ? { url: safePresentedByUrl || CANONICAL_HOST } : {}),",
    replace: "url: safePresentedByUrl || (isSetTimesOrganizer ? CANONICAL_HOST : null),",
    tests: ["functions/event/__tests__/slug.presenter-age.test.js"],
  },
  {
    id: "event-jsonld-concluded-offer-availability",
    invariant:
      "CLAUDE.md 'SSR owns identity meta and JSON-LD' — a concluded event keeps its real Offer but omits availability instead of claiming tickets are InStock",
    file: "functions/event/[slug].js",
    find: '...(isConcluded ? {} : { availability: "https://schema.org/InStock" }),',
    // Re-adds InStock to CONCLUDED events, keeping upcoming ones as they are, so
    // it hits the invariant it names (CodeRabbit on #1475).
    replace:
      '...(isConcluded ? { availability: "https://schema.org/InStock" } : { availability: "https://schema.org/InStock" }),',
    tests: ["functions/event/__tests__/slug.test.js"],
  },
  {
    id: "recap-jsonld-breadcrumb",
    invariant:
      "CLAUDE.md 'SSR owns identity meta and JSON-LD' — the recap emits a BreadcrumbList for the existing History, edition, and Recap routes",
    file: "functions/events/[slug]/recap.js",
    find: "return serveWithInjectedMeta(context, { title, metaTags, jsonLd: [breadcrumb], pageLinks });",
    replace: "return serveWithInjectedMeta(context, { title, metaTags, jsonLd: [], pageLinks });",
    tests: ["functions/events/__tests__/recap.test.js"],
  },
  {
    id: "ical-after-midnight-calendar-date",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' — the iCal feed stamps a set starting before the threshold with the NEXT calendar day, since the stored date is the festival day",
    file: "functions/api/feeds/ical.js",
    find: "startTime < AFTER_MIDNIGHT_THRESHOLD_TIME ? nextCalendarDay(eventDate) : eventDate",
    replace: "eventDate",
    tests: ["functions/api/feeds/__tests__/ical.test.js"],
  },
  {
    id: "pbkdf2-workers-iteration-cap",
    invariant:
      "CLAUDE.md 'PBKDF2, not bcrypt' — production Workers refuse PBKDF2 above 100,000 iterations, so hashPassword must stay at or under the cap (600,000 broke signup and password reset from #426 until 2026-10-10)",
    file: "functions/utils/crypto.js",
    find: "export const DEFAULT_ITERATIONS = WORKERS_PBKDF2_MAX_ITERATIONS;",
    replace: "export const DEFAULT_ITERATIONS = 600000;",
    tests: ["functions/utils/__tests__/crypto.test.js"],
  },
  {
    id: "band-profile-updated-at-content-only",
    invariant:
      "CLAUDE.md 'Metrics & Analytics' — band_profiles.updated_at is stamped only by a content edit, never by the daily aggregate-stats counter rewrite (#1501)",
    file: "database/setup-complete.sql",
    find: "AFTER UPDATE OF name, name_normalized, description, photo_url, genre, social_links,\n  origin, origin_city, origin_region, contact_email, photo_alt_text, members,\n  for_fans_of, is_active ON band_profiles",
    replace: "AFTER UPDATE ON band_profiles",
    tests: ["functions/utils/__tests__/bandProfileUpdatedAt.test.js"],
  },
  {
    id: "band-profile-updated-at-skips-unchanged-values",
    invariant:
      "CLAUDE.md 'Metrics & Analytics' — re-saving identical content values (every admin save sends them all) does not stamp band_profiles.updated_at (#1501)",
    file: "database/setup-complete.sql",
    find: "WHEN OLD.name IS NOT NEW.name\n",
    replace: "WHEN 1 OR OLD.name IS NOT NEW.name\n",
    tests: ["functions/utils/__tests__/bandProfileUpdatedAt.test.js"],
  },
  {
    id: "users-role-trigger-refuses-unknown-role",
    invariant:
      "CLAUDE.md 'RBAC Roles' — users.role outside viewer/editor/admin is refused at the database, so an inherited-key role like 'constructor' can never be stored (#1287)",
    file: "database/setup-complete.sql",
    find: "BEFORE INSERT ON users\nWHEN NEW.role NOT IN ('viewer', 'editor', 'admin')",
    replace: "BEFORE INSERT ON users\nWHEN 0",
    tests: ["functions/utils/__tests__/roleCheckTriggers.test.js"],
  },
  {
    id: "signup-invite-single-redeem",
    invariant:
      "CLAUDE.md 'RBAC Roles' — an invite code creates at most one account: the user INSERT fires only while the invite is still unclaimed, in the same batch as the claim (#1255)",
    file: "functions/api/admin/auth/signup.js",
    // Keeps ONE bind parameter so the mutant fails on the race, not on a
    // bind-count error (CLAUDE.md "Hand-rolled mutation runs").
    find: "WHERE ${INVITE_STILL_OPEN}`,",
    replace: "WHERE ? IS NOT NULL`,",
    tests: ["functions/api/admin/auth/__tests__/signup.test.js"],
  },
  {
    id: "signup-invite-claim-requires-inserted-user",
    invariant:
      "CLAUDE.md 'RBAC Roles' — the invite claim fires only for the user this batch inserted, so an invite that closes mid-request is never stamped used with no user behind it (#1252 review)",
    file: "functions/api/admin/auth/signup.js",
    // Keeps the bind count so the mutant fails on the assertion, not a bind error.
    find: "AND EXISTS (SELECT 1 FROM users WHERE activation_token = ?)`,",
    replace: "AND ? IS NOT NULL`,",
    tests: ["functions/api/admin/auth/__tests__/signup.test.js"],
  },
  {
    id: "signup-invite-claim-no-second-clock-check",
    invariant:
      "CLAUDE.md 'RBAC Roles' — the invite claim does not re-check expiry; datetime('now') is not stable across a batch, so an invite expiring between INSERT and claim would leave a 201 signup with its invite reusable (#1252 review)",
    file: "functions/api/admin/auth/signup.js",
    find: "WHERE code = ? AND used_by_user_id IS NULL AND used_at IS NULL\n",
    replace: "WHERE code = ? AND used_by_user_id IS NULL AND used_at IS NULL AND expires_at > datetime('now')\n",
    tests: ["functions/api/admin/auth/__tests__/signup.test.js"],
  },
  {
    id: "event-edit-slug-validated",
    invariant:
      "CLAUDE.md 'Security Notes' — PUT /events/:id/edit enforces the event schema's slug format (#1276); a slug lands unescaped in sitemap <loc> and email hrefs",
    file: "functions/api/admin/events/[id]/edit.js",
    find: "if (!identity.valid) {",
    replace: "if (false) {",
    tests: ["functions/api/admin/events/__tests__/edit.test.js"],
  },
  {
    id: "event-duplicate-slug-validated",
    invariant:
      "CLAUDE.md 'Security Notes' — POST /events/:id/duplicate enforces the event schema's slug format (#1276)",
    file: "functions/api/admin/events/[id]/duplicate.js",
    find: "if (!identity.valid) {",
    replace: "if (false) {",
    tests: ["functions/api/admin/events/__tests__/events.test.js"],
  },
  {
    id: "sitemap-escapes-event-slug",
    invariant:
      "CLAUDE.md 'Security Notes' — every value interpolated into sitemap XML is escaped; a legacy slug with XML metacharacters must not reach <loc> raw (#1276)",
    file: "functions/sitemap.xml.js",
    find: "<loc>https://settimes.ca/event/${escapeXml(event.slug)}</loc>",
    replace: "<loc>https://settimes.ca/event/${event.slug}</loc>",
    tests: ["functions/__tests__/sitemap.test.js"],
  },
  {
    id: "sitemap-escapes-recap-slug",
    invariant:
      "CLAUDE.md 'Security Notes' — the recap <loc> escapes the event slug as well as the event <loc> does (#1276)",
    file: "functions/sitemap.xml.js",
    find: "<loc>https://settimes.ca/events/${escapeXml(event.slug)}/recap</loc>",
    replace: "<loc>https://settimes.ca/events/${event.slug}/recap</loc>",
    tests: ["functions/__tests__/sitemap.test.js"],
  },
  {
    id: "ical-description-single-escape",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — the iCal feed encodes a DESCRIPTION line break once; joining with a literal backslash-n before escaping makes calendars show the text \\n",
    file: "functions/api/feeds/ical.js",
    find: '.join("\\n");',
    replace: '.join("\\\\n");',
    tests: ["functions/api/feeds/__tests__/ical.test.js"],
  },
  {
    id: "ical-feed-cutoff-is-toronto-festival-day",
    invariant:
      "CLAUDE.md 'Server-side' (today/now is Toronto-local) — the iCal feed keeps an event until 06:00 Toronto after its last day; a UTC cutoff emptied it at 8 PM on Vol 18's show night",
    file: "functions/api/feeds/ical.js",
    find: "const params = [eventLocalFestivalToday()];",
    replace: "const params = [new Date().toISOString().slice(0, 10)];",
    tests: ["functions/api/feeds/__tests__/ical.test.js"],
  },
  {
    id: "ical-band-feed-names-only-public-artists",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — the band calendar names an artist only once they have a set in a public event past the reveal gate",
    file: "functions/api/feeds/ical.js",
    find: "WHERE p.band_profile_id = bp.id",
    replace: "WHERE p.band_profile_id = bp.id OR 1 = 1",
    tests: ["functions/api/feeds/__tests__/ical-band.test.js"],
  },
  {
    id: "ical-band-feed-respects-reveal-gate",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — an artist whose only set is unannounced on a reveal-mode event gets no named calendar",
    file: "functions/api/feeds/ical.js",
    find: "               AND (e.reveal_mode = 0 OR p.is_announced = 1)",
    replace: "               AND (e.reveal_mode = 0 OR p.is_announced = 1 OR 1 = 1)",
    tests: ["functions/api/feeds/__tests__/ical-band.test.js"],
  },
  {
    id: "ical-band-filter-scopes-to-one-artist",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — `?band=` filters the one shared iCal feed; dropping the predicate would hand every subscriber the whole festival under one artist's name",
    file: "functions/api/feeds/ical.js",
    find: "query += ` AND bp.id = ?`;",
    replace: "query += ` AND ? IS NOT NULL`;",
    tests: ["functions/api/feeds/__tests__/ical-band.test.js"],
  },
  {
    id: "wizard-past-date-is-toronto-festival-day",
    invariant:
      "CLAUDE.md 'Server-side' (today/now is Toronto-local) — the event wizard's past-date cutoff is the Toronto festival day, so tonight's show is never refused after 8 PM or after midnight (#1417)",
    file: "functions/api/admin/events/wizard.js",
    find: "const cutoffStr = eventLocalFestivalToday();",
    replace: "const cutoffStr = new Date().toISOString().slice(0, 10);",
    tests: ["functions/api/admin/events/__tests__/wizard.test.js"],
  },
  {
    id: "wizard-conflicts-via-detect-draft-conflicts",
    invariant:
      "CLAUDE.md 'Multi-row schedule saves check the FINAL state' — the wizard checks its whole new lineup through detectDraftConflicts, every row counted as changed (#1417)",
    file: "functions/api/admin/events/wizard.js",
    find: "changedIds: new Set(rows.map((r) => r.id))",
    replace: "changedIds: new Set()",
    tests: ["functions/api/admin/events/__tests__/wizard.test.js"],
  },
  {
    id: "metrics-artist-write-isolated",
    invariant:
      "CLAUDE.md 'Metrics & Analytics' — each D1 write in the beacon is isolated; a failing artist_daily_stats batch must not skip the writes after it (#1411)",
    file: "functions/api/metrics.js",
    find: 'logger.error("artist_daily_stats upsert failed; this batch\'s artist views and social clicks are lost", {',
    replace:
      'throw err; logger.error("artist_daily_stats upsert failed; this batch\'s artist views and social clicks are lost", {',
    tests: ["functions/api/__tests__/metrics.test.js"],
  },
  {
    id: "no-utc-calendar-day-in-functions",
    invariant:
      "CLAUDE.md 'Server-side' (today/now is Toronto-local) — a UTC calendar day anywhere in functions/ fails the source-scanning guard",
    file: "functions/api/events/timeline.js",
    find: "const today = eventLocalToday(); // YYYY-MM-DD",
    replace: "const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD",
    tests: ["functions/utils/__tests__/utcCalendarDayGuard.test.js"],
  },
  {
    id: "rbac-publish-requires-editor",
    invariant: "CLAUDE.md 'RBAC Roles' — publishing an event requires editor permission or higher",
    file: "functions/api/admin/events/[id]/publish.js",
    find: 'checkPermission(context, "editor")',
    replace: 'checkPermission(context, "viewer")',
    tests: ["functions/api/admin/__tests__/rbacBoundaries.test.js"],
  },
  {
    id: "rbac-caller-role-own-key",
    invariant:
      "CLAUDE.md 'RBAC Roles' — checkPermission looks up the caller's role as an own key; a bare lookup lets a role named constructor or __proto__ pass every check",
    file: "functions/api/admin/_middleware.js",
    find: "Object.hasOwn(roleHierarchy, role) ? roleHierarchy[role] : 0",
    replace: "roleHierarchy[role] || 0",
    tests: ["functions/api/admin/__tests__/checkPermissionCallerRole.test.js"],
  },
  {
    id: "api-csp-enforced-unless-dev",
    invariant:
      "CLAUDE.md 'Content-Security-Policy (strict, no unsafe-inline) — TWO sources' — the API CSP is enforced unless isDevRequest says dev; production runs with ENVIRONMENT unset, so an `=== \"production\"` check left it report-only (#1273)",
    file: "functions/_middleware.js",
    find: "        !isDevRequest(request, env);",
    replace: '        env?.ENVIRONMENT === "production";',
    tests: ["functions/__tests__/environmentFailsClosed.test.js"],
  },
  {
    id: "mfa-required-middleware-gate",
    invariant:
      "CLAUDE.md 'RBAC Roles' — an admin or editor without 2FA reaches only the enrolment routes; every other admin route answers 403 MFA_SETUP_REQUIRED (#1253)",
    file: "functions/api/admin/_middleware.js",
    find: "    const mfaResponse = mfaSetupRequiredResponse(request, normalizedUser);",
    replace: "    const mfaResponse = null;",
    tests: ["functions/api/admin/__tests__/mfaRequired.test.js"],
  },
  {
    id: "mfa-required-checkpermission-fallback",
    invariant:
      "CLAUDE.md 'RBAC Roles' — checkPermission's own session fallback enforces the same 2FA enrolment rule as the middleware (#1253)",
    file: "functions/api/admin/_middleware.js",
    find: "  const fallbackMfaResponse = mfaSetupRequiredResponse(request, normalizedUser);",
    replace: "  const fallbackMfaResponse = null;",
    tests: ["functions/api/admin/__tests__/mfaRequired.test.js"],
  },
  {
    id: "mfa-disable-refused-for-required-roles",
    invariant: "CLAUDE.md 'RBAC Roles' — admins and editors cannot turn 2FA off (#1253)",
    file: "functions/api/admin/mfa/disable.js",
    find: "  if (mfaRequiredForRole(auth.user.role)) {",
    replace: "  if (false) {",
    tests: ["functions/api/admin/mfa/__tests__/mfa-settings.test.js"],
  },
  {
    id: "mfa-enable-revokes-password-only-sessions",
    invariant:
      "CLAUDE.md 'RBAC Roles' — enrolling in 2FA revokes every session opened with the password alone, so a phished pre-enrolment session cannot inherit full access (#1253 review)",
    file: "functions/api/admin/mfa/enable.js",
    find: "    DB.prepare(`DELETE FROM lucia_sessions WHERE user_id = ? AND ${applied}`).bind(userId, userId, backupCodesJson),",
    replace:
      "    DB.prepare(`DELETE FROM lucia_sessions WHERE user_id = ? AND 0 AND ${applied}`).bind(userId, userId, backupCodesJson),",
    tests: ["functions/api/admin/__tests__/mfaRequired.test.js"],
  },
  {
    id: "mfa-enable-revokes-trusted-devices",
    invariant:
      "CLAUDE.md 'RBAC Roles' — enrolling in 2FA revokes trusted devices opened with the password alone (#1253 review)",
    file: "functions/api/admin/mfa/enable.js",
    find: "    DB.prepare(`DELETE FROM trusted_devices WHERE user_id = ? AND ${applied}`).bind(userId, userId, backupCodesJson),",
    replace:
      "    DB.prepare(`DELETE FROM trusted_devices WHERE user_id = ? AND 0 AND ${applied}`).bind(userId, userId, backupCodesJson),",
    tests: ["functions/api/admin/mfa/__tests__/mfa-settings.test.js"],
  },
  {
    id: "mfa-enable-loser-revokes-nothing",
    invariant:
      "CLAUDE.md 'RBAC Roles' — a concurrent MFA enable loser must not revoke the winner's sessions or trusted devices",
    file: "functions/api/admin/mfa/enable.js",
    find: '  const applied = "EXISTS (SELECT 1 FROM users WHERE id = ? AND backup_codes = ?)";',
    replace: '  const applied = "(1 OR EXISTS (SELECT 1 FROM users WHERE id = ? AND backup_codes = ?))";',
    tests: ["functions/api/admin/mfa/__tests__/mfa-settings.test.js"],
  },
  {
    id: "mfa-disable-bound-to-verified-factor",
    invariant:
      "CLAUDE.md 'RBAC Roles' — disabling 2FA writes only over the factor it verified, so a re-enrolment committing mid-request is not wiped (#1606)",
    file: "functions/api/admin/mfa/disable.js",
    find: "       WHERE id = ? AND totp_enabled = 1 AND totp_secret IS ?`,",
    replace: "       WHERE id = ? AND (1 OR totp_secret IS ?)`,",
    tests: ["functions/api/admin/mfa/__tests__/mfa-settings.test.js"],
  },
  {
    id: "mfa-disable-revokes-trusted-devices-atomically",
    invariant:
      "CLAUDE.md 'D1 transactions: no BEGIN/COMMIT, but DB.batch() is atomic' — disabling MFA and revoking trusted devices commit together",
    file: "functions/api/admin/mfa/disable.js",
    find: '    DB.prepare("DELETE FROM trusted_devices WHERE user_id = ?").bind(userId),',
    replace: '    DB.prepare("DELETE FROM trusted_devices WHERE user_id = ? AND 0").bind(userId),',
    tests: ["functions/api/admin/mfa/__tests__/mfa-settings.test.js"],
  },
  {
    id: "activation-link-token-in-fragment-signup",
    invariant:
      "CLAUDE.md 'Activation tokens are stored hashed' — the emailed link carries the token in the fragment, never the query string, so it is not logged (#1592)",
    file: "functions/api/admin/auth/signup.js",
    find: "activationUrl.hash = new URLSearchParams({ token: activationToken }).toString();",
    replace: 'activationUrl.searchParams.set("token", activationToken);',
    tests: ["functions/api/admin/auth/__tests__/signup.test.js"],
  },
  {
    id: "activation-link-token-in-fragment-resend",
    invariant:
      "CLAUDE.md 'Activation tokens are stored hashed' — a resent activation link carries the token in the fragment, never the query string (#1592)",
    file: "functions/api/auth/resend-activation.js",
    find: "activationUrl.hash = new URLSearchParams({ token: activationToken }).toString();",
    replace: 'activationUrl.searchParams.set("token", activationToken);',
    tests: ["functions/api/auth/__tests__/resend-activation.test.js"],
  },
  {
    id: "invite-link-code-in-fragment",
    invariant:
      "CLAUDE.md 'Invite codes are stored hashed' — the invite link carries the code in the fragment, never the query string, so it is not logged (#1592)",
    file: "functions/api/admin/users.js",
    find: "inviteUrl.hash = new URLSearchParams({ code: inviteCode }).toString();",
    replace: 'inviteUrl.searchParams.set("code", inviteCode);',
    tests: ["functions/api/admin/invite-codes/__tests__/invite-codes.test.js"],
  },
  {
    id: "admin-reset-revokes-trusted-devices-atomically",
    invariant:
      "CLAUDE.md 'D1 transactions: no BEGIN/COMMIT, but DB.batch() is atomic' — an admin password reset does not mint a token or revoke access partially",
    file: "functions/api/admin/users/[id]/reset-password.js",
    find: '      DB.prepare("DELETE FROM trusted_devices WHERE user_id = ?").bind(userId),',
    replace: '      DB.prepare("DELETE FROM trusted_devices WHERE user_id = ? AND 0").bind(userId),',
    tests: ["functions/api/admin/users/__tests__/reset-password.test.js"],
  },
  {
    id: "login-rehash-never-overwrites-a-reset",
    invariant:
      "CLAUDE.md 'PBKDF2, not bcrypt' — login's opportunistic rehash is bound to the hash it read, so a reset landing mid-login is never undone (#1606 review)",
    file: "functions/api/admin/auth/login.js",
    find: 'WHERE id = ? AND password_hash = ?")',
    replace: 'WHERE id = ? AND (1 OR password_hash = ?)")',
    tests: ["functions/api/admin/__tests__/login.test.js"],
  },
  {
    id: "login-refuses-when-password-changed",
    invariant:
      "CLAUDE.md 'RBAC Roles' — a password reset committing during login's password check leaves that login with no session (#1606 review)",
    file: "functions/api/admin/auth/login.js",
    find: 'AND totp_secret IS ? AND password_hash IS ?",',
    replace: 'AND totp_secret IS ? AND (1 OR password_hash IS ?)",',
    tests: ["functions/api/admin/__tests__/login.test.js"],
  },
  {
    id: "login-withdraws-challenge-when-credentials-changed",
    invariant:
      "CLAUDE.md 'RBAC Roles' — a reset or factor change landing during a 2FA user's password check leaves no MFA challenge to complete (#1606 review)",
    file: "functions/api/admin/auth/login.js",
    find: '      if (!(await credentialsUnchanged())) {\n        await DB.prepare("DELETE FROM mfa_challenges',
    replace: '      if (false) {\n        await DB.prepare("DELETE FROM mfa_challenges',
    tests: ["functions/api/admin/__tests__/login.test.js"],
  },
  {
    id: "login-recheck-follows-own-secret-reencryption",
    invariant:
      "CLAUDE.md 'RBAC Roles' — login's re-check compares against the secret it re-encrypted, so a legacy-secret 2FA login is not falsely refused (#1606 review)",
    file: "functions/api/admin/auth/login.js",
    find: "if (reencrypted?.meta?.changes !== 0) currentSecret = totpSecretState.encryptedSecret;",
    replace: "void reencrypted;",
    tests: ["functions/api/admin/__tests__/login.test.js"],
  },
  {
    id: "login-refuses-when-factor-changed",
    invariant:
      "CLAUDE.md 'RBAC Roles' — a login whose 2FA read went stale (the owner enrolled during the password check) issues no session and signs nobody out (#1606)",
    file: "functions/api/admin/auth/login.js",
    find: '  if (!(await credentialsUnchanged())) {\n      logger.warn("login refused',
    replace: '  if (false) {\n      logger.warn("login refused',
    tests: ["functions/api/admin/__tests__/login.test.js"],
  },
  {
    id: "login-withdraws-session-when-factor-changed",
    invariant:
      "CLAUDE.md 'RBAC Roles' — a factor change committing after login creates its session withdraws that session (#1606)",
    file: "functions/api/admin/auth/login.js",
    find: "    if (!(await credentialsUnchanged())) {\n      await lucia.invalidateSession(session.id);",
    replace: "    if (false) {\n      await lucia.invalidateSession(session.id);",
    tests: ["functions/api/admin/__tests__/login.test.js"],
  },
  {
    id: "mfa-enable-bound-to-verified-secret",
    invariant:
      "CLAUDE.md 'RBAC Roles' — enabling 2FA writes only if the pending secret is still the one the code was verified against, so a second setup or an admin reset mid-request wins (#1253 review)",
    file: "functions/api/admin/mfa/enable.js",
    find: "     WHERE id = ? AND totp_enabled = 0 AND totp_secret = ?\n",
    replace: "     WHERE id = ? AND totp_enabled = 0 AND ? IS NOT NULL\n",
    tests: ["functions/api/admin/mfa/__tests__/mfa-settings.test.js"],
  },
  {
    id: "mfa-enable-session-dropped-after-concurrent-reset",
    invariant:
      "CLAUDE.md 'RBAC Roles' — a reset committing between enrolment and session issue must not leave the freshly issued session alive (#1253 review)",
    file: "functions/api/admin/mfa/enable.js",
    find: "  if (!stillEnrolled) {",
    replace: "  if (false) {",
    tests: ["functions/api/admin/mfa/__tests__/mfa-settings.test.js"],
  },
  {
    id: "mfa-login-backup-code-spend-not-restored",
    invariant:
      "CLAUDE.md 'RBAC Roles' — a login writes backup codes only over the list it verified, so a concurrent login cannot restore a spent code (#1253 review)",
    file: "functions/api/admin/auth/mfa/verify.js",
    find: "AND backup_codes IS ?`,",
    replace: "AND (? IS NULL OR 1)`,",
    tests: ["functions/api/admin/auth/__tests__/mfa.test.js"],
  },
  {
    id: "mfa-backup-codes-regen-bound-to-enrolled-secret",
    invariant:
      "CLAUDE.md 'RBAC Roles' — regenerating backup codes never writes an old secret back over an admin reset (#1253 review)",
    file: "functions/api/admin/mfa/backup-codes.js",
    find: 'WHERE id = ? AND totp_enabled = 1 AND totp_secret = ?",',
    replace: 'WHERE id = ? AND ? IS NOT NULL",',
    tests: ["functions/api/admin/mfa/__tests__/mfa-settings.test.js"],
  },
  {
    id: "mfa-reenrol-login-ignores-pending-secret",
    invariant:
      "CLAUDE.md 'RBAC Roles' — a pending (re-enrolment) secret never authenticates anything: login keeps verifying against totp_secret, so the old app works until enable swaps them (#1318)",
    file: "functions/api/admin/auth/mfa/verify.js",
    find: "             u.totp_secret,\n",
    replace: "             COALESCE(u.totp_pending_secret, u.totp_secret) AS totp_secret,\n",
    tests: ["functions/api/admin/mfa/__tests__/mfa-reenrol.test.js"],
  },
  {
    id: "mfa-reenrol-enable-clears-pending",
    invariant:
      "CLAUDE.md 'RBAC Roles' — confirming the new authenticator app promotes the pending secret and clears it, so it cannot be promoted twice or linger (#1318)",
    file: "functions/api/admin/mfa/enable.js",
    find: "         SET totp_secret = ?, totp_pending_secret = NULL, backup_codes = ?, totp_last_step = ?\n",
    replace: "         SET totp_secret = ?, backup_codes = ?, totp_last_step = ?\n",
    tests: ["functions/api/admin/mfa/__tests__/mfa-reenrol.test.js"],
  },
  {
    id: "mfa-reenrol-enable-bound-to-pending-secret",
    invariant:
      "CLAUDE.md 'RBAC Roles' — the swap is bound to the pending secret the code was verified against, so a second setup mid-confirm wins instead of being overwritten (#1318)",
    file: "functions/api/admin/mfa/enable.js",
    find: "totp_secret IS ? AND totp_pending_secret = ?`,",
    replace: "totp_secret IS ? AND ? IS NOT NULL`,",
    tests: ["functions/api/admin/mfa/__tests__/mfa-reenrol.test.js"],
  },
  {
    id: "mfa-reenrol-setup-requires-code",
    invariant:
      "CLAUDE.md 'RBAC Roles' — setup while 2FA is on refuses without a code (409 MFA_CODE_REQUIRED_TO_REENROL) and stores nothing (#1318)",
    file: "functions/api/admin/mfa/setup.js",
    find: "    if (!code) {",
    replace: "    if (false) {",
    tests: ["functions/api/admin/mfa/__tests__/mfa-reenrol.test.js"],
  },
  {
    id: "mfa-reenrol-setup-requires-valid-proof",
    invariant:
      "CLAUDE.md 'RBAC Roles' — setup while 2FA is on stores a pending secret only after a valid current TOTP or backup code (#1318)",
    file: "functions/api/admin/mfa/setup.js",
    find: "    if (matchedStep === null && remainingBackupCodes === null) {",
    replace: "    if (false) {",
    tests: ["functions/api/admin/mfa/__tests__/mfa-reenrol.test.js"],
  },
  {
    id: "mfa-reenrol-guesses-share-the-user-limit",
    invariant:
      "CLAUDE.md 'RBAC Roles' — re-enrolment proof guesses count toward the per-user 2FA guess limit shared with step-up, backup-codes and disable (#1318)",
    file: "functions/utils/authAttempts.js",
    find: "    AUTH_ATTEMPT_TYPES.mfaReenrol,\n  ];",
    replace: "  ];",
    tests: ["functions/api/admin/mfa/__tests__/mfa-reenrol.test.js"],
  },
  {
    id: "mfa-reenrol-pending-secret-expires",
    invariant:
      "CLAUDE.md 'RBAC Roles' \u2014 an abandoned re-enrolment's pending secret is refused after 15 minutes, so a later session holder cannot confirm it (#1318)",
    file: "functions/api/admin/mfa/enable.js",
    find: "  if (reenrolling && !pendingSecretIsLive(user.totp_pending_set_at)) {",
    replace: "  if (false) {",
    tests: ["functions/api/admin/mfa/__tests__/mfa-reenrol.test.js"],
  },
  {
    id: "mfa-reenrol-confirm-goes-through-guess-gate",
    invariant:
      "CLAUDE.md 'RBAC Roles' \u2014 confirming a re-enrolment in mfa/enable guesses through beginMfaGuess, sharing the per-user limit (#1318)",
    file: "functions/api/admin/mfa/enable.js",
    find: "  if (reenrolling) {\n    const gate = await beginMfaGuess(DB, {",
    replace: "  if (false) {\n    const gate = await beginMfaGuess(DB, {",
    tests: ["functions/api/admin/mfa/__tests__/mfa-reenrol.test.js"],
  },
  {
    id: "mfa-reset-clears-pending-secret",
    invariant:
      "CLAUDE.md 'RBAC Roles' — an admin 2FA reset clears the pending re-enrolment secret with the factor (#1318)",
    file: "functions/api/admin/users/[id]/reset-mfa.js",
    find: "totp_secret = NULL, totp_pending_secret = NULL, backup_codes = NULL",
    replace: "totp_secret = NULL, backup_codes = NULL",
    tests: ["functions/api/admin/users/__tests__/reset-mfa.test.js"],
  },
  {
    id: "mfa-disable-clears-pending-secret",
    invariant: "CLAUDE.md 'RBAC Roles' — disabling 2FA clears the pending re-enrolment secret with the factor (#1318)",
    file: "functions/api/admin/mfa/disable.js",
    find: "totp_secret = NULL, totp_pending_secret = NULL, backup_codes = NULL",
    replace: "totp_secret = NULL, backup_codes = NULL",
    tests: ["functions/api/admin/mfa/__tests__/mfa-reenrol.test.js"],
  },
  {
    id: "mfa-first-setup-clears-pending-secret",
    invariant:
      "CLAUDE.md 'RBAC Roles' — a first-time setup overwriting the factor clears any leftover pending secret (#1318)",
    file: "functions/api/admin/mfa/setup.js",
    find: "SET totp_secret = ?, totp_pending_secret = NULL, totp_enabled = 0",
    replace: "SET totp_secret = ?, totp_enabled = 0",
    tests: ["functions/api/admin/mfa/__tests__/mfa-reenrol.test.js"],
  },
  {
    id: "mfa-enrolment-notice-sent",
    invariant:
      "CLAUDE.md 'RBAC Roles' — every account owner is emailed when 2FA is turned on, first-time or by re-enrolment (#1318)",
    file: "functions/utils/mfaNotice.js",
    find: "  if (!to) {",
    replace: "  if (true) {",
    tests: ["functions/api/admin/mfa/__tests__/mfa-reenrol.test.js"],
  },
  {
    id: "mfa-enrolment-notice-failure-never-fails-enable",
    invariant:
      "CLAUDE.md 'RBAC Roles' — a failed enrolment notice is logged and never fails or alters the committed enable (#1318)",
    file: "functions/utils/mfaNotice.js",
    find: "  })().catch((error) => {",
    replace: "  })().catch((error) => {\n    throw error;",
    tests: ["functions/api/admin/mfa/__tests__/mfa-reenrol.test.js"],
  },
  {
    id: "step-up-reset-mfa-requires-step-up",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' — resetting another user's 2FA needs a recent step-up on this session (#1324)",
    file: "functions/api/admin/users/[id]/reset-mfa.js",
    find: "  if (stepUpDenied) return stepUpDenied;",
    replace: "  if (false) return stepUpDenied;",
    tests: ["functions/api/admin/__tests__/stepUpBoundaries.test.js"],
  },
  {
    id: "step-up-window-enforced",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' — a step-up older than the 5-minute window no longer counts (#1324)",
    file: "functions/utils/stepUp.js",
    find: "AND step_up_at IS NOT NULL AND step_up_at > unixepoch() - ?`,",
    replace: "AND step_up_at IS NOT NULL AND ? IS NOT NULL`,",
    tests: ["functions/api/admin/__tests__/stepUpBoundaries.test.js"],
  },
  {
    id: "step-up-bound-to-this-session",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' — a step-up on another session of the same user does not count (#1324)",
    file: "functions/utils/stepUp.js",
    find: "WHERE id = ? AND user_id = ? AND step_up_at",
    replace: "WHERE ? IS NOT NULL AND user_id = ? AND step_up_at",
    tests: ["functions/api/admin/__tests__/stepUpBoundaries.test.js"],
  },
  {
    id: "step-up-refuses-api-keys",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' — an API key never satisfies step-up, even on a stamped session (#1324)",
    file: "functions/utils/stepUp.js",
    find: "  if (context.data?.apiKey) {",
    replace: "  if (false) {",
    tests: ["functions/api/admin/__tests__/stepUpBoundaries.test.js"],
  },
  {
    id: "step-up-backup-code-spend-bound-to-read-list",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' — a backup code is spent only over the list that was read, so a replay or concurrent spend cannot also stamp (#1324)",
    file: "functions/api/admin/mfa/step-up.js",
    find: '? "totp_enabled = ? AND totp_secret IS ? AND backup_codes IS ?"',
    replace: '? "totp_enabled = ? AND totp_secret IS ? AND (? IS NULL OR 1)"',
    tests: ["functions/api/admin/mfa/__tests__/step-up.test.js"],
  },
  {
    id: "step-up-wrong-code-is-400-not-401",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 a wrong step-up code is 400 INVALID_MFA_CODE; a 401 would sign the user out in the admin client (#1324)",
    file: "functions/api/admin/mfa/step-up.js",
    find: '    return json(400, {\n      error: "Authentication failed",',
    replace: '    return json(401, {\n      error: "Authentication failed",',
    tests: ["functions/api/admin/mfa/__tests__/step-up.test.js"],
  },
  {
    id: "mfa-enable-wrong-code-is-400-not-401",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 a wrong code on mfa/enable is 400, never a 401 that signs the user out (#1324)",
    file: "functions/api/admin/mfa/enable.js",
    find: '        message: "Invalid authentication code",\n      }),\n      {\n        status: 400,',
    replace: '        message: "Invalid authentication code",\n      }),\n      {\n        status: 401,',
    tests: ["functions/api/admin/mfa/__tests__/wrong-code-status.test.js"],
  },
  {
    id: "mfa-disable-wrong-code-is-400-not-401",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 a wrong code on mfa/disable is 400, never a 401 that signs the user out (#1324)",
    file: "functions/api/admin/mfa/disable.js",
    find: '        message: "Invalid authentication code",\n      }),\n      {\n        status: 400,',
    replace: '        message: "Invalid authentication code",\n      }),\n      {\n        status: 401,',
    tests: ["functions/api/admin/mfa/__tests__/wrong-code-status.test.js"],
  },
  {
    id: "mfa-backup-codes-wrong-code-is-400-not-401",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 a wrong code on mfa/backup-codes is 400, never a 401 that signs the user out (#1324)",
    file: "functions/api/admin/mfa/backup-codes.js",
    find: '        message: "Invalid authentication code",\n      }),\n      {\n        status: 400,',
    replace: '        message: "Invalid authentication code",\n      }),\n      {\n        status: 401,',
    tests: ["functions/api/admin/mfa/__tests__/wrong-code-status.test.js"],
  },
  {
    id: "step-up-user-limit-counts-every-guess-endpoint",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 the per-user lockout counts failures across step-up, backup-codes and disable together (#1324)",
    file: "functions/utils/authAttempts.js",
    find: "    AUTH_ATTEMPT_TYPES.mfaStepUp,\n    AUTH_ATTEMPT_TYPES.mfaBackupCodes,\n    AUTH_ATTEMPT_TYPES.mfaDisable,\n",
    replace: "    AUTH_ATTEMPT_TYPES.mfaStepUp,\n",
    tests: ["functions/api/admin/mfa/__tests__/step-up.test.js"],
  },
  {
    id: "step-up-user-limit-threshold",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 ten failed guesses per hour per user, no IP in the key, locks step-up (#1324)",
    file: "functions/api/admin/mfa/step-up.js",
    find: "    maxFailures: MFA_GUESS_LIMIT.maxFailures + 1,",
    replace: "    maxFailures: 1000,",
    tests: ["functions/api/admin/mfa/__tests__/step-up.test.js"],
  },
  {
    id: "step-up-lockout-ends-the-session",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 hitting the per-user limit deletes the session (#1324)",
    file: "functions/api/admin/mfa/step-up.js",
    find: '    await DB.prepare("DELETE FROM lucia_sessions WHERE id = ?").bind(sessionId).run();',
    replace: "    // session kept",
    tests: ["functions/api/admin/mfa/__tests__/step-up.test.js"],
  },
  {
    id: "step-up-records-attempt-before-verifying",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 the attempt is recorded as a failed row BEFORE the code is checked, so concurrent guesses count each other (#1324)",
    file: "functions/api/admin/mfa/step-up.js",
    find: '    failureReason: "pending",\n    ipAddress,\n    success: false,',
    replace: '    failureReason: "pending",\n    ipAddress,\n    success: true,',
    tests: ["functions/api/admin/mfa/__tests__/step-up.test.js"],
  },
  {
    id: "step-up-spend-and-stamp-commit-together",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 a backup-code spend carries the same session predicate as the stamp, so if either loses neither applies (#1324)",
    file: "functions/api/admin/mfa/step-up.js",
    find: "SET backup_codes = ?\n         WHERE id = ? AND ${factorPredicate} AND ${sessionStillExists}",
    replace: "SET backup_codes = ?\n         WHERE id = ? AND ${factorPredicate} AND (? IS NOT NULL AND ? IS NOT NULL)",
    tests: ["functions/api/admin/mfa/__tests__/step-up.test.js"],
  },
  {
    id: "step-up-success-record-never-fails-the-request",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 a failing attempt-record write never turns a landed step-up into an error (#1324)",
    file: "functions/api/admin/mfa/step-up.js",
    find: '    console.error("[MFA Step-up] Failed to settle auth attempt:", error?.message || error);',
    replace: "    throw error;",
    tests: ["functions/api/admin/mfa/__tests__/step-up.test.js"],
  },
  {
    id: "step-up-secret-error-is-recorded",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 an unreadable TOTP secret records a failed attempt before the 500 (#1324)",
    file: "functions/api/admin/mfa/step-up.js",
    find: 'failureReason: "totp_secret_error"',
    replace: 'failureReason: "x"',
    tests: ["functions/api/admin/mfa/__tests__/step-up.test.js"],
  },
  {
    id: "rbac-role-check-refuses-before-step-up",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 the role check on an identity route refuses a lower role (the boundary test steps the caller up so only the role check can) (#1324)",
    file: "functions/api/admin/users/[id]/reset-mfa.js",
    find: "  if (permCheck.error) {\n    return permCheck.response;\n  }",
    replace: "  if (false) {\n    return permCheck.response;\n  }",
    tests: ["functions/api/admin/__tests__/rbacBoundaries.test.js"],
  },
  {
    id: "step-up-middleware-passes-session-to-handlers",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 the real middleware hands the session to the handler, so a stamped session satisfies step-up (#1324)",
    file: "functions/api/admin/_middleware.js",
    find: "      session: sessionData,",
    replace: "      session: undefined,",
    tests: ["functions/api/admin/__tests__/stepUpBoundaries.test.js"],
  },
  {
    id: "step-up-toggle-status-both-directions",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 reactivating a user needs step-up as much as deactivating (#1324)",
    file: "functions/api/admin/users/[id]/toggle-status.js",
    find: "  if (stepUpDenied) return stepUpDenied;",
    replace: "  if (false) return stepUpDenied;",
    tests: ["functions/api/admin/__tests__/stepUpBoundaries.test.js"],
  },
  {
    id: "step-up-patch-reactivation",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 PATCH that flips an inactive user to active needs step-up (#1324)",
    file: "functions/api/admin/users/[id].js",
    find: "(isActive !== undefined && Boolean(isActive) && Number(user.is_active) === 0);",
    replace: "false;",
    tests: ["functions/api/admin/__tests__/stepUpBoundaries.test.js"],
  },
  {
    id: "step-up-patch-same-role-pinned-to-read-state",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 a same-role PATCH (no step-up) is pinned to the role it read, so a concurrent demotion is not undone (#1324)",
    file: "functions/api/admin/users/[id].js",
    find: "const guardsRole = role !== undefined && !roleChanged;",
    replace: "const guardsRole = false;",
    tests: ["functions/api/admin/__tests__/stepUpBoundaries.test.js"],
  },
  {
    id: "mfa-guess-gate-per-user-threshold",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 backup-codes and disable share the per-user guess limit (10 per hour, no IP) (#1324)",
    file: "functions/utils/mfaGuessGate.js",
    find: "    maxFailures: MFA_GUESS_LIMIT.maxFailures + 1,",
    replace: "    maxFailures: 1000,",
    tests: ["functions/api/admin/mfa/__tests__/mfa-guess-limit.test.js"],
  },
  {
    id: "mfa-guess-gate-lockout-ends-session",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 hitting the per-user limit on backup-codes or disable deletes the session (#1324)",
    file: "functions/utils/mfaGuessGate.js",
    find: '      await DB.prepare("DELETE FROM lucia_sessions WHERE id = ?").bind(sessionId).run();',
    replace: "      // session kept",
    tests: ["functions/api/admin/mfa/__tests__/mfa-guess-limit.test.js"],
  },
  {
    id: "mfa-backup-codes-enforces-guess-limit",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 backup-codes actually enforces the shared guess limit, since a correct TOTP there returns plaintext backup codes (#1324)",
    file: "functions/api/admin/mfa/backup-codes.js",
    find: "  if (limited) {",
    replace: "  if (false) {",
    tests: ["functions/api/admin/mfa/__tests__/mfa-guess-limit.test.js"],
  },
  {
    id: "mfa-disable-enforces-guess-limit",
    invariant:
      "CLAUDE.md 'Step-up re-authentication for identity changes' \u2014 disable actually enforces the shared guess limit (#1324)",
    file: "functions/api/admin/mfa/disable.js",
    find: "  if (limited) {",
    replace: "  if (false) {",
    tests: ["functions/api/admin/mfa/__tests__/mfa-guess-limit.test.js"],
  },
  {
    id: "totp-login-step-claim-is-conditional",
    invariant:
      "CLAUDE.md 'RBAC Roles' \u2014 one accepted TOTP code per time step per user: the login step write is conditional, so two parallel logins with one code cannot both win (#1333)",
    file: "functions/api/admin/auth/mfa/verify.js",
    find: "AND (totp_last_step IS NULL OR totp_last_step < ?)`,",
    replace: "AND ? IS NOT NULL`,",
    tests: ["functions/api/admin/mfa/__tests__/totp-replay.test.js"],
  },
  {
    id: "totp-step-up-claim-is-in-the-stamp-predicate",
    invariant:
      "CLAUDE.md 'RBAC Roles' \u2014 the step-up stamp commits only if the TOTP step is still unspent, so a parallel request with the same code cannot also stamp (#1333)",
    file: "functions/api/admin/mfa/step-up.js",
    find: "? `${baseFactorPredicate} AND (totp_last_step IS NULL OR totp_last_step < ?)`",
    replace: "? `${baseFactorPredicate} AND ? IS NOT NULL`",
    tests: ["functions/api/admin/mfa/__tests__/totp-replay.test.js"],
  },
  {
    id: "totp-step-must-be-strictly-greater",
    invariant:
      "CLAUDE.md 'RBAC Roles' \u2014 a code is accepted only when its step is strictly greater than users.totp_last_step; an equal step is a replay (#1333)",
    file: "functions/utils/totp.js",
    find: "lastStep === undefined || step > lastStep);",
    replace: "lastStep === undefined || step >= lastStep);",
    tests: ["functions/utils/__tests__/totp.test.js", "functions/api/admin/mfa/__tests__/totp-replay.test.js"],
  },
  {
    id: "totp-verify-returns-the-matched-step",
    invariant:
      "CLAUDE.md 'RBAC Roles' \u2014 verifyTotpStep returns the matched time-step counter, which callers record; losing it makes replay protection a no-op (#1333)",
    file: "functions/utils/totp.js",
    find: "  return matchedStep;\n}",
    replace: "  return matchedStep === null ? null : 0;\n}",
    tests: ["functions/utils/__tests__/totp.test.js", "functions/api/admin/mfa/__tests__/totp-replay.test.js"],
  },
  {
    id: "totp-disable-step-claim-is-conditional",
    invariant:
      "CLAUDE.md 'RBAC Roles' \u2014 mfa/disable claims the TOTP step with a conditional write before it acts (#1333)",
    file: "functions/api/admin/mfa/disable.js",
    find: "AND (totp_last_step IS NULL OR totp_last_step < ?)`,",
    replace: "AND ? IS NOT NULL`,",
    tests: ["functions/api/admin/mfa/__tests__/totp-replay.test.js"],
  },
  {
    id: "totp-backup-codes-step-claim-is-conditional",
    invariant:
      "CLAUDE.md 'RBAC Roles' \u2014 mfa/backup-codes claims the TOTP step with a conditional write before it issues codes (#1333)",
    file: "functions/api/admin/mfa/backup-codes.js",
    find: "AND (totp_last_step IS NULL OR totp_last_step < ?)`,",
    replace: "AND ? IS NOT NULL`,",
    tests: ["functions/api/admin/mfa/__tests__/totp-replay.test.js"],
  },
  {
    id: "totp-login-replay-answers-already-used",
    invariant:
      "CLAUDE.md 'Step-up re-authentication' \u2014 a code that matches but whose step is spent is answered TOTP_CODE_ALREADY_USED, not as a wrong code (#1333)",
    file: "functions/api/admin/auth/mfa/verify.js",
    find: "if (!verified && replayedCode) {",
    replace: "if (false) {",
    tests: ["functions/api/admin/mfa/__tests__/totp-replay.test.js"],
  },
  {
    id: "totp-step-up-replay-answers-already-used",
    invariant:
      "CLAUDE.md 'Step-up re-authentication' \u2014 step-up answers a spent step with TOTP_CODE_ALREADY_USED, not INVALID_MFA_CODE (#1333)",
    file: "functions/api/admin/mfa/step-up.js",
    find: "if (!verified && replayedCode) {",
    replace: "if (false) {",
    tests: ["functions/api/admin/mfa/__tests__/totp-replay.test.js"],
  },
  {
    id: "totp-step-up-deleted-session-is-not-a-guess",
    invariant:
      "CLAUDE.md 'Step-up re-authentication' \u2014 a step-up whose stamp lost to a deleted session is 401 session_gone, never counted as a replayed code (#1333)",
    file: "functions/api/admin/mfa/step-up.js",
    find: "if (factorRow.last_step !== null && factorRow.last_step >= matchedStep) {",
    replace: "if (true) {",
    tests: ["functions/api/admin/mfa/__tests__/totp-replay.test.js"],
  },
  {
    id: "totp-admin-reset-clears-spent-step",
    invariant:
      "CLAUDE.md 'RBAC Roles' \u2014 an admin 2FA reset clears totp_last_step, so a stale step from the old secret cannot refuse the new authenticator (#1333)",
    file: "functions/api/admin/users/[id]/reset-mfa.js",
    find: "backup_codes = NULL, totp_last_step = NULL, updated_at",
    replace: "backup_codes = NULL, updated_at",
    tests: ["functions/api/admin/mfa/__tests__/totp-replay.test.js"],
  },
  {
    id: "mfa-login-counts-guess-when-secret-unreadable",
    invariant:
      "CLAUDE.md 'RBAC Roles' \u2014 a login guess made while the TOTP secret cannot be loaded still counts toward the rate limit (#1335)",
    file: "functions/api/admin/auth/mfa/verify.js",
    find: 'await writeAuthAttempt(DB, {\n        attemptType: AUTH_ATTEMPT_TYPES.mfa,\n        email: challenge.email,\n        failureReason: "totp_secret_error",\n        ipAddress,\n        success: false,\n        userAgent,\n        userId: challenge.user_id,\n      });',
    replace: "// attempt not recorded",
    tests: ["functions/api/admin/auth/__tests__/mfa.test.js"],
  },
  {
    id: "poster-source-only-event-poster-keys",
    invariant:
      "CLAUDE.md 'Poster-led event palettes' \u2014 the same-origin poster read serves only event-posters/ keys on the poster host (#1248)",
    file: "functions/api/admin/events/posters.js",
    find: "const POSTER_KEY = /^\\/event-posters\\/[a-z0-9._-]+$/;",
    replace: "const POSTER_KEY = /^\\/.+$/;",
    tests: ["functions/api/admin/events/__tests__/posters-source.test.js"],
  },
  {
    id: "poster-source-same-host-only",
    invariant: "CLAUDE.md 'Poster-led event palettes' \u2014 a URL on any other host never reaches storage (#1248)",
    file: "functions/api/admin/events/posters.js",
    find: "  if (posterUrl.origin !== posterHost.origin || posterUrl.search || !POSTER_KEY.test(posterUrl.pathname)) {",
    replace: "  if (posterUrl.search || !POSTER_KEY.test(posterUrl.pathname)) {",
    tests: ["functions/api/admin/events/__tests__/posters-source.test.js"],
  },
  {
    id: "theme-colors-shape-checked",
    invariant:
      "CLAUDE.md 'Poster-led event palettes' \u2014 theme_colors must be a version 1 palette of #rrggbb colours, never arbitrary JSON (#1248)",
    file: "functions/utils/themeColors.js",
    find: "  if (!isValidThemeColors(parsed)) {",
    replace: "  if (false) {",
    tests: [
      "functions/utils/__tests__/themeColors.test.js",
      "functions/api/admin/events/__tests__/idHandlerCoverage.test.js",
      "functions/api/admin/events/__tests__/events.test.js",
    ],
  },
  {
    id: "theme-colors-hex-only",
    invariant:
      "CLAUDE.md 'Poster-led event palettes' \u2014 a palette colour is #rrggbb, so nothing else reaches a CSS custom property (#1248)",
    file: "functions/utils/themeColors.js",
    find: "const HEX = /^#[0-9a-f]{6}$/i;",
    replace: "const HEX = /^#/i;",
    tests: [
      "functions/utils/__tests__/themeColors.test.js",
      "functions/api/admin/events/__tests__/idHandlerCoverage.test.js",
    ],
  },
  {
    id: "venue-ink-least-used",
    invariant: "CLAUDE.md 'Poster-led event palettes' \u2014 a new venue gets the least-used stamp ink (#1248)",
    file: "functions/utils/venueInk.js",
    find: "    if ((uses.get(ink) ?? 0) < (uses.get(best) ?? 0)) best = ink;",
    replace: "",
    tests: ["functions/utils/__tests__/venueInk.test.js", "functions/api/admin/venues/__tests__/venues.test.js"],
  },
  {
    id: "theme-colors-stored-reserialised",
    invariant:
      "CLAUDE.md 'Poster-led event palettes' \u2014 theme_colors is stored re-serialised from what was checked, so a hidden duplicate key never reaches the row (#1248)",
    file: "functions/utils/themeColors.js",
    find: "  return { valid: true, value: JSON.stringify(parsed) };",
    replace: "  return { valid: true, value: json };",
    tests: [
      "functions/utils/__tests__/themeColors.test.js",
      "functions/api/admin/events/__tests__/idHandlerCoverage.test.js",
      "functions/api/admin/events/__tests__/events.test.js",
    ],
  },
  {
    id: "theme-colors-names-its-poster",
    invariant:
      "CLAUDE.md 'Poster-led event palettes' \u2014 a palette records the https URL of the poster it was read from (#1248)",
    file: "functions/utils/themeColors.js",
    find: "  if (value.v !== 1 || !SOURCES.includes(value.source) || !isHttpsUrl(value.poster)) return false;",
    replace: "  if (value.v !== 1 || !SOURCES.includes(value.source)) return false;",
    tests: ["functions/utils/__tests__/themeColors.test.js"],
  },
  {
    id: "venue-ink-wizard-venues",
    invariant:
      "CLAUDE.md 'Poster-led event palettes' \u2014 a venue the event wizard creates gets a stamp ink too (#1248)",
    file: "functions/api/admin/events/wizard.js",
    find: "        const inkColor = await inkForNewVenueOrNull(DB, v.name);",
    replace: "        const inkColor = null;",
    tests: ["functions/api/admin/events/__tests__/wizard.test.js"],
  },
  {
    id: "venue-name-match-wizard",
    invariant:
      "CLAUDE.md 'Poster-led event palettes' \u2014 a venue is matched on a normalised name (trimmed, single-spaced, case-insensitive), so the wizard reuses 'The Iron Horse' for 'the iron horse' instead of creating a second venue with its own ink (#1538)",
    file: "functions/api/admin/events/wizard.js",
    find: "      const existing = await findVenueByName(DB, v.name);",
    replace: '      const existing = await DB.prepare("SELECT id FROM venues WHERE name = ?").bind(v.name).first();',
    tests: ["functions/api/admin/events/__tests__/wizard.test.js"],
  },
  {
    id: "venue-name-match-create",
    invariant:
      "CLAUDE.md 'Poster-led event palettes' \u2014 POST /api/admin/venues refuses a case or whitespace variant of an existing venue name with 409 (#1538)",
    file: "functions/api/admin/venues.js",
    find: "    const existingVenue = await findVenueByName(DB, name);",
    replace: '    const existingVenue = await DB.prepare("SELECT id FROM venues WHERE name = ?").bind(name).first();',
    tests: ["functions/api/admin/venues/__tests__/venues.test.js"],
  },
  {
    id: "venue-ink-lookup-never-blocks-creation",
    invariant:
      "CLAUDE.md 'Poster-led event palettes' \u2014 a failed ink lookup creates the venue without one; it never blocks creation (#1248)",
    file: "functions/utils/venueInk.js",
    find: "    return await pickInkForNewVenue(DB);",
    replace: "    return pickInkForNewVenue(DB);",
    tests: ["functions/api/admin/venues/__tests__/venues.test.js"],
  },
  {
    id: "show-night-curve-festival-window",
    invariant:
      "CLAUDE.md 'Metrics & Analytics' — event_hourly_views counts event_view only while the festival date is inside the event's [date, end_date], so a view after the last show day writes no hourly row (#1246 Q1)",
    file: "functions/api/metrics.js",
    find: "festivalDate <= (row.end_date || row.date),",
    replace: "true,",
    tests: ["functions/api/__tests__/metrics.test.js"],
  },
  {
    id: "show-night-curve-festival-date",
    invariant:
      "CLAUDE.md 'Metrics & Analytics' — event_hourly_views keys a view by FESTIVAL date, so a 01:30 view after the show counts on the previous evening at hour 1, never on the next calendar day (#1246 Q1)",
    file: "functions/api/metrics.js",
    find: "  const festivalDate = eventLocalFestivalToday(now);",
    replace: "  const festivalDate = eventLocalToday(now);",
    tests: ["functions/api/__tests__/metrics.test.js"],
  },
  {
    id: "share-totals-folded-before-delete",
    invariant:
      "CLAUDE.md 'Metrics & Analytics' — expired share links are folded into event_share_totals in the same atomic batch before deletion, so history survives expiry (#1246 Q2)",
    file: "functions/scheduled/expire-share-links.js",
    // The fold matches nothing while the batch stays valid and the deletes still
    // run: the real regression (counts deleted unrecorded), not a thrown batch.
    find: "         GROUP BY event_id",
    replace: "         AND 0 GROUP BY event_id",
    tests: ["functions/scheduled/__tests__/expire-share-links.test.js"],
  },
  {
    id: "share-totals-admin-reader",
    invariant:
      "CLAUDE.md 'Metrics & Analytics' — admin share metrics report live plus folded totals after expiry (#1246 Q2)",
    file: "functions/api/admin/events/[id]/metrics.js",
    find: "totalShares: (shareStats?.total_shares || 0) + (shareTotals?.shares || 0),",
    replace: "totalShares: shareStats?.total_shares || 0,",
    tests: ["functions/api/admin/events/__tests__/metrics.test.js"],
  },
  {
    id: "referrer-bucket-allowlist",
    invariant:
      "CLAUDE.md 'Metrics & Analytics' — the server accepts only one of the six referrer buckets, never a forged client label (#1246 Q3)",
    file: "functions/api/metrics.js",
    find: "    if (!REFERRER_BUCKETS.has(safeProps.referrer_bucket)) return null;",
    replace: "    if (false) return null;",
    tests: ["functions/api/__tests__/metrics.test.js"],
  },
  {
    id: "referrer-one-visit-per-request",
    invariant:
      "CLAUDE.md 'Metrics & Analytics' — a request counts one visit, in D1 and Analytics Engine, however many it carries (#1246 Q3)",
    file: "functions/api/metrics.js",
    find: "        if (sawVisit) return false;",
    replace: "        if (false) return false;",
    tests: ["functions/api/__tests__/metrics.test.js"],
  },
  {
    id: "referrer-reader-window-lower-bound",
    invariant:
      "CLAUDE.md 'Metrics & Analytics' — admin referrer totals start 14 days before the event's first date (#1246 Q3)",
    file: "functions/api/admin/events/[id]/metrics.js",
    find: "       WHERE r.date >= date(e.date, '-14 days')",
    replace: "       WHERE 1",
    tests: ["functions/api/admin/events/__tests__/metrics.test.js"],
  },
  {
    id: "d1-backup-scrubs-excluded-tables",
    invariant:
      "CLAUDE.md 'Retention windows are a published promise' — the offsite backup empties every table the policy deletes sooner (#1479)",
    file: "scripts/d1-backup.mjs",
    find: "      if (name in EXCLUDED_TABLES) db.exec(`DELETE FROM ${quoteIdent(name)}`);",
    replace: "      if (false) db.exec(`DELETE FROM ${quoteIdent(name)}`);",
    tests: ["scripts/__tests__/d1Backup.test.js"],
  },
  {
    id: "d1-backup-clears-credentials-in-kept-tables",
    invariant:
      "CLAUDE.md 'Retention windows are a published promise' — the offsite copy carries no redeemable activation token or unencrypted TOTP secret (#1479)",
    file: "scripts/d1-backup.mjs",
    find: "    for (const { sql } of SCRUB_UPDATES) db.exec(sql);",
    replace: "    for (const { sql } of []) db.exec(sql);",
    tests: ["scripts/__tests__/d1Backup.test.js"],
  },
  {
    id: "d1-backup-refuses-unclassified-table",
    invariant:
      "CLAUDE.md 'Retention windows are a published promise' — a table nobody classified fails the offsite backup (#1479)",
    file: "scripts/d1-backup.mjs",
    find: "    if (unknown.length > 0) {",
    replace: "    if (false) {",
    tests: ["scripts/__tests__/d1Backup.test.js"],
  },
  // ==========================================================================
  // Frontend entries (#1416). `stack: "frontend"`: file and tests are relative
  // to frontend/, and vitest runs from there with the frontend's own config.
  // ==========================================================================
  {
    id: "fe-between-seasons-past-opens-before-paint",
    invariant:
      "CLAUDE.md 'Mission & Scope' — between seasons EventTimeline auto-expands Past, before the first paint (a passive effect shifted the home page 0.303)",
    stack: "frontend",
    file: "src/components/EventTimeline.jsx",
    find: "  useLayoutEffect(() => {\n    const hasRawNow",
    replace: "  useEffect(() => {\n    const hasRawNow",
    tests: ["src/components/__tests__/EventTimeline.test.jsx"],
  },
  {
    id: "fe-event-page-helmet-title",
    invariant:
      "CLAUDE.md 'Page titles come from <Helmet><title>; never assign document.title' — the event page's own <title> replaces a stale one once loaded (no direct document.title backs it up)",
    stack: "frontend",
    file: "src/App.jsx",
    find: "        <title>{eventTitle}</title>\n      </Helmet>\n      <OfflineIndicator />",
    replace: "      </Helmet>\n      <OfflineIndicator />",
    tests: ["src/pages/__tests__/ssrIdentityMeta.test.jsx"],
  },
  {
    id: "fe-static-page-helmet-title",
    invariant:
      "CLAUDE.md 'Page titles come from <Helmet><title>; never assign document.title' — a static page's <title> replaces a stale one",
    stack: "frontend",
    file: "src/pages/AboutPage.jsx",
    find: "<title>About | SetTimes</title>",
    replace: "",
    tests: ["src/pages/__tests__/ssrIdentityMeta.test.jsx"],
  },
  {
    id: "fe-after-midnight-threshold",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' — the frontend threshold is 6 AM and is never removed or lowered",
    stack: "frontend",
    file: "src/utils/festivalDays.js",
    find: "export const AFTER_MIDNIGHT_THRESHOLD_HOUR = 6",
    replace: "export const AFTER_MIDNIGHT_THRESHOLD_HOUR = 0",
    tests: ["src/utils/__tests__/bandUtils.test.js", "src/utils/__tests__/festivalDays.test.js"],
  },
  {
    id: "fe-prepare-bands-after-midnight-offset",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' — prepareBands moves a sub-6 AM set one Toronto calendar day on so it sorts after the evening lineup",
    stack: "frontend",
    file: "src/utils/bandUtils.js",
    find: "startHour < AFTER_MIDNIGHT_THRESHOLD_HOUR) {",
    replace: "false) {",
    tests: ["src/utils/__tests__/bandUtils.test.js"],
  },
  {
    id: "fe-toronto-wall-clock-second-pass",
    invariant:
      "CLAUDE.md 'Server-side' (today/now is Toronto-local) — torontoWallClockMs resolves a Toronto wall-clock time with a second offset pass, so it is right on DST nights in any viewer zone (#1398)",
    stack: "frontend",
    file: "src/utils/festivalDays.js",
    find: "const second = wallClockGuess - offsetAt(first)",
    replace: "const second = first",
    tests: ["src/utils/__tests__/torontoClock.test.js", "src/utils/__tests__/festivalDays.test.js"],
  },
  {
    id: "fe-add-toronto-days-calendar-not-elapsed",
    invariant:
      "CLAUDE.md 'Server-side' (today/now is Toronto-local) — addTorontoDays advances by calendar days, never by 24 elapsed hours (a DST night is 23 or 25) (#1398)",
    stack: "frontend",
    file: "src/utils/festivalDays.js",
    find: "  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days))\n  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`",
    replace: "  return torontoDate(torontoWallClockMs(dateStr) + days * 24 * 60 * 60 * 1000)",
    tests: ["src/utils/__tests__/torontoClock.test.js", "src/utils/__tests__/festivalDays.test.js"],
  },
  {
    id: "fe-schedule-storage-toronto-today",
    invariant:
      "CLAUDE.md 'Schedule Storage' — stale detection compares against Toronto's calendar date, never the UTC day, which flips at 8 PM Eastern",
    stack: "frontend",
    file: "src/utils/scheduleStorage.js",
    find: "const todayStr = torontoDate(Date.now())",
    replace: "const todayStr = new Date().toISOString().slice(0, 10)",
    tests: ["src/utils/__tests__/scheduleStorage.test.js"],
  },
  {
    id: "fe-schedule-storage-stale-boundary",
    invariant:
      "CLAUDE.md 'Schedule Storage' — a saved schedule is stale only when its stored date is BEFORE today, so an event is not stale on its own (last) day",
    stack: "frontend",
    file: "src/utils/scheduleStorage.js",
    find: "return date < todayStr",
    replace: "return date <= todayStr",
    tests: ["src/utils/__tests__/scheduleStorage.test.js"],
  },
  {
    id: "fe-poster-now-fill-contrast-repair",
    invariant:
      "CLAUDE.md 'Poster-led event palettes' — contrast is enforced at render (readableThemeColours): a hand-edited on-now fill that is unreadable under the ink is repaired",
    stack: "frontend",
    file: "src/utils/posterPalette.js",
    find: "nowFill: ensureContrast(nowFill, fixedInk, AA_TEXT),",
    replace: "nowFill,",
    tests: ["src/utils/__tests__/posterPalette.test.js"],
  },
  {
    id: "fe-poster-tint-checked-as-painted",
    invariant:
      "CLAUDE.md 'Poster-led event palettes' — a tint is checked as painted (composite(): sRGB alpha over the ground), never with mix(), which interpolates in OKLab (#1396)",
    stack: "frontend",
    file: "src/utils/posterTheme.js",
    find: "composite(accentFill, ground, MAX_TEXT_TINT_ALPHA),\n    composite(accentFill, tone(0.06), MAX_TEXT_TINT_ALPHA),",
    replace: "mix(ground, accentFill, MAX_TEXT_TINT_ALPHA),\n    mix(tone(0.06), accentFill, MAX_TEXT_TINT_ALPHA),",
    tests: ["src/utils/__tests__/posterTheme.test.js"],
  },
  {
    id: "fe-metrics-visit-once-per-load",
    invariant:
      "CLAUDE.md 'Metrics & Analytics' — one visit per page load: the in-memory flag still limits it to one when sessionStorage is blocked (#1246 Q3)",
    stack: "frontend",
    file: "src/utils/metrics.js",
    find: "  if (visitSentThisLoad) return\n",
    replace: "",
    tests: ["src/utils/__tests__/metrics.test.js"],
  },
  {
    id: "fe-referrer-bucket-host-boundary",
    invariant:
      "CLAUDE.md 'Metrics & Analytics' — referrerBucket matches a host or its subdomains only, so a look-alike such as notinstagram.com is 'other' (#1246 Q3)",
    stack: "frontend",
    file: "src/utils/metrics.js",
    find: "const hostIs = (host, domain) => host === domain || host.endsWith(`.${domain}`)",
    replace: "const hostIs = (host, domain) => host.endsWith(domain)",
    tests: ["src/utils/__tests__/metrics.test.js"],
  },
  {
    id: "fe-route-ics-after-midnight-date",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — calendar surfaces date an after-midnight set on the next calendar day (My Route export, #1251)",
    stack: "frontend",
    file: "src/utils/routeIcs.js",
    find: "return hour < AFTER_MIDNIGHT_THRESHOLD_HOUR ? nextCalendarDay(date) : date",
    replace: "return date",
    tests: ["src/utils/__tests__/routeIcs.test.js"],
  },
  {
    id: "fe-route-ics-no-fabricated-end",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' — a missing end is DURATION:PT1H, never a constant wall-clock DTEND that can precede the start (My Route export, #1251)",
    stack: "frontend",
    file: "src/utils/routeIcs.js",
    find: "      : `DURATION:PT${DEFAULT_SET_DURATION_MS / 60000}M`",
    replace: "      : `DTEND;TZID=${TORONTO_TZID}:${startDate.replace(/-/g, '')}T210000`",
    tests: ["src/utils/__tests__/routeIcs.test.js"],
  },
  {
    id: "mcp-sql-guard-whole-word-tables",
    invariant:
      "CLAUDE.md 'The MCP Worker authorizes before anything' — the read-only tools refuse credential tables by whole word, not substring",
    file: "workers-mcp-server/src/sqlGuard.js",
    find: "SENSITIVE_TABLES.filter((table) => words.has(table))",
    replace: "SENSITIVE_TABLES.filter((table) => statement.toLowerCase().includes(table))",
    tests: ["workers-mcp-server/__tests__/sqlGuard.test.js"],
  },
  {
    id: "mcp-router-authorizes-first",
    invariant:
      "CLAUDE.md 'The MCP Worker authorizes before anything' — no request reaches the production-data MCP handler without the shared secret",
    file: "workers-mcp-server/src/router.js",
    find: "if (!(await isAuthorized(request, env))) {",
    replace: "if (false) {",
    tests: ["workers-mcp-server/__tests__/router.test.js"],
  },
  {
    id: "mcp-fetch-delegates-to-router",
    invariant:
      "CLAUDE.md 'The MCP Worker authorizes before anything' — the Worker's fetch hands every request to routeRequest, never straight to the handler",
    file: "workers-mcp-server/src/index.ts",
    find: "return routeRequest(request, env, ctx, handler);",
    replace: "return handler(request, env, ctx);",
    tests: ["workers-mcp-server/__tests__/router.test.js"],
  },
  {
    id: "mcp-auth-workers-compare-branch",
    invariant:
      "CLAUDE.md 'The MCP Worker authorizes before anything' — on Workers the timingSafeEqual verdict decides, not a constant",
    file: "workers-mcp-server/src/auth.js",
    find: "return globalThis.crypto.subtle.timingSafeEqual(tokenBytes, secretBytes);",
    replace: "return true;",
    tests: ["workers-mcp-server/__tests__/auth.test.js"],
  },
  {
    id: "import-rollback-deletes-performances",
    invariant:
      "CLAUDE.md 'D1 transactions: no BEGIN/COMMIT, but DB.batch() is atomic' — the bulk import's compensating delete really removes the performances it created, so a mid-import failure never leaves a half-imported lineup",
    file: "functions/api/admin/bands/import.js",
    find: 'await DB.prepare("DELETE FROM performances WHERE id = ?").bind(id).run();',
    replace: "void id;",
    tests: ["functions/api/admin/bands/__tests__/import.test.js"],
  },
  {
    id: "import-rollback-failure-is-logged",
    invariant:
      "CLAUDE.md 'D1 transactions: no BEGIN/COMMIT, but DB.batch() is atomic' — a failing rollback is caught and logged beside the original error; the import still answers 500",
    file: "functions/api/admin/bands/import.js",
    find: "if (rollbackErrors.length > 0) {",
    replace: "if (false) {",
    tests: ["functions/api/admin/bands/__tests__/import.test.js"],
  },
  {
    id: "admin-handler-throw-is-not-an-auth-error",
    invariant:
      "CLAUDE.md 'The request path' — the admin middleware's auth try/catch does not wrap the handler: a handler throw propagates instead of being answered as an authentication failure",
    file: "functions/api/admin/_middleware.js",
    find: "  const response = await next();",
    replace:
      '  let response;\n  try {\n    response = await next();\n  } catch (error) {\n    log.error("Auth middleware error", { error });\n    return new Response(JSON.stringify({ error: "Authentication error" }), { status: 500 });\n  }',
    tests: ["functions/api/admin/__tests__/middleware.test.js"],
  },
  {
    id: "admin-session-validation-error-is-logged",
    invariant:
      "CLAUDE.md 'The request path' — a D1 or session-layer error while validating a session is denied (401) and logged at error level, never silent",
    file: "functions/api/admin/_middleware.js",
    find: '    logger.error("Session validation failed with an unexpected error; denying the request", { error });',
    replace: "    void error;",
    tests: ["functions/api/admin/__tests__/middleware.test.js"],
  },
  {
    id: "csrf-identifier-ignores-api-key-bearer",
    invariant:
      "CLAUDE.md 'The request path' — csrf.js's session identifier never reads a bearer starting with API_KEY_PREFIX",
    file: "functions/utils/csrf.js",
    find: "bearer && !bearer.startsWith(API_KEY_PREFIX) ? bearer : null",
    replace: "bearer ? bearer : null",
    tests: ["functions/utils/__tests__/csrf.test.js"],
  },
  {
    id: "import-rollback-deletes-profiles",
    invariant:
      "CLAUDE.md 'D1 transactions: no BEGIN/COMMIT, but DB.batch() is atomic' — the bulk import's compensating delete also removes the band profiles it created",
    file: "functions/api/admin/bands/import.js",
    find: 'await DB.prepare("DELETE FROM band_profiles WHERE id = ?").bind(id).run();',
    replace: "void id;",
    tests: ["functions/api/admin/bands/__tests__/import.test.js"],
  },
  {
    id: "duplicate-rollback-failure-names-the-leftover-draft",
    invariant:
      "CLAUDE.md 'D1 transactions: no BEGIN/COMMIT, but DB.batch() is atomic' — when an event duplicate's copy AND rollback both fail, the answer says the draft may remain",
    file: "functions/api/admin/events/[id]/duplicate.js",
    find: "rollbackFailed = true;",
    replace: "rollbackFailed = false;",
    tests: ["functions/api/admin/events/__tests__/events.test.js"],
  },
  {
    id: "duplicate-post-commit-failure-is-not-a-failure",
    invariant:
      "CLAUDE.md 'D1 transactions: no BEGIN/COMMIT, but DB.batch() is atomic' — a throw after the duplicate committed (the band count) is logged, never turned into a 500",
    file: "functions/api/admin/events/[id]/duplicate.js",
    find: "} catch (countError) {",
    replace: "} catch (countError) {\n      throw countError;",
    tests: ["functions/api/admin/events/__tests__/events.test.js"],
  },
  {
    id: "recap-after-midnight-order",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' \u2014 the recap sorts after-midnight sets after the evening ones, not by raw start_time text (#1537)",
    file: "functions/api/events/[id]/recap.js",
    find: "return compareStartTimesAfterMidnightLast(a.start_time, b.start_time);",
    replace: "return a.start_time == null ? 1 : b.start_time == null ? -1 : a.start_time < b.start_time ? -1 : 1;",
    tests: ["functions/api/events/__tests__/after-midnight-cancelled-1537.test.js"],
  },
  {
    id: "after-midnight-last-comparator",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' \u2014 the server comparator ranks a pre-threshold start after every evening start (#1537)",
    file: "functions/utils/eventDay.js",
    find: "const lateA = a < AFTER_MIDNIGHT_THRESHOLD_TIME ? 1 : 0;",
    replace: "const lateA = 0;",
    tests: [
      "functions/utils/__tests__/startTimeOrderGuard.test.js",
      "functions/api/events/__tests__/after-midnight-cancelled-1537.test.js",
    ],
  },
  {
    id: "details-order-after-midnight-last",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' \u2014 a SQL ORDER BY on start_time carries the after-midnight key, here the event details list (#1537)",
    file: "functions/api/events/[id]/details.js",
    find: "${afterMidnightLastSql()}, p.start_time, b.name, p.id",
    replace: "p.start_time, b.name, p.id",
    tests: ["functions/api/events/__tests__/after-midnight-cancelled-1537.test.js"],
  },
  {
    id: "recap-cancelled-not-counted",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' \u2014 a cancelled set is kept out of the recap's total_sets (#1537)",
    file: "functions/api/events/[id]/recap.js",
    find: "        totalSets++;\n",
    replace: "",
    tests: ["functions/api/events/__tests__/after-midnight-cancelled-1537.test.js"],
  },
  {
    id: "timeline-cancelled-not-counted",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' \u2014 a cancelled set is kept out of the timeline card's band_count (#1537)",
    file: "functions/api/events/timeline.js",
    find: "band_count: event.playingBandIds.size,",
    replace: "band_count: event.bandIds.size,",
    tests: ["functions/api/events/__tests__/after-midnight-cancelled-1537.test.js"],
  },
  {
    id: "fe-day-label-after-midnight-next-day",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' \u2014 formatPerformanceDayLabel shows the next calendar day for a pre-06:00 start, while the Day N number stays on the stored night (#1536)",
    stack: "frontend",
    file: "src/utils/timeFormat.js",
    find: "const shownDate = isAfterMidnight ? addTorontoDays(rawDate, 1) || rawDate : rawDate",
    replace: "const shownDate = rawDate",
    tests: ["src/utils/__tests__/timeFormat.test.js"],
  },
  {
    id: "fe-recap-venue-sort-after-midnight",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' \u2014 the recap page's per-venue sort puts after-midnight sets last (#1537)",
    stack: "frontend",
    file: "src/pages/EventRecapPage.jsx",
    find: "compareStartTimesAfterMidnightLast(a.start_time, b.start_time)",
    replace: "(a.start_time || '99:99').localeCompare(b.start_time || '99:99')",
    tests: ["src/pages/__tests__/EventRecapPage.afterMidnightCancelled.test.jsx"],
  },
  {
    id: "fe-share-preview-night-not-stepped-back",
    invariant:
      "CLAUDE.md 'After-midnight band sorting' \u2014 the shared-route day key is the stored festival night; an after-midnight set is never stepped a night early (#1448)",
    stack: "frontend",
    file: "src/pages/SharePreviewPage.jsx",
    find: "if (!Number.isNaN(parsed.getTime())) day = parsed.getTime()",
    replace:
      "if (!Number.isNaN(parsed.getTime())) day = parsed.getTime() - (time.hour < AFTER_MIDNIGHT_THRESHOLD_HOUR ? 86400000 : 0)",
    tests: ["src/pages/__tests__/SharePreviewPage.afterMidnight.test.jsx"],
  },
  {
    id: "fe-recap-cancelled-not-counted",
    invariant:
      "CLAUDE.md 'Pulling a band from a live lineup' \u2014 the recap page's per-venue set count excludes cancelled sets (#1537)",
    stack: "frontend",
    file: "src/pages/EventRecapPage.jsx",
    find: "setCount: venue.bands.filter(band => !isCancelled(band)).length",
    replace: "setCount: venue.bands.length",
    tests: ["src/pages/__tests__/EventRecapPage.afterMidnightCancelled.test.jsx"],
  },
  {
    id: "coep-require-corp-never-set",
    invariant:
      "CLAUDE.md 'Content-Security-Policy (strict, no `unsafe-inline`) — TWO sources' \u2014 the site-wide rule sets no Cross-Origin-Embedder-Policy, which would block cross-origin band photos (#1581)",
    file: "frontend/public/_headers",
    find: "  Cross-Origin-Resource-Policy: same-origin\n",
    replace: "  Cross-Origin-Resource-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp\n",
    tests: ["functions/__tests__/crossOriginHeaders.test.js"],
  },
  {
    id: "csp-img-src-no-any-https-host",
    invariant:
      "CLAUDE.md 'Content-Security-Policy (strict, no `unsafe-inline`) — TWO sources' \u2014 document img-src names the photo host, never a bare https: (#1583)",
    file: "frontend/public/_headers",
    find: "img-src 'self' data: blob: https://band-photos.settimes.ca; script-src 'self' https://static.cloudflareinsights.com 'sha256-AthfpLUxHMTHKKJhjnay6WvKZb8lWKmb3ca+GM+ZrkI='; connect-src 'self' https://*.settimes.ca https://cloudflareinsights.com https://static.cloudflareinsights.com; object-src 'none'; frame-ancestors 'none'",
    replace:
      "img-src 'self' data: https: blob:; script-src 'self' https://static.cloudflareinsights.com 'sha256-AthfpLUxHMTHKKJhjnay6WvKZb8lWKmb3ca+GM+ZrkI='; connect-src 'self' https://*.settimes.ca https://cloudflareinsights.com https://static.cloudflareinsights.com; object-src 'none'; frame-ancestors 'none'",
    tests: ["functions/__tests__/cspSources.test.js"],
  },
  {
    id: "csp-embed-allows-theme-script",
    invariant:
      "CLAUDE.md 'Content-Security-Policy (strict, no `unsafe-inline`) — TWO sources' \u2014 every document CSP, the embed's included, allows the inline theme script by hash (#1583)",
    file: "frontend/public/_headers",
    find: "https://static.cloudflareinsights.com 'sha256-AthfpLUxHMTHKKJhjnay6WvKZb8lWKmb3ca+GM+ZrkI='; connect-src 'self' https://*.settimes.ca https://cloudflareinsights.com https://static.cloudflareinsights.com; object-src 'none'; frame-ancestors *",
    replace:
      "https://static.cloudflareinsights.com; connect-src 'self' https://*.settimes.ca https://cloudflareinsights.com https://static.cloudflareinsights.com; object-src 'none'; frame-ancestors *",
    tests: ["functions/__tests__/cspSources.test.js"],
  },
  {
    id: "fe-sw-not-registered-on-embed",
    invariant:
      "CLAUDE.md 'Content-Security-Policy (strict, no `unsafe-inline`) — TWO sources' \u2014 the app does not register its service worker where the embed CSP refuses workers (#1583)",
    stack: "frontend",
    file: "src/utils/serviceWorkerScope.js",
    find: "return !pathname.startsWith(EMBED_PATH_PREFIX)",
    replace: "return true",
    tests: ["src/utils/__tests__/serviceWorkerScope.test.js"],
  },
  {
    id: "fe-console-noise-unmocked-fetch",
    invariant:
      "CLAUDE.md 'Test console noise fails the test' \u2014 an unmocked fetch URL logged by a component fails its test (#1577)",
    stack: "frontend",
    file: "src/test/consoleNoiseGuard.js",
    find: "export const NOISE_PATTERNS = [/not wrapped in act\\(/, /Unexpected fetch URL/]",
    replace: "export const NOISE_PATTERNS = [/not wrapped in act\\(/]",
    tests: ["src/test/__tests__/consoleNoiseGuard.test.js"],
  },
  {
    id: "fe-console-noise-reads-logged-errors",
    invariant:
      "CLAUDE.md 'Test console noise fails the test' \u2014 the guard reads an Error logged as a later argument by its message (#1577)",
    stack: "frontend",
    file: "src/test/consoleNoiseGuard.js",
    find: "const parts = args.map(arg => (arg instanceof Error ? arg.message : String(arg)))",
    replace: "const parts = args.map(arg => String(arg).split(':')[0])",
    tests: ["src/test/__tests__/consoleNoiseGuard.test.js"],
  },
  {
    id: "csrf-protects-patch-admin-routes",
    invariant:
      "CLAUDE.md 'Security Notes' — every state-changing admin method, including PATCH, requires a valid CSRF token before the handler writes",
    file: "functions/utils/csrf.js",
    find: 'if (!["POST", "PUT", "DELETE", "PATCH"].includes(method)) {',
    replace: 'if (!["POST", "PUT", "DELETE"].includes(method)) {',
    tests: ["functions/api/admin/__tests__/sessionIdsHashed.test.js"],
  },
  {
    id: "mfa-verify-invalidates-preexisting-sessions",
    invariant:
      "CLAUDE.md 'Security Notes' — completing MFA login invalidates every pre-existing session before issuing the new session",
    file: "functions/api/admin/auth/mfa/verify.js",
    find: "    await lucia.invalidateUserSessions(challenge.user_id);",
    replace: "    void challenge.user_id;",
    tests: ["functions/api/admin/auth/__tests__/mfa.test.js"],
  },
  {
    id: "reset-token-claim-rechecks-unused-state",
    invariant:
      "CLAUDE.md 'Password reset tokens are stored hashed (#1354)' — the completion claim is conditional on the token still being unused",
    file: "functions/api/auth/reset-password-complete.js",
    find: "SET used = 1, used_at = datetime('now') WHERE id = ? AND used = 0\n",
    replace: "SET used = 1, used_at = datetime('now') WHERE id = ?\n",
    tests: ["functions/api/auth/__tests__/reset-password-complete.test.js"],
  },
  {
    id: "reset-completion-password-write-needs-unused-token",
    invariant:
      "CLAUDE.md 'Password reset tokens are stored hashed (#1354)' — completion writes the password only while the token is still unused, in the same batch as the claim (#1591)",
    file: "functions/api/auth/reset-password-complete.js",
    find: "WHERE id = ? AND ${tokenStillUnused}`",
    replace: "WHERE id = ? AND (1 OR ${tokenStillUnused})`",
    tests: ["functions/api/auth/__tests__/reset-password-complete.test.js"],
  },
  {
    id: "reset-completion-session-delete-needs-unused-token",
    invariant:
      "CLAUDE.md 'Password reset tokens are stored hashed (#1354)' — a losing concurrent redemption deletes no sessions (#1591)",
    file: "functions/api/auth/reset-password-complete.js",
    find: "DELETE FROM lucia_sessions WHERE user_id = ? AND ${tokenStillUnused}`",
    replace: "DELETE FROM lucia_sessions WHERE user_id = ? AND (1 OR ${tokenStillUnused})`",
    tests: ["functions/api/auth/__tests__/reset-password-complete.test.js"],
  },
  {
    id: "reset-completion-device-delete-needs-unused-token",
    invariant:
      "CLAUDE.md 'Password reset tokens are stored hashed (#1354)' — a losing concurrent redemption revokes no trusted devices (#1591)",
    file: "functions/api/auth/reset-password-complete.js",
    find: "DELETE FROM trusted_devices WHERE user_id = ? AND ${tokenStillUnused}`",
    replace: "DELETE FROM trusted_devices WHERE user_id = ? AND (1 OR ${tokenStillUnused})`",
    tests: ["functions/api/auth/__tests__/reset-password-complete.test.js"],
  },
  {
    id: "reset-completion-clears-mfa-challenges",
    invariant:
      "CLAUDE.md 'Password reset tokens are stored hashed (#1354)' — a reset clears the user's open MFA login challenges (#1591)",
    file: "functions/api/auth/reset-password-complete.js",
    find: "DELETE FROM mfa_challenges WHERE user_id = ? AND ${tokenStillUnused}`",
    replace: "DELETE FROM mfa_challenges WHERE user_id = ? AND (0 AND ${tokenStillUnused})`",
    tests: ["functions/api/auth/__tests__/reset-password-complete.test.js"],
  },
  {
    id: "reset-completion-voids-other-links",
    invariant:
      "CLAUDE.md 'Password reset tokens are stored hashed (#1354)' — a reset voids the user's other unused reset links (#1591)",
    file: "functions/api/auth/reset-password-complete.js",
    find: "WHERE user_id = ? AND id != ? AND used = 0 AND ${tokenStillUnused}`",
    replace: "WHERE user_id = ? AND id != ? AND used = 0 AND (0 AND ${tokenStillUnused})`",
    tests: ["functions/api/auth/__tests__/reset-password-complete.test.js"],
  },
  {
    id: "reset-completion-audit-needs-unused-token",
    invariant:
      "CLAUDE.md 'Password reset tokens are stored hashed (#1354)' — the completion audit row is written only when the reset commits (#1591)",
    file: "functions/api/auth/reset-password-complete.js",
    find: "SELECT 'password_reset_completed', 1, ?, ?, ? WHERE ${tokenStillUnused}`",
    replace: "SELECT 'password_reset_completed', 1, ?, ?, ? WHERE (1 OR ${tokenStillUnused})`",
    tests: ["functions/api/auth/__tests__/reset-password-complete.test.js"],
  },
  {
    id: "reset-completion-rechecks-active-account",
    invariant:
      "CLAUDE.md 'Password reset tokens are stored hashed (#1354)' — an account deactivated during the hash gets no new password (#1591)",
    file: "functions/api/auth/reset-password-complete.js",
    find: "WHERE t.id = ? AND t.used = 0 AND u.is_active = 1)",
    replace: "WHERE t.id = ? AND t.used = 0)",
    tests: ["functions/api/auth/__tests__/reset-password-complete.test.js"],
  },
  {
    id: "band-profile-saves-event-end-date",
    invariant:
      "CLAUDE.md 'Schedule Storage (localStorage)' — selecting a multi-day set stores the event end date for stale detection",
    stack: "frontend",
    file: "src/pages/BandProfilePage.jsx",
    find: "        saveSelectedBands(eventSlug, Array.from(currentSet), performance.event_end_date || performance.event_date)",
    replace: "        saveSelectedBands(eventSlug, Array.from(currentSet), performance.event_date)",
    tests: ["src/pages/__tests__/BandProfilePage.calendar.test.jsx"],
  },
  {
    id: "share-link-expiry-is-enforced",
    invariant:
      "CLAUDE.md 'Metrics & Analytics' — expired share links are not readable, even when expiry and current time share a date",
    file: "functions/api/schedule/share/[slug].js",
    find: "WHERE sl.slug = ? AND sl.expires_at > datetime('now')",
    replace: "WHERE sl.slug = ?",
    tests: ["functions/api/schedule/__tests__/share-get.test.js"],
  },
  {
    id: "platform-host-boundary-requires-dot",
    invariant:
      "CLAUDE.md 'Artist link presence: bandFields.js' — platform URL validation accepts the platform host and its subdomains, not a host that merely ends with the platform name",
    file: "functions/utils/validation/urls.js",
    find: "host.endsWith(`.${allowedHost}`)",
    replace: "host.endsWith(allowedHost)",
    tests: ["functions/utils/__tests__/validation.test.js"],
  },
  {
    id: "deactivated-admin-session-is-refused",
    invariant:
      "CLAUDE.md 'RBAC Roles' — an authenticated admin request is refused when the session user's account is inactive",
    file: "functions/api/admin/_middleware.js",
    find: "  if (!user.isActive) {",
    replace: "  if (false) {",
    tests: ["functions/api/admin/__tests__/sessionIdsHashed.test.js"],
  },
  {
    id: "email-canary-fails-on-undelivered",
    invariant:
      "CLAUDE.md 'Email is account mail only' — the daily canary turns the scheduled run red when Resend does not accept its send (#1599)",
    file: "functions/scheduled/email-canary.js",
    find: "  if (!result.delivered) {",
    replace: "  if (false) {",
    tests: ["functions/scheduled/__tests__/email-canary.test.js"],
  },
  {
    id: "event-jsonld-no-settimes-organizer-fallback",
    invariant:
      "CLAUDE.md 'SSR owns identity meta and JSON-LD' — an event with no presenter publishes no organizer, never SetTimes by default (#1593)",
    file: "functions/event/[slug].js",
    find: "    : undefined;\n  // created_at is stored as SQLite",
    replace:
      '    : { "@type": "Organization", name: "SetTimes", url: CANONICAL_HOST };\n  // created_at is stored as SQLite',
    tests: ["functions/event/__tests__/slug.presenter-age.test.js"],
  },
];

// ============================================================================
// KNOWN_SURVIVING — mutations that are real invariants but for which no
// current test goes red. An entry here is a genuine vacuous-test finding,
// not a skip: it still gets applied and tested every run (so a future test
// addition that starts catching it is visible), but a "surviving" result
// here does not fail the gate — it is reported prominently instead, with a
// TODO(#issue) to close the gap.
//
// Currently empty: every mutation in MUTATIONS above was verified (by
// actually running this gate) to be caught by its listed test(s). If you add
// a mutation whose listed test does NOT go red, move it here rather than
// deleting it or leaving the gate red — and open an issue.
//
// Shape, for the next one:
//   {
//     id: "...",
//     invariant: "...",
//     file: "...",
//     find: "...",
//     replace: "...",
//     tests: ["..."],           // the best current attempt, even if it doesn't catch it
//     issue: "#NNNN",
//     note: "why nothing currently catches this",
//   }
// ============================================================================

/** @type {Mutation[]} */
export const KNOWN_SURVIVING = [];

// ============================================================================
// Core mechanics — exported so scripts/__tests__/mutationGate.test.js can
// drive them against temp fixtures instead of the real table.
// ============================================================================

/** Where an entry's paths live. Default stack is the repo root; a
 * `stack: "frontend"` entry resolves `file` and `tests` under `frontend/` and
 * runs vitest from there. Pure, so it is testable without spawning anything.
 *
 * @param {Mutation} mutation
 * @param {string} cwd - Repo root.
 * @param {string} [vitestCwd=cwd] - Repo-level vitest launch directory.
 * @returns {{ base: string, repoFile: string, filePath: string, tests: string[], vitestDir: string }}
 *   `repoFile` is the repo-relative path git needs. */
export function resolveMutationPaths(mutation, cwd, vitestCwd = cwd) {
  const sub = mutation.stack === "frontend" ? "frontend" : "";
  const base = path.join(cwd, sub);
  return {
    base,
    repoFile: path.join(sub, mutation.file),
    filePath: path.join(base, mutation.file),
    tests: mutation.tests.map((t) => (path.isAbsolute(t) ? t : path.join(base, t))),
    vitestDir: path.join(vitestCwd, sub),
  };
}

/** Byte-exact occurrence count. Deliberately not a regex/grep count: `find`
 * strings here contain `(`, `)`, `.`, `?`, `$` — all regex metacharacters —
 * and a regex-based count would misreport.
 *
 * @param {string} haystack - Text to search.
 * @param {string} needle - Literal substring; never treated as a pattern.
 * @returns {number} Non-overlapping occurrences of `needle` in `haystack`. */
export function countOccurrences(haystack, needle) {
  if (needle === "") return 0;
  let count = 0;
  let idx = 0;
  for (;;) {
    const found = haystack.indexOf(needle, idx);
    if (found === -1) break;
    count++;
    idx = found + needle.length;
  }
  return count;
}

/** Splice `replace` in for the single occurrence of `find`. Deliberately NOT
 * `String.prototype.replace(find, replace)`: when the second argument is a
 * string, `replace` treats `$&`, `$1`, etc. as special patterns. A mutation
 * table is exactly the kind of file that acquires a `$`-bearing replacement
 * eventually; splicing by index sidesteps the whole class. Caller must have
 * already verified exactly one occurrence.
 *
 * @param {string} content - Original file contents.
 * @param {string} find - Literal substring to replace; must occur exactly once.
 * @param {string} replace - Literal replacement, inserted verbatim (a `$` in it
 *   is NOT interpreted, which is the reason for splicing over String.replace).
 * @returns {string} `content` with the single occurrence replaced. */
export function applyReplacement(content, find, replace) {
  const idx = content.indexOf(find);
  if (idx === -1) {
    throw new Error("applyReplacement called with a find string that is not present");
  }
  return content.slice(0, idx) + replace + content.slice(idx + find.length);
}

/** `git status --porcelain` scoped to specific paths. Empty array = clean.
 *
 * @param {string[]} files - Repo-relative paths to check.
 * @param {string} cwd - Directory to run git in.
 * @returns {string[]} The subset of `files` git reports as modified.
 * @throws {Error} If git itself fails to run — never silently treated as clean,
 *   since "clean" is the answer that lets the gate start mutating sources. */
export function dirtyFiles(files, cwd) {
  if (files.length === 0) return [];
  const result = spawnSync("git", ["status", "--porcelain", "--", ...files], {
    cwd,
    encoding: "utf8",
  });
  if (result.error) {
    throw new Error(`git status failed to run: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`git status exited ${result.status}: ${result.stderr}`);
  }
  return result.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

/** True iff git sees no diff for this single file (working tree vs index).
 *
 * @param {string} filePath - Repo-relative path.
 * @param {string} cwd - Directory to run git in.
 * @returns {boolean} true when `git diff --quiet` reports no change.
 * @throws {Error} If git fails to run. Used to verify a restore, so a failure
 *   here must be loud rather than optimistic. */
export function isGitClean(filePath, cwd) {
  const result = spawnSync("git", ["diff", "--quiet", "--", filePath], { cwd });
  if (result.error) {
    throw new Error(`git diff failed to run: ${result.error.message}`);
  }
  return result.status === 0;
}

/** Strip ANSI SGR sequences. vitest colorizes whenever it believes a terminal
 * is watching -- which includes GitHub Actions -- so its summary line arrives
 * as an escape sequence followed by " Tests ", not as plain text. A regex
 * anchored on `^\s*Tests` silently fails to match that, because an escape
 * sequence is not whitespace.
 *
 * @param {string} text - Raw captured output, possibly containing SGR escapes.
 * @returns {string} The same text with every SGR sequence removed. */
export function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

/** True iff vitest's own summary reports at least one FAILING test.
 *
 * The gate's central predicate, and deliberately positive: a non-zero exit
 * says something went wrong, never WHAT. A killed process, a missing test
 * file, a transform error, or a mutation that made the source unparseable all
 * exit non-zero with nothing asserted -- and because "caught" is this gate's
 * PASSING direction, reading any of them as caught prints PASS while proving
 * nothing.
 *
 * The ANSI strip is load-bearing, not cosmetic: without it this returned false
 * for EVERY mutation on the first CI run (colour on in Actions, off locally),
 * turning a healthy gate into ten inconclusive failures. Local-only
 * verification could not have caught it -- the output format differs by
 * environment, so the bug is invisible until CI runs.
 *
 * @param {string} rawOutput - vitest's combined stdout+stderr, coloured or not.
 * @returns {boolean} true only when vitest's summary reports >= 1 failing
 *   test. False for every "it never got that far" case -- no test files, a
 *   transform error, a killed process, or a summary reading "Tests  no tests".
 */
export function outputShowsFailingTest(rawOutput) {
  const match = stripAnsi(rawOutput).match(/^\s*Tests\s+.*?\b(\d+)\s+failed/m);
  // String.match yields null on no-match; read it through optional chaining so
  // the absent case and a literal "0 failed" collapse to the same answer.
  return Number(match?.[1] ?? 0) > 0;
}

/** Run `npx vitest run <testFiles> [...extraArgs]` from `cwd`, synchronously.
 *
 * Returns the raw exit code plus `signal` and `spawnError`, and does NOT
 * decide what they mean. A killed process is normalized to a non-zero exit so
 * no caller can mistake it for a clean pass -- but "non-zero" is deliberately
 * NOT sufficient for the caller to conclude a mutation was caught. See
 * classifyTestRun: for this gate, "caught" is the PASSING direction, so every
 * non-zero exit must be positively attributed to a failing test rather than
 * assumed.
 *
 * @param {string[]} testFiles - Test paths to pass to vitest.
 * @param {object} [options]
 * @param {string} [options.cwd=REPO_ROOT] - Working directory for the spawn.
 * @param {string[]} [options.extraArgs=[]] - Extra vitest CLI args.
 * @returns {{exitCode: number, stdout: string, stderr: string,
 *   signal: string|null, spawnError: Error|null}} A killed process is
 *   normalized to a non-zero `exitCode`, but callers must still consult
 *   `signal`/`spawnError` — see outputShowsFailingTest. */
export function runVitestFiles(testFiles, { cwd = REPO_ROOT, extraArgs = [] } = {}) {
  const result = spawnSync("npx", ["vitest", "run", ...testFiles, ...extraArgs], {
    cwd,
    encoding: "utf8",
  });
  const exitCode = result.status === null ? 1 : result.status;
  return {
    exitCode,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    signal: result.signal ?? null,
    spawnError: result.error ?? null,
  };
}

// Tracks the file currently mutated on disk (if any), so the process-exit
// safety net below can restore it even if something throws or the process is
// interrupted between the write and the per-mutation `finally`.
let currentMutation = null;

function scaryRestoreFailureMessage(filePath, reason) {
  return [
    "",
    "=".repeat(78),
    " FATAL: mutation-gate could not verify that it restored a source file.",
    ` File: ${filePath}`,
    ` Reason: ${reason}`,
    "",
    " The working tree may still contain a MUTATED version of this file.",
    " STOP. Do not commit. Before doing anything else, run:",
    `   git diff -- "${filePath}"`,
    `   git checkout -- "${filePath}"`,
    "=".repeat(78),
    "",
  ].join("\n");
}

/** Best-effort synchronous restore used by the exit-time safety net. Never
 * throws — this runs inside process 'exit'/signal handlers, where an
 * unhandled throw would itself abort restoration. */
function forceRestoreCurrentMutation() {
  if (!currentMutation) return;
  const { filePath, original } = currentMutation;
  try {
    writeFileSync(filePath, original);
  } catch {
    // Nothing more we can do from an exit handler; the per-mutation
    // synchronous path below is the primary guarantee and already ran.
  }
  currentMutation = null;
}

let signalHandlersInstalled = false;
/** Installs the process-exit / SIGINT safety net exactly once. Exported so
 * the self-test can assert it exists without relying on module load order.
 *
 * @returns {void} Idempotent; repeated calls register no additional handlers. */
export function installExitSafetyNet() {
  if (signalHandlersInstalled) return;
  signalHandlersInstalled = true;
  process.on("exit", forceRestoreCurrentMutation);
  process.on("SIGINT", () => {
    forceRestoreCurrentMutation();
    process.exit(130);
  });
  process.on("SIGTERM", () => {
    forceRestoreCurrentMutation();
    process.exit(143);
  });
}

/**
 * Runs a single mutation end to end: verify uniqueness, mutate, test,
 * restore, verify restore. Returns a result object; never leaves the file
 * mutated on a normal return (a restore-verification failure calls
 * `process.exit(1)` directly rather than returning, per the hard requirement
 * that this is worse than any test failure the gate could report).
 *
 * `cwd` is the project root: mutation.file/mutation.tests resolve relative to
 * it, and it's where git status/diff run. `vitestCwd` (defaults to `cwd`) is
 * only where the `npx vitest` subprocess is launched FROM — separated so a
 * fixture tree with no local `node_modules` (the self-test) can still
 * resolve the repo's real vitest binary by launching from `REPO_ROOT` while
 * pointing vitest AT the fixture tree via `vitestExtraArgs`
 * (`--root <fixtureDir> --config <fixtureDir>/vitest.config.mjs`).
 *
 * @param {Mutation} mutation
 * @param {{ cwd?: string, vitestCwd?: string, vitestExtraArgs?: string[] }} [options]
 */
export function runOneMutation(mutation, { cwd = REPO_ROOT, vitestCwd = cwd, vitestExtraArgs = [] } = {}) {
  const { filePath, tests: absoluteTests, vitestDir } = resolveMutationPaths(mutation, cwd, vitestCwd);

  if (!existsSync(filePath)) {
    return {
      id: mutation.id,
      status: "gate-failure",
      failureKind: "drift",
      reason: `file does not exist: ${mutation.file}`,
    };
  }

  const original = readFileSync(filePath, "utf8");
  const occurrences = countOccurrences(original, mutation.find);

  if (occurrences === 0) {
    return {
      id: mutation.id,
      status: "gate-failure",
      failureKind: "drift",
      reason: `find string not found in ${mutation.file} — the pattern has drifted from the source; update the mutation table's "find" field`,
    };
  }
  if (occurrences > 1) {
    return {
      id: mutation.id,
      status: "gate-failure",
      failureKind: "drift",
      reason: `find string occurs ${occurrences} times in ${mutation.file} — must be exactly 1; narrow the pattern so the mutation is unambiguous`,
    };
  }

  // A missing test path is the same class of failure as an absent `find`
  // string: a silent no-op that would otherwise report "caught" for the
  // wrong reason (vitest exits non-zero for "no test files found" too --
  // see the check on testResult below for the case where the path exists
  // but doesn't resolve under vitest's own root/include).
  const missingTests = absoluteTests.filter((t) => !existsSync(t));
  if (missingTests.length > 0) {
    return {
      id: mutation.id,
      status: "gate-failure",
      failureKind: "drift",
      reason: `listed test file(s) do not exist: ${missingTests.join(", ")} — update the mutation table's "tests" field`,
    };
  }

  const mutated = applyReplacement(original, mutation.find, mutation.replace);

  let testResult;
  try {
    writeFileSync(filePath, mutated);
    currentMutation = { filePath, original };
    testResult = runVitestFiles(absoluteTests, { cwd: vitestDir, extraArgs: vitestExtraArgs });
  } finally {
    // Restore happens even if runVitestFiles somehow throws.
    writeFileSync(filePath, original);
    currentMutation = null;

    const restoredContent = readFileSync(filePath, "utf8");
    if (restoredContent !== original) {
      console.error(
        scaryRestoreFailureMessage(filePath, "in-memory content does not match the original after restore"),
      );
      process.exit(1);
    }
    if (!isGitClean(filePath, cwd)) {
      console.error(scaryRestoreFailureMessage(filePath, "`git diff --quiet` reports a difference after restore"));
      process.exit(1);
    }
  }

  // A non-zero exit that actually means "vitest never ran the test" (wrong
  // include glob, bad --root, etc.) must NOT be read as "caught" -- that
  // would be exactly the false-confidence bug class this tool exists to
  // prevent, just moved into the harness instead of the invariant. Both
  // vitest's stdout and stderr are checked: which stream carries this
  // message is a vitest-version detail, not something to depend on.
  const combinedOutput = stripAnsi(`${testResult.stdout}\n${testResult.stderr}`);

  // A killed or unspawnable vitest exits non-zero for reasons that have
  // nothing to do with the invariant: an OOM kill, the CI job timeout's
  // SIGKILL, or `npx` missing from PATH. Reading any of those as "caught"
  // would print PASS while nothing was ever asserted.
  if (testResult.spawnError || testResult.signal) {
    return {
      id: mutation.id,
      status: "gate-failure",
      failureKind: "inconclusive",
      reason: `vitest did not exit normally (signal: ${testResult.signal ?? "none"}, spawn error: ${
        testResult.spawnError?.message ?? "none"
      }) — the run proves nothing about ${mutation.tests.join(", ")}`,
      testExitCode: testResult.exitCode,
    };
  }

  if (/No test files found/i.test(combinedOutput)) {
    return {
      id: mutation.id,
      status: "gate-failure",
      failureKind: "inconclusive",
      reason: `vitest reported "No test files found" for ${mutation.tests.join(", ")} — the harness did not actually run the test, so this is not a verified result`,
      testExitCode: testResult.exitCode,
    };
  }

  // The general form of the two guards above. "caught" is this gate's PASSING
  // direction, so it is never inferred from a non-zero exit alone -- a
  // mutation that makes the source unparseable, a broken import, or a config
  // error all exit non-zero without a single assertion running, and each would
  // otherwise print PASS. Require vitest to report an actually-failing test.
  const sawFailingTest = outputShowsFailingTest(combinedOutput);

  if (testResult.exitCode !== 0 && !sawFailingTest) {
    // Show what vitest ACTUALLY printed. Without this the message states only
    // that the run proved nothing, which is true but unactionable -- and the
    // causes look identical from the outside (missing dep, config error,
    // unparseable mutation, an output format this predicate does not
    // recognise). Diagnosing those apart from a local machine is guesswork;
    // the tail is what turns the next failure into a fact.
    const tail = combinedOutput.trimEnd().split("\n").slice(-25).join("\n      ");
    return {
      id: mutation.id,
      status: "gate-failure",
      failureKind: "inconclusive",
      reason: `vitest exited ${testResult.exitCode} but reported no failing test for ${mutation.tests.join(
        ", ",
      )} — the run did not verify the invariant (a load/transform/config error exits non-zero without asserting anything).\n    vitest output (last 25 lines, ANSI stripped):\n      ${tail}`,
      testExitCode: testResult.exitCode,
    };
  }

  const caught = testResult.exitCode !== 0 && sawFailingTest;
  return {
    id: mutation.id,
    status: caught ? "caught" : "surviving",
    reason: caught ? null : "listed test(s) still passed against the mutated (broken) source",
    testExitCode: testResult.exitCode,
    testStdout: testResult.stdout,
    testStderr: testResult.stderr,
  };
}

// ============================================================================
// Reporting
// ============================================================================

function padId(id) {
  return id.padEnd(38);
}

/** Render the human-readable report.
 *
 * @param {Array<object>} results - Per-mutation results from runOneMutation.
 * @param {Mutation[]} mutations - The table that was run, for file lookup.
 * @param {Mutation[]} knownSurviving - Documented-surviving entries; these
 *   report as KNOWN SURVIVING and do not fail the gate.
 * @returns {{message: string, ok: boolean}} `ok` is false if ANY mutation
 *   survived undocumented or produced a gate failure. */
export function formatReport(results, mutations, knownSurviving) {
  const knownIds = new Set(knownSurviving.map((k) => k.id));
  const lines = [];
  lines.push("");
  lines.push("mutation-gate report");
  lines.push("=".repeat(78));
  lines.push(`${padId("id")}applied  caught  status`);
  lines.push("-".repeat(78));

  let hardFailures = 0;
  const surviving = [];
  const knownSurvivingHit = [];

  for (const r of results) {
    // A drift failure never reached the write; an inconclusive one did.
    const applied = r.status !== "gate-failure" || r.failureKind === "inconclusive";
    // A gate failure never determined caught-ness either way; "NO" would
    // read as "it survived", which is a different and answerable finding.
    const caughtCol = r.status === "gate-failure" ? "n/a" : r.status === "caught" ? "yes" : "NO";
    let statusCol;
    if (r.status === "gate-failure") {
      statusCol = "GATE FAILURE";
      hardFailures++;
    } else if (r.status === "caught") {
      statusCol = "caught";
    } else {
      // surviving
      if (knownIds.has(r.id)) {
        statusCol = "KNOWN SURVIVING";
        knownSurvivingHit.push(r);
      } else {
        statusCol = "SURVIVING (FAIL)";
        hardFailures++;
        surviving.push(r);
      }
    }
    lines.push(`${padId(r.id)}${String(applied).padEnd(9)}${caughtCol.padEnd(8)}${statusCol}`);
  }
  lines.push("-".repeat(78));

  if (hardFailures === 0) {
    lines.push(`PASS — ${results.length} mutations checked, all caught or documented as known-surviving.`);
  } else {
    lines.push(`FAIL — ${hardFailures} of ${results.length} mutations did not verify.`);
  }

  const describeFailures = (rows, heading) => {
    if (rows.length === 0) return;
    lines.push("");
    lines.push(heading);
    for (const r of rows) {
      const m = mutations.find((mm) => mm.id === r.id) ?? knownSurviving.find((mm) => mm.id === r.id);
      lines.push(`  [${r.id}] ${m?.file ?? "?"}`);
      lines.push(`    ${r.reason}`);
    }
  };

  const gateFailures = results.filter((r) => r.status === "gate-failure");
  describeFailures(
    gateFailures.filter((r) => r.failureKind === "drift"),
    "Table drift (the mutation was NOT applied) — gate failures, not skips. Fix the table:",
  );
  describeFailures(
    gateFailures.filter((r) => r.failureKind === "inconclusive"),
    "Inconclusive runs (the mutation WAS applied, but the test run proved nothing) — never read as caught:",
  );

  if (surviving.length > 0) {
    lines.push("");
    lines.push("SURVIVING MUTANTS — the invariant broke and no listed test noticed:");
    for (const r of surviving) {
      const m = mutations.find((mm) => mm.id === r.id);
      lines.push(`  [${r.id}]`);
      lines.push(`    invariant: ${m?.invariant}`);
      lines.push(`    file:      ${m?.file}`);
      lines.push(`    expected one of these tests to go RED: ${m?.tests.join(", ")}`);
    }
  }

  if (knownSurvivingHit.length > 0) {
    lines.push("");
    lines.push("KNOWN SURVIVING (documented gap, does not fail the gate — fix these when you can):");
    for (const r of knownSurvivingHit) {
      const m = knownSurviving.find((mm) => mm.id === r.id);
      lines.push(`  [${r.id}] ${m?.issue ?? "(no issue filed)"}  — ${m?.note ?? ""}`);
    }
  }

  lines.push("");
  return { text: lines.join("\n"), hardFailures };
}

// ============================================================================
// Orchestration
// ============================================================================

/**
 * Runs the full table (MUTATIONS + KNOWN_SURVIVING) against `cwd`. Refuses
 * up front if any target file already has uncommitted changes. Exported so
 * the self-test can call it directly against a synthetic table/cwd.
 *
 * @param {object} [options]
 * @param {Mutation[]} [options.mutations=MUTATIONS] - Table to verify.
 * @param {Mutation[]} [options.knownSurviving=KNOWN_SURVIVING] - Documented
 *   surviving mutants; present but not failing.
 * @param {string} [options.cwd=REPO_ROOT] - Repo root to mutate within.
 * @param {string} [options.vitestCwd=cwd] - Directory to spawn vitest from.
 * @param {string[]} [options.vitestExtraArgs=[]] - Extra vitest CLI args.
 * @returns {{message: string, ok: boolean}} Caller maps `ok` to the exit code.
 */
export function runMutationGate({
  mutations = MUTATIONS,
  knownSurviving = KNOWN_SURVIVING,
  cwd = REPO_ROOT,
  vitestCwd = cwd,
  vitestExtraArgs = [],
} = {}) {
  installExitSafetyNet();

  const all = [...mutations, ...knownSurviving];
  const targetFiles = [...new Set(all.map((m) => resolveMutationPaths(m, cwd).repoFile))];
  const dirty = dirtyFiles(targetFiles, cwd);
  if (dirty.length > 0) {
    const message = [
      "Refusing to run: the working tree already has uncommitted changes to files",
      "this mutation table touches. The gate cannot tell its own mutation apart",
      "from a real edit in progress, and a crash mid-run could then destroy it.",
      "",
      "Commit, stash, or revert these before running the mutation gate:",
      ...dirty.map((d) => `  ${d}`),
      "",
    ].join("\n");
    return { ok: false, reason: "dirty-working-tree", message, results: [] };
  }

  const results = all.map((mutation) => runOneMutation(mutation, { cwd, vitestCwd, vitestExtraArgs }));
  const { text, hardFailures } = formatReport(results, all, knownSurviving);
  return { ok: hardFailures === 0, reason: null, message: text, results };
}

// ============================================================================
// CLI entry point
// ============================================================================

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  const start = Date.now();
  console.log(`mutation-gate: verifying ${MUTATIONS.length} invariant mutation(s)...`);
  for (const m of MUTATIONS) {
    console.log(`  - ${m.id}`);
  }
  if (KNOWN_SURVIVING.length > 0) {
    console.log(`  + ${KNOWN_SURVIVING.length} documented KNOWN_SURVIVING (checked, don't fail the gate)`);
  }

  const outcome = runMutationGate({});
  console.log(outcome.message);

  const elapsedSec = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`mutation-gate finished in ${elapsedSec}s`);

  if (!outcome.ok) {
    process.exit(1);
  }
}
