import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

// The secret in this location, or null when the parameter is absent. The
// fragment wins; the query string counts only when `allowQuery` is set.
function readSecret(location, name, allowQuery) {
  const fragmentValue = new URLSearchParams(location.hash.slice(1)).get(name)
  const queryValue = allowQuery ? new URLSearchParams(location.search).get(name) : null
  if (fragmentValue === null && queryValue === null) return null
  return fragmentValue || queryValue || ''
}

// Reads a credential (activation token, invite code, reset token) from the URL
// fragment, which is never sent to the server, and removes it from the address
// bar and history. `allowQuery` accepts the legacy `?name=` form, for links
// already sent before #1592 moved them to the fragment.
//
// The value is held in state: stripping it re-renders, and a re-read would
// then find nothing. A later location that carries the parameter again (a
// fresh link opened in the same tab) replaces it.
export default function useUrlSecret(name, { allowQuery = true } = {}) {
  const navigate = useNavigate()
  const location = useLocation()
  const inUrl = readSecret(location, name, allowQuery)
  const [secret, setSecret] = useState(inUrl)
  // Adjusting state during render, React's pattern for state derived from a
  // changed input: no extra effect pass, and no stale value in between.
  if (inUrl !== null && inUrl !== secret) setSecret(inUrl)

  useEffect(() => {
    if (inUrl === null) return
    const searchParams = new URLSearchParams(location.search)
    const hashParams = new URLSearchParams(location.hash.slice(1))
    if (allowQuery) searchParams.delete(name)
    hashParams.delete(name)
    navigate(
      {
        pathname: location.pathname,
        search: searchParams.toString() ? `?${searchParams}` : '',
        hash: hashParams.toString() ? `#${hashParams}` : '',
      },
      { replace: true }
    )
  }, [allowQuery, inUrl, location.hash, location.pathname, location.search, name, navigate])

  return inUrl ?? secret
}
