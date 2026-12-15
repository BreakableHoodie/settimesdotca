import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { EMBED_PATH_PREFIX, shouldRegisterServiceWorker } from '../serviceWorkerScope.js'

const HEADERS = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../public/_headers'), 'utf8')

describe('service worker scope (#1583)', () => {
  it('registers everywhere except the embed', () => {
    expect(shouldRegisterServiceWorker('/')).toBe(true)
    expect(shouldRegisterServiceWorker('/event/lwbc18')).toBe(true)
    expect(shouldRegisterServiceWorker('/embed/lwbc18')).toBe(false)
  })

  it('skips exactly the path whose _headers CSP refuses workers', () => {
    const embedRule = HEADERS.split(/\n(?=\S)/).find(block => block.startsWith(`${EMBED_PATH_PREFIX}*\n`))
    expect(embedRule).toMatch(/Content-Security-Policy:[^\n]*worker-src 'none'/)
    const siteRule = HEADERS.split(/\n(?=\S)/).find(block => block.startsWith('/*\n'))
    expect(siteRule).toMatch(/Content-Security-Policy:[^\n]*worker-src 'self'/)
  })
})
