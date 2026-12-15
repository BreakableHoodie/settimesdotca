import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

export default function useUrlSecret(name) {
  const navigate = useNavigate()
  const location = useLocation()
  const [initialLocation] = useState(() => location)
  const [secret] = useState(() => {
    const fragmentValue = new URLSearchParams(initialLocation.hash.slice(1)).get(name)
    const queryValue = new URLSearchParams(initialLocation.search).get(name)
    return {
      value: fragmentValue || queryValue,
      fromUrl: fragmentValue !== null || queryValue !== null,
    }
  })

  useEffect(() => {
    if (!secret.fromUrl) return

    const searchParams = new URLSearchParams(initialLocation.search)
    const hashParams = new URLSearchParams(initialLocation.hash.slice(1))
    searchParams.delete(name)
    hashParams.delete(name)

    navigate(
      {
        pathname: initialLocation.pathname,
        search: searchParams.toString() ? `?${searchParams}` : '',
        hash: hashParams.toString() ? `#${hashParams}` : '',
      },
      { replace: true }
    )
  }, [initialLocation, name, navigate, secret])

  return secret.value
}
