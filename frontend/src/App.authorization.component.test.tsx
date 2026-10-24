import { StrictMode } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { UI_TEXT } from './i18n'
import { deferred, installWorkflowServices, jsonResponse, syntheticSession } from './test/workflow-fixtures'

it('keeps user B authenticated when an obsolete authorization for user A finishes', async () => {
  const services = installWorkflowServices()
  const oldAuthorization = deferred<Response>()
  services.enqueue('/api/v1/me', oldAuthorization.promise, 'GET')
  const user = userEvent.setup()
  const { default: App } = await import('./App')
  render(<StrictMode><App /></StrictMode>)
  await waitFor(() => expect(services.requestsFor('/api/v1/me')).toHaveLength(1))

  // SDK account change during restoration, before App has an authorized subscription.
  act(() => services.emit('SIGNED_IN', syntheticSession('B')))
  // An ordinary language change rerenders App and supersedes AuthPanel's restoration effect.
  await user.click(screen.getByRole('button', { name: '简体中文' }))
  await screen.findByText('component-b@example.invalid')
  await screen.findByRole('button', { name: UI_TEXT['zh-CN'].profile.extract })
  await user.click(screen.getByText(UI_TEXT['zh-CN'].sidebar.account, { selector: 'summary' }))
  expect(screen.getByText('component-b@example.invalid').closest('details')?.open).toBe(true)
  expect(services.requestsFor('/api/v1/me')).toHaveLength(2)
  expect(screen.queryByText('component@example.invalid')).toBeNull()

  await act(async () => {
    oldAuthorization.resolve(jsonResponse({
      id: 'synthetic-app-user-A', email: 'component@example.invalid', enabled: true,
    }))
    await oldAuthorization.promise
  })

  // No newer user action or SDK event authorized returning to A.
  expect(screen.queryByText('component@example.invalid')).toBeNull()
  expect(screen.getByText('component-b@example.invalid')).toBeDefined()
})

const text = UI_TEXT.en
const ME_PATH = '/api/v1/me'

function authorizedResponse(account: 'A' | 'B' = 'A') {
  return jsonResponse({
    id: `synthetic-app-user-${account}`,
    email: syntheticSession(account).user.email,
    enabled: true,
  })
}

async function settle(request: ReturnType<typeof deferred<Response>>, response: Response | Error) {
  await act(async () => {
    if (response instanceof Error) request.reject(response)
    else request.resolve(response)
    await request.promise.catch(() => undefined)
  })
}

async function restoringApp() {
  const services = installWorkflowServices()
  const authorization = deferred<Response>()
  services.enqueue(ME_PATH, authorization.promise, 'GET')
  const { default: App } = await import('./App')
  render(<App />)
  await waitFor(() => expect(services.requestsFor(ME_PATH)).toHaveLength(1))
  return { services, authorization, user: userEvent.setup() }
}

async function enterOtp(user: ReturnType<typeof userEvent.setup>, account: 'A' | 'B' = 'A') {
  await user.type(await screen.findByLabelText(text.auth.email), syntheticSession(account).user.email!)
  await user.click(screen.getByRole('button', { name: text.auth.sendCode }))
  await user.type(await screen.findByLabelText(text.auth.code), '123456')
  await user.click(screen.getByRole('button', { name: text.auth.verify }))
}

it('accepts a currently valid authorization', async () => {
  const { services, authorization } = await restoringApp()
  await settle(authorization, authorizedResponse())
  await screen.findByRole('button', { name: text.profile.extract })
  expect(screen.getByText('component@example.invalid')).toBeDefined()
  expect(services.requestsFor(ME_PATH)).toHaveLength(1)
})

it.each(['success', 'unauthorized', 'network'] as const)(
  'ignores delayed authorization %s after sign-out, even before React commits the reset', async (outcome) => {
    const { services, authorization } = await restoringApp()
    await act(async () => {
      services.emit('SIGNED_OUT', null)
      if (outcome === 'network') authorization.reject(new TypeError('Synthetic failure'))
      else authorization.resolve(outcome === 'success' ? authorizedResponse() : jsonResponse({}, 401))
      await authorization.promise.catch(() => undefined)
    })
    await screen.findByLabelText(text.auth.email)
    expect(screen.queryByRole('button', { name: text.profile.extract })).toBeNull()
    expect(screen.queryByText(text.auth.errors.expired)).toBeNull()
    expect(services.auth.signOut).not.toHaveBeenCalled()
  },
)

