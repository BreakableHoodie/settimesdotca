import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import useUrlSecret from '../utils/useUrlSecret'

export default function ActivatePage() {
  const navigate = useNavigate()
  const token = useUrlSecret('token')

  const [status, setStatus] = useState('loading')
  const [message, setMessage] = useState('')
  // The token is gone from the address once read, so a reload cannot retry a
  // request that never reached the server; this does, with the token in memory.
  const [attempt, setAttempt] = useState(0)
  const [canRetry, setCanRetry] = useState(false)

  useEffect(() => {
    if (!token) {
      setStatus('error')
      setMessage('Invalid activation link. Please request a new one.')
      return
    }

    // A fresh link opened while an older request is in flight must not have
    // its result overwritten when the older one finishes last.
    let cancelled = false
    let redirectTimer
    const activateAccount = async () => {
      setCanRetry(false)
      setStatus('loading')
      try {
        const response = await fetch('/api/auth/activate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        })
        const data = await response.json().catch(() => ({}))
        if (cancelled) return

        if (response.ok) {
          setStatus('success')
          setMessage(data.message || 'Account activated successfully! Redirecting to login...')
          redirectTimer = setTimeout(() => navigate('/admin/login'), 3000)
          return
        }

        setStatus('error')
        setMessage(data.message || data.error || 'Failed to activate account.')
      } catch (_error) {
        if (cancelled) return
        setStatus('error')
        setMessage('Network error. Please try again.')
        setCanRetry(true)
      }
    }

    activateAccount()
    return () => {
      cancelled = true
      // A fresh link opened before an earlier success redirects must not be
      // carried off to login mid-request.
      clearTimeout(redirectTimer)
    }
  }, [token, navigate, attempt])

  if (status === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div role="status" className="text-text-primary text-xl">
          Activating your account...
        </div>
      </div>
    )
  }

  if (status === 'error') {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-surface rounded-2xl p-8 border border-border text-center">
          <h1 className="text-2xl font-bold text-text-primary mb-4">Activation failed</h1>
          <p className="text-text-secondary mb-6">{message}</p>
          {canRetry && (
            <button
              onClick={() => {
                setStatus('loading')
                setAttempt(n => n + 1)
              }}
              className="bg-accent-500 hover:bg-accent-600 text-bg-navy font-bold py-3 px-6 rounded-lg transition mb-3 w-full"
            >
              Try again
            </button>
          )}
          <button
            onClick={() => navigate('/admin/login')}
            className="bg-accent-500 hover:bg-accent-600 text-bg-navy font-bold py-3 px-6 rounded-lg transition"
          >
            Back to login
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="max-w-md w-full bg-surface rounded-2xl p-8 border border-border text-center">
        <h1 className="text-2xl font-bold text-text-primary mb-4">Account activated</h1>
        <p className="text-text-secondary mb-6">{message}</p>
        <button
          onClick={() => navigate('/admin/login')}
          className="bg-accent-500 hover:bg-accent-600 text-bg-navy font-bold py-3 px-6 rounded-lg transition"
        >
          Go to login
        </button>
      </div>
    </div>
  )
}
