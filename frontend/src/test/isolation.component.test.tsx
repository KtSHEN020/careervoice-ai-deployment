import { createClient } from '@supabase/supabase-js'
import { expect, it, vi } from 'vitest'
import { getSupabaseClient } from '../auth/supabase'
import { API_BASE_URL, getSupabasePublicConfig } from '../config'
import { expectBlockedRequests } from './component-setup'
import { installWorkflowServices } from './workflow-fixtures'

it('uses jsdom and blocks real authentication initialization before App imports', () => {
  expect(navigator.userAgent).toContain('jsdom')
  expect(window.location.href).toBe('http://127.0.0.1:1/')
  expect(API_BASE_URL).toBe('http://127.0.0.1:1')
  expect(vi.isMockFunction(getSupabaseClient)).toBe(true)
  expect(() => getSupabaseClient()).toThrow('Provide a synthetic Supabase client')
  expect(() => createClient('http://127.0.0.1:1', 'synthetic-test-only')).toThrow('Real Supabase initialization is forbidden')
  expect(() => getSupabasePublicConfig()).toThrow('Live authentication configuration is forbidden')
})

it('rejects unexpected calls through all guarded network interfaces', async () => {
  await expect(fetch('http://127.0.0.1:1/unregistered')).rejects.toThrow('Unexpected fetch call')
  expect(() => new XMLHttpRequest()).toThrow('Unexpected XMLHttpRequest call')
  expect(() => new WebSocket('ws://127.0.0.1:1')).toThrow('Unexpected WebSocket call')
  expect(() => new EventSource('http://127.0.0.1:1')).toThrow('Unexpected EventSource call')
  expectBlockedRequests(['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource'])
})

it('rejects unregistered API routes and foreign origins after fixtures are installed', async () => {
  installWorkflowServices()
  await expect(fetch(`${API_BASE_URL}/api/v1/unregistered`)).rejects.toThrow('Unexpected fetch call')
  // This URL is intercepted in memory; it is never sent to a network transport.
  await expect(fetch('http://127.0.0.1:2/api/v1/me')).rejects.toThrow('Unexpected fetch call')
  expectBlockedRequests(['fetch', 'fetch'])
})