it.each(['success', 'network', 401, 403, 503] as const)(
  'keeps a new same-user OTP authorization pending when obsolete work finishes with %s', async (outcome) => {
    const { services, authorization: old, user } = await restoringApp()
    act(() => services.emit('SIGNED_OUT', null))
    await screen.findByLabelText(text.auth.email)
    const current = deferred<Response>()
    services.enqueue(ME_PATH, current.promise, 'GET')
    await enterOtp(user)
    await waitFor(() => expect(services.requestsFor(ME_PATH)).toHaveLength(2))

    await settle(old, outcome === 'success' ? authorizedResponse()
      : outcome === 'network' ? new TypeError('Synthetic obsolete failure') : jsonResponse({}, outcome))
    const verifying = screen.getByRole('button', { name: text.auth.verifying })
    expect(verifying.hasAttribute('disabled')).toBe(true)
    for (const message of Object.values(text.auth.errors)) expect(screen.queryByText(message)).toBeNull()
    expect(screen.queryByRole('button', { name: text.profile.extract })).toBeNull()
    expect(services.auth.signOut).not.toHaveBeenCalled()

    await settle(current, authorizedResponse())
    await screen.findByRole('button', { name: text.profile.extract })
    expect(screen.getByText('component@example.invalid')).toBeDefined()
    expect(services.auth.verifyOtp).toHaveBeenCalledTimes(1)
  },
)

it('keeps the newer same-user authorization after the old response arrives', async () => {
  const { services, authorization: old, user } = await restoringApp()
  act(() => services.emit('SIGNED_OUT', null))
  await enterOtp(user)
  await user.type(await screen.findByLabelText(text.profile.information), 'New session draft')
  await settle(old, authorizedResponse())
  expect((screen.getByLabelText(text.profile.information) as HTMLTextAreaElement).value).toBe('New session draft')
  expect(services.requestsFor(ME_PATH)).toHaveLength(2)
})

it.each(['TOKEN_REFRESHED', 'SIGNED_IN'] as const)(
  'preserves valid pending authorization during a same-user %s event', async (event) => {
    const { services, authorization } = await restoringApp()
    act(() => services.emit(event, syntheticSession('A', event === 'TOKEN_REFRESHED' ? 'refreshed' : '1')))
    await settle(authorization, authorizedResponse())
    await screen.findByRole('button', { name: text.profile.extract })
    expect(services.requestsFor(ME_PATH)).toHaveLength(1)
    expect(services.auth.signOut).not.toHaveBeenCalled()
  },
)

it('invalidates an obsolete session lookup on sign-out before authorizing it', async () => {
  const services = installWorkflowServices()
  const lookup = deferred<Awaited<ReturnType<typeof services.auth.getSession>>>()
  services.auth.getSession.mockReturnValueOnce(lookup.promise)
  const { default: App } = await import('./App')
  render(<App />)
  act(() => services.emit('SIGNED_OUT', null))
  await act(async () => {
    lookup.resolve({ data: { session: syntheticSession('A') }, error: null })
    await lookup.promise
  })
  await screen.findByLabelText(text.auth.email)
  expect(services.requestsFor(ME_PATH)).toHaveLength(0)
})

it.each([403, 503] as const)('keeps backend authorization enforcement for a current %s response', async (status) => {
  const { services, authorization, user } = await restoringApp()
  await settle(authorization, jsonResponse({}, status))
  await screen.findByText(status === 403 ? text.auth.errors.denied : text.auth.errors.unavailable)
  expect(screen.queryByRole('button', { name: text.profile.extract })).toBeNull()
  if (status === 503) {
    await user.click(screen.getByRole('button', { name: text.auth.tryAgain }))
    await screen.findByRole('button', { name: text.profile.extract })
    expect(services.requestsFor(ME_PATH)).toHaveLength(2)
  } else {
    await user.click(screen.getByRole('button', { name: text.auth.signOut }))
    await screen.findByLabelText(text.auth.email)
    expect(services.auth.signOut).toHaveBeenCalledTimes(1)
  }
})

