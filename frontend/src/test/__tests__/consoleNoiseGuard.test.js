import { describe, expect, it } from 'vitest'
import { consoleText, isNoise } from '../consoleNoiseGuard.js'

// The guard's wiring (setup.js failing the test) was proven by breaking it,
// see #1577. These pin the matching.
describe('console noise guard (#1577)', () => {
  it("matches React's act warning, with its %s argument filled in", () => {
    const args = ['An update to %s inside a test was not wrapped in act(...).', 'LineupTab']
    expect(isNoise(args)).toBe(true)
    expect(consoleText(args)).toBe('An update to LineupTab inside a test was not wrapped in act(...).')
  })

  it("matches the suspended-resource variant of React's act warning", () => {
    expect(
      isNoise(['A suspended resource finished loading inside a test, but the event was not wrapped in act(...).'])
    ).toBe(true)
  })

  it('matches an unmocked fetch URL carried inside a logged Error', () => {
    expect(isNoise(['Failed to load events:', new Error('Unexpected fetch URL: /api/events/9/details')])).toBe(true)
  })

  it('leaves deliberate failure-path logs alone', () => {
    expect(isNoise(['boom'])).toBe(false)
    expect(isNoise(['Failed to load band profile:', new Error('simulated failure')])).toBe(false)
  })
})
