import { AFTER_MIDNIGHT_THRESHOLD_HOUR, addTorontoDays } from './festivalDays'

/**
 * Format 24-hour time to 12-hour format with AM/PM
 * @param {string} time24 - Time in 24-hour format (e.g., "14:30")
 * @returns {string} Time in 12-hour format (e.g., "2:30 PM")
 */
const isValidTimeString = value => /^\d{1,2}:\d{2}$/.test(String(value || ''))

export function parseLocalDate(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') {
    return null
  }
  const parts = dateStr.split('-').map(Number)
  if (parts.length !== 3) {
    return null
  }
  const [year, month, day] = parts
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return null
  }
  return new Date(year, month - 1, day)
}

const MS_PER_DAY = 1000 * 60 * 60 * 24

/**
 * Format a performance's date for display, appending a "(Day N)" label when
 * the event is multi-day (#739).
 *
 * - Uses `performance_date` when present, falling back to `event_date` (the
 *   #543 convention: day-1 sets and single-day events store NULL
 *   performance_date).
 * - The "(Day N)" suffix is gated on the event actually SPANNING more than one
 *   day (`event_end_date` strictly after `event_date`) — a single-day event
 *   must never show a day label (#540/#541 convention), including one stored
 *   with an `end_date` equal to its `date`.
 * - The year is shown only when it is not the current year, so an archived
 *   performance keeps the context that places it in time.
 * - `performance_date` already stores the festival NIGHT a set belongs to, so
 *   the "(Day N)" number is read from it as stored: a 00:35 set under day 1 is
 *   still Day 1, never "(Day 2)".
 * - The DATE shown is the real calendar day the set plays on (#1536): a set
 *   starting before AFTER_MIDNIGHT_THRESHOLD_HOUR happens the morning after
 *   its night, so the label moves one Toronto calendar day on, matching the
 *   iCal feed and `prepareBands`. This needs `start_time`; without it the
 *   stored night is shown.
 * - Day offset arithmetic uses parseLocalDate (calendar-local midnight), not
 *   `new Date('YYYY-MM-DD')`, which parses as UTC midnight and shifts the
 *   day in UTC-negative timezones.
 *
 * @param {{performance_date?: string|null, start_time?: string|null, event_date?: string|null, event_end_date?: string|null}} performance
 * @returns {string|null}
 */
export function formatPerformanceDayLabel(performance) {
  const rawDate = performance?.performance_date || performance?.event_date
  if (!rawDate) return null

  // A malformed date string is non-empty, so a caller guarding on "is the date
  // field set?" would still reach this. Return null rather than letting
  // toLocaleDateString render the literal text "Invalid Date" onto the page.
  // Only a real clock time counts ("00:99" is not one; formatTime rejects it).
  const timeMatch = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?$/.exec(String(performance?.start_time ?? ''))
  const isAfterMidnight = Boolean(timeMatch) && Number(timeMatch[1]) < AFTER_MIDNIGHT_THRESHOLD_HOUR
  const shownDate = isAfterMidnight ? addTorontoDays(rawDate, 1) || rawDate : rawDate
  const displayDate = parseLocalDate(shownDate) || new Date(shownDate)
  if (Number.isNaN(displayDate.getTime())) return null
  // Keep the year on anything outside the current one. A band's history spans
  // years, and "Sun, May 22" strips the only thing that places an archived set
  // in time; current-year dates stay compact.
  const showYear = displayDate.getFullYear() !== new Date().getFullYear()
  const dateLabel = displayDate.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(showYear ? { year: 'numeric' } : {}),
  })

  const eventStart = parseLocalDate(performance?.event_date)
  const eventEnd = parseLocalDate(performance?.event_end_date)
  const perfDay = parseLocalDate(rawDate)
  // "Multi-day" means the event actually SPANS more than one day. Gating on
  // event_end_date being merely non-null treats an event stored with end_date
  // EQUAL to date as multi-day and renders a redundant "(Day 1)" on what is a
  // single-day event (#540/#541).
  // An after-midnight set shows its real date AND the night it belongs to
  // (owner decision 2026-11-28): "Mon, Aug 3 (Sunday night)".
  const nightLabel =
    isAfterMidnight && perfDay ? `${perfDay.toLocaleDateString('en-US', { weekday: 'long' })} night` : null

  if (!eventStart || !eventEnd || !perfDay || eventEnd.getTime() <= eventStart.getTime()) {
    return nightLabel ? `${dateLabel} (${nightLabel})` : dateLabel
  }

  // Math.round (not Math.floor, not a bare division) is load-bearing: across a
  // DST transition the true elapsed time between two local midnights is 23h or
  // 25h, not exactly MS_PER_DAY, so the raw quotient drifts by a fraction of a
  // day. Rounding absorbs that fraction; it would take roughly a dozen
  // *accumulated* transitions in one event to flip the rounding, and no
  // festival spans anywhere close to that (#768).
  const dayOffset = Math.round((perfDay.getTime() - eventStart.getTime()) / MS_PER_DAY)
  const dayNumber = dayOffset + 1

  const notes = [nightLabel, dayNumber >= 1 ? `Day ${dayNumber}` : null].filter(Boolean)
  return notes.length > 0 ? `${dateLabel} (${notes.join(', ')})` : dateLabel
}

export function formatTime(time24, { fallback = '—' } = {}) {
  if (!isValidTimeString(time24)) {
    return fallback
  }
  const [hours, minutes] = String(time24).split(':').map(Number)
  // Range, not just shape. The regex above accepts "25:99", which formatted as
  // "1:99 PM" -- a time that does not exist, stated as fact. That is worse
  // than the fallback: a dash says "we do not know", "1:99 PM" says something
  // untrue. The server rejects such values on every write path (#1089), so
  // this is defence in depth for anything already stored or hand-built.
  //
  // Deliberately duplicated rather than imported: Pages Functions cannot be
  // imported from `frontend/`, so utils/validation/datetime.js's isValidTime()
  // is unreachable here. Same two-homes constraint as the after-midnight
  // threshold. Keep the bounds identical if either side changes.
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || hours > 23 || minutes > 59) {
    return fallback
  }
  const period = hours >= 12 ? 'PM' : 'AM'
  const hours12 = hours % 12 || 12
  return `${hours12}:${minutes.toString().padStart(2, '0')} ${period}`
}

/**
 * Format time range from 24-hour format to 12-hour format
 * @param {string} start - Start time in 24-hour format
 * @param {string} end - End time in 24-hour format
 * @returns {string} Formatted time range (e.g., "2:30 PM - 3:00 PM")
 */
export function formatTimeRange(start, end, { fallback = '—', unknownLabel = 'Time TBD' } = {}) {
  const startLabel = formatTime(start, { fallback })
  const endLabel = formatTime(end, { fallback })
  if (startLabel === fallback && endLabel === fallback) {
    return unknownLabel
  }
  if (startLabel === fallback) {
    return endLabel
  }
  if (endLabel === fallback) {
    return startLabel
  }
  return `${startLabel} - ${endLabel}`
}
