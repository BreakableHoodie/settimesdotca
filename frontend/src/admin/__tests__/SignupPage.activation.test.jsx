import { fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SignupPage from '../SignupPage.jsx'
import { authApi } from '../../utils/adminApi'

vi.mock('../../utils/adminApi', () => ({ authApi: { signup: vi.fn(), resendActivation: vi.fn() } }))

// #1540: an invitee whose activation email was not sent must not be told to
// check their email. The heading follows `email.delivered`.
function fillAndSubmit() {
  fireEvent.change(screen.getByLabelText(/password/i, { selector: '#signup-password' }), {
    target: { value: 'Str0ng-Passw0rd!x' },
  })
  fireEvent.change(screen.getByLabelText(/confirm/i), { target: { value: 'Str0ng-Passw0rd!x' } })
  fireEvent.click(screen.getByRole('button', { name: /create account|sign up/i }))
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/admin/signup?email=new@example.test&first=New&last=User#code=INVITE']}>
      <SignupPage />
    </MemoryRouter>
  )
}

describe('SignupPage activation notice (#1540)', () => {
  beforeEach(() => authApi.signup.mockReset())

  it('reads the invite code from the fragment and keeps query-field prefill', () => {
    renderPage()
    expect(screen.getByLabelText('Email *')).toHaveValue('new@example.test')
    expect(screen.getByLabelText('First Name *')).toHaveValue('New')
    expect(screen.getByLabelText('Last Name *')).toHaveValue('User')
    expect(screen.getByRole('button', { name: /create account/i })).toBeEnabled()
  })

  it('says the email was not sent when delivery failed', async () => {
    authApi.signup.mockResolvedValue({
      requiresActivation: true,
      message: "Account created, but we couldn't send your activation email.",
      email: { delivered: false },
    })
    renderPage()
    fillAndSubmit()
    expect(await screen.findByRole('heading', { name: 'Activation email not sent' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Check your email' })).not.toBeInTheDocument()
  })

  it('after a Resend the heading makes no delivery claim either way', async () => {
    authApi.signup.mockResolvedValue({
      requiresActivation: true,
      message: "Account created, but we couldn't send your activation email.",
      email: { delivered: false },
    })
    authApi.resendActivation.mockResolvedValue({ message: 'If the account needs activation, a link is on its way.' })
    renderPage()
    fillAndSubmit()
    await screen.findByRole('heading', { name: 'Activation email not sent' })
    fireEvent.click(screen.getByRole('button', { name: /resend/i }))
    expect(await screen.findByRole('heading', { name: 'Activation email requested' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Activation email not sent' })).not.toBeInTheDocument()
  })

  it('keeps "Check your email" when the email went out', async () => {
    authApi.signup.mockResolvedValue({ requiresActivation: true, message: 'ok', email: { delivered: true } })
    renderPage()
    fillAndSubmit()
    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeInTheDocument()
  })
})
