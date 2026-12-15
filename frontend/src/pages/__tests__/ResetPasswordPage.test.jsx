import { render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ResetPasswordPage from '../ResetPasswordPage.jsx'

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{location.pathname + location.search + location.hash}</output>
}

function renderPage(entry) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ResetPasswordPage />
      <LocationProbe />
    </MemoryRouter>
  )
}

describe('ResetPasswordPage token handling (#1592)', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new globalThis.Response(JSON.stringify({ valid: true, user: { email: 'a@example.test' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
      )
    )
  })

  it('validates the fragment token once and removes it from the address', async () => {
    renderPage('/reset-password#token=abc')

    await waitFor(() => expect(fetch).toHaveBeenCalledOnce())
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ token: 'abc' })
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/reset-password'))
    expect(screen.getByTestId('location')).not.toHaveTextContent('token')
  })

  it('does not accept a token from the query string', async () => {
    renderPage('/reset-password?token=abc')

    expect(await screen.findByText(/Invalid reset link/i)).toBeInTheDocument()
    expect(fetch).not.toHaveBeenCalled()
  })
})
