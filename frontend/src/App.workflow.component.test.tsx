import { StrictMode } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import * as profileApi from './api/profile'
import { UI_TEXT, type AppLanguage } from './i18n'
import {
  deferred, installWorkflowServices, jobResponse, jsonResponse,
  JOBS_PATH, MATCHES_PATH, recommendationResponse, profileResponse, syntheticSession,
} from './test/workflow-fixtures'

async function openJobs(language: AppLanguage = 'en') {
  const services = installWorkflowServices()
  localStorage.setItem('careervoice-language', language)
  const text = UI_TEXT[language]
  const user = userEvent.setup()
  // Service mocks and guards are installed before loading the real dependency graph.
  const { default: App } = await import('./App')
  render(<StrictMode><App /></StrictMode>)
  await user.type(await screen.findByLabelText(text.profile.information), 'Synthetic Python developer in Adelaide')
  await user.click(screen.getByRole('button', { name: text.profile.extract }))
  await user.click(await screen.findByRole('button', { name: text.profileReview.confirm }))
  await user.click(screen.getByRole('button', { name: text.navigation.nextToJobs }))
  await screen.findByRole('button', { name: text.jobSearch.search })
  return { services, text, user }
}

type Workflow = Awaited<ReturnType<typeof openJobs>>

async function search(workflow: Workflow, ...ids: string[]) {
  workflow.services.enqueue(JOBS_PATH, jsonResponse(jobResponse(...ids)))
  await workflow.user.click(screen.getByRole('button', { name: workflow.text.jobSearch.search }))
  if (ids.length) await screen.findByRole('heading', { name: `${ids[0]} Python developer` })
  else await screen.findByText(workflow.text.jobResults.empty)
}

async function openMatches({ user, text }: Workflow) {
  await user.click(screen.getByRole('button', { name: text.navigation.nextToMatches }))
}

async function backToJobs({ user, text }: Workflow) {
  await user.click(screen.getByRole('button', { name: text.navigation.backToJobs }))
}

async function leaveAndReturn({ user, text }: Workflow) {
  await user.click(screen.getByRole('button', { name: text.navigation.backToProfile }))
  await user.click(screen.getByRole('button', { name: text.navigation.nextToJobs }))
}

async function generateR1(workflow: Workflow) {
  await openMatches(workflow)
  await workflow.user.selectOptions(screen.getByLabelText(workflow.text.recommendations.maxResults), '1')
  await workflow.user.click(screen.getByRole('checkbox'))
  workflow.services.enqueue(MATCHES_PATH, jsonResponse(recommendationResponse()))
  await workflow.user.click(screen.getByRole('button', { name: workflow.text.recommendations.generate }))
  await screen.findByRole('heading', { name: 'R1 for J1' })
}

async function settle(response: ReturnType<typeof deferred<Response>>, result: Response | Error) {
  await act(async () => {
    if (result instanceof Error) response.reject(result)
    else response.resolve(result)
    await response.promise.catch(() => undefined)
  })
}

it('keeps Chinese profile values through a language switch and sends confirmed corrections', async () => {
  const services = installWorkflowServices()
  const english = UI_TEXT.en
  const chinese = UI_TEXT['zh-CN']
  localStorage.setItem('careervoice-language', 'en')
  const user = userEvent.setup()
  const { default: App } = await import('./App')
  services.enqueue('/api/v1/profile/extract', jsonResponse({
    ...profileResponse,
    profile: { ...profileResponse.profile, target_roles: ['后端开发'], preferred_locations: ['星河湾'] },
  }))
  render(<StrictMode><App /></StrictMode>)
  await user.type(await screen.findByLabelText(english.profile.information), 'Python')
  await user.click(screen.getByRole('button', { name: english.profile.extract }))
  await screen.findByText('后端开发')
  await user.click(screen.getByRole('button', { name: '简体中文' }))
  expect(screen.getByText('后端开发')).toBeDefined()
  await user.click(screen.getByRole('button', { name: /后端开发/ }))
  const roleInput = screen.getByLabelText(chinese.profileReview.targetRoles)
  fireEvent.change(roleInput, { target: { value: '数据分析师' } })
  fireEvent.keyDown(roleInput, { key: 'Enter' })
  await user.click(screen.getByRole('button', { name: chinese.profileReview.confirm }))
  await user.click(screen.getByRole('button', { name: chinese.navigation.nextToJobs }))
  services.enqueue(JOBS_PATH, jsonResponse({ detail: { code: 'translation_busy' } }, 503))
  await user.click(screen.getByRole('button', { name: chinese.jobSearch.search }))
  await screen.findByText(chinese.jobSearch.errors.translationBusy)
  services.enqueue(JOBS_PATH, jsonResponse({
    detail: { code: 'unresolved_search_criteria', unresolved_mappings: ['星河湾'] },
  }, 422))
  await user.click(screen.getByRole('button', { name: chinese.jobSearch.search }))
  await screen.findByText(`${chinese.jobSearch.errors.unresolvedCriteria} · 星河湾`)
  expect(screen.getByDisplayValue('星河湾')).toBeDefined()
  fireEvent.change(screen.getByLabelText(chinese.jobSearch.location), { target: { value: 'Adelaide' } })
  const jobs = jobResponse()
  services.enqueue(JOBS_PATH, jsonResponse({
    ...jobs,
    settings: { ...jobs.settings, roles: ['数据分析师'], location: 'Adelaide' },
  }))
  await user.click(screen.getByRole('button', { name: chinese.jobSearch.search }))
  await screen.findByText(chinese.jobSearch.success)
  expect(screen.getByDisplayValue('数据分析师')).toBeDefined()
  expect(services.requestsFor(JOBS_PATH)[1]?.body).toMatchObject({
    profile: { target_roles: ['数据分析师'], preferred_locations: ['星河湾'], skills: ['Python'] },
    roles: ['数据分析师'], location: '星河湾', output_language: 'zh-CN',
  })
  expect(services.requestsFor(JOBS_PATH)[2]?.body).toMatchObject({
    profile: { preferred_locations: ['星河湾'] },
    location: 'Adelaide',
  })
})

