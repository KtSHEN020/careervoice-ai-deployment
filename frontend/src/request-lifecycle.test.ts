import type { AuthChangeEvent, Session } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'

import { classifySessionEvent } from './auth/session-events'
import { createRequestLifecycle, createWorkflowLifecycle } from './request-lifecycle'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function callbacks() {
  return {
    onStart: vi.fn(),
    onSuccess: vi.fn(),
    onError: vi.fn(),
    onFinish: vi.fn(),
  }
}

function expectIgnored(handlers: ReturnType<typeof callbacks>) {
  expect(handlers.onSuccess).not.toHaveBeenCalled()
  expect(handlers.onError).not.toHaveBeenCalled()
  expect(handlers.onFinish).not.toHaveBeenCalled()
}

describe('request lifecycle', () => {
  it('locks synchronously and does not issue duplicate operations', async () => {
    const lifecycle = createRequestLifecycle()
    const response = deferred<string>()
    const handlers = callbacks()
    const operation = vi.fn(() => response.promise)
    const first = lifecycle.run(operation, handlers)
    const duplicate = callbacks()

    expect(lifecycle.isPending()).toBe(true)
    await lifecycle.run(operation, duplicate)
    expect(operation).toHaveBeenCalledOnce()
    expect(duplicate.onStart).not.toHaveBeenCalled()
    expectIgnored(duplicate)

    response.resolve('jobs')
    await first
    expect(handlers.onSuccess).toHaveBeenCalledOnce()
    expect(handlers.onFinish).toHaveBeenCalledOnce()
    expect(lifecycle.isPending()).toBe(false)
  })

  it.each(['success', 'error'] as const)(
    'ignores stale %s and cleanup while a newer search is pending',
    async (outcome) => {
      const workflow = createWorkflowLifecycle()
      const oldResponse = deferred<string>()
      const newResponse = deferred<string>()
      const oldHandlers = callbacks()
      const newHandlers = callbacks()
      const oldSearch = workflow.jobs.run(() => oldResponse.promise, oldHandlers)
      workflow.invalidateFrom('jobs')
      const newSearch = workflow.jobs.run(() => newResponse.promise, newHandlers)

      if (outcome === 'success') oldResponse.resolve('old jobs')
      else oldResponse.reject(new Error('old failure'))
      await oldSearch

      expectIgnored(oldHandlers)
      expect(workflow.jobs.isPending()).toBe(true)
      expect(newHandlers.onFinish).not.toHaveBeenCalled()
      newResponse.resolve('new jobs')
      await newSearch
      expect(newHandlers.onSuccess).toHaveBeenCalledWith(
        'new jobs', expect.objectContaining({ isCurrent: expect.any(Function) }),
      )
    },
  )

  it('ignores search A completing after search B has completed', async () => {
    const lifecycle = createRequestLifecycle()
    const response = deferred<string>()
    const oldHandlers = callbacks()
    const first = lifecycle.run(() => response.promise, oldHandlers)
    lifecycle.invalidate()
    const currentHandlers = callbacks()
    await lifecycle.run(async () => 'new jobs', currentHandlers)

    response.resolve('old jobs')
    await first
    expectIgnored(oldHandlers)
    expect(currentHandlers.onSuccess).toHaveBeenCalledOnce()
    expect(currentHandlers.onFinish).toHaveBeenCalledOnce()
  })

  it('keeps completed tickets valid for deferred draft updaters until invalidated', async () => {
    const lifecycle = createRequestLifecycle()
    const handlers = callbacks()
    await lifecycle.run(async () => 'jobs', handlers)
    const [, ticket] = handlers.onSuccess.mock.calls[0]!

    expect(ticket.isCurrent()).toBe(true)
    lifecycle.invalidate()
    expect(ticket.isCurrent()).toBe(false)
  })

  it('invalidates a completed ticket when a subsequent request starts', async () => {
    const lifecycle = createRequestLifecycle()
    const handlers = callbacks()
    await lifecycle.run(async () => 'previous jobs', handlers)
    const [, previousTicket] = handlers.onSuccess.mock.calls[0]!
    const nextResponse = deferred<string>()
    const next = lifecycle.run(() => nextResponse.promise, callbacks())

    expect(previousTicket.isCurrent()).toBe(false)
    expect(lifecycle.isPending()).toBe(true)
    nextResponse.resolve('next jobs')
    await next
  })

  it('does not replace the current error with a late successful response', async () => {
    const lifecycle = createRequestLifecycle()
    const oldResponse = deferred<string>()
    const oldHandlers = callbacks()
    const first = lifecycle.run(() => oldResponse.promise, oldHandlers)
    lifecycle.invalidate()
    const currentHandlers = callbacks()
    const currentError = new Error('current failure')
    await lifecycle.run(async () => { throw currentError }, currentHandlers)

    oldResponse.resolve('stale jobs')
    await first
    expectIgnored(oldHandlers)
    expect(currentHandlers.onError).toHaveBeenCalledExactlyOnceWith(currentError)
    expect(currentHandlers.onFinish).toHaveBeenCalledOnce()
  })

  it.each([{ jobs: ['job'] }, { jobs: [] }])('delivers a current successful job list, including empty lists ($jobs)', async ({ jobs }) => {
    const lifecycle = createRequestLifecycle()
    const handlers = callbacks()
    await lifecycle.run(async () => jobs, handlers)

    expect(handlers.onSuccess).toHaveBeenCalledWith(jobs, expect.any(Object))
    expect(handlers.onError).not.toHaveBeenCalled()
    expect(handlers.onFinish).toHaveBeenCalledOnce()
  })

  it('does not call replacement callbacks while pending or after a current failed retry', async () => {
    const lifecycle = createRequestLifecycle()
    const response = deferred<string>()
    const handlers = callbacks()
    const retry = lifecycle.run(() => response.promise, handlers)

    expect(handlers.onSuccess).not.toHaveBeenCalled()
    const error = new Error('network failure')
    response.reject(error)
    await retry

    expect(handlers.onSuccess).not.toHaveBeenCalled()
    expect(handlers.onError).toHaveBeenCalledWith(error)
    expect(handlers.onFinish).toHaveBeenCalledOnce()
  })
})

