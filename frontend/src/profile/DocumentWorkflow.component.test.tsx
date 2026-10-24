import { StrictMode } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import { UI_TEXT, type AppLanguage } from '../i18n'
import { deferred, installWorkflowServices, jsonResponse, profileResponse, syntheticSession } from '../test/workflow-fixtures'

const path = '/api/v1/profile/extract-document'
function profile(role: string) {
  return { ...profileResponse, profile: { ...profileResponse.profile, target_roles: [role] } }
}
async function openDocument(language: AppLanguage = 'en') {
  const services = installWorkflowServices()
  localStorage.setItem('careervoice-language', language)
  const { default: App } = await import('../App')
  render(<StrictMode><App /></StrictMode>)
  const user = userEvent.setup()
  const text = UI_TEXT[language]
  await user.click(await screen.findByRole('button', { name: text.profile.documentInput }))
  return { services, user, text }
}
type Workflow = Awaited<ReturnType<typeof openDocument>>
async function selectPdf({ user }: Workflow, name = 'synthetic.pdf', size?: number) {
  const file = new File([size === undefined ? '%PDF-1.4\nSynthetic test data\n%%EOF' : new Uint8Array(size)], name, { type: 'application/pdf' })
  await user.upload(document.querySelector<HTMLInputElement>('#career-document')!, file)
  return file
}
async function submit(workflow: Workflow) {
  const response = deferred<Response>()
  const before = workflow.services.requestsFor(path).length
  workflow.services.enqueue(path, response.promise)
  await workflow.user.click(screen.getByRole('button', { name: workflow.text.profile.extract }))
  await waitFor(() => expect(workflow.services.requestsFor(path)).toHaveLength(before + 1))
  return response
}
async function settle(response: ReturnType<typeof deferred<Response>>, value: Response) {
  await act(async () => { response.resolve(value); await response.promise })
}

it.each(['success', 'error'] as const)('ignores a delayed document %s after sign-out', async (outcome) => {
  const workflow = await openDocument()
  await selectPdf(workflow)
  const response = await submit(workflow)
  act(() => workflow.services.emit('SIGNED_OUT', null))
  await screen.findByLabelText(workflow.text.auth.email)
  await settle(response, outcome === 'success' ? jsonResponse(profile('OBSOLETE DOCUMENT A')) : jsonResponse({}, 422))
  expect(screen.getByLabelText(workflow.text.auth.email)).toBeDefined()
  expect(screen.queryByText('OBSOLETE DOCUMENT A')).toBeNull()
  expect(screen.queryByRole('button', { name: workflow.text.profileReview.confirm })).toBeNull()
  expect(screen.queryByText(workflow.text.profile.errors.documentInvalid)).toBeNull()
  expect(screen.queryByText(workflow.text.profile.success)).toBeNull()
})

it.each(['success', 'error'] as const)('ignores A document %s while B extraction remains pending', async (outcome) => {
  const workflow = await openDocument()
  const { services, user, text } = workflow
  await selectPdf(workflow, 'account-a.pdf')
  const old = await submit(workflow)
  act(() => services.emit('SIGNED_IN', syntheticSession('B')))
  await screen.findByText('component-b@example.invalid')
  await user.click(screen.getByRole('button', { name: text.profile.documentInput }))
  await selectPdf(workflow, 'account-b.pdf')
  const current = await submit(workflow)
  await settle(old, outcome === 'success' ? jsonResponse(profile('OBSOLETE DOCUMENT A')) : jsonResponse({}, 422))
  expect(screen.queryByText('OBSOLETE DOCUMENT A')).toBeNull()
  expect(screen.queryByText(text.profile.errors.documentInvalid)).toBeNull()
  expect(screen.queryByText(text.profile.success)).toBeNull()
  expect((screen.getByRole('button', { name: text.profile.extracting }) as HTMLButtonElement).disabled).toBe(true)
  await settle(current, jsonResponse(profile('CURRENT DOCUMENT B')))
  await screen.findByText('CURRENT DOCUMENT B')
  expect(screen.queryByText('OBSOLETE DOCUMENT A')).toBeNull()
  expect((screen.getByRole('button', { name: text.profile.extract }) as HTMLButtonElement).disabled).toBe(false)
})