it.each(['network', 'server'] as const)('preserves jobs and matching recommendation settings on a failed %s retry, then replaces and empties results', async (failure) => {
  const workflow = await openJobs()
  const { user, text, services } = workflow
  await search(workflow, 'J1', 'J1b')
  await generateR1(workflow)
  expect(services.requestsFor(MATCHES_PATH)[0]?.body).toMatchObject({
    jobs: [{ job_id: 'J1' }, { job_id: 'J1b' }], max_results: 1, exclude_rejected: true,
  })
  await backToJobs(workflow)

  const retry = deferred<Response>()
  services.enqueue(JOBS_PATH, retry.promise)
  await user.click(screen.getByRole('button', { name: text.jobSearch.search }))
  expect(screen.getByRole('heading', { name: 'J1 Python developer' })).toBeDefined()
  expect(screen.getByRole('button', { name: text.jobSearch.searching }).hasAttribute('disabled')).toBe(true)
  await settle(retry, failure === 'network' ? new TypeError('Synthetic network failure') : jsonResponse({}, 500))
  await screen.findByText(text.jobSearch.errors.generic)
  expect(screen.getByRole('heading', { name: 'J1 Python developer' })).toBeDefined()
  await openMatches(workflow)
  expect(screen.getByRole('heading', { name: 'R1 for J1' })).toBeDefined()
  expect((screen.getByLabelText(text.recommendations.maxResults) as HTMLSelectElement).value).toBe('1')
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true)

  await backToJobs(workflow)
  await search(workflow, 'J2', 'J2b')
  expect(screen.queryByRole('heading', { name: 'J1 Python developer' })).toBeNull()
  expect(screen.queryByText(text.jobSearch.errors.generic)).toBeNull()
  await openMatches(workflow)
  expect(screen.queryByRole('heading', { name: 'R1 for J1' })).toBeNull()
  expect((screen.getByLabelText(text.recommendations.maxResults) as HTMLSelectElement).value).toBe('2')
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)

  await backToJobs(workflow)
  await search(workflow)
  expect(screen.queryByRole('heading', { name: 'J2 Python developer' })).toBeNull()
  expect(screen.getByRole('button', { name: text.navigation.nextToMatches }).hasAttribute('disabled')).toBe(true)
  expect(services.requestsFor(JOBS_PATH)).toHaveLength(4)
  expect(services.requestsFor(MATCHES_PATH)).toHaveLength(1)
})

it('keeps completed jobs when a departed search panel resolves after remount', async () => {
  const workflow = await openJobs()
  await search(workflow, 'J1')
  const pending = deferred<Response>()
  workflow.services.enqueue(JOBS_PATH, pending.promise)
  await workflow.user.click(screen.getByRole('button', { name: workflow.text.jobSearch.search }))
  await leaveAndReturn(workflow)
  await settle(pending, jsonResponse(jobResponse('STALE')))
  expect(screen.getByRole('heading', { name: 'J1 Python developer' })).toBeDefined()
  expect(screen.queryByRole('heading', { name: 'STALE Python developer' })).toBeNull()
  expect(screen.queryByText(workflow.text.jobSearch.success)).toBeNull()
})

it.each(['success', 'network', 'server'] as const)('ignores old search %s after a newer search succeeds through navigation and changed criteria', async (outcome) => {
  const workflow = await openJobs()
  const { user, text, services } = workflow
  await search(workflow, 'J1')
  const oldResponse = deferred<Response>()
  services.enqueue(JOBS_PATH, oldResponse.promise)
  await user.click(screen.getByRole('button', { name: text.jobSearch.search }))
  await leaveAndReturn(workflow)
  await user.clear(screen.getByLabelText(text.jobSearch.location))
  await user.type(screen.getByLabelText(text.jobSearch.location), 'Melbourne')
  const newResponse = jobResponse('J2')
  newResponse.settings.location = 'Melbourne'
  services.enqueue(JOBS_PATH, jsonResponse(newResponse))
  await user.click(screen.getByRole('button', { name: text.jobSearch.search }))
  await screen.findByRole('heading', { name: 'J2 Python developer' })
  await settle(oldResponse, outcome === 'network' ? new TypeError('Synthetic stale error') : jsonResponse(jobResponse('STALE'), outcome === 'server' ? 500 : 200))
  expect(screen.getByRole('heading', { name: 'J2 Python developer' })).toBeDefined()
  expect(screen.queryByRole('heading', { name: 'STALE Python developer' })).toBeNull()
  expect(screen.queryByText(text.jobSearch.errors.generic)).toBeNull()
  expect((screen.getByLabelText(text.jobSearch.location) as HTMLInputElement).value).toBe('Melbourne')
  expect(services.requestsFor(JOBS_PATH)).toHaveLength(3)
})

it.each(['role', 'location', 'limit'] as const)('invalidates jobs and recommendations when the enabled %s control changes after navigation', async (criterion) => {
  const workflow = await openJobs()
  const { user, text, services } = workflow
  await search(workflow, 'J1', 'J1b')
  await generateR1(workflow)
  await backToJobs(workflow)
  const oldResponse = deferred<Response>()
  services.enqueue(JOBS_PATH, oldResponse.promise)
  await user.click(screen.getByRole('button', { name: text.jobSearch.search }))
  // Pending controls are disabled. Navigation makes the old attempt obsolete first.
  await leaveAndReturn(workflow)
  if (criterion === 'role') await user.type(screen.getByLabelText(`${text.jobSearch.role} 1`), ' engineer')
  if (criterion === 'location') await user.type(screen.getByLabelText(text.jobSearch.location), ' suburbs')
  if (criterion === 'limit') {
    await user.clear(screen.getByLabelText(text.jobSearch.resultsPerRole))
    await user.type(screen.getByLabelText(text.jobSearch.resultsPerRole), '3')
  }
  expect(screen.queryByRole('heading', { name: 'J1 Python developer' })).toBeNull()
  await settle(oldResponse, jsonResponse(jobResponse('STALE')))
  expect(screen.queryByRole('heading', { name: 'STALE Python developer' })).toBeNull()
  expect(screen.getByRole('button', { name: text.navigation.nextToMatches }).hasAttribute('disabled')).toBe(true)
})