it('does not let obsolete OTP SDK completion begin backend authorization after sign-out', async () => {
  const services = installWorkflowServices()
  services.emit('SIGNED_OUT', null)
  const verification = deferred<Awaited<ReturnType<typeof services.auth.verifyOtp>>>()
  services.auth.verifyOtp.mockReturnValueOnce(verification.promise)
  const { default: App } = await import('./App')
  render(<App />)
  await enterOtp(userEvent.setup())
  act(() => services.emit('SIGNED_OUT', null))
  await act(async () => {
    verification.resolve({ data: { session: syntheticSession('A', 'obsolete-otp') }, error: null })
    await verification.promise
  })
  await screen.findByLabelText(text.auth.email)
  expect(services.requestsFor(ME_PATH)).toHaveLength(0)
})

it('ignores stale retry cleanup and errors while a newer retry is still pending', async () => {
  const services = installWorkflowServices()
  services.enqueue(ME_PATH, jsonResponse({}, 503), 'GET')
  const onSessionChange = vi.fn()
  const { AuthPanel } = await import('./auth/AuthPanel')
  const panel = render(<AuthPanel language="en" onSessionChange={onSessionChange} />)
  await screen.findByText(text.auth.errors.unavailable)
  const user = userEvent.setup()
  const old = deferred<Response>()
  services.enqueue(ME_PATH, old.promise, 'GET')
  await user.click(screen.getByRole('button', { name: text.auth.tryAgain }))
  expect(screen.getByRole('button', { name: text.auth.tryingAgain }).hasAttribute('disabled')).toBe(true)

  // Explicit prop supersession models the App's changing callback, not an enabled retry button.
  services.enqueue(ME_PATH, jsonResponse({}, 503), 'GET')
  panel.rerender(<AuthPanel language="en" onSessionChange={vi.fn()} />)
  await screen.findByRole('button', { name: text.auth.tryAgain })
  const current = deferred<Response>()
  services.enqueue(ME_PATH, current.promise, 'GET')
  await user.click(screen.getByRole('button', { name: text.auth.tryAgain }))
  await settle(old, jsonResponse({}, 401))
  expect(screen.getByRole('button', { name: text.auth.tryingAgain }).hasAttribute('disabled')).toBe(true)
  expect(screen.queryByText(text.auth.errors.expired)).toBeNull()
  expect(services.auth.signOut).not.toHaveBeenCalled()
  await settle(current, authorizedResponse())
  expect(services.requestsFor(ME_PATH)).toHaveLength(4)
})

it('returns to an empty login form for a current expired authorization', async () => {
  const { services, authorization } = await restoringApp()
  await settle(authorization, jsonResponse({}, 401))
  expect((await screen.findByLabelText(text.auth.email) as HTMLInputElement).value).toBe('')
  expect(screen.getByText(text.auth.errors.expired)).toBeDefined()
  expect(services.auth.signOut).toHaveBeenCalledTimes(1)
})

it('ignores expired-session sign-out cleanup once a different account has been accepted', async () => {
  const { services, authorization } = await restoringApp()
  const signOut = deferred<Awaited<ReturnType<typeof services.auth.signOut>>>()
  services.auth.signOut.mockReturnValueOnce(signOut.promise)
  await settle(authorization, jsonResponse({}, 401))
  await waitFor(() => expect(services.auth.signOut).toHaveBeenCalledTimes(1))
  act(() => services.emit('SIGNED_IN', syntheticSession('B')))
  // An SDK event alone does not authorize login; use the existing restoration trigger.
  await userEvent.setup().click(screen.getByRole('button', { name: '简体中文' }))
  await screen.findByRole('button', { name: UI_TEXT['zh-CN'].profile.extract })
  await act(async () => {
    signOut.reject(new Error('Synthetic obsolete sign-out failure'))
    await signOut.promise.catch(() => undefined)
  })
  expect(screen.getByText('component-b@example.invalid')).toBeDefined()
  expect(screen.queryByText(text.auth.errors.signOut)).toBeNull()
})

