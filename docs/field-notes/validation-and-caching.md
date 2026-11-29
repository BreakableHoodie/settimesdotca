# Validation, caching and retention: history

Narrative moved out of `CLAUDE.md` to keep it within its budget. The rules stay there; this is why they exist.

## Time validation: the #1089 gap (moved from CLAUDE.md, 2026-11-28)

`isValidTime()` in `functions/utils/validation/datetime.js` checks the `HH:MM`
shape and _then_ bounds hours to 0-23 and minutes to 0-59. Four write paths
called it (`bands/bulk.js`, `bulk-preview.js`, `import.js`, `events/wizard.js`);
three others re-implemented only the shape half inline as `/^\d{2}:\d{2}$/` and
skipped the bounds -- `api/admin/bands.js` (POST), `api/admin/bands/[id].js`
(PUT) and `utils/bandProfileResource.js` (profile PUT).

So `"25:99"`, `"24:00"` and `"12:60"` passed validation and were **written to
the database** as set times that do not exist. `frontend/src/utils/timeFormat.js`
then rendered `"25:99"` as **`"1:99 PM"`** (25 % 12 = 1, minutes printed
verbatim) -- worse than the fallback because a dash says "we do not know" while
`1:99 PM` states a time that is not real.

Nothing in production had such a value; this was a latent gap, found while
reviewing #1088 and fixed in #1089.

The frontend keeps its **own** bounds by necessity -- Pages Functions cannot be
imported from `frontend/`, the same two-homes constraint as the after-midnight
threshold. Keep the two in step.

`functions/utils/__tests__/timeRangeValidation.test.js` scans `functions/` for
an inline `HH:MM` shape regex outside the canonical validator, because nothing
about writing one looks wrong at the call site. It also asserts the scan's own
pattern still matches the shape it hunts -- a source scan whose regex has
drifted passes while checking nothing.

## Cache tiers: how the drift happened (moved from CLAUDE.md, 2026-11-28)

`functions/utils/cacheHeaders.js` owns both public-GET cache values, split by one
question: **can this change while a show is running?** `CACHE_SHOW_CRITICAL`
(60s) is for anything rendering live show state — set times, cancellations,
venue assignments; `CACHE_BROWSE` (300s) is for aggregate-only browse surfaces.
Deliberately no `stale-while-revalidate`: inside the SWR window a cache serves
the _stale_ body, so a fan opening the page once still reads a cancelled set as
playing — see the module header for the full rationale.

**Judge the projection, not the route name.** `api/bands/stats/[name].js` is
named for its aggregates but returns per-performance rows, so it is
show-critical. Its sibling `api/bands/[name].js` was the same shape and sat at a
hardcoded 300s until the tiers were wired up — a cancelled set read as playing
for up to five minutes.

That drift was possible because `CACHE_BROWSE` was **exported and imported by
nothing** while five endpoints hardcoded its exact string. The constant existed;
the callers copy-pasted the value. `functions/utils/__tests__/cacheHeaders.test.js`
now scans source for both halves: no API route may hardcode a `max-age` a tier
already names, and any route projecting `p.start_time`/`p.is_cancelled` must
import `CACHE_SHOW_CRITICAL`. Three routes are exempt **by name, with reasons**
in the test — `schedule.js` (env-tunable, already defaults to 60s), `ical.js`
(a subscribed feed; clients poll on their own schedule and cancellations travel
as RFC 5545 `STATUS:CANCELLED`), and `events/[id]/recap.js` (gated by
`concludedEventSql()`, so it can only serve an event that already ended).

## Retention windows: the untested pair (moved from CLAUDE.md, 2026-11-28)

Until the 2026-10 report card, the 30-day login-attempt window (emails and IPs) and
the 90-day `api_key.request` window could be removed with every test green:
the cross-table test seeded neither. `retentionWindows.test.js` now pins both on
each side of the boundary, and both are in the mutation gate.

## After-midnight threshold: the two homes in full (moved from CLAUDE.md, 2026-11-28)

- **Server:** `functions/utils/eventDay.js`, which also exports `eventLocalFestivalToday()` — the festival-day equivalent of `eventLocalToday()`, stepping back one calendar day when the Toronto-local hour is below the threshold. Use it for any "which festival day is it?" question server-side; a plain calendar-day comparison flips at midnight while the festival day is still running (bug class fixed in #751). `eventDay.js` also exports `AFTER_MIDNIGHT_THRESHOLD_TIME` (`"06:00"`, zero-padded), **derived** from the hour rather than typed as a second literal — it exists because `functions/api/events/timeline.js` needs the `HH:MM` string shape for a lexicographic comparison against `performances.start_time`, while `eventLocalFestivalToday()` needs the numeric hour for arithmetic.

- **Two homes, not more.** `functions/api/events/timeline.js` and `functions/event/[slug].js` both used to re-encode the threshold privately (as `"06:00"` and `6` respectively) instead of importing it (#746, fixed) — both now import from `eventDay.js`. A source-scanning guard (`functions/utils/__tests__/afterMidnightThreshold.test.js`) enforces this **within `functions/` only**: no file there outside `eventDay.js` (and outside `__tests__/**`) may declare the threshold from a literal, and no bare `"06:00"` may appear there outside a comment. The frontend side is deliberately out of its scope — `festivalDays.js` is that side's canonical home and correctly declares `6` itself. **The numeric half is name-based and not airtight:** it matches declarations whose identifier contains `AFTER_MIDNIGHT`, so `const MIDNIGHT_HOUR = 6` would slip past. Widening it to every literal `6` in `functions/` would be pure noise, so the name is the only tractable signal for that shape — the `"06:00"` half is name-independent and has no such gap. Treat the guard as a backstop against the copy-paste that actually happened, not proof no third copy can exist. Do not add a third private copy; import from the appropriate canonical home.