it('does not restore old recommendations or settings after the underlying job set is replaced', async () => {
  const workflow = await openJobs()
  const { user, text, services } = workflow
  await search(workflow, 'J1', 'J1b')
  await openMatches(workflow)
  await user.selectOptions(screen.getByLabelText(text.recommendations.maxResults), '1')
  await user.click(screen.getByRole('checkbox'))
  const oldResponse = deferred<Response>()
  services.enqueue(MATCHES_PATH, oldResponse.promise)
  await user.click(screen.getByRole('button', { name: text.recommendations.generate }))
  expect((screen.getByLabelText(text.recommendations.maxResults) as HTMLSelectElement).disabled).toBe(true)
  expect((screen.getByRole('checkbox') as HTMLInputElement).disabled).toBe(true)
  const form = screen.getByRole('button', { name: text.recommendations.generating }).closest('form')!
  // Adversarial submit event: bypasses the disabled submit button, not production callbacks.
  fireEvent.submit(form)
  expect(services.requestsFor(MATCHES_PATH)).toHaveLength(1)
  await backToJobs(workflow)
  await search(workflow, 'J2', 'J2b')
  await openMatches(workflow)
  await settle(oldResponse, jsonResponse(recommendationResponse()))
  expect(screen.queryByRole('heading', { name: 'R1 for J1' })).toBeNull()
  expect(screen.queryByText(text.recommendations.success)).toBeNull()
  expect((screen.getByLabelText(text.recommendations.maxResults) as HTMLSelectElement).value).toBe('2')
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
})

it('locks duplicate search submissions and ignores old loading cleanup while a newer request is pending', async () => {
  const workflow = await openJobs()
  const { user, text, services } = workflow
  const oldResponse = deferred<Response>()
  services.enqueue(JOBS_PATH, oldResponse.promise)
  const form = screen.getByRole('button', { name: text.jobSearch.search }).closest('form')!
  // Adversarial same-tick submissions exercise the synchronous lock beyond disabled UI.
  act(() => { fireEvent.submit(form); fireEvent.submit(form) })
  await waitFor(() => expect(services.requestsFor(JOBS_PATH)).toHaveLength(1))
  expect((screen.getByLabelText(text.jobSearch.location) as HTMLInputElement).disabled).toBe(true)
  expect((screen.getByLabelText(text.jobSearch.resultsPerRole) as HTMLInputElement).disabled).toBe(true)
  expect((screen.getByLabelText(`${text.jobSearch.role} 1`) as HTMLInputElement).disabled).toBe(false)
  expect(screen.getByLabelText(`${text.jobSearch.role} 1`).closest('fieldset')?.disabled).toBe(true)
  await user.dblClick(screen.getByRole('button', { name: text.jobSearch.searching }))
  expect(services.requestsFor(JOBS_PATH)).toHaveLength(1)
  await leaveAndReturn(workflow)
  const currentResponse = deferred<Response>()
  services.enqueue(JOBS_PATH, currentResponse.promise)
  await user.click(screen.getByRole('button', { name: text.jobSearch.search }))
  await settle(oldResponse, jsonResponse(jobResponse('STALE')))
  expect(screen.getByRole('button', { name: text.jobSearch.searching }).hasAttribute('disabled')).toBe(true)
  expect(screen.queryByRole('heading', { name: 'STALE Python developer' })).toBeNull()
  await settle(currentResponse, jsonResponse(jobResponse('J2')))
  await screen.findByRole('heading', { name: 'J2 Python developer' })
  expect(screen.getByRole('button', { name: text.jobSearch.search }).hasAttribute('disabled')).toBe(false)
  expect(services.requestsFor(JOBS_PATH)).toHaveLength(2)
})

for (const language of ['en', 'zh-CN'] as const) {
  it.each(['network', 'invalid', 'unavailable'] as const)(`renders the expected ${language} search error for %s without losing jobs`, async (failure) => {
    const workflow = await openJobs(language)
    const { user, text, services } = workflow
    await search(workflow, 'J1')
    const response = deferred<Response>()
    services.enqueue(JOBS_PATH, response.promise)
    await user.click(screen.getByRole('button', { name: text.jobSearch.search }))
    await settle(response, failure === 'network' ? new TypeError('Synthetic network failure') : jsonResponse({}, failure === 'invalid' ? 422 : 503))
    await screen.findByText(text.jobSearch.errors[failure === 'network' ? 'generic' : failure])
    expect(screen.getByRole('heading', { name: 'J1 Python developer' })).toBeDefined()
    expect(services.requestsFor(JOBS_PATH)).toHaveLength(2)
  })

  it(`renders the expected ${language} recommendation error and re-enables controls`, async () => {
    const workflow = await openJobs(language)
    const { user, text, services } = workflow
    await search(workflow, 'J1')
    await openMatches(workflow)
    services.enqueue(MATCHES_PATH, jsonResponse({}, 503))
    await user.click(screen.getByRole('button', { name: text.recommendations.generate }))
    await screen.findByText(text.recommendations.errors.unavailable)
    expect(screen.getByRole('button', { name: text.recommendations.generate }).hasAttribute('disabled')).toBe(false)
    expect((screen.getByLabelText(text.recommendations.maxResults) as HTMLSelectElement).disabled).toBe(false)
    expect(services.requestsFor(MATCHES_PATH)).toHaveLength(1)
  })
}

