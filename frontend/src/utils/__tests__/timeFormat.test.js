import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { formatPerformanceDayLabel, formatTime, formatTimeRange } from '../timeFormat'

// ---------------------------------------------------------------------------
// #739 — a band playing day 2+ of a multi-day event must show a "(Day N)"
// label next to its OWN performance date, not the event's start date. This
// is gated on the event actually being multi-day (event_end_date non-null) —
// day labels on a single-day event are a standing convention violation
// (#540/#541).
// ---------------------------------------------------------------------------
describe('formatPerformanceDayLabel (#739)', () => {
  // These fixtures are 2026 dates asserted WITHOUT a year, which is only
  // correct while 2026 is the current year. Unpinned, every expectation here
  // starts failing on 2027-01-01 when the year is correctly appended.
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 7, 3)) // 2026-08-03, local midnight
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('single-day event: no Day N label, even when performance_date is set', () => {
    const label = formatPerformanceDayLabel({
      performance_date: '2026-08-08',
      event_date: '2026-08-08',
      event_end_date: null,
    })
    expect(label).toBe('Sat, Aug 8')
  })

  test('multi-day event, day 1 (performance_date equals event start): "(Day 1)"', () => {
    const label = formatPerformanceDayLabel({
      performance_date: '2026-08-07',
      event_date: '2026-08-07',
      event_end_date: '2026-08-09',
    })
    expect(label).toBe('Fri, Aug 7 (Day 1)')
  })

  test('multi-day event, day 2: "(Day 2)" — the exact ALL/Buddies Fest 2 production case', () => {
    const label = formatPerformanceDayLabel({
      performance_date: '2026-08-08',
      event_date: '2026-08-07',
      event_end_date: '2026-08-09',
    })
    expect(label).toBe('Sat, Aug 8 (Day 2)')
  })

  test('multi-day event, day 3', () => {
    const label = formatPerformanceDayLabel({
      performance_date: '2026-08-09',
      event_date: '2026-08-07',
      event_end_date: '2026-08-09',
    })
    expect(label).toBe('Sun, Aug 9 (Day 3)')
  })

  test('multi-day event, NULL performance_date (the #543 day-1 convention) inherits event_date and shows Day 1', () => {
    const label = formatPerformanceDayLabel({
      performance_date: null,
      event_date: '2026-08-07',
      event_end_date: '2026-08-09',
    })
    expect(label).toBe('Fri, Aug 7 (Day 1)')
  })

  // The after-midnight interaction (#739, #1536): performance_date stores the
  // festival NIGHT, so a 00:35 set under day 1 is still "(Day 1)" -- the Day N
  // number is never shifted. The DATE shown is the real calendar day it plays
  // on: Aug 8, matching the iCal feed.
  test('a 00:35 set stored under day 1 stays "(Day 1)" but shows the next calendar day (#1536)', () => {
    const label = formatPerformanceDayLabel({
      performance_date: '2026-08-07',
      event_date: '2026-08-07',
      event_end_date: '2026-08-09',
      start_time: '00:35',
    })
    expect(label).toBe('Sat, Aug 8 (Friday night, Day 1)')
  })

  test('a single-day event after-midnight set shows the next calendar day, no Day label (#1536)', () => {
    expect(
      formatPerformanceDayLabel({
        performance_date: '2026-08-08',
        event_date: '2026-08-08',
        event_end_date: null,
        start_time: '00:30',
      })
    ).toBe('Sun, Aug 9 (Saturday night)')
  })

  test('the 06:00 boundary: 05:59 moves to the next day, 06:00 and an evening set do not (#1536)', () => {
    const base = { performance_date: '2026-08-08', event_date: '2026-08-08', event_end_date: null }
    expect(formatPerformanceDayLabel({ ...base, start_time: '05:59' })).toBe('Sun, Aug 9 (Saturday night)')
    expect(formatPerformanceDayLabel({ ...base, start_time: '06:00' })).toBe('Sat, Aug 8')
    expect(formatPerformanceDayLabel({ ...base, start_time: '21:00' })).toBe('Sat, Aug 8')
    expect(formatPerformanceDayLabel({ ...base, start_time: '00:30:00' })).toBe('Sun, Aug 9 (Saturday night)')
  })

  test('an impossible clock time never moves the date (00:99 is not after midnight)', () => {
    const base = { performance_date: '2026-08-08', event_date: '2026-08-08', event_end_date: null }
    expect(formatPerformanceDayLabel({ ...base, start_time: '00:99' })).toBe('Sat, Aug 8')
    expect(formatPerformanceDayLabel({ ...base, start_time: '00:30:99' })).toBe('Sat, Aug 8')
  })

  test('without a start_time the stored night is shown unchanged', () => {
    expect(
      formatPerformanceDayLabel({ performance_date: '2026-08-08', event_date: '2026-08-08', event_end_date: null })
    ).toBe('Sat, Aug 8')
    expect(
      formatPerformanceDayLabel({
        performance_date: '2026-08-08',
        event_date: '2026-08-08',
        event_end_date: null,
        start_time: 'TBD',
      })
    ).toBe('Sat, Aug 8')
  })

  test('an after-midnight set rolls the month and the year, and the year suffix follows the shown date', () => {
    expect(
      formatPerformanceDayLabel({
        performance_date: '2026-08-31',
        event_date: '2026-08-31',
        event_end_date: null,
        start_time: '01:00',
      })
    ).toBe('Tue, Sep 1 (Monday night)')
    // 2026-12-31 night -> Jan 1 2027: not the current year (2026), so the year appears.
    expect(
      formatPerformanceDayLabel({
        performance_date: '2026-12-31',
        event_date: '2026-12-31',
        event_end_date: null,
        start_time: '00:30',
      })
    ).toBe('Fri, Jan 1, 2027 (Thursday night)')
  })

  test('multi-day event with malformed event_date falls back to the plain date label without crashing', () => {
    const label = formatPerformanceDayLabel({
      performance_date: '2026-08-08',
      event_date: 'not-a-date',
      event_end_date: '2026-08-09',
    })
    expect(label).toBe('Sat, Aug 8')
  })

  test('returns null when no usable date is present', () => {
    expect(formatPerformanceDayLabel({ performance_date: null, event_date: null, event_end_date: null })).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// #739 follow-ups. Both are cases where the first implementation was WRONG in
// a way the original tests could not see:
//
//  1. Dropping the year renders a 2022 set as "Sun, May 22" — the one piece of
//     information that places an archived performance in time is gone.
//  2. Gating "(Day N)" on `event_end_date` being merely non-null treats an
//     event stored with end_date EQUAL to date as multi-day, so a single-day
//     event renders a redundant "(Day 1)" (#540/#541).
//
// The clock is pinned: deriving "current year" from the wall clock would make
// the first pair of tests silently invert on 2027-01-01.
// ---------------------------------------------------------------------------
describe('formatPerformanceDayLabel — year and single-day gating (#739)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 7, 3)) // 2026-08-03, local midnight
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('current-year performance omits the year', () => {
    const label = formatPerformanceDayLabel({
      performance_date: '2026-08-08',
      event_date: '2026-08-07',
      event_end_date: '2026-08-09',
    })
    expect(label).toBe('Sat, Aug 8 (Day 2)')
  })

  test('prior-year performance keeps its year', () => {
    const label = formatPerformanceDayLabel({
      performance_date: '2022-05-22',
      event_date: '2022-05-22',
      event_end_date: null,
    })
    expect(label).toBe('Sun, May 22, 2022')
  })

  test('future-year performance keeps its year', () => {
    const label = formatPerformanceDayLabel({
      performance_date: '2027-08-08',
      event_date: '2027-08-07',
      event_end_date: '2027-08-09',
    })
    expect(label).toBe('Sun, Aug 8, 2027 (Day 2)')
  })

  // A malformed date is non-empty, so a caller guarding on "is the field set?"
  // reaches the formatter. It must return null, not the literal string
  // "Invalid Date" rendered onto the page next to a calendar icon.
  test('malformed date returns null rather than "Invalid Date"', () => {
    const label = formatPerformanceDayLabel({
      performance_date: 'not-a-date',
      event_date: 'not-a-date',
      event_end_date: null,
    })
    expect(label).toBeNull()
  })

  test('event_end_date EQUAL to event_date is single-day: no Day label', () => {
    const label = formatPerformanceDayLabel({
      performance_date: '2026-08-08',
      event_date: '2026-08-08',
      event_end_date: '2026-08-08',
    })
    expect(label).toBe('Sat, Aug 8')
  })
})

describe('formatTime rejects impossible times (#1089)', () => {
  // The shape regex accepts anything matching \d{1,2}:\d{2}, so an
  // out-of-range value used to format as if real: "25:99" -> "1:99 PM"
  // (25 % 12 = 1, minutes printed verbatim). A dash says "we do not know";
  // "1:99 PM" states a time that does not exist.
  test.each([
    ['hours out of range', '25:99'],
    ['hour 24', '24:00'],
    ['minutes out of range', '12:60'],
    ['both out of range', '99:99'],
  ])('falls back for %s', (_label, value) => {
    expect(formatTime(value)).toBe('—')
    expect(formatTime(value, { fallback: 'TBA' })).toBe('TBA')
  })

  // Sibling proof: the bounds must not eat the real edges of the day.
  test.each([
    ['00:00', '12:00 AM'],
    ['23:59', '11:59 PM'],
    ['12:00', '12:00 PM'],
    ['00:30', '12:30 AM'],
  ])('still formats %s', (input, expected) => {
    expect(formatTime(input)).toBe(expected)
  })

  // formatTime is shared, so the fallback has to propagate rather than the
  // range check living only at the leaf.
  test('propagates through formatTimeRange', () => {
    expect(formatTimeRange('25:99', '26:00')).toBe('Time TBD')
    expect(formatTimeRange('25:99', '21:00')).toBe('9:00 PM')
  })
})
