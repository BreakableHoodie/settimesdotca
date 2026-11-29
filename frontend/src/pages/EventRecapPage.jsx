import { Archive, ArrowLeft, CalendarDays, MapPin, Route } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Helmet } from 'react-helmet-async'
import { Link, useParams } from 'react-router-dom'
import { Alert, ImageLightbox, Loading } from '../components/ui'
import PosterImage from '../components/PosterImage'
import { buildBandProfileHref, buildBandProfileState } from '../utils/bandProfileLink'
import { fetchPublicJson } from '../utils/publicApi'
import { trackVisitOnce } from '../utils/metrics'
import { compareStartTimesAfterMidnightLast } from '../utils/festivalDays'
import { parseLocalDate } from '../utils/timeFormat'

const SELECTED_BANDS_KEY = 'selectedBandsByEvent'

// `is_cancelled` is a raw SQLite 0/1 integer. A cancelled set stays in the
// archived lineup, struck through, but is not a set that was played (#1537).
const isCancelled = band => Boolean(band.is_cancelled)

function CancelledBadge() {
  return (
    <span className="inline-block bg-warning-500/25 text-text-primary text-xs font-semibold px-2 py-0.5 rounded-sm">
      Cancelled
    </span>
  )
}

function BandName({ band }) {
  return isCancelled(band) ? <s>{band.name}</s> : band.name
}

function getSavedPerformanceIds(eventSlug) {
  if (typeof window === 'undefined') {
    return new Set()
  }

  try {
    const stored = window.localStorage.getItem(SELECTED_BANDS_KEY)
    if (!stored) {
      return new Set()
    }

    const parsed = JSON.parse(stored)
    const selectedBands = Array.isArray(parsed?.[eventSlug]) ? parsed[eventSlug] : []
    const performanceIds = selectedBands
      .map(selection => {
        if (typeof selection === 'number' && Number.isFinite(selection)) {
          return selection
        }
        if (typeof selection !== 'string') {
          return null
        }
        const match = selection.match(/(\d+)$/)
        return match ? Number.parseInt(match[1], 10) : null
      })
      .filter(id => Number.isFinite(id))

    return new Set(performanceIds)
  } catch {
    return new Set()
  }
}

function groupBandsByVenue(bands, eventDate) {
  const venueMap = new Map()

  bands.forEach(band => {
    const venueKey = band.venue_id || band.venue_name || 'unscheduled'
    if (!venueMap.has(venueKey)) {
      venueMap.set(venueKey, {
        id: venueKey,
        name: band.venue_name || 'Unscheduled',
        bands: [],
      })
    }
    venueMap.get(venueKey).bands.push(band)
  })

  return Array.from(venueMap.values())
    .map(venue => ({
      ...venue,
      // The API already orders by festival night; within a venue, sort on
      // night first, then clock time with after-midnight sets last.
      bands: [...venue.bands].sort(
        (a, b) =>
          // A day-one set may store no date and inherit the event's.
          (a.performance_date || eventDate || '').localeCompare(b.performance_date || eventDate || '') ||
          compareStartTimesAfterMidnightLast(a.start_time, b.start_time)
      ),
      setCount: venue.bands.filter(band => !isCancelled(band)).length,
    }))
    .sort((a, b) => b.setCount - a.setCount || a.name.localeCompare(b.name))
}

function StatCard({ label, value }) {
  return (
    <div className="bg-surface rounded-lg p-4 text-center">
      <div className="sr-only">
        {label}: {value ?? '—'}
      </div>
      <div className="text-3xl font-bold text-text-primary" aria-hidden="true">
        {value ?? '—'}
      </div>
      <div className="text-sm text-text-tertiary mt-1" aria-hidden="true">
        {label}
      </div>
    </div>
  )
}