it('accepts a pending search completion after SIGNED_IN reconfirms the exact same session', async () => {
  const workflow = await openJobs()
  const { services, user, text } = workflow
  await search(workflow, 'J1')
  const response = deferred<Response>()
  services.enqueue(JOBS_PATH, response.promise)
  await user.click(screen.getByRole('button', { name: text.jobSearch.search }))
  await waitFor(() => expect(services.requestsFor(JOBS_PATH)).toHaveLength(2))
  expect(screen.getByRole('button', { name: text.jobSearch.searching }).hasAttribute('disabled')).toBe(true)

  const { data: { session } } = await services.auth.getSession()
  expect(session).not.toBeNull()
  // SDK boundary injection models reconfirmation, with no credentials or session metadata changed.
  act(() => services.emit('SIGNED_IN', session))
  expect(screen.getByRole('heading', { name: 'J1 Python developer' })).toBeDefined()

  await settle(response, jsonResponse(jobResponse('J2')))
  expect(services.requestsFor(JOBS_PATH)).toHaveLength(2)
  expect(screen.queryByRole('heading', { name: 'J2 Python developer' })).not.toBeNull()
  expect(screen.queryByRole('heading', { name: 'J1 Python developer' })).toBeNull()
  expect(screen.queryByText(text.jobSearch.errors.generic)).toBeNull()
})

it('preserves a pending search through an equivalent distinct-object session reconfirmation', async () => {
  const workflow = await openJobs()
  await search(workflow, 'J1')
  const response = deferred<Response>()
  workflow.services.enqueue(JOBS_PATH, response.promise)
  await workflow.user.click(screen.getByRole('button', { name: workflow.text.jobSearch.search }))
  const { data: { session } } = await workflow.services.auth.getSession()
  act(() => workflow.services.emit('SIGNED_IN', { ...session!, user: { ...session!.user } }))
  expect(screen.getByRole('button', { name: workflow.text.jobSearch.searching }).hasAttribute('disabled')).toBe(true)
  await settle(response, jsonResponse(jobResponse('J2')))
  expect(screen.getByRole('heading', { name: 'J2 Python developer' })).toBeDefined()
  expect(workflow.services.requestsFor(JOBS_PATH)).toHaveLength(2)
})

it('preserves pending recommendation generation and its settings across unchanged-session reconfirmation', async () => {
  const workflow = await openJobs()
  const { services, user, text } = workflow
  await search(workflow, 'J1', 'J1b')
  await openMatches(workflow)
  await user.selectOptions(screen.getByLabelText(text.recommendations.maxResults), '1')
  await user.click(screen.getByRole('checkbox'))
  const response = deferred<Response>()
  services.enqueue(MATCHES_PATH, response.promise)
  await user.click(screen.getByRole('button', { name: text.recommendations.generate }))
  const { data: { session } } = await services.auth.getSession()
  act(() => services.emit('SIGNED_IN', { ...session!, user: { ...session!.user } }))
  expect(screen.getByRole('button', { name: text.recommendations.generating }).hasAttribute('disabled')).toBe(true)
  await settle(response, jsonResponse(recommendationResponse()))
  expect(screen.getByRole('heading', { name: 'R1 for J1' })).toBeDefined()
  expect((screen.getByLabelText(text.recommendations.maxResults) as HTMLSelectElement).value).toBe('1')
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true)
  expect(services.requestsFor(MATCHES_PATH)).toHaveLength(1)
})

it('preserves a pending profile extraction across unchanged-session reconfirmation', async () => {
  const services = installWorkflowServices()
  const response = deferred<Response>()
  services.enqueue('/api/v1/profile/extract', response.promise)
  const { default: App } = await import('./App')
  render(<StrictMode><App /></StrictMode>)
  const user = userEvent.setup()
  const text = UI_TEXT.en
  await user.type(await screen.findByLabelText(text.profile.information), 'Synthetic Python developer')
  await user.click(screen.getByRole('button', { name: text.profile.extract }))
  const { data: { session } } = await services.auth.getSession()
  act(() => services.emit('SIGNED_IN', { ...session!, user: { ...session!.user } }))
  await settle(response, jsonResponse(profileResponse))
  await screen.findByRole('button', { name: text.profileReview.confirm })
  expect(screen.getByText('Backend developer')).toBeDefined()
  expect(services.requestsFor('/api/v1/profile/extract')).toHaveLength(1)
})

it('preserves a pending search across token refresh and an immediate matching SIGNED_IN event', async () => {
  const workflow = await openJobs()
  await search(workflow, 'J1')
  const response = deferred<Response>()
  workflow.services.enqueue(JOBS_PATH, response.promise)
  await workflow.user.click(screen.getByRole('button', { name: workflow.text.jobSearch.search }))
  const refreshed = syntheticSession('A', 'refreshed')
  // Back-to-back SDK events, before React can commit the token update.
  act(() => {
    workflow.services.emit('TOKEN_REFRESHED', refreshed)
    workflow.services.emit('SIGNED_IN', { ...refreshed, user: { ...refreshed.user } })
  })
  expect(screen.getByRole('button', { name: workflow.text.jobSearch.searching }).hasAttribute('disabled')).toBe(true)
  await settle(response, jsonResponse(jobResponse('J2')))
  expect(screen.getByRole('heading', { name: 'J2 Python developer' })).toBeDefined()
  expect(workflow.services.requestsFor(JOBS_PATH)).toHaveLength(2)
})

it('conservatively rejects an old search after changed same-user credentials without SIGNED_OUT', async () => {
  const workflow = await openJobs()
  await search(workflow, 'J1')
  const response = deferred<Response>()
  workflow.services.enqueue(JOBS_PATH, response.promise)
  await workflow.user.click(screen.getByRole('button', { name: workflow.text.jobSearch.search }))
  // Changed credentials are ambiguous: this does not claim that inequality proves a new session.
  act(() => workflow.services.emit('SIGNED_IN', syntheticSession('A', 'different-credentials')))
  await settle(response, jsonResponse(jobResponse('OBSOLETE')))
  expect(screen.queryByRole('heading', { name: 'OBSOLETE Python developer' })).toBeNull()
  expect(screen.getByRole('button', { name: workflow.text.jobSearch.search }).hasAttribute('disabled')).toBe(false)
  await search(workflow, 'CURRENT')
  expect(workflow.services.requestsFor(JOBS_PATH)).toHaveLength(3)
})