it('ignores completion after AuthPanel unmounts', async () => {
  const services = installWorkflowServices()
  const authorization = deferred<Response>()
  services.enqueue(ME_PATH, authorization.promise, 'GET')
  const onSessionChange = vi.fn()
  const { AuthPanel } = await import('./auth/AuthPanel')
  const panel = render(<AuthPanel language="en" onSessionChange={onSessionChange} />)
  await waitFor(() => expect(services.requestsFor(ME_PATH)).toHaveLength(1))
  panel.unmount()
  await settle(authorization, authorizedResponse())
  expect(onSessionChange).not.toHaveBeenCalled()
})

it('does not restore OTP success/status from a code request that finishes after sign-out', async () => {
  const services = installWorkflowServices()
  services.emit('SIGNED_OUT', null)
  const sending = deferred<Awaited<ReturnType<typeof services.auth.signInWithOtp>>>()
  services.auth.signInWithOtp.mockReturnValueOnce(sending.promise)
  const { default: App } = await import('./App')
  render(<App />)
  const user = userEvent.setup()
  await user.type(await screen.findByLabelText(text.auth.email), 'component@example.invalid')
  await user.click(screen.getByRole('button', { name: text.auth.sendCode }))
  act(() => services.emit('SIGNED_OUT', null))
  await act(async () => {
    sending.resolve({ error: null })
    await sending.promise
  })
  expect((await screen.findByLabelText(text.auth.email) as HTMLInputElement).value).toBe('')
  expect(screen.queryByLabelText(text.auth.code)).toBeNull()
  expect(screen.queryByText(text.auth.codeSent)).toBeNull()
  expect(screen.getByRole('button', { name: text.auth.sendCode }).hasAttribute('disabled')).toBe(false)
})

it('fails closed when a restoration lookup returns an account older than the current SDK session', async () => {
  const services = installWorkflowServices()
  const lookup = deferred<Awaited<ReturnType<typeof services.auth.getSession>>>()
  services.auth.getSession.mockReturnValueOnce(lookup.promise)
  const onSessionChange = vi.fn()
  const { AuthPanel } = await import('./auth/AuthPanel')
  render(<AuthPanel language="en" onSessionChange={onSessionChange} />)
  // No authorization identity is known yet; the pending lookup will return its old snapshot.
  act(() => services.emit('SIGNED_IN', syntheticSession('B')))
  await act(async () => {
    lookup.resolve({ data: { session: syntheticSession('A') }, error: null })
    await lookup.promise
  })
  await screen.findByLabelText(text.auth.email)
  expect(onSessionChange).toHaveBeenCalledExactlyOnceWith(null)
  expect(services.requestsFor(ME_PATH)).toHaveLength(1)
})

it('does not sign out the refreshed session when authorization sent with T1 returns a delayed 401', async () => {
  const { services, authorization } = await restoringApp()
  const sentRequest = vi.mocked(fetch).mock.calls.find(([input]) => String(input).endsWith(ME_PATH))
  expect(sentRequest).toBeDefined()
  // Compare without printing even synthetic credential values on assertion failure.
  expect(new Headers(sentRequest?.[1]?.headers).get('Authorization')
    === `Bearer ${syntheticSession('A').access_token}`).toBe(true)

  const refreshed = syntheticSession('A', 'refreshed-T2')
  act(() => services.emit('TOKEN_REFRESHED', refreshed))
  expect((await services.auth.getSession()).data.session?.access_token === refreshed.access_token).toBe(true)
  expect(services.auth.signOut).not.toHaveBeenCalled()

  await settle(authorization, jsonResponse({}, 401))

  expect(services.auth.signOut).not.toHaveBeenCalled()
  expect((await services.auth.getSession()).data.session?.access_token === refreshed.access_token).toBe(true)
  expect(screen.queryByLabelText(text.auth.email)).toBeNull()
  expect(services.requestsFor(ME_PATH)).toHaveLength(1)
})

