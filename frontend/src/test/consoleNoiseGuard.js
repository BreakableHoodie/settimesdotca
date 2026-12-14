// Fails a test that leaves either of two console signals behind (#1577):
//
//   - React's "... was not wrapped in act(...)": state landed after the test
//     stopped waiting, so its assertions may have run before the component
//     settled. That is the classic intermittent failure.
//   - "Unexpected fetch URL": a fetch mock did not answer an endpoint the
//     component called, so the test exercised the error path while describing
//     the success path.
//
// Deliberate error logs ("boom", "simulated failure") are NOT matched: a
// blanket no-console rule would mostly flag tests that are working.
//
// This is a failure, not a printed warning, on purpose: under an AI agent,
// vitest's agent reporter hides passing tests' console output, so a printed
// signal is invisible locally and is read on CI by nobody.

export const NOISE_PATTERNS = [/not wrapped in act\(/, /Unexpected fetch URL/]

// React passes printf-style arguments ("An update to %s ...", name) and
// components log the caught Error as a later argument, so every argument is
// read, an Error by its message, and %s placeholders are filled in.
export function consoleText(args) {
  const parts = args.map(arg => (arg instanceof Error ? arg.message : String(arg)))
  if (parts.length === 0) return ''
  let rest = parts.slice(1)
  const head = parts[0].replace(/%[sdio]/g, placeholder => (rest.length ? rest.shift() : placeholder))
  return [head, ...rest].join(' ')
}

export function isNoise(args) {
  const text = consoleText(args)
  return NOISE_PATTERNS.some(pattern => pattern.test(text))
}

export function noiseFailure(testName, messages) {
  const first = messages[0].split('\n')[0].slice(0, 300)
  return new Error(
    `"${testName}" left ${messages.length} console signal(s) behind (#1577). First: ${first}\n` +
      'Await the state the component settles into (findBy*, waitFor) or answer the URL in the fetch mock.'
  )
}