it.each(['SIGNED_OUT', 'different-account', 'same-account-relogin'] as const)('ignores old search completion after %s', async (event) => {
  const workflow = await openJobs()
  await search(workflow, 'J1')
  const response = deferred<Response>()
  workflow.services.enqueue(JOBS_PATH, response.promise)
  await workflow.user.click(screen.getByRole('button', { name: workflow.text.jobSearch.search }))
  const signingOut = event !== 'different-account'
  act(() => workflow.services.emit(signingOut ? 'SIGNED_OUT' : 'SIGNED_IN', signingOut ? null : syntheticSession('B')))
  if (signingOut) await screen.findByLabelText(workflow.text.auth.email)
  else await screen.findByText('component-b@example.invalid')
  if (event === 'same-account-relogin') {
    const { user, text } = workflow
    await user.type(screen.getByLabelText(text.auth.email), 'component@example.invalid')
    await user.click(screen.getByRole('button', { name: text.auth.sendCode }))
    await user.type(await screen.findByLabelText(text.auth.code), '123456')
    await user.click(screen.getByRole('button', { name: text.auth.verify }))
    await screen.findByRole('button', { name: text.profile.extract })
    expect(screen.queryByRole('button', { name: text.profileReview.confirm })).toBeNull()
  }
  await settle(response, jsonResponse(jobResponse('OBSOLETE')))
  expect(screen.queryByRole('heading', { name: 'OBSOLETE Python developer' })).toBeNull()
  expect(screen.queryByRole('heading', { name: 'J1 Python developer' })).toBeNull()
  expect(workflow.services.requestsFor(JOBS_PATH)).toHaveLength(2)
})

it('uses a credential snapshot even if the SDK session object is mutated before SIGNED_IN', async () => {
  const workflow = await openJobs()
  await search(workflow, 'J1')
  const response = deferred<Response>()
  workflow.services.enqueue(JOBS_PATH, response.promise)
  await workflow.user.click(screen.getByRole('button', { name: workflow.text.jobSearch.search }))
  const { data: { session } } = await workflow.services.auth.getSession()
  // Adversarial SDK object mutation must not erase the previously accepted credential snapshot.
  session!.access_token = 'synthetic-mutated-credentials'
  act(() => workflow.services.emit('SIGNED_IN', session))
  await settle(response, jsonResponse(jobResponse('OBSOLETE')))
  expect(screen.queryByRole('heading', { name: 'OBSOLETE Python developer' })).toBeNull()
  expect(screen.getByRole('button', { name: workflow.text.jobSearch.search }).hasAttribute('disabled')).toBe(false)
})

function profileWithRole(role: string) {
  return { ...profileResponse, profile: { ...profileResponse.profile, target_roles: [role] } }
}

async function openProfile() {
  const services = installWorkflowServices()
  const { default: App } = await import('./App')
  render(<StrictMode><App /></StrictMode>)
  const user = userEvent.setup()
  const text = UI_TEXT.en
  await screen.findByLabelText(text.profile.information)
  return { services, user, text }
}

async function startExtraction(workflow: Workflow, role: string) {
  const response = deferred<Response>()
  workflow.services.enqueue('/api/v1/profile/extract', response.promise)
  await workflow.user.type(screen.getByLabelText(workflow.text.profile.information), role)
  await workflow.user.click(screen.getByRole('button', { name: workflow.text.profile.extract }))
  return response
}

it('does not restore profile data after extraction finishes following sign-out', async () => {
  const workflow = await openProfile()
  const response = await startExtraction(workflow, 'Obsolete account A profile')
  await waitFor(() => expect(workflow.services.requestsFor('/api/v1/profile/extract')).toHaveLength(1))
  act(() => workflow.services.emit('SIGNED_OUT', null))
  await screen.findByLabelText(workflow.text.auth.email)
  await settle(response, jsonResponse(profileWithRole('OBSOLETE A ROLE')))
  expect(screen.getByLabelText(workflow.text.auth.email)).toBeDefined()
  expect(screen.queryByText('OBSOLETE A ROLE')).toBeNull()
  expect(screen.queryByRole('button', { name: workflow.text.profileReview.confirm })).toBeNull()
  expect((await workflow.services.auth.getSession()).data.session === null).toBe(true)
})

it.each(['B', 'A-relogin'] as const)('keeps the new %s profile when previous-account extraction completes late', async (next) => {
  const workflow = await openProfile()
  const { services, user, text } = workflow
  const old = await startExtraction(workflow, 'Obsolete account A profile')
  await waitFor(() => expect(services.requestsFor('/api/v1/profile/extract')).toHaveLength(1))
  if (next === 'B') {
    act(() => services.emit('SIGNED_IN', syntheticSession('B')))
    await screen.findByText('component-b@example.invalid')
  } else {
    act(() => services.emit('SIGNED_OUT', null))
    await user.type(await screen.findByLabelText(text.auth.email), 'component@example.invalid')
    await user.click(screen.getByRole('button', { name: text.auth.sendCode }))
    await user.type(await screen.findByLabelText(text.auth.code), '123456')
    await user.click(screen.getByRole('button', { name: text.auth.verify }))
  }
  await screen.findByLabelText(text.profile.information)
  expect(screen.queryByRole('button', { name: text.profileReview.confirm })).toBeNull()
  const current = await startExtraction(workflow, 'New session profile')
  await settle(current, jsonResponse(profileWithRole('CURRENT SESSION ROLE')))
  await screen.findByText('CURRENT SESSION ROLE')
  await settle(old, jsonResponse(profileWithRole('OBSOLETE A ROLE')))
  expect(screen.getByText('CURRENT SESSION ROLE')).toBeDefined()
  expect(screen.queryByText('OBSOLETE A ROLE')).toBeNull()
  expect(screen.queryByText(text.profile.errors.generic)).toBeNull()
  expect(services.requestsFor('/api/v1/profile/extract')).toHaveLength(2)
})