for (const language of ['en', 'zh-CN'] as const) {
  it.each([422, 503] as const)(`shows the ${language} document error for %s and permits retry with the same PDF`, async (status) => {
    const workflow = await openDocument(language)
    const file = await selectPdf(workflow)
    const response = await submit(workflow)
    await settle(response, jsonResponse({}, status))
    await screen.findByText(workflow.text.profile.errors[status === 422 ? 'documentInvalid' : 'unavailable'])
    expect((screen.getByRole('button', { name: workflow.text.profile.extract }) as HTMLButtonElement).disabled).toBe(false)
    const retry = await submit(workflow)
    expect((workflow.services.requestsFor(path)[1]!.body as FormData).get('document')).toBe(file)
    await settle(retry, jsonResponse(profile('RETRIED DOCUMENT')))
    await screen.findByText('RETRIED DOCUMENT')
    expect(screen.queryByText(workflow.text.profile.errors.documentInvalid)).toBeNull()
    expect(screen.queryByText(workflow.text.profile.errors.unavailable)).toBeNull()
    expect(screen.getByRole('button', { name: workflow.text.profileReview.confirm })).toBeDefined()
  })
}

it('blocks an oversized PDF before dispatch and accepts a PDF at the 5 MiB limit', async () => {
  const workflow = await openDocument()
  await selectPdf(workflow, 'oversized.pdf', 5 * 1024 * 1024 + 1)
  await workflow.user.click(screen.getByRole('button', { name: workflow.text.profile.extract }))
  await screen.findByText(workflow.text.profile.errors.documentTooLarge)
  expect(workflow.services.requestsFor(path)).toHaveLength(0)
  await selectPdf(workflow, 'at-limit.pdf', 5 * 1024 * 1024)
  const current = await submit(workflow)
  await settle(current, jsonResponse(profile('AT LIMIT')))
  await screen.findByText('AT LIMIT')
})

it('preserves the picker extension filter and handles a missing document without dispatch', async () => {
  const workflow = await openDocument()
  const input = document.querySelector<HTMLInputElement>('#career-document')!
  expect(input.accept).toBe('.txt,.pdf,.docx')
  // user-event models the picker accept hint, not server-side file validation.
  await workflow.user.upload(input, new File(['Synthetic unsupported data'], 'unsupported.exe', { type: 'application/octet-stream' }))
  expect(input.files).toHaveLength(0)
  await workflow.user.click(screen.getByRole('button', { name: workflow.text.profile.extract }))
  await screen.findByText(workflow.text.profile.errors.documentMissing)
  expect(workflow.services.requestsFor(path)).toHaveLength(0)
})

it.each(['success', 'error'] as const)('suppresses obsolete document %s and loading cleanup after navigation and a newer request', async (outcome) => {
  const workflow = await openDocument()
  const { user, text } = workflow
  await selectPdf(workflow)
  await settle(await submit(workflow), jsonResponse(profile('CONFIRMED DOCUMENT')))
  await user.click(await screen.findByRole('button', { name: text.profileReview.confirm }))
  const old = await submit(workflow)
  await user.click(screen.getByRole('button', { name: text.navigation.nextToJobs }))
  await user.click(screen.getByRole('button', { name: text.navigation.backToProfile }))
  await user.click(screen.getByRole('button', { name: text.profile.documentInput }))
  await selectPdf(workflow, 'current.pdf')
  const current = await submit(workflow)
  await settle(old, outcome === 'success' ? jsonResponse(profile('OBSOLETE DOCUMENT')) : jsonResponse({}, 422))
  expect(screen.queryByText('OBSOLETE DOCUMENT')).toBeNull()
  expect(screen.queryByText(text.profile.errors.documentInvalid)).toBeNull()
  expect(screen.queryByText(text.profile.success)).toBeNull()
  expect((screen.getByRole('button', { name: text.profile.extracting }) as HTMLButtonElement).disabled).toBe(true)
  await settle(current, jsonResponse(profile('CURRENT DOCUMENT')))
  await screen.findByText('CURRENT DOCUMENT')
})
