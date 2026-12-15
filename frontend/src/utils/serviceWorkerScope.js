// The embed's document CSP (frontend/public/_headers, `/embed/*`) sets
// `worker-src 'none'`: an embed runs inside other people's sites and has no use
// for offline caching. Registering there is refused and logs a CSP violation in
// the host page's console on every load, so the app does not try.
//
// Case-sensitive on purpose, like the _headers rule: `/Embed/x` gets the
// site-wide policy, which allows the worker.
export const EMBED_PATH_PREFIX = '/embed/'

export function shouldRegisterServiceWorker(pathname) {
  return !pathname.startsWith(EMBED_PATH_PREFIX)
}