it.each(['late-success', 'early-error'] as const)('supersedes an older profile through enabled navigation and ignores its %s', async (outcome) => {
  const workflow = await openJobs()
  const { user, text, services } = workflow
  await user.click(screen.getByRole('button', { name: text.navigation.backToProfile }))
  const old = await startExtraction(workflow, 'Old extraction')
  await waitFor(() => expect(services.requestsFor('/api/v1/profile/extract')).toHaveLength(2))
  // A previously confirmed profile keeps navigation enabled during re-extraction.
  const next = screen.getByRole('button', { name: text.navigation.nextToJobs })
  expect(next.hasAttribute('disabled')).toBe(false)
  await user.click(next)
  await user.click(screen.getByRole('button', { name: text.navigation.backToProfile }))
  const current = await startExtraction(workflow, 'New extraction')
  await waitFor(() => expect(services.requestsFor('/api/v1/profile/extract')).toHaveLength(3))
  if (outcome === 'early-error') {
    await settle(old, new TypeError('Synthetic obsolete extraction error'))
    expect(screen.getByRole('button', { name: text.profile.extracting }).hasAttribute('disabled')).toBe(true)
    expect(screen.queryByText(text.profile.errors.generic)).toBeNull()
    expect(screen.queryByText(text.profile.success)).toBeNull()
  }
  await settle(current, jsonResponse(profileWithRole('CURRENT PROFILE ROLE')))
  await screen.findByText('CURRENT PROFILE ROLE')
  if (outcome === 'late-success') await settle(old, jsonResponse(profileWithRole('OBSOLETE PROFILE ROLE')))
  expect(screen.getByText('CURRENT PROFILE ROLE')).toBeDefined()
  expect(screen.queryByText('OBSOLETE PROFILE ROLE')).toBeNull()
  expect(screen.queryByText(text.profile.errors.generic)).toBeNull()
  expect(screen.getByRole('button', { name: text.profile.extract }).hasAttribute('disabled')).toBe(false)
})

it('does not restore account A recommendations after account B has generated its own results', async () => {
  const workflow = await openJobs()
  const { services, user, text } = workflow
  await search(workflow, 'A-JOB')
  await openMatches(workflow)
  const old = deferred<Response>()
  services.enqueue(MATCHES_PATH, old.promise)
  await user.click(screen.getByRole('button', { name: text.recommendations.generate }))
  await waitFor(() => expect(services.requestsFor(MATCHES_PATH)).toHaveLength(1))
  act(() => services.emit('SIGNED_IN', syntheticSession('B')))
  await screen.findByText('component-b@example.invalid')
  await user.type(await screen.findByLabelText(text.profile.information), 'Synthetic account B profile')
  await user.click(screen.getByRole('button', { name: text.profile.extract }))
  await user.click(await screen.findByRole('button', { name: text.profileReview.confirm }))
  await user.click(screen.getByRole('button', { name: text.navigation.nextToJobs }))
  expect(screen.queryByRole('heading', { name: 'A-JOB Python developer' })).toBeNull()
  await search(workflow, 'B-JOB')
  await openMatches(workflow)
  services.enqueue(MATCHES_PATH, jsonResponse(recommendationResponse('B-JOB')))
  await user.click(screen.getByRole('button', { name: text.recommendations.generate }))
  await screen.findByRole('heading', { name: 'R1 for B-JOB' })
  await settle(old, jsonResponse(recommendationResponse('A-JOB')))
  expect(screen.getByRole('heading', { name: 'R1 for B-JOB' })).toBeDefined()
  expect(screen.queryByRole('heading', { name: 'R1 for A-JOB' })).toBeNull()
  expect(services.requestsFor(MATCHES_PATH)).toHaveLength(2)
})

it.each(['text', 'document'] as const)('blocks %s extraction initiated by A when the deferred SDK lookup resolves B', async (mode) => {
  const { services, user, text } = await openProfile()
  const path = mode === 'text' ? '/api/v1/profile/extract' : '/api/v1/profile/extract-document'
  if (mode === 'text') {
    await user.type(screen.getByLabelText(text.profile.information), 'OBSOLETE A ROLE')
  } else {
    await user.click(screen.getByRole('button', { name: text.profile.documentInput }))
    await user.upload(document.querySelector<HTMLInputElement>('#career-document')!,
      new File(['%PDF-1.4\nOBSOLETE A ROLE\n%%EOF'], 'career.pdf', { type: 'application/pdf' }))
  }
  const lookup = deferred<Awaited<ReturnType<typeof services.auth.getSession>>>()
  services.auth.getSession.mockReturnValueOnce(lookup.promise)
  const before = services.auth.getSession.mock.calls.length
  // If the protection regresses, the old payload would return an identifiable profile.
  services.enqueue(path, jsonResponse(profileWithRole('OBSOLETE A ROLE')))
  await user.click(screen.getByRole('button', { name: text.profile.extract }))
  expect(services.auth.getSession).toHaveBeenCalledTimes(before + 1)
  expect(services.requestsFor(path)).toHaveLength(0)
  act(() => services.emit('SIGNED_IN', syntheticSession('B')))
  await screen.findByText('component-b@example.invalid')
  await act(async () => {
    lookup.resolve({ data: { session: syntheticSession('B') }, error: null })
    await lookup.promise
  })
  expect(services.requestsFor(path)).toHaveLength(0)
  expect(screen.queryByText('OBSOLETE A ROLE')).toBeNull()
  expect(screen.queryByRole('button', { name: text.profileReview.confirm })).toBeNull()
  expect(screen.queryByText(text.profile.errors.expired)).toBeNull()
  expect((screen.getByLabelText(text.profile.information) as HTMLTextAreaElement).value).toBe('')
  expect(screen.getByRole('button', { name: text.profile.extract }).hasAttribute('disabled')).toBe(false)
})

