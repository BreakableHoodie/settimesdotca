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

// Files that already offended when the guard landed. Each entry must still
// offend: one that no longer does fails until removed, so this list only
// shrinks. Never add an entry; fix the test.
export const KNOWN_NOISY_FILES = new Set([
  'src/admin/__tests__/AdminPanel.test.jsx',
  'src/admin/__tests__/LineupTab.test.jsx',
  'src/admin/__tests__/RosterTab.test.jsx',
  'src/admin/__tests__/loadErrorStates.test.jsx',
  'src/admin/__tests__/retryFocus.test.jsx',
  'src/admin/components/__tests__/BandForm.test.jsx',
  'src/admin/components/__tests__/StepUpModal.test.jsx',
  'src/admin/components/__tests__/UserFormModal.copy.test.jsx',
  'src/components/__tests__/EventTimeline.test.jsx',
  'src/pages/__tests__/BandProfilePage.test.jsx',
  'src/test/EmbedPage.test.jsx',
  'src/test/a11y.test.jsx',
  'src/test/eventPageRefresh.test.jsx',
])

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

// Repo-relative path of a test file, as KNOWN_NOISY_FILES spells it.
export function relativeTestPath(absolutePath) {
  const marker = '/frontend/'
  const at = String(absolutePath).lastIndexOf(marker)
  return at === -1 ? String(absolutePath) : String(absolutePath).slice(at + marker.length)
}

export function noiseFailure(testName, messages) {
  const first = messages[0].split('\n')[0].slice(0, 300)
  return new Error(
    `"${testName}" left ${messages.length} console signal(s) behind (#1577). First: ${first}\n` +
      'Await the state the component settles into (findBy*, waitFor) or answer the URL in the fetch mock.'
  )
}

export function staleEntryFailure(file) {
  return new Error(
    `${file} is listed in KNOWN_NOISY_FILES (src/test/consoleNoiseGuard.js) but no longer leaves a console ` +
      'signal behind. Remove it from the list so it stays fixed (#1577).'
  )
}
