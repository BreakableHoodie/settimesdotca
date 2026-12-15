import { render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ActivatePage from '../ActivatePage.jsx'

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{location.pathname + location.search + location.hash}</output>
}

function renderPage(entry) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ActivatePage />
      <LocationProbe />
    </MemoryRouter>
  )
}

describe('ActivatePage credential URLs', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new globalThis.Response(JSON.stringify({ message: 'Account activated successfully!' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
      )
    )
  })

  it.each(['/activate#token=abc', '/activate?token=abc'])(
    'activates once and removes the token from %s',
    async entry => {
      renderPage(entry)

      expect(await screen.findByRole('heading', { name: 'Account activated' })).toBeInTheDocument()
      expect(fetch).toHaveBeenCalledOnce()
      expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ token: 'abc' })
      await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/activate'))
      expect(screen.getByTestId('location')).not.toHaveTextContent('token')
    }
  )
})
