import type { Session } from '@supabase/supabase-js'

import {
  describe,
  expect,
  it,
} from 'vitest'

import { classifySessionEvent } from './session-events'

function sessionForUser(
  userId: string,
  credentials = '1',
): Session {
  return {
    access_token: `synthetic-access-${credentials}`,
    refresh_token: `synthetic-refresh-${credentials}`,
    user: {
      id: userId,
    },
  } as Session
}

describe('Supabase session event classification', () => {
  it('updates the current user after token refresh', () => {
    expect(
      classifySessionEvent(
        'TOKEN_REFRESHED',
        sessionForUser('user-1'),
        sessionForUser('user-1'),
      ),
    ).toBe('update')
  })

  it('conservatively invalidates work for ambiguous changed same-user credentials', () => {
    expect(
      classifySessionEvent(
        'SIGNED_IN',
        sessionForUser('user-1', 'changed'),
        sessionForUser('user-1'),
      ),
    ).toBe('update')
  })

  it('resets the application after sign-out', () => {
    expect(
      classifySessionEvent(
        'SIGNED_OUT',
        null,
        sessionForUser('user-1'),
      ),
    ).toBe('reset')
  })

  it('resets the application when the identity changes', () => {
    expect(
      classifySessionEvent(
        'SIGNED_IN',
        sessionForUser('user-2'),
        sessionForUser('user-1'),
      ),
    ).toBe('reset')
  })

  it('rejects a refreshed session belonging to another user', () => {
    expect(
      classifySessionEvent(
        'TOKEN_REFRESHED',
        sessionForUser('user-2'),
        sessionForUser('user-1'),
      ),
    ).toBe('reset')
  })

  it('does not bypass CareerVoice authorization', () => {
    expect(
      classifySessionEvent(
        'SIGNED_IN',
        sessionForUser('user-1'),
        null,
      ),
    ).toBe('ignore')
  })

  it('ignores initial session events', () => {
    expect(
      classifySessionEvent(
        'INITIAL_SESSION',
        sessionForUser('user-1'),
        sessionForUser('user-1'),
      ),
    ).toBe('ignore')
  })
})
it('ignores equivalent same-user SIGNED_IN credentials without relying on object identity', () => {
  const current = sessionForUser('user-1')
  const next = { ...current, user: { ...current.user } }
  expect(next === current).toBe(false)
  expect(classifySessionEvent('SIGNED_IN', next, current)).toBe('ignore')
})

it.each(['access_token', 'refresh_token'] as const)('keeps ambiguous changed %s credentials conservative', (field) => {
  const current = sessionForUser('user-1')
  expect(classifySessionEvent('SIGNED_IN', { ...current, [field]: 'synthetic-changed' }, current)).toBe('update')
})

it.each(['access_token', 'refresh_token'] as const)('does not treat missing %s values as proof of continuity', (field) => {
  const current = { ...sessionForUser('user-1'), [field]: '' }
  expect(classifySessionEvent('SIGNED_IN', { ...current }, current)).toBe('update')
})

it('does not use equal credentials to override an account mismatch', () => {
  expect(classifySessionEvent('SIGNED_IN', sessionForUser('user-2'), sessionForUser('user-1'))).toBe('reset')
})

it('preserves the SDK token-refresh transition despite changed credentials', () => {
  expect(classifySessionEvent('TOKEN_REFRESHED', sessionForUser('user-1', 'refreshed'), sessionForUser('user-1'))).toBe('update')
})