it.each([401, 403, 503, 'network'] as const)(
  'keeps access gated after an obsolete-token %s error and allows explicit T2 authorization', async (outcome) => {
    const { services, authorization, user } = await restoringApp()
    const refreshed = syntheticSession('A', 'T2')
    act(() => services.emit('TOKEN_REFRESHED', refreshed))
    await settle(authorization, outcome === 'network'
      ? new TypeError('Synthetic old-token failure') : jsonResponse({}, outcome))

    await screen.findByText(text.auth.errors.verifyAccount)
    expect(screen.queryByText(text.auth.errors.expired)).toBeNull()
    expect(screen.queryByText(text.auth.errors.denied)).toBeNull()
    expect(screen.queryByRole('button', { name: text.profile.extract })).toBeNull()
    expect(screen.getByRole('button', { name: text.auth.tryAgain }).hasAttribute('disabled')).toBe(false)
    expect(services.auth.signOut).not.toHaveBeenCalled()
    expect(services.requestsFor(ME_PATH)).toHaveLength(1)

    const current = deferred<Response>()
    services.enqueue(ME_PATH, current.promise, 'GET')
    await user.click(screen.getByRole('button', { name: text.auth.tryAgain }))
    await waitFor(() => expect(services.requestsFor(ME_PATH)).toHaveLength(2))
    const retry = vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith(ME_PATH))[1]
    expect(new Headers(retry?.[1]?.headers).get('Authorization') === `Bearer ${refreshed.access_token}`).toBe(true)
    const pendingButton = screen.getByRole('button', { name: text.auth.tryingAgain })
    expect(pendingButton.hasAttribute('disabled')).toBe(true)
    await user.click(pendingButton)
    expect(services.requestsFor(ME_PATH)).toHaveLength(2)
    expect(screen.queryByRole('button', { name: text.profile.extract })).toBeNull()
    expect(screen.queryByText(text.auth.errors.verifyAccount)).toBeNull()
    expect(screen.queryByText(text.auth.errors.expired)).toBeNull()

    await settle(current, authorizedResponse())
    await screen.findByRole('button', { name: text.profile.extract })
    expect(services.auth.signOut).not.toHaveBeenCalled()
    expect(services.requestsFor(ME_PATH)).toHaveLength(2)
  },
)

it('does not automatically retry across repeated refreshes and signs out for a current-token 401', async () => {
  const { services, authorization: first, user } = await restoringApp()
  act(() => services.emit('TOKEN_REFRESHED', syntheticSession('A', 'T2')))
  await settle(first, jsonResponse({}, 401))
  await screen.findByRole('button', { name: text.auth.tryAgain })
  expect(services.requestsFor(ME_PATH)).toHaveLength(1)

  const second = deferred<Response>()
  services.enqueue(ME_PATH, second.promise, 'GET')
  await user.click(screen.getByRole('button', { name: text.auth.tryAgain }))
  await waitFor(() => expect(services.requestsFor(ME_PATH)).toHaveLength(2))
  act(() => services.emit('TOKEN_REFRESHED', syntheticSession('A', 'T3')))
  await settle(second, jsonResponse({}, 401))
  await screen.findByRole('button', { name: text.auth.tryAgain })
  expect(services.requestsFor(ME_PATH)).toHaveLength(2)
  expect(services.auth.signOut).not.toHaveBeenCalled()

  services.enqueue(ME_PATH, jsonResponse({}, 401), 'GET')
  await user.click(screen.getByRole('button', { name: text.auth.tryAgain }))
  await screen.findByLabelText(text.auth.email)
  expect(screen.getByText(text.auth.errors.expired)).toBeDefined()
  expect(services.auth.signOut).toHaveBeenCalledTimes(1)
  expect((await services.auth.getSession()).data.session === null).toBe(true)
  expect(services.requestsFor(ME_PATH)).toHaveLength(3)
})

