import { cleanup } from '@testing-library/react'
import { afterEach, beforeEach, expect, vi } from 'vitest'

vi.mock('../auth/supabase', () => ({
  getSupabaseClient: vi.fn(() => {
    throw new Error('Provide a synthetic Supabase client for this component test.')
  }),
}))

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => {
    throw new Error('Real Supabase initialization is forbidden in component tests.')
  },
}))

vi.mock('../config', () => ({
  API_BASE_URL: 'http://127.0.0.1:1',
  getSupabasePublicConfig: () => {
    throw new Error('Live authentication configuration is forbidden in component tests.')
  },
}))

const unexpectedRequests: string[] = []

// Isolation self-tests must acknowledge exactly their intentional blocked probes.
export function expectBlockedRequests(expected: string[]) {
  expect(unexpectedRequests).toEqual(expected)
  unexpectedRequests.length = 0
}

function blockNetwork(interfaceName: string): never {
  unexpectedRequests.push(interfaceName)
  throw new Error(`Unexpected ${interfaceName} call: install an explicit test mock.`)
}

function installNetworkGuards() {
  vi.stubGlobal('fetch', vi.fn(async () => blockNetwork('fetch')))
  for (const name of ['XMLHttpRequest', 'WebSocket', 'EventSource']) {
    vi.stubGlobal(name, class {
      constructor() {
        blockNetwork(name)
      }
    })
  }
}

// Guard module evaluation as well as test execution.
installNetworkGuards()

beforeEach(() => {
  installNetworkGuards()
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(() => {
  try {
    cleanup()
    expect(unexpectedRequests).toEqual([])
  } finally {
    unexpectedRequests.length = 0
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.resetAllMocks()
    vi.unstubAllGlobals()
    localStorage.clear()
    sessionStorage.clear()
  }
})