describe('workflow invalidation transitions', () => {
  it.each(['profile', 'jobs', 'recommendations'] as const)(
    'invalidates %s and its dependent operations synchronously',
    async (step) => {
      const workflow = createWorkflowLifecycle()
      const response = deferred<string>()
      const scopes = ['profile', 'jobs', 'recommendations'] as const
      const handlers = scopes.map(() => callbacks())
      const operations = scopes.map((scope, index) =>
        workflow[scope].run(() => response.promise, handlers[index]!),
      )

      workflow.invalidateFrom(step)
      const start = scopes.indexOf(step)
      for (const [index, scope] of scopes.entries()) {
        expect(workflow[scope].isPending()).toBe(index < start)
      }
      response.resolve('result')
      await Promise.all(operations)
      handlers.forEach((handler, index) => {
        if (index >= start) expectIgnored(handler)
        else expect(handler.onSuccess).toHaveBeenCalledOnce()
      })
    },
  )

  it('ignores departed panel responses after navigation and remount', async () => {
    const workflow = createWorkflowLifecycle()
    const oldResponse = deferred<string>()
    const oldHandlers = callbacks()
    const first = workflow.jobs.run(() => oldResponse.promise, oldHandlers)
    workflow.invalidateFrom('profile')
    workflow.jobs.invalidate() // Panel effect cleanup.
    const currentHandlers = callbacks()
    await workflow.jobs.run(async () => 'remounted result', currentHandlers)

    oldResponse.resolve('departed result')
    await first
    expectIgnored(oldHandlers)
    expect(currentHandlers.onSuccess).toHaveBeenCalledOnce()
  })

  it.each([
    ['SIGNED_OUT', null, 'user-1'],
    ['SIGNED_IN', 'user-2', 'user-1'],
    ['SIGNED_IN', 'user-1', 'user-1'],
  ] as const)('invalidates pending workflow and sign-out callbacks on %s (%s)', async (event, nextUser, currentUser) => {
    const workflow = createWorkflowLifecycle()
    const response = deferred<string>()
    const scopes = ['profile', 'jobs', 'recommendations', 'signOut'] as const
    const handlers = scopes.map(() => callbacks())
    const operations = scopes.map((scope, index) =>
      workflow[scope].run(() => response.promise, handlers[index]!),
    )
    const session = nextUser === null ? null : { user: { id: nextUser } } as Session
    workflow.handleSessionEvent(event, classifySessionEvent(event, session, { user: { id: currentUser } } as Session))

    response.resolve('old session result')
    await Promise.all(operations)
    handlers.forEach(expectIgnored)
  })

  it('does not revive previous-session operations on same-account re-login', async () => {
    const workflow = createWorkflowLifecycle()
    const response = deferred<string>()
    const oldHandlers = callbacks()
    const first = workflow.profile.run(() => response.promise, oldHandlers)
    workflow.handleSessionEvent('SIGNED_OUT', 'reset')
    workflow.reset() // Authorization callback establishes a new session.
    const currentHandlers = callbacks()
    await workflow.profile.run(async () => 'new profile', currentHandlers)

    response.resolve('old profile')
    await first
    expectIgnored(oldHandlers)
    expect(currentHandlers.onSuccess).toHaveBeenCalledOnce()
  })

  it.each(['TOKEN_REFRESHED', 'INITIAL_SESSION'] as AuthChangeEvent[])(
    'retains a valid operation on %s',
    async (event) => {
      const workflow = createWorkflowLifecycle()
      const response = deferred<string>()
      const handlers = callbacks()
      const operation = workflow.jobs.run(() => response.promise, handlers)
      const session = { user: { id: 'user-1' } } as Session
      workflow.handleSessionEvent(event, classifySessionEvent(event, session, { user: { id: 'user-1' } } as Session))

      expect(workflow.jobs.isPending()).toBe(true)
      response.resolve('current jobs')
      await operation
      expect(handlers.onSuccess).toHaveBeenCalledOnce()
    },
  )

  it('rejects a profile completion after editing or confirming the current profile', async () => {
    const workflow = createWorkflowLifecycle()
    const response = deferred<string>()
    const handlers = callbacks()
    const operation = workflow.profile.run(() => response.promise, handlers)
    workflow.profile.invalidate()

    response.resolve('outdated profile')
    await operation
    expectIgnored(handlers)
  })
})

it('retains all pending workflow callbacks after a confirmed unchanged-credential reconfirmation', async () => {
  const workflow = createWorkflowLifecycle()
  const response = deferred<string>()
  const scopes = ['profile', 'jobs', 'recommendations', 'signOut'] as const
  const handlers = scopes.map(() => callbacks())
  const operations = scopes.map((scope, index) => workflow[scope].run(() => response.promise, handlers[index]!))
  const current = { user: { id: 'user-1' }, access_token: 'synthetic-access', refresh_token: 'synthetic-refresh' } as Session
  workflow.handleSessionEvent('SIGNED_IN', classifySessionEvent('SIGNED_IN', { ...current, user: { ...current.user } }, current))
  for (const scope of scopes) expect(workflow[scope].isPending()).toBe(true)
  response.resolve('current result')
  await Promise.all(operations)
  for (const handler of handlers) {
    expect(handler.onSuccess).toHaveBeenCalledOnce()
    expect(handler.onFinish).toHaveBeenCalledOnce()
    expect(handler.onError).not.toHaveBeenCalled()
  }
})
