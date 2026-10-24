import { StrictMode } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { VoiceRecorder } from './VoiceRecorder'
import { ProfileInputPanel } from './ProfileInputPanel'
import { createRequestLifecycle } from '../request-lifecycle'
import { UI_TEXT } from '../i18n'
import { deferred, installWorkflowServices, jsonResponse, syntheticSession } from '../test/workflow-fixtures'

const text = UI_TEXT.en.profile
const path = '/api/v1/profile/transcribe-voice'
let constructFailure = false
let startFailure = false
let stopFailure = false
let recorders: SyntheticRecorder[]
let getUserMedia: ReturnType<typeof vi.fn<() => Promise<MediaStream>>>
let createUrl: ReturnType<typeof vi.fn<(blob: Blob | MediaSource) => string>>
let revokeUrl: ReturnType<typeof vi.fn<(url: string) => void>>

class SyntheticRecorder extends EventTarget {
  static isTypeSupported = () => true
  state = 'inactive'
  mimeType = 'audio/webm'
  start = vi.fn(() => {
    this.state = 'recording'
    if (startFailure) throw new Error('Synthetic start failure')
  })
  stop = vi.fn(() => {
    if (stopFailure) throw new Error('Synthetic stop failure')
    this.state = 'inactive'
    // Browser stop events are queued separately; tests deliver them explicitly.
  })
  constructor() {
    super()
    if (constructFailure) throw new Error('Synthetic construction failure')
    recorders.push(this)
  }
  data(value = 'Synthetic audio') {
    this.dispatchEvent(Object.assign(new Event('dataavailable'), {
      data: new Blob([value], { type: this.mimeType }),
    }))
  }
  finish() { this.dispatchEvent(new Event('stop')) }
}

function stream() {
  const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }]
  return { tracks, value: { getTracks: () => tracks } as unknown as MediaStream }
}

function session(account: 'A' | 'B' = 'A', token = '1') {
  return {
    supabaseSession: syntheticSession(account, token),
    user: { id: `app-${account}`, email: 'synthetic@example.invalid', enabled: true },
  }
}

function openRecorder() {
  const services = installWorkflowServices()
  const props = {
    session: session(), language: 'en' as const, transcript: '', disabled: false,
    onTranscriptChange: vi.fn(), onUsageChanged: vi.fn(),
  }
  const view = render(<StrictMode><VoiceRecorder {...props} /></StrictMode>)
  return { ...view, props, services }
}

function clickStart() { fireEvent.click(screen.getByRole('button', { name: text.startRecording })) }
async function record() {
  const acquired = stream()
  getUserMedia.mockResolvedValueOnce(acquired.value)
  clickStart()
  await screen.findByRole('button', { name: text.stopRecording })
  const recorder = recorders.at(-1)!
  act(() => recorder.data())
  fireEvent.click(screen.getByRole('button', { name: text.stopRecording }))
  act(() => recorder.finish())
  await screen.findByRole('button', { name: text.transcribeVoice })
  return { acquired, recorder }
}

async function startTranscription(workflow: ReturnType<typeof openRecorder>) {
  await record()
  workflow.props.onTranscriptChange.mockClear()
  const response = deferred<Response>()
  workflow.services.enqueue(path, response.promise)
  fireEvent.click(screen.getByRole('button', { name: text.transcribeVoice }))
  await waitFor(() => expect(workflow.services.requestsFor(path)).toHaveLength(1))
  return response
}

beforeEach(() => {
  constructFailure = startFailure = stopFailure = false
  recorders = []
  getUserMedia = vi.fn(async () => { throw new Error('Unexpected media request') })
  vi.stubGlobal('navigator', Object.create(navigator, { mediaDevices: { value: { getUserMedia } } }))
  vi.stubGlobal('MediaRecorder', SyntheticRecorder)
  createUrl = vi.fn(() => `blob:synthetic-${createUrl.mock.calls.length}`)
  revokeUrl = vi.fn()
  vi.spyOn(URL, 'createObjectURL').mockImplementation(createUrl)
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revokeUrl)
})