it('preserves document file and options through the real profile form', async () => {
  const { services, user, text } = await openProfile()
  const path = '/api/v1/profile/extract-document'
  services.enqueue(path, jsonResponse(profileResponse))
  await user.click(screen.getByRole('button', { name: text.profile.documentInput }))
  const file = new File(['Synthetic PDF'], 'career.pdf', { type: 'application/pdf' })
  await user.upload(document.querySelector<HTMLInputElement>('#career-document')!, file)
  await user.type(screen.getByLabelText(text.profile.additionalPreferences), '  Synthetic preferences  ')
  await user.selectOptions(screen.getByLabelText(text.profile.extractionMethod), 'llm')
  await user.click(screen.getByRole('checkbox'))
  await user.click(screen.getByRole('button', { name: text.profile.extract }))
  await screen.findByRole('button', { name: text.profileReview.confirm })
  expect(services.requestsFor(path)).toHaveLength(1)
  const body = services.requestsFor(path)[0]!.body as FormData
  expect(body.get('document')).toBe(file)
  expect(body.get('document')).toMatchObject({ name: 'career.pdf', type: 'application/pdf', size: file.size })
  expect(screen.getByText('Backend developer')).toBeDefined()
  expect([...body.keys()]).toEqual(['document', 'extractor', 'output_language', 'additional_preferences', 'allow_image_recognition'])
  expect(body.get('extractor')).toBe('llm')
  expect(body.get('output_language')).toBe('en')
  expect(body.get('additional_preferences')).toBe('Synthetic preferences')
  expect(body.get('allow_image_recognition')).toBe('true')
})

it('VoiceRecorder forwards the initiating Supabase ID and rejects B before transcription fetch using synthetic media', async () => {
  const { services, user, text } = await openProfile()
  const transcribe = vi.spyOn(profileApi, 'transcribeVoiceRecording')
  const stopTrack = vi.fn()
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] }))
  vi.stubGlobal('navigator', Object.create(navigator, {
    mediaDevices: { value: { getUserMedia } },
  }))
  vi.stubGlobal('MediaRecorder', class extends EventTarget {
    static isTypeSupported = () => true
    state = 'inactive'
    mimeType = 'audio/webm'
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.dispatchEvent(Object.assign(new Event('dataavailable'), {
        data: new Blob(['Synthetic recording'], { type: this.mimeType }),
      }))
      this.dispatchEvent(new Event('stop'))
    }
  })
  // These URLs never refer to real media or external resources.
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic-test')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  await user.click(screen.getByRole('button', { name: text.profile.voiceInput }))
  await user.click(screen.getByRole('button', { name: text.profile.startRecording }))
  await user.click(await screen.findByRole('button', { name: text.profile.stopRecording }))
  const lookup = deferred<Awaited<ReturnType<typeof services.auth.getSession>>>()
  services.auth.getSession.mockReturnValueOnce(lookup.promise)
  await user.click(await screen.findByRole('button', { name: text.profile.transcribeVoice }))
  expect(transcribe).toHaveBeenCalledWith(syntheticSession('A').access_token, {
    recording: expect.any(Blob), filename: 'career-voice.webm', output_language: 'en',
  }, syntheticSession('A').user.id)
  await act(async () => {
    lookup.resolve({ data: { session: syntheticSession('B') }, error: null })
    await lookup.promise
  })
  await screen.findByText(text.profile.voiceErrors.expired)
  expect(services.requestsFor('/api/v1/profile/transcribe-voice')).toHaveLength(0)
  expect((screen.getByLabelText(text.profile.voiceTranscript) as HTMLTextAreaElement).value).toBe('')
  expect(getUserMedia).toHaveBeenCalledOnce()
  expect(stopTrack).toHaveBeenCalledOnce()
})

it('keeps the sidebar reopen control in the header flow beside the brand and language controls', async () => {
  const { services, user, text } = await openProfile()
  await user.click(within(document.querySelector('.app-sidebar') as HTMLElement).getByRole('button', { name: text.sidebar.hide }))
  const reopen = screen.getByRole('button', { name: text.sidebar.show })
  const header = reopen.closest('.app-header')!
  expect(header).not.toBeNull()
  expect(header.querySelector('.app-topbar-brand')?.textContent).toBe('CareerVoice AI')
  expect(header.querySelector('.language-toggle')).not.toBeNull()
  expect(header.querySelector('.account-menu')).not.toBeNull()
  await user.click(reopen)
  expect(screen.queryByRole('button', { name: text.sidebar.show })).toBeNull()
  expect(within(document.querySelector('.app-sidebar') as HTMLElement).getByRole('button', { name: text.sidebar.hide })).toBeDefined()
  expect(services.requestsFor(MATCHES_PATH)).toHaveLength(0)
})

it('localizes completed recommendation success on language changes without regenerating results', async () => {
  const workflow = await openJobs()
  await search(workflow, 'J1')
  await generateR1(workflow)
  await screen.findByText(UI_TEXT.en.recommendations.success)
  const requests = JSON.stringify(workflow.services.requestsFor(MATCHES_PATH))
  const score = document.querySelector('.recommendation-score')!.textContent
  await workflow.user.click(screen.getByRole('button', { name: '简体中文' }))
  expect(screen.getByText(UI_TEXT['zh-CN'].recommendations.success)).toBeDefined()
  expect(screen.queryByText(UI_TEXT.en.recommendations.success)).toBeNull()
  expect(screen.getByRole('heading', { name: 'R1 for J1' })).toBeDefined()
  expect(document.querySelector('.recommendation-score')!.textContent).toBe(score)
  expect((screen.getByLabelText(UI_TEXT['zh-CN'].recommendations.maxResults) as HTMLSelectElement).value).toBe('1')
  await workflow.user.click(screen.getByRole('button', { name: 'ENG' }))
  expect(screen.getByText(UI_TEXT.en.recommendations.success)).toBeDefined()
  expect(JSON.stringify(workflow.services.requestsFor(MATCHES_PATH))).toBe(requests)
})

it.each([401, 403, 422, 429, 503, 'network'] as const)('localizes the completed recommendation %s error without another request', async (failure) => {
  const workflow = await openJobs()
  await search(workflow, 'J1')
  await openMatches(workflow)
  const response = deferred<Response>()
  workflow.services.enqueue(MATCHES_PATH, response.promise)
  await workflow.user.click(screen.getByRole('button', { name: workflow.text.recommendations.generate }))
  const key = failure === 401 ? 'expired' : failure === 403 ? 'denied'
    : failure === 422 ? 'invalid' : failure === 429 ? 'quota'
      : failure === 503 ? 'unavailable' : 'generic'
  await settle(response, failure === 'network' ? new TypeError('Synthetic failure') : jsonResponse({}, failure))
  await screen.findByText(UI_TEXT.en.recommendations.errors[key])
  await workflow.user.click(screen.getByRole('button', { name: '简体中文' }))
  expect(screen.getByText(UI_TEXT['zh-CN'].recommendations.errors[key])).toBeDefined()
  expect(screen.queryByText(UI_TEXT.en.recommendations.errors[key])).toBeNull()
  expect((screen.getByRole('button', { name: UI_TEXT['zh-CN'].recommendations.generate }) as HTMLButtonElement).disabled).toBe(false)
  await workflow.user.click(screen.getByRole('button', { name: 'ENG' }))
  expect(screen.getByText(UI_TEXT.en.recommendations.errors[key])).toBeDefined()
  expect(workflow.services.requestsFor(MATCHES_PATH)).toHaveLength(1)
})

