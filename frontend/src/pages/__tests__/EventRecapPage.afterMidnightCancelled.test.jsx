import { render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { HelmetProvider } from 'react-helmet-async'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import EventRecapPage from '../EventRecapPage.jsx'
import { fetchPublicJson } from '../../utils/publicApi'

vi.mock('../../utils/publicApi', () => ({ fetchPublicJson: vi.fn() }))

function renderPage(slug = 'lwbc19') {
  return render(
    <HelmetProvider>
      <MemoryRouter initialEntries={[`/events/${slug}/recap`]}>
        <Routes>
          <Route path="/events/:slug/recap" element={<EventRecapPage />} />
        </Routes>
      </MemoryRouter>
    </HelmetProvider>
  )
}

// #1537: the venue recap sorts after-midnight sets after the evening ones, and
// a cancelled set is struck through, labelled, and never counted.
describe('EventRecapPage — after-midnight order and cancelled sets (#1537)', () => {
  const band = (id, name, start, extra = {}) => ({
    id,
    performance_id: id * 10,
    name,
    genre: null,
    photo_url: null,
    start_time: start,
    end_time: null,
    performance_date: '2027-02-13',
    venue_id: 5,
    venue_name: 'Main Stage',
    is_returning: true,
    is_cancelled: 0,
    ...extra,
  })

  beforeEach(() => {
    fetchPublicJson.mockReset()
    fetchPublicJson.mockResolvedValue({
      event: { id: 9, name: 'LWBC Vol19', slug: 'lwbc19', date: '2027-02-13' },
      stats: { total_sets: 3, venue_count: 1, first_timers: 0, returning_acts: 3 },
      // The page sorts each venue's group itself, whatever order the API used.
      bands: [
        band(1, 'Midnight Act', '00:30'),
        band(2, 'Evening Act', '21:00'),
        band(3, 'Pulled Act', '22:00', { is_cancelled: 1 }),
        band(4, 'Closing Act', '23:50'),
      ],
    })
  })

  it('sorts a venue group evening first, after-midnight last', async () => {
    renderPage()
    const venue = (await screen.findByRole('heading', { level: 3, name: 'Main Stage' })).closest('article')
    const order = within(venue)
      .getAllByRole('listitem')
      .map(li => ['Evening', 'Pulled', 'Closing', 'Midnight'].findIndex(name => li.textContent.includes(name)))
    expect(order).toEqual([0, 1, 2, 3])
  })

  it('counts only played sets for the venue, and strikes through and labels the cancelled one', async () => {
    renderPage()
    const venue = (await screen.findByRole('heading', { level: 3, name: 'Main Stage' })).closest('article')
    expect(within(venue).getByText('3 sets on the night')).toBeInTheDocument()

    const lineup = screen.getByRole('region', { name: 'Archived lineup' })
    const pulled = within(lineup).getByText('Pulled Act')
    expect(pulled.closest('s')).not.toBeNull()
    expect(within(pulled.closest('li')).getByText('Cancelled')).toBeInTheDocument()
    expect(within(lineup).getByText('Evening Act').closest('s')).toBeNull()
  })
})

// #1541 review: a day-one set may store no performance_date and inherit the
// event's. Compared as '' it sorted ahead of an explicitly dated set on the same
// night, putting a 00:30 above a 21:00.
describe('EventRecapPage — a set with no stored date sorts with the event night (#1541)', () => {
  it('a NULL-dated 00:30 follows an explicitly dated 21:00', async () => {
    fetchPublicJson.mockReset()
    fetchPublicJson.mockResolvedValue({
      event: { id: 9, name: 'LWBC Vol19', slug: 'lwbc19', date: '2027-02-13' },
      stats: { total_sets: 2, venue_count: 1, first_timers: 0, returning_acts: 2 },
      bands: [
        {
          id: 1,
          performance_id: 10,
          name: 'Inherited Late',
          start_time: '00:30',
          performance_date: null,
          venue_id: 5,
          venue_name: 'Main Stage',
          is_returning: true,
          is_cancelled: 0,
        },
        {
          id: 2,
          performance_id: 20,
          name: 'Explicit Evening',
          start_time: '21:00',
          performance_date: '2027-02-13',
          venue_id: 5,
          venue_name: 'Main Stage',
          is_returning: true,
          is_cancelled: 0,
        },
      ],
    })
    renderPage()
    const venue = (await screen.findByRole('heading', { level: 3, name: 'Main Stage' })).closest('article')
    const names = within(venue)
      .getAllByRole('listitem')
      .map(li => li.textContent)
    expect(names.findIndex(t => t.includes('Explicit Evening'))).toBeLessThan(
      names.findIndex(t => t.includes('Inherited Late'))
    )
  })
})