it.each(['old-token', 'missing'] as const)(
  'honors a refresh delivered during a deferred %s session lookup before destructive sign-out', async (snapshot) => {
    const { services, authorization } = await restoringApp()
    const lookup = deferred<Awaited<ReturnType<typeof services.auth.getSession>>>()
    const before = services.auth.getSession.mock.calls.length
    services.auth.getSession.mockReturnValueOnce(lookup.promise)
    await settle(authorization, jsonResponse({}, 401))
    await waitFor(() => expect(services.auth.getSession).toHaveBeenCalledTimes(before + 1))
    const refreshed = syntheticSession('A', 'T2-during-lookup')
    act(() => services.emit('TOKEN_REFRESHED', refreshed))
    await act(async () => {
      lookup.resolve({ data: { session: snapshot === 'missing' ? null : syntheticSession('A') }, error: null })
      await lookup.promise
    })
    await screen.findByText(text.auth.errors.verifyAccount)
    expect(screen.queryByLabelText(text.auth.email)).toBeNull()
    expect(screen.queryByText(text.auth.errors.expired)).toBeNull()
    expect(services.auth.signOut).not.toHaveBeenCalled()
    expect((await services.auth.getSession()).data.session?.access_token === refreshed.access_token).toBe(true)
    expect(services.requestsFor(ME_PATH)).toHaveLength(1)
  },
)

it('releases OTP loading state after an obsolete-token 401 without granting application access', async () => {
  const services = installWorkflowServices()
  services.emit('SIGNED_OUT', null)
  const authorization = deferred<Response>()
  services.enqueue(ME_PATH, authorization.promise, 'GET')
  const { default: App } = await import('./App')
  render(<App />)
  await enterOtp(userEvent.setup())
  await waitFor(() => expect(services.requestsFor(ME_PATH)).toHaveLength(1))
  expect(screen.getByRole('button', { name: text.auth.verifying }).hasAttribute('disabled')).toBe(true)
  act(() => services.emit('TOKEN_REFRESHED', syntheticSession('A', 'otp-T2')))
  await settle(authorization, jsonResponse({}, 401))
  await screen.findByText(text.auth.errors.verifyAccount)
  expect(screen.getByRole('button', { name: text.auth.tryAgain }).hasAttribute('disabled')).toBe(false)
  expect(screen.getByRole('button', { name: text.auth.signOut }).hasAttribute('disabled')).toBe(false)
  expect(screen.queryByRole('button', { name: text.profile.extract })).toBeNull()
  expect(services.auth.signOut).not.toHaveBeenCalled()
  expect(services.requestsFor(ME_PATH)).toHaveLength(1)
})

it('the synthetic me route resolves bearer ownership independently of the mutable SDK session', async () => {
  const services = installWorkflowServices()
  const a = syntheticSession('A')
  const b = syntheticSession('B', 'refreshed')
  services.emit('SIGNED_IN', b)
  const me = (token: string) => fetch('http://127.0.0.1:1/api/v1/me', {
    headers: { Authorization: `Bearer ${token}` },
  })
  expect(await (await me(a.access_token)).json()).toEqual({
    id: `synthetic-app-${a.user.id}`, email: a.user.email, enabled: true,
  })
  services.emit('SIGNED_OUT', null)
  expect(await (await me(b.access_token)).json()).toEqual({
    id: `synthetic-app-${b.user.id}`, email: b.user.email, enabled: true,
  })
  expect((await me('synthetic-test-only-B-unregistered')).status).toBe(401)
  expect((await fetch('http://127.0.0.1:1/api/v1/me')).status).toBe(401)
  expect((await fetch('http://127.0.0.1:1/api/v1/me', {
    headers: { Authorization: `Basic ${a.access_token}` },
  })).status).toBe(401)
  // Explicit race-test overrides still take precedence over the default handler.
  const response = deferred<Response>()
  services.enqueue(ME_PATH, response.promise, 'GET')
  const pending = me(a.access_token)
  response.resolve(jsonResponse({}, 503))
  expect((await pending).status).toBe(503)
})