it('releases delayed permission streams after unmount without constructing a recorder or calling parents', async () => {
  const workflow = openRecorder()
  const permission = deferred<MediaStream>()
  getUserMedia.mockReturnValueOnce(permission.promise)
  clickStart()
  workflow.unmount()
  const acquired = stream()
  await act(async () => { permission.resolve(acquired.value); await permission.promise })
  expect(recorders).toHaveLength(0)
  for (const track of acquired.tracks) expect(track.stop).toHaveBeenCalledOnce()
  expect(workflow.props.onTranscriptChange).not.toHaveBeenCalled()
  expect(createUrl).not.toHaveBeenCalled()
})

it('releases delayed permission after the actual parent switches away from voice mode', async () => {
  installWorkflowServices()
  const permission = deferred<MediaStream>()
  getUserMedia.mockReturnValueOnce(permission.promise)
  render(<StrictMode><ProfileInputPanel session={session()} language="en"
    requests={createRequestLifecycle()} onProfileExtracted={vi.fn()} onUsageChanged={vi.fn()} /></StrictMode>)
  fireEvent.click(screen.getByRole('button', { name: text.voiceInput }))
  clickStart()
  fireEvent.click(screen.getByRole('button', { name: text.textInput }))
  const acquired = stream()
  await act(async () => { permission.resolve(acquired.value); await permission.promise })
  expect(recorders).toHaveLength(0)
  for (const track of acquired.tracks) expect(track.stop).toHaveBeenCalledOnce()
  expect(screen.getByLabelText(text.information)).toBeDefined()
})

it('locks same-tick start attempts while permission is pending and releases the lock on rejection', async () => {
  openRecorder()
  const permission = deferred<MediaStream>()
  getUserMedia.mockReturnValueOnce(permission.promise)
  const button = screen.getByRole('button', { name: text.startRecording })
  act(() => { fireEvent.click(button); fireEvent.click(button) })
  expect(getUserMedia).toHaveBeenCalledOnce()
  await act(async () => { permission.reject(new Error('Synthetic denial')); await permission.promise.catch(() => {}) })
  await screen.findByText(text.voiceErrors.microphone)
  expect((button as HTMLButtonElement).disabled).toBe(false)
  await record()
  expect(recorders).toHaveLength(1)
})

it.each(['construct', 'start'] as const)('releases all tracks on recorder %s failure and allows retry', async (failure) => {
  openRecorder()
  const acquired = stream()
  getUserMedia.mockResolvedValueOnce(acquired.value)
  constructFailure = failure === 'construct'
  startFailure = failure === 'start'
  clickStart()
  await screen.findByText(text.voiceErrors.microphone)
  for (const track of acquired.tracks) expect(track.stop).toHaveBeenCalledOnce()
  expect(createUrl).not.toHaveBeenCalled()
  constructFailure = startFailure = false
  await record()
})

it('keeps playback usable and releases streams and object URLs on replacement and unmount', async () => {
  const workflow = openRecorder()
  const first = await record()
  expect(first.recorder.start).toHaveBeenCalledOnce()
  for (const track of first.acquired.tracks) expect(track.stop).toHaveBeenCalledOnce()
  expect(createUrl.mock.calls[0]![0]).toMatchObject({ size: new Blob(['Synthetic audio']).size })
  const firstUrl = document.querySelector('audio')!.getAttribute('src')!
  expect(firstUrl).toMatch(/^blob:synthetic-/)
  expect(document.querySelector('audio')!.controls).toBe(true)
  await record()
  expect(revokeUrl).toHaveBeenCalledWith(firstUrl)
  const lastUrl = document.querySelector('audio')!.getAttribute('src')!
  workflow.unmount()
  expect(revokeUrl).toHaveBeenCalledWith(lastUrl)
  expect(revokeUrl).toHaveBeenCalledTimes(2)
})

