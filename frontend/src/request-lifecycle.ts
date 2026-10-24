import type { AuthChangeEvent } from '@supabase/supabase-js'
import type { SessionEventAction } from './auth/session-events'

export interface RequestTicket {
  isCurrent: () => boolean
}

interface RequestCallbacks<T> {
  onStart?: (ticket: RequestTicket) => void
  onSuccess: (result: T, ticket: RequestTicket) => void
  onError: (error: unknown) => void
  onFinish?: () => void
}

export type RequestLifecycle = ReturnType<typeof createRequestLifecycle>

export function createRequestLifecycle() {
  let version = 0
  let pending = false
  function capture(): RequestTicket {
    const requestVersion = version
    return { isCurrent: () => version === requestVersion }
  }

  return {
    isPending: () => pending,
    invalidate() {
      version += 1
      pending = false
    },
    async run<T>(
      operation: () => Promise<T>,
      callbacks: RequestCallbacks<T>,
    ): Promise<void> {
      if (pending) {
        return
      }

      pending = true
      version += 1
      const ticket = capture()

      try {
        callbacks.onStart?.(ticket)
        const result = await operation()
        if (ticket.isCurrent()) {
          callbacks.onSuccess(result, ticket)
        }
      } catch (error) {
        if (ticket.isCurrent()) {
          callbacks.onError(error)
        }
      } finally {
        if (ticket.isCurrent()) {
          pending = false
          callbacks.onFinish?.()
        }
      }
    },
  }
}
export function createWorkflowLifecycle() {
  const profile = createRequestLifecycle()
  const jobs = createRequestLifecycle()
  const recommendations = createRequestLifecycle()
  const signOut = createRequestLifecycle()

  function invalidateFrom(step: 'profile' | 'jobs' | 'recommendations') {
    if (step === 'profile') profile.invalidate()
    if (step !== 'recommendations') jobs.invalidate()
    recommendations.invalidate()
  }

  function reset() {
    invalidateFrom('profile')
    signOut.invalidate()
  }

  return {
    profile, jobs, recommendations, signOut,
    invalidateFrom,
    reset,
    handleSessionEvent(event: AuthChangeEvent, action: SessionEventAction) {
      if (action === 'reset' || (action === 'update' && event === 'SIGNED_IN')) {
        // A sign-in can be a new session even for the same user.
        reset()
      }
    },
  }
}
