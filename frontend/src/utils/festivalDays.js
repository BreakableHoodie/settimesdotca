/**
 * Shared festival-day helpers for multi-day events (#541).
 *
 * Both the admin day-selector (`frontend/src/admin/utils/dayOptions.js`) and
 * fan-facing schedule surfaces (`ScheduleView`, `MySchedule`) need to label
 * and order festival days consistently. This module is the single source of
 * truth for that date handling so the two surfaces never drift.
 *
 * A "festival day" is `band.date` (a YYYY-MM-DD string) — the evening a
 * performance belongs to, already offset for after-midnight sets by
 * `prepareBands()` in `bandUtils.js`. These helpers never re-derive which
 * day a performance belongs to; they only order/label the distinct days
 * already present in the data.
 */

/**
 * The 6 AM boundary a festival day runs on: 6 AM -> 6 AM, not midnight -> midnight.
 * A set starting at 1 AM belongs to the festival day of the *evening it
 * started* (the previous night's lineup), not the calendar day its clock
 * time falls on.
 *
 * This is the single canonical definition (#550) — every consumer imports
 * it rather than re-encoding `6`:
 * - `frontend/src/utils/bandUtils.js` (`prepareBands`) offsets sub-6-AM
 *   start times by one Toronto calendar day (`addTorontoDays`, below) so they
 *   sort after the same evening's earlier sets rather than at the top of
 *   the schedule.
 * - `frontend/src/admin/utils/timeUtils.js` derives
 *   `AFTER_MIDNIGHT_THRESHOLD_MINUTES` (`AFTER_MIDNIGHT_THRESHOLD_HOUR * 60`)
 *   from this for its own minutes-based offset (`adjustForMidnight`).
 *
 * Repo invariant (see CLAUDE.md "After-midnight band sorting"): this value
 * must never be removed or lowered — doing so is a recurring bug class
 * (after-midnight sets sorting to the top of the schedule instead of the
 * end).
 */
export const AFTER_MIDNIGHT_THRESHOLD_HOUR = 6
// The same threshold as "HH:MM", derived rather than typed (as on the server,
// functions/utils/eventDay.js), for building festival-day boundaries.
export const AFTER_MIDNIGHT_THRESHOLD_TIME = `${String(AFTER_MIDNIGHT_THRESHOLD_HOUR).padStart(2, '0')}:00`

/**
 * Comparator for "HH:MM" start times that puts after-midnight sets (before
 * AFTER_MIDNIGHT_THRESHOLD_TIME) AFTER the evening ones, and a missing time
 * last of all. A bare text compare sorts 00:30 ahead of 21:00. Only valid
 * within ONE festival night; across nights, sort on the stored date first.
 */
export const compareStartTimesAfterMidnightLast = (a, b) => {
  if (!a && !b) return 0
  if (!a) return 1
  if (!b) return -1
  const lateA = a < AFTER_MIDNIGHT_THRESHOLD_TIME ? 1 : 0
  const lateB = b < AFTER_MIDNIGHT_THRESHOLD_TIME ? 1 : 0
  return lateA - lateB || a.localeCompare(b)
}

const parseDateParts = dateStr => {
  const [year, month, day] = dateStr.split('-').map(Number)
  return { year, month, day }
}

/**
 * Formats a YYYY-MM-DD string for display.
 *
 * `style: 'short'` -> "Aug 2"
 * `style: 'long'`  -> "August 2"
 *
 * No weekday (#681): a festival day runs 6 AM -> 6 AM
 * (`AFTER_MIDNIGHT_THRESHOLD_HOUR`), so an after-midnight set belongs to the
 * *previous evening's* lineup even though its calendar weekday has already
 * ticked over. A fan at a venue at 1 AM would see their phone say Monday
 * while a weekday label here said Sunday — both correct, but the mismatch
 * reads as the app being wrong. Month/day carries the same information
 * without that ambiguity, and is redundant with the day-number label on
 * single-day events regardless (see CLAUDE.md "Single-day events: never
 * show 'Day 1'").
 *
 * Uses the local-timezone numeric `new Date(year, month - 1, day)`
 * constructor (parsed by splitting on `-`) — NEVER `new Date('YYYY-MM-DD')`,
 * which parses a bare date string as UTC midnight and drifts a day in
 * negative-offset timezones (documented repo invariant, see CLAUDE.md).
 */
export const formatFestivalDate = (dateValue, style = 'long') => {
  if (!dateValue) return ''
  const { year, month, day } = parseDateParts(dateValue)
  const date = new Date(year, month - 1, day)

  if (style === 'short') {
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    })
  }

  return date.toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
  })
}

/**
 * Returns the distinct non-empty `.date` values present across `items`, in
 * ascending order. Plain lexicographic string sort — YYYY-MM-DD strings sort
 * chronologically as strings, so this never needs `new Date(...)` parsing.
 */
export const orderedFestivalDays = items => {
  const dates = new Set()
  ;(items ?? []).forEach(item => {
    if (item?.date) dates.add(item.date)
  })
  return [...dates].sort()
}

/**
 * Maps each entry in an already-ordered `days` array (e.g. the output of
 * `orderedFestivalDays`) to its 1-based day number. Split out from
 * `dayNumberByDate` so a caller holding the *authoritative* full-event day
 * list doesn't have to round-trip back through a possibly-partial `items`
 * array to get the same numbering (see MySchedule's `festivalDays` prop,
 * #542 PR-3 — a fan's selected-bands subset can span fewer days than the
 * event itself, e.g. Day-2-only selections, which would otherwise mislabel
 * Day 2 as "Day 1").
 */
export const dayNumberMapFromDays = days => new Map(days.map((date, index) => [date, index + 1]))