export default function EventRecapPage() {
  const { slug } = useParams()
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const [posterLightboxOpen, setPosterLightboxOpen] = useState(false)
  // A poster that cannot load hides its whole block (#1368).
  const [posterUnavailableUrl, setPosterUnavailableUrl] = useState(null)
  const event = data?.event || null
  const stats = data?.stats || null
  const bands = Array.isArray(data?.bands) ? data.bands : []
  const savedPerformanceIds = event ? getSavedPerformanceIds(event.slug) : new Set()
  const savedBands = bands.filter(band => savedPerformanceIds.has(band.performance_id))
  const missedBands = bands.filter(band => !savedPerformanceIds.has(band.performance_id) && !isCancelled(band))
  const venueRecap = groupBandsByVenue(bands, event?.date)

  useEffect(() => {
    trackVisitOnce()
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)

    fetchPublicJson(`/api/events/${encodeURIComponent(slug)}/recap`)
      .then(json => {
        if (!cancelled) setData(json)
      })
      .catch(err => {
        if (!cancelled) setError(err.message || 'Failed to load event recap.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [slug])

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <Loading />
      </div>
    )
  }

  if (error) {
    return (
      <div className="min-h-screen p-6">
        <Helmet>
          <title>Event Recap | SetTimes</title>
        </Helmet>
        <Alert variant="error">{error}</Alert>
      </div>
    )
  }

  if (!event || !stats || !Array.isArray(bands)) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <Helmet>
          <title>Event Recap | SetTimes</title>
        </Helmet>
        <Alert variant="error">Event recap data is unavailable.</Alert>
      </div>
    )
  }

  const eventDate = event.date ? (parseLocalDate(event.date) ?? new Date(event.date)) : null
  const formattedDate = eventDate
    ? eventDate.toLocaleDateString('en-CA', { year: 'numeric', month: 'long', day: 'numeric' })
    : 'Date TBD'
  // Roster-only historical archives (Vols 1-14) have no venue assignments at
  // all — "Venues: 0" reads as missing data, not a real stat. Mirrors the
  // omit-zero-venues precedent in EventTimeline.jsx (EventCard, #608).
  const hasVenueData = stats.venue_count > 0

  return (
    <>
      {/* Identity meta (canonical/og:* /description) is SSR-owned for this route
          -- functions/events/[slug]/recap.js injects it server-side. Declaring
          it here too would duplicate it on mount instead of replacing it
          (react-helmet-async can't adopt tags it didn't create). <title> stays
          client-owned, rendered only after the loading return above (#785). */}
      <Helmet>
        <title>{event.name} — Event Recap | SetTimes</title>
      </Helmet>

      <main id="main-content" className="min-h-screen px-4 py-10">
        <div className="mx-auto max-w-5xl">
          <header className="mb-8 rounded-2xl border border-border bg-surface p-6 shadow-xl">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-accent-400">
              <span className="inline-flex items-center gap-2 rounded-sm border border-accent-400/20 bg-accent-400/10 px-3 py-1">
                <Archive size={14} aria-hidden="true" />
                Archive
              </span>
              <span>Recap</span>
            </div>
            {/* Poster is optional (#616) — the archive gets its art when one was
                uploaded for this edition; omitted entirely otherwise. Clicking
                it opens the same click-to-enlarge lightbox as the live event
                page (#655). */}
            {event.poster_url && posterUnavailableUrl !== event.poster_url && (
              <div className="mt-4 overflow-hidden rounded-xl border border-border bg-bg-navy/40">
                <button
                  type="button"
                  onClick={() => setPosterLightboxOpen(true)}
                  aria-label={`View ${event.name} poster`}
                  className="block w-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-400"
                >
                  <PosterImage
                    src={event.poster_url}
                    width={800}
                    alt={`${event.name} poster`}
                    loading="lazy"
                    onUnavailable={() => setPosterUnavailableUrl(event.poster_url)}
                    /* Two-value aspect-ratio (#659 review): reserves a 3:4 box
                       while the lazy image has no intrinsic dimensions, then
                       yields to the real ratio on load. object-contain stays
                       harmless — once `auto` resolves to the intrinsic ratio
                       the box matches the image, so there is nothing left to
                       letterbox. */
                    className="aspect-[auto_3/4] max-h-96 w-full object-contain"
                  />
                </button>
              </div>
            )}
            <h1 className="mt-4 text-4xl font-bold text-text-primary">{event.name}</h1>
            <p className="mt-2 text-lg text-text-tertiary">{formattedDate}</p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Link
                to={`/event/${event.slug}`}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-accent-400 px-5 py-3 font-semibold text-bg-navy transition-colors hover:bg-accent-400/90"
              >
                <CalendarDays size={16} aria-hidden="true" />
                View archived schedule
              </Link>
              <Link
                to="/"
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-border px-5 py-3 font-semibold text-text-secondary transition-colors hover:bg-surface-hover"
              >
                <ArrowLeft size={16} aria-hidden="true" />
                Browse all events
              </Link>
            </div>
          </header>

          <section
            aria-label="Event statistics"
            className={`mb-10 grid grid-cols-2 gap-4 ${hasVenueData ? 'sm:grid-cols-5' : 'sm:grid-cols-4'}`}
          >
            <StatCard label="Total sets" value={stats.total_sets ?? '—'} />
            {hasVenueData && <StatCard label="Venues" value={stats.venue_count} />}
            <StatCard label="First timers" value={stats.first_timers ?? '—'} />
            <StatCard label="Returning acts" value={stats.returning_acts ?? '—'} />
            <StatCard label="Saved route" value={savedBands.length || '—'} />
          </section>

          <section aria-label="Your route recap" className="mb-10 rounded-2xl border border-border bg-surface p-6">
            <div className="mb-5 flex items-center gap-2">
              <Route size={18} className="text-accent-400" aria-hidden="true" />
              <h2 className="text-2xl font-semibold text-text-primary">Your route recap</h2>
            </div>

            {savedBands.length > 0 ? (
              <div className="grid gap-6 lg:grid-cols-2">
                <div className="rounded-xl border border-border bg-bg-navy/40 p-4">
                  <h3 className="mb-3 text-lg font-semibold text-text-primary">Saved in your route</h3>
                  <p className="mb-4 text-sm text-text-tertiary">
                    You saved {savedBands.length} {savedBands.length === 1 ? 'set' : 'sets'} for this event.
                  </p>
                  <ul className="space-y-3">
                    {savedBands.map(band => (
                      <li key={band.performance_id} className="rounded-lg border border-border bg-surface p-3">
                        <Link
                          to={buildBandProfileHref(band)}
                          state={buildBandProfileState(event.slug)}
                          className="font-medium text-accent-400 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent-400"
                        >
                          <BandName band={band} />
                        </Link>
                        {isCancelled(band) && (
                          <span className="ml-2">
                            <CancelledBadge />
                          </span>
                        )}
                        <div className="mt-1 text-sm text-text-tertiary">
                          {band.venue_name || 'Unscheduled'}
                          {(band.start_time || band.end_time) &&
                            ` • ${band.start_time || 'TBD'}–${band.end_time || 'TBD'}`}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-xl border border-border bg-bg-navy/40 p-4">
                  <h3 className="mb-3 text-lg font-semibold text-text-primary">Bands you missed</h3>
                  <p className="mb-4 text-sm text-text-tertiary">
                    {missedBands.length} {missedBands.length === 1 ? 'set was' : 'sets were'} outside your saved route.
                  </p>
                  <ul className="space-y-3">
                    {missedBands.slice(0, 6).map(band => (
                      <li key={band.performance_id} className="rounded-lg border border-border bg-surface p-3">
                        <Link
                          to={buildBandProfileHref(band)}
                          state={buildBandProfileState(event.slug)}
                          className="font-medium text-accent-400 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent-400"
                        >
                          <BandName band={band} />
                        </Link>
                        {isCancelled(band) && (
                          <span className="ml-2">
                            <CancelledBadge />
                          </span>
                        )}
                        <div className="mt-1 text-sm text-text-tertiary">
                          {band.venue_name || 'Unscheduled'}
                          {(band.start_time || band.end_time) &&
                            ` • ${band.start_time || 'TBD'}–${band.end_time || 'TBD'}`}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-border bg-bg-navy/30 p-4 text-sm text-text-secondary">
                No saved route was found for this event. The archive still preserves the full lineup, venue recap, and
                band history.
              </div>
            )}
          </section>

          <section aria-label="Venue recap" className="mb-10 rounded-2xl border border-border bg-surface p-6">
            <div className="mb-5 flex items-center gap-2">
              <MapPin size={18} className="text-accent-400" aria-hidden="true" />
              <h2 className="text-2xl font-semibold text-text-primary">Venue recap</h2>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              {venueRecap.map(venue => (
                <article key={venue.id} className="rounded-xl border border-border bg-bg-navy/40 p-4">
                  <div className="mb-3 flex items-start justify-between gap-3">
                    <div>
                      {/* "Unscheduled" is accurate when it's the leftover group next to
                          real venue assignments (partially-scheduled event). But when it's
                          the ONLY group — the event has zero venue assignments at all,
                          e.g. a roster-only historical archive — "Unscheduled" implies a
                          scheduling gap that doesn't exist; "Lineup" reads correctly (#614). */}
                      <h3 className="text-lg font-semibold text-text-primary">
                        {venue.id === 'unscheduled' && !hasVenueData ? 'Lineup' : venue.name}
                      </h3>
                      <p className="text-sm text-text-tertiary">
                        {venue.setCount} {venue.setCount === 1 ? 'set' : 'sets'} on the night
                      </p>
                    </div>
                    <Link
                      to={`/event/${event.slug}`}
                      className="text-xs font-semibold text-accent-400 transition-colors hover:text-accent-300"
                    >
                      View schedule
                    </Link>
                  </div>
                  <ul className="space-y-2 text-sm text-text-secondary">
                    {venue.bands.map(band => (
                      <li
                        key={band.performance_id}
                        className="flex items-start justify-between gap-3 rounded-lg bg-surface px-3 py-2"
                      >
                        <Link
                          to={buildBandProfileHref(band)}
                          state={buildBandProfileState(event.slug)}
                          className="min-w-0 truncate text-accent-400 hover:underline"
                        >
                          <BandName band={band} />
                        </Link>
                        {isCancelled(band) && <CancelledBadge />}
                        {/* Roster-only archives have neither start nor end time recorded —
                            render nothing rather than "TBD–TBD" (#614). */}
                        {(band.start_time || band.end_time) && (
                          <span className="shrink-0 text-text-tertiary">
                            {band.start_time || 'TBD'}–{band.end_time || 'TBD'}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          </section>

          <section aria-label="Archived lineup">
            <h2 className="mb-4 text-xl font-semibold text-text-primary">Archived lineup</h2>
            <ul className="space-y-3">
              {bands.length === 0 ? (
                <li className="text-text-tertiary text-sm py-4 text-center">No performers recorded for this event.</li>
              ) : (
                bands.map(band => (
                  <li
                    key={band.performance_id}
                    className="bg-surface rounded-lg p-4 flex items-center justify-between gap-4"
                  >
                    <div className="flex-1 min-w-0">
                      <Link
                        to={buildBandProfileHref(band)}
                        state={buildBandProfileState(event.slug)}
                        className="text-accent-400 font-medium hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent-400 rounded"
                      >
                        <BandName band={band} />
                      </Link>
                      {band.genre && <span className="ml-2 text-text-tertiary text-sm">{band.genre}</span>}
                      <div className="mt-0.5 text-text-tertiary text-sm">
                        {band.venue_name || 'Unscheduled'}
                        {(band.start_time || band.end_time) &&
                          ` • ${band.start_time || 'TBD'}–${band.end_time || 'TBD'}`}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {isCancelled(band) && <CancelledBadge />}
                      {band.is_returning === false && !isCancelled(band) && (
                        <span className="inline-block bg-accent-400/20 text-accent-400 text-xs font-medium px-2 py-0.5 rounded-sm">
                          First timer
                        </span>
                      )}
                    </div>
                  </li>
                ))
              )}
            </ul>
          </section>

          <section aria-label="Archive next steps" className="mt-12 rounded-2xl bg-surface p-6 text-center">
            <h2 className="mb-2 text-xl font-semibold text-text-primary">Keep exploring the archive</h2>
            <p className="mb-4 text-text-tertiary">
              Revisit the archived schedule, jump into band histories, or browse the other editions.
            </p>
            <div className="flex flex-wrap justify-center gap-3">
              <Link
                to={`/event/${event.slug}`}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-border px-5 py-3 font-semibold text-text-secondary transition-colors hover:bg-surface-hover"
              >
                <CalendarDays size={16} aria-hidden="true" />
                Archived schedule
              </Link>
            </div>
          </section>
        </div>
      </main>
      <ImageLightbox
        src={event.poster_url}
        alt={`${event.name} poster`}
        isOpen={posterLightboxOpen}
        onClose={() => setPosterLightboxOpen(false)}
      />
    </>
  )
}