it('stops active recording on cleanup and ignores queued data and stop events', async () => {
  const workflow = openRecorder()
  const acquired = stream()
  getUserMedia.mockResolvedValueOnce(acquired.value)
  clickStart()
  await screen.findByRole('button', { name: text.stopRecording })
  workflow.props.onTranscriptChange.mockClear()
  const recorder = recorders[0]!
  workflow.unmount()
  expect(recorder.stop).toHaveBeenCalledOnce()
  act(() => { recorder.data(); recorder.finish() })
  for (const track of acquired.tracks) expect(track.stop).toHaveBeenCalledOnce()
  expect(createUrl).not.toHaveBeenCalled()
  expect(workflow.props.onTranscriptChange).not.toHaveBeenCalled()
})

it('releases tracks even if recorder.stop throws during cleanup', async () => {
  const workflow = openRecorder()
  const acquired = stream()
  getUserMedia.mockResolvedValueOnce(acquired.value)
  clickStart()
  await screen.findByRole('button', { name: text.stopRecording })
  stopFailure = true
  workflow.unmount()
  for (const track of acquired.tracks) expect(track.stop).toHaveBeenCalledOnce()
})

it.each(['success', 'error'] as const)('suppresses delayed transcription %s after unmount', async (outcome) => {
  const workflow = openRecorder()
  const response = await startTranscription(workflow)
  workflow.unmount()
  await act(async () => {
    if (outcome === 'success') response.resolve(jsonResponse({ text: 'OBSOLETE' }))
    else response.reject(new TypeError('Synthetic obsolete error'))
    await response.promise.catch(() => {})
  })
  expect(workflow.props.onTranscriptChange).not.toHaveBeenCalled()
  expect(workflow.props.onUsageChanged).not.toHaveBeenCalled()
  expect(workflow.services.requestsFor(path)).toHaveLength(1)
})

it('locks duplicate transcription synchronously and delivers current success callbacks exactly once', async () => {
  const workflow = openRecorder()
  await record()
  workflow.props.onTranscriptChange.mockClear()
  const response = deferred<Response>()
  workflow.services.enqueue(path, response.promise)
  const button = screen.getByRole('button', { name: text.transcribeVoice })
  act(() => { fireEvent.click(button); fireEvent.click(button) })
  await waitFor(() => expect(workflow.services.requestsFor(path)).toHaveLength(1))
  await act(async () => { response.resolve(jsonResponse({ text: 'Current transcript' })); await response.promise })
  expect(workflow.props.onTranscriptChange).toHaveBeenCalledExactlyOnceWith('Current transcript')
  expect(workflow.props.onUsageChanged).toHaveBeenCalledOnce()
  expect((screen.getByRole('button', { name: text.transcribeVoice }) as HTMLButtonElement).disabled).toBe(false)
})

it('keeps current transcription valid across same-user token refresh', async () => {
  const workflow = openRecorder()
  const response = await startTranscription(workflow)
  workflow.rerender(<StrictMode><VoiceRecorder {...workflow.props} session={session('A', 'refreshed')} /></StrictMode>)
  await act(async () => { response.resolve(jsonResponse({ text: 'Refreshed success' })); await response.promise })
  expect(workflow.props.onTranscriptChange).toHaveBeenCalledExactlyOnceWith('Refreshed success')
  expect(workflow.props.onUsageChanged).toHaveBeenCalledOnce()
})

it('invalidates permission on account transition without disturbing the new recording', async () => {
  const workflow = openRecorder()
  const permission = deferred<MediaStream>()
  getUserMedia.mockReturnValueOnce(permission.promise)
  clickStart()
  workflow.rerender(<StrictMode><VoiceRecorder {...workflow.props} session={session('B')} /></StrictMode>)
  const current = await record()
  const obsolete = stream()
  await act(async () => { permission.resolve(obsolete.value); await permission.promise })
  for (const track of obsolete.tracks) expect(track.stop).toHaveBeenCalledOnce()
  expect(recorders).toHaveLength(1)
  expect(current.recorder.start).toHaveBeenCalledOnce()
  expect(createUrl).toHaveBeenCalledOnce()
})

