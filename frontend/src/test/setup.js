import '@testing-library/jest-dom'
import { cleanup } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, expect } from 'vitest'
import {
  KNOWN_NOISY_FILES,
  isNoise,
  consoleText,
  noiseFailure,
  relativeTestPath,
  staleEntryFailure,
} from './consoleNoiseGuard.js'

// Cleanup after each test
afterEach(() => {
  cleanup()
})

// Console-noise guard (#1577): see consoleNoiseGuard.js. The wrapper is
// installed once per test file and still prints, so spies a test adds on top
// of it see every call as before.
const originalConsoleError = console.error
let noiseThisTest = []
let fileHadNoise = false
console.error = (...args) => {
  if (isNoise(args)) {
    noiseThisTest.push(consoleText(args))
    fileHadNoise = true
  }
  return originalConsoleError(...args)
}

// No reset before each test: a signal logged in a beforeAll hook or between
// tests would be discarded unchecked. afterEach clears what it has checked,
// so anything pending is attributed to the next test, or caught by afterAll.
afterEach(() => {
  const { testPath, currentTestName } = expect.getState()
  const messages = noiseThisTest
  noiseThisTest = []
  if (messages.length > 0 && !KNOWN_NOISY_FILES.has(relativeTestPath(testPath))) {
    throw noiseFailure(currentTestName, messages)
  }
})

afterAll(() => {
  const file = relativeTestPath(expect.getState().testPath)
  // A signal after the file's last test still counts against the file.
  if (noiseThisTest.length > 0 && !KNOWN_NOISY_FILES.has(file)) {
    throw noiseFailure(`${file} (after its last test)`, noiseThisTest)
  }
  if (KNOWN_NOISY_FILES.has(file) && !fileHadNoise) throw staleEntryFailure(file)
})

const createStorageMock = () => {
  let store = new Map()

  return {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(String(key), String(value))
    },
    removeItem: key => {
      store.delete(String(key))
    },
    clear: () => {
      store.clear()
    },
  }
}

const localStorageMock = createStorageMock()
const sessionStorageMock = createStorageMock()

Object.defineProperty(window, 'localStorage', {
  value: localStorageMock,
  configurable: true,
})
Object.defineProperty(window, 'sessionStorage', {
  value: sessionStorageMock,
  configurable: true,
})

beforeEach(() => {
  localStorageMock.clear()
  sessionStorageMock.clear()
})

// Mock window.matchMedia
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation(query => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
})

// Mock PerformanceObserver globally for tests (only if not already defined)
if (typeof global.PerformanceObserver === 'undefined') {
  global.PerformanceObserver = class PerformanceObserver {
    constructor(callback) {
      this.callback = callback
      // Don't auto-trigger callback - let tests control this
    }
    observe() {
      // No-op by default - tests can override
    }
    disconnect() {}
    takeRecords() {
      return []
    }
  }
}
