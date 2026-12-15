import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ActivatePage from '../ActivatePage.jsx'

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{location.pathname + location.search + location.hash}</output>
}

// Stands in for opening a fresh link in the same tab.
function OpenLink({ to }) {
  const navigate = useNavigate()
  return <button onClick={() => navigate(to)}>open fresh link</button>
}

function renderPage(entry, extra = null) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ActivatePage />
      <LocationProbe />
      {extra}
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

  it('retries a request that never reached the server with the token in memory', async () => {
    fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    renderPage('/activate#token=abc')

    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))

    expect(await screen.findByRole('heading', { name: 'Account activated' })).toBeInTheDocument()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ token: 'abc' })
  })

  it('offers no retry when the server refused the token', async () => {
    fetch.mockResolvedValueOnce(
      new globalThis.Response(JSON.stringify({ message: 'Expired' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    )
    renderPage('/activate#token=abc')

    expect(await screen.findByText('Expired')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
  })

  it('uses a fresh link opened in the same tab', async () => {
    fetch.mockResolvedValueOnce(
      new globalThis.Response(JSON.stringify({ message: 'Expired' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    )
    renderPage('/activate#token=old', <OpenLink to="/activate#token=fresh" />)
    expect(await screen.findByText('Expired')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'open fresh link' }))

    expect(await screen.findByRole('heading', { name: 'Account activated' })).toBeInTheDocument()
    expect(JSON.parse(fetch.mock.calls.at(-1)[1].body)).toEqual({ token: 'fresh' })
    expect(screen.getByTestId('location')).not.toHaveTextContent('token')
  })

  it('an older response finishing last does not overwrite a fresh link', async () => {
    let finishOld
    fetch.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishOld = () =>
            resolve(
              new globalThis.Response(JSON.stringify({ message: 'Expired' }), {
                status: 400,
                headers: { 'Content-Type': 'application/json' },
              })
            )
        })
    )
    renderPage('/activate#token=old', <OpenLink to="/activate#token=fresh" />)
    expect(await screen.findByText('Activating your account...')).toHaveAttribute('role', 'status')

    fireEvent.click(screen.getByRole('button', { name: 'open fresh link' }))
    expect(await screen.findByRole('heading', { name: 'Account activated' })).toBeInTheDocument()

    await act(async () => finishOld())
    expect(screen.getByRole('heading', { name: 'Account activated' })).toBeInTheDocument()
    expect(screen.queryByText('Expired')).not.toBeInTheDocument()
  })

  it("an earlier success's redirect does not fire after a fresh link opens", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    try {
      renderPage('/activate#token=old', <OpenLink to="/activate#token=fresh" />)
      expect(await screen.findByRole('heading', { name: 'Account activated' })).toBeInTheDocument()

      // The fresh request never answers, so only the old timer could move us.
      fetch.mockImplementationOnce(() => new Promise(() => {}))
      fireEvent.click(screen.getByRole('button', { name: 'open fresh link' }))
      await act(async () => {
        vi.advanceTimersByTime(3500)
      })

      expect(screen.getByTestId('location')).toHaveTextContent('/activate')
      expect(screen.getByTestId('location')).not.toHaveTextContent('/admin/login')
    } finally {
      vi.useRealTimers()
    }
  })
})