it.each(['success', 'error'] as const)('ignores old-account transcription %s and preserves new-account loading and result', async (outcome) => {
  const workflow = openRecorder()
  const old = await startTranscription(workflow)
  workflow.services.emit('SIGNED_IN', syntheticSession('B'))
  workflow.rerender(<StrictMode><VoiceRecorder {...workflow.props} session={session('B')} /></StrictMode>)
  await record()
  workflow.props.onTranscriptChange.mockClear()
  const current = deferred<Response>()
  workflow.services.enqueue(path, current.promise)
  fireEvent.click(screen.getByRole('button', { name: text.transcribeVoice }))
  await waitFor(() => expect(workflow.services.requestsFor(path)).toHaveLength(2))
  await act(async () => {
    if (outcome === 'success') old.resolve(jsonResponse({ text: 'OBSOLETE A' }))
    else old.reject(new Error('Synthetic old failure'))
    await old.promise.catch(() => {})
  })
  expect(workflow.props.onTranscriptChange).not.toHaveBeenCalled()
  expect(workflow.props.onUsageChanged).not.toHaveBeenCalled()
  expect(screen.queryByRole('alert')).toBeNull()
  expect((screen.getByRole('button', { name: text.transcribingVoice }) as HTMLButtonElement).disabled).toBe(true)
  await act(async () => { current.resolve(jsonResponse({ text: 'Current B' })); await current.promise })
  expect(workflow.props.onTranscriptChange).toHaveBeenCalledExactlyOnceWith('Current B')
  expect(workflow.props.onUsageChanged).toHaveBeenCalledOnce()
})

it.each(['success', 'error'] as const)('suppresses delayed transcription %s after actual voice-mode exit and return', async (outcome) => {
  const services = installWorkflowServices()
  const usage = vi.fn()
  const response = deferred<Response>()
  services.enqueue(path, response.promise)
  render(<StrictMode><ProfileInputPanel session={session()} language="en"
    requests={createRequestLifecycle()} onProfileExtracted={vi.fn()} onUsageChanged={usage} /></StrictMode>)
  fireEvent.click(screen.getByRole('button', { name: text.voiceInput }))
  await record()
  fireEvent.click(screen.getByRole('button', { name: text.transcribeVoice }))
  await waitFor(() => expect(services.requestsFor(path)).toHaveLength(1))
  fireEvent.click(screen.getByRole('button', { name: text.textInput }))
  fireEvent.click(screen.getByRole('button', { name: text.voiceInput }))
  await act(async () => {
    if (outcome === 'success') response.resolve(jsonResponse({ text: 'Obsolete transcript' }))
    else response.reject(new Error('Obsolete error'))
    await response.promise.catch(() => {})
  })
  expect((screen.getByLabelText(text.voiceTranscript) as HTMLTextAreaElement).value).toBe('')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(usage).not.toHaveBeenCalled()
})

it('ignores old recorder events after starting a replacement recording', async () => {
  openRecorder()
  const first = await record()
  const current = stream()
  getUserMedia.mockResolvedValueOnce(current.value)
  clickStart()
  await screen.findByRole('button', { name: text.stopRecording })
  act(() => { first.recorder.data('Obsolete bytes'); first.recorder.finish() })
  expect(screen.getByRole('button', { name: text.stopRecording })).toBeDefined()
  expect(document.querySelector('audio')).toBeNull()
  expect(createUrl).toHaveBeenCalledOnce()
  for (const track of current.tracks) expect(track.stop).not.toHaveBeenCalled()
  const recorder = recorders.at(-1)!
  act(() => recorder.data('Current'))
  fireEvent.click(screen.getByRole('button', { name: text.stopRecording }))
  act(() => recorder.finish())
  expect(createUrl.mock.calls[1]![0]).toMatchObject({ size: new Blob(['Current']).size })
})

