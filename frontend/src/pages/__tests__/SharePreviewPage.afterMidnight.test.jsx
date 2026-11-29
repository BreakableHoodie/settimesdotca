import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { HelmetProvider } from 'react-helmet-async'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import SharePreviewPage from '../SharePreviewPage.jsx'
import { ThemeProvider } from '../../components/ThemeProvider.jsx'
import { fetchPublicJson } from '../../utils/publicApi'

vi.mock('../../utils/publicApi', () => ({ fetchPublicJson: vi.fn() }))

function renderPage(slug = 'abc123') {
  return render(
    <ThemeProvider>
      <HelmetProvider>
        <MemoryRouter initialEntries={[`/s/${slug}`]}>
          <Routes>
            <Route path="/s/:slug" element={<SharePreviewPage />} />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>
    </ThemeProvider>
  )
}

const set = (performance_id, name, start_time, performance_date) => ({
  performance_id,
  name,
  start_time,
  venue: 'A',
  performance_date,
  is_cancelled: 0,
})

// #1448/#1536: performance_date is the festival NIGHT. A 00:15 set stays in its
// own night's group (after that evening), and its label is the real calendar
// day it plays on, not a day early.
describe('SharePreviewPage — after-midnight sets on a multi-day route', () => {
  it('keeps a 00:15 set after its own night and labels it with the next calendar day', async () => {
    fetchPublicJson.mockResolvedValue({
      slug: 'abc123',
      event_slug: 'lwbc19',
      event_name: 'LWBC 19',
      performance_ids: [1, 2, 3],
      band_names: ['Night2 Evening', 'Night1 Late', 'Night1 Evening'],
      bands: [
        set(1, 'Night2 Evening', '19:00', '2027-02-14'),
        set(2, 'Night1 Late', '00:15', '2027-02-13'),
        set(3, 'Night1 Evening', '21:00', '2027-02-13'),
      ],
    })

    renderPage()

    const rows = await screen.findAllByRole('listitem')
    expect(rows.map(li => li.querySelector('p').textContent)).toEqual([
      'Night1 Evening',
      'Night1 Late',
      'Night2 Evening',
    ])
    expect(rows[0]).toHaveTextContent('Sat, Feb 13')
    expect(rows[1]).toHaveTextContent('Sun, Feb 14, 12:15 AM (Saturday night)')
    expect(rows[0]).not.toHaveTextContent('night')
  })
})
