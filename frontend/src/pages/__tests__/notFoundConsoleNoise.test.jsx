import { render, waitFor } from '@testing-library/react'
import { HelmetProvider } from 'react-helmet-async'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import BandProfilePage from '../BandProfilePage.jsx'
import EmbedPage from '../EmbedPage.jsx'
import { ThemeProvider } from '../../components/ThemeProvider.jsx'
import { fetchPublicJson } from '../../utils/publicApi'

vi.mock('../../utils/publicApi', () => ({ fetchPublicJson: vi.fn() }))
vi.mock('../../utils/metrics', () => ({
  trackPageView: vi.fn(),
  trackArtistView: vi.fn(),
  trackSocialClick: vi.fn(),
}))

// A 404 is a page doing its job (it renders Not Found), so it must not reach
// console.error: every dead-link visitor saw a red error, and CI printed an
// expected outcome exactly like a real failure. The other half matters more:
// anything that is NOT a 404 must still be logged, or the guard silences real
// failures.
function httpError(status) {
  const err = new Error(status === 404 ? 'Not found' : 'Server error')
  err.status = status
  return err
}

const PAGES = [
  {
    name: 'BandProfilePage',
    path: '/band/nobody-by-this-name',
    route: '/band/:id',
    element: <BandProfilePage />,
    message: 'Failed to load band profile:',
  },
  {
    name: 'EmbedPage',
    path: '/embed/no-such-event',
    route: '/embed/:slug',
    element: <EmbedPage />,
    message: 'Failed to load event:',
  },
]

function renderAt({ path, route, element }) {
  return render(
    <ThemeProvider>
      <HelmetProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path={route} element={element} />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>
    </ThemeProvider>
  )
}

describe.each(PAGES)('$name load-failure logging', page => {
  let errorSpy

  beforeEach(() => {
    vi.clearAllMocks()
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    errorSpy.mockRestore()
  })

  const loggedLoadFailure = () => errorSpy.mock.calls.some(([first]) => first === page.message)

  it('does not log a 404', async () => {
    fetchPublicJson.mockRejectedValue(httpError(404))
    renderAt(page)
    await waitFor(() => expect(fetchPublicJson).toHaveBeenCalled())
    await new Promise(r => setTimeout(r, 50))
    expect(loggedLoadFailure()).toBe(false)
  })

  it('still logs a server error', async () => {
    fetchPublicJson.mockRejectedValue(httpError(500))
    renderAt(page)
    await waitFor(() => expect(loggedLoadFailure()).toBe(true))
  })
})