/**
 * Maps each distinct festival date to its 1-based day number (earliest = Day 1).
 */
export const dayNumberByDate = items => dayNumberMapFromDays(orderedFestivalDays(items))

/**
 * True when `items` span more than one distinct festival day.
 */
export const isMultiDay = items => orderedFestivalDays(items).length > 1

/**
 * Resolves which 1-based festival day should be active for the day-tab
 * filter (#542 PR-3). Day tabs are a hard FILTER — exactly one day's
 * performances render at a time, there is no "all days" tab — so this is
 * the single source of truth both `ScheduleView` and `MySchedule` call
 * through `useFestivalDayFilter` to agree on the same day.
 *
 * Precedence:
 *  1. `dayParam` (the `?day=N` URL value, 1-indexed) when it parses as a
 *     plain positive integer within `[1, days.length]`. Anything else
 *     (missing, non-numeric, out-of-range, a stale link after the lineup
 *     shrank) falls through to the default — an invalid `?day=` must never
 *     blank the view.
 *  2. Smart default: if `todayStr` (YYYY-MM-DD, Toronto-local per CLAUDE.md)
 *     falls within `[startDate, endDate]` (the event's official run) AND
 *     matches one of the festival `days` exactly, default to that day.
 *     `startDate`/`endDate` are optional — surfaces without the event
 *     record (e.g. the embed view) omit them and "in progress" degrades to
 *     direct membership in `days`.
 *  3. Otherwise day 1.
 *
 * Pure and synchronous — unit-testable without mounting a component or a
 * Router.
 */
export function resolveActiveFestivalDay({ days, dayParam, todayStr, startDate = null, endDate = null }) {
  if (!days || days.length === 0) return null

  const trimmed = typeof dayParam === 'string' ? dayParam.trim() : ''
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed)
    if (parsed >= 1 && parsed <= days.length) return parsed
  }

  const inProgress = startDate && endDate ? todayStr >= startDate && todayStr <= endDate : days.includes(todayStr)
  if (inProgress) {
    const idx = days.indexOf(todayStr)
    if (idx >= 0) return idx + 1
  }

  return 1
}

// The calendar date in Toronto, the event's time zone, as YYYY-MM-DD,
// whatever the viewer's own zone is (#1249: a fan in Vancouver must see a
// Toronto show's running-late banner from Toronto midnight, not their own).
//
// Built from formatToParts, never format(): the 'en-CA' locale is NOT a
// guaranteed YYYY-MM-DD (Firefox has produced month-first dates for it,
// Mozilla bug 1803515), and these strings are compared lexicographically.
const TORONTO_DATE_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Toronto',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})
export const torontoDate = now => {
  const parts = Object.fromEntries(TORONTO_DATE_PARTS.formatToParts(new Date(now)).map(part => [part.type, part.value]))
  return `${parts.year}-${parts.month}-${parts.day}`
}

const TORONTO_CLOCK_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Toronto',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

const torontoParts = ms =>
  Object.fromEntries(TORONTO_CLOCK_PARTS.formatToParts(new Date(ms)).map(part => [part.type, part.value]))

const isValidDateParts = (year, month, day) => {
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/**
 * Resolve a Toronto wall-clock date and time to an instant, independent of the
 * viewer's zone. A spring-forward time in the missing 02:00 hour is normalized
 * forward to the first real wall-clock time after the gap.
 */
export function torontoWallClockMs(dateStr, timeStr = '00:00') {
  if (typeof dateStr !== 'string' || typeof timeStr !== 'string') return NaN
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr)
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(timeStr)
  if (!dateMatch || !timeMatch) return NaN

  const [, yearText, monthText, dayText] = dateMatch
  const [, hourText, minuteText] = timeMatch
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  const hour = Number(hourText)
  const minute = Number(minuteText)
  if (!isValidDateParts(year, month, day) || hour > 23 || minute > 59) return NaN

  const wallClockGuess = Date.UTC(year, month - 1, day, hour, minute)
  const offsetAt = instant => {
    const parts = torontoParts(instant)
    return (
      Date.UTC(
        Number(parts.year),
        Number(parts.month) - 1,
        Number(parts.day),
        Number(parts.hour),
        Number(parts.minute)
      ) - instant
    )
  }
  const first = wallClockGuess - offsetAt(wallClockGuess)
  const second = wallClockGuess - offsetAt(first)
  const resolved = torontoParts(second)
  const requested = `${dateStr}T${timeStr}`
  return `${resolved.year}-${resolved.month}-${resolved.day}T${resolved.hour}:${resolved.minute}` === requested
    ? second
    : first
}

/** Returns Toronto's calendar date and clock fields for an instant. */
export function torontoClock(ms) {
  const parts = torontoParts(ms)
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  }
}

// A `datetime-local` input's value ("YYYY-MM-DDTHH:MM") read and written as
// Toronto wall-clock time, so the debug clock round-trips in any viewer zone.
// A value with a zone (an ISO string ending in Z) is an instant already.
const DATETIME_LOCAL = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/

export function torontoDateTimeLocal(ms) {
  const { date, hour, minute } = torontoClock(ms)
  return `${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

export function parseTorontoDateTime(value) {
  const match = DATETIME_LOCAL.exec(value)
  return match ? torontoWallClockMs(match[1], match[2]) : new Date(value).getTime()
}

/** Advances a YYYY-MM-DD date by calendar days, never by elapsed milliseconds. */
export function addTorontoDays(dateStr, days) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr)
  if (!match || !Number.isFinite(days)) return ''
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

// The DEVICE's local calendar date as YYYY-MM-DD, from the date's own fields
// (not toLocaleDateString('en-CA'), for the reason above; not toISOString(),
// which is the UTC day and flips at 8 PM Eastern).
export const localIsoDate = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