it.each(['success', 'error'] as const)('localizes recommendation loading and subsequent %s after a pending language switch', async (outcome) => {
  const workflow = await openJobs()
  await search(workflow, 'J1')
  await openMatches(workflow)
  const response = deferred<Response>()
  workflow.services.enqueue(MATCHES_PATH, response.promise)
  await workflow.user.click(screen.getByRole('button', { name: workflow.text.recommendations.generate }))
  await waitFor(() => expect(workflow.services.requestsFor(MATCHES_PATH)).toHaveLength(1))
  expect(screen.getByRole('button', { name: UI_TEXT.en.recommendations.generating })).toBeDefined()
  await workflow.user.click(screen.getByRole('button', { name: '简体中文' }))
  expect((screen.getByRole('button', { name: UI_TEXT['zh-CN'].recommendations.generating }) as HTMLButtonElement).disabled).toBe(true)
  await settle(response, outcome === 'success' ? jsonResponse(recommendationResponse()) : jsonResponse({}, 503))
  expect(screen.getByText(outcome === 'success'
    ? UI_TEXT['zh-CN'].recommendations.success : UI_TEXT['zh-CN'].recommendations.errors.unavailable)).toBeDefined()
  expect(screen.queryByText(outcome === 'success'
    ? UI_TEXT.en.recommendations.success : UI_TEXT.en.recommendations.errors.unavailable)).toBeNull()
  expect(workflow.services.requestsFor(MATCHES_PATH)).toHaveLength(1)
})

it('shows local Standard scores, skill gaps and uncertainty after a busy retry', async () => {
  const workflow = await openJobs()
  const { services, text, user } = workflow
  await search(workflow, 'J1')
  await openMatches(workflow)
  services.enqueue(MATCHES_PATH, jsonResponse({ detail: { code: 'local_recommendation_busy' } }, 503))
  await user.click(screen.getByRole('button', { name: text.recommendations.generate }))
  await screen.findByText(text.recommendations.errors.localBusy)
  const result = recommendationResponse()
  services.enqueue(MATCHES_PATH, jsonResponse({
    ...result,
    scoring_method: 'qwen',
    total_jobs_scored_with_llm: 1,
    recommendations: [{
      ...result.recommendations[0], scoring_method: 'qwen', match_score: 90,
      reasons: ['Required skills matched: Python'],
      missing_skills: ['SQL'],
      uncertainties: ['Work arrangement is unspecified.'],
    }],
  }))
  await user.click(screen.getByRole('button', { name: text.recommendations.generate }))
  const heading = await screen.findByRole('heading', { name: 'R1 for J1' })
  const card = within(heading.closest('article')!)
  expect(card.getByText(/90/)).toBeDefined()
  expect(card.getByText('Required skills matched: Python')).toBeDefined()
  expect(card.getByText('SQL')).toBeDefined()
  expect(card.getByText('Work arrangement is unspecified.')).toBeDefined()
  expect(card.getByText(new RegExp(text.recommendationResults.localQwen.replace(/[()]/g, '\\$&')))).toBeDefined()
  expect(services.requestsFor(MATCHES_PATH).map((request) => request.body)).toEqual([
    expect.objectContaining({ scorer: 'rules' }), expect.objectContaining({ scorer: 'rules' }),
  ])
})

it('distinguishes similar Qwen results by job ID, location and safe original link', async () => {
  const workflow = await openJobs()
  const { services, text, user } = workflow
  const searchResult = jobResponse('J1', 'J2')
  services.enqueue(JOBS_PATH, jsonResponse({
    ...searchResult,
    jobs: searchResult.jobs.map((job, index) => ({
      ...job, location: index ? 'Glenelg' : 'Adelaide',
      source_url: `https://example.invalid/listings/${job.job_id}`,
    })),
  }))
  await user.click(screen.getByRole('button', { name: text.jobSearch.search }))
  await screen.findByRole('heading', { name: 'J1 Python developer' })
  await openMatches(workflow)
  const result = recommendationResponse()
  services.enqueue(MATCHES_PATH, jsonResponse({
    ...result, scoring_method: 'qwen', total_recommendations_returned: 2,
    recommendations: ['J2', 'J1'].map((id) => ({
      ...result.recommendations[0], job_id: id, title: 'Bartender', scoring_method: 'qwen',
      match_score: 70, recommendation_level: 'good_match', uncertainties: ['Night-shift requirements are unverified.'],
    })),
  }))
  await user.click(screen.getByRole('button', { name: text.recommendations.generate }))
  await screen.findAllByRole('heading', { name: 'Bartender' })
  const cards = screen.getAllByRole('heading', { name: 'Bartender' }).map((heading) => within(heading.closest('article')!))
  for (const [index, location] of ['Glenelg', 'Adelaide'].entries()) {
    expect(cards[index].getByText(location)).toBeDefined()
    expect(cards[index].getByText(text.recommendationResults.potentialSuitability)).toBeDefined()
    expect(cards[index].getByText(text.recommendationResults.eligibilityUnverified)).toBeDefined()
    expect(cards[index].getByRole('link', { name: text.jobResults.viewListing }).getAttribute('href'))
      .toBe(`https://example.invalid/listings/J${2 - index}`)
  }
  await user.click(screen.getByRole('button', { name: '简体中文' }))
  expect(screen.getAllByText(UI_TEXT['zh-CN'].recommendationResults.eligibilityUnverified)).toHaveLength(2)
})