it('retains pending permission and active recording across same-user token refresh', async () => {
  const workflow = openRecorder()
  const permission = deferred<MediaStream>()
  getUserMedia.mockReturnValueOnce(permission.promise)
  clickStart()
  workflow.rerender(<StrictMode><VoiceRecorder {...workflow.props} session={session('A', 'refresh-1')} /></StrictMode>)
  const acquired = stream()
  await act(async () => { permission.resolve(acquired.value); await permission.promise })
  await screen.findByRole('button', { name: text.stopRecording })
  workflow.rerender(<StrictMode><VoiceRecorder {...workflow.props} session={session('A', 'refresh-2')} /></StrictMode>)
  expect(recorders).toHaveLength(1)
  expect(recorders[0]!.stop).not.toHaveBeenCalled()
  for (const track of acquired.tracks) expect(track.stop).not.toHaveBeenCalled()
  workflow.unmount()
  for (const track of acquired.tracks) expect(track.stop).toHaveBeenCalledOnce()
})

it('releases an active old-account recording and ignores its queued stop after account replacement', async () => {
  const workflow = openRecorder()
  const acquired = stream()
  getUserMedia.mockResolvedValueOnce(acquired.value)
  clickStart()
  await screen.findByRole('button', { name: text.stopRecording })
  const old = recorders[0]!
  workflow.rerender(<StrictMode><VoiceRecorder {...workflow.props} session={session('B')} /></StrictMode>)
  expect(old.stop).toHaveBeenCalledOnce()
  for (const track of acquired.tracks) expect(track.stop).toHaveBeenCalledOnce()
  act(() => { old.data(); old.finish() })
  expect(createUrl).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: text.startRecording })).toBeDefined()
})

it('shows a current transcription error, releases its lock and permits a successful retry', async () => {
  const workflow = openRecorder()
  const response = await startTranscription(workflow)
  await act(async () => { response.resolve(jsonResponse({}, 503)); await response.promise })
  await screen.findByText(text.voiceErrors.unavailable)
  expect(workflow.props.onUsageChanged).not.toHaveBeenCalled()
  workflow.services.enqueue(path, jsonResponse({ text: 'Retry success' }))
  fireEvent.click(screen.getByRole('button', { name: text.transcribeVoice }))
  await waitFor(() => expect(workflow.props.onTranscriptChange).toHaveBeenCalledExactlyOnceWith('Retry success'))
  expect(workflow.props.onUsageChanged).toHaveBeenCalledOnce()
  expect(workflow.services.requestsFor(path)).toHaveLength(2)
})

it('suppresses a transcription completion after real App navigation to jobs', async () => {
  const services = installWorkflowServices()
  const { default: App } = await import('../App')
  render(<StrictMode><App /></StrictMode>)
  fireEvent.change(await screen.findByLabelText(text.information), { target: { value: 'Synthetic career' } })
  fireEvent.click(screen.getByRole('button', { name: text.extract }))
  fireEvent.click(await screen.findByRole('button', { name: UI_TEXT.en.profileReview.confirm }))
  fireEvent.click(screen.getByRole('button', { name: text.voiceInput }))
  await record()
  const response = deferred<Response>()
  services.enqueue(path, response.promise)
  fireEvent.click(screen.getByRole('button', { name: text.transcribeVoice }))
  await waitFor(() => expect(services.requestsFor(path)).toHaveLength(1))
  fireEvent.click(screen.getByRole('button', { name: UI_TEXT.en.navigation.nextToJobs }))
  await screen.findByRole('button', { name: UI_TEXT.en.jobSearch.search })
  const usageCalls = services.requestsFor('/api/v1/usage').length
  await act(async () => { response.resolve(jsonResponse({ text: 'Obsolete after navigation' })); await response.promise })
  expect(services.requestsFor('/api/v1/usage')).toHaveLength(usageCalls)
  fireEvent.click(screen.getByRole('button', { name: UI_TEXT.en.navigation.backToProfile }))
  fireEvent.click(screen.getByRole('button', { name: text.voiceInput }))
  expect((screen.getByLabelText(text.voiceTranscript) as HTMLTextAreaElement).value).toBe('')
})
