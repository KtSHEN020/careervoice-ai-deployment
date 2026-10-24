import type { Session } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCurrentSession } from '../auth/session'
import {
  extractCareerProfile, extractCareerProfileFromDocument, transcribeVoiceRecording,
} from './profile'

vi.mock('../auth/session', () => ({ getCurrentSession: vi.fn() }))

const textRequest = {
  career_preference_text: 'Synthetic career preferences', extractor: 'llm', output_language: 'zh-CN',
} as const
const document = new File(['Synthetic document'], 'career.pdf', { type: 'application/pdf' })
const recording = new Blob(['Synthetic audio'], { type: 'audio/webm' })
const operations = [
  {
    name: 'text', path: '/api/v1/profile/extract',
    send: (id: string) => extractCareerProfile('old-token', textRequest, id),
    checkBody(body: BodyInit | null | undefined) {
      expect(JSON.parse(body as string)).toEqual(textRequest)
    },
  },
  {
    name: 'document', path: '/api/v1/profile/extract-document',
    send: (id: string) => extractCareerProfileFromDocument('old-token', {
      document, extractor: 'llm', output_language: 'zh-CN',
      additional_preferences: 'Synthetic preferences', allow_image_recognition: true,
    }, id),
    async checkBody(body: BodyInit | null | undefined) {
      expect(body).toBeInstanceOf(FormData)
      const form = body as FormData
      expect([...form.keys()]).toEqual([
        'document', 'extractor', 'output_language', 'additional_preferences', 'allow_image_recognition',
      ])
      const file = form.get('document') as File
      expect(file.name).toBe(document.name)
      expect(file.type).toBe(document.type)
      expect(await file.text()).toBe(await document.text())
      expect(form.get('extractor')).toBe('llm')
      expect(form.get('output_language')).toBe('zh-CN')
      expect(form.get('additional_preferences')).toBe('Synthetic preferences')
      expect(form.get('allow_image_recognition')).toBe('true')
    },
  },
  {
    name: 'voice', path: '/api/v1/profile/transcribe-voice',
    send: (id: string) => transcribeVoiceRecording('old-token', {
      recording, filename: 'career.webm', output_language: 'zh-CN',
    }, id),
    async checkBody(body: BodyInit | null | undefined) {
      expect(body).toBeInstanceOf(FormData)
      const form = body as FormData
      expect([...form.keys()]).toEqual(['recording', 'output_language'])
      const file = form.get('recording') as File
      expect(file.name).toBe('career.webm')
      expect(file.type).toBe(recording.type)
      expect(await file.text()).toBe(await recording.text())
      expect(form.get('output_language')).toBe('zh-CN')
    },
  },
]

function session(id = 'initiating-user', token = 'refreshed-token') {
  return { access_token: token, user: { id } } as Session
}

beforeEach(() => {
  vi.resetAllMocks()
  // Only explicitly expected requests may succeed; no fallback to a real network.
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected fetch') }))
})
afterEach(() => vi.unstubAllGlobals())

describe.each(operations)('$name initiating-user boundary', ({ path, send, checkBody, name }) => {
  it.each(['old-token', 'refreshed-token'])('allows the same user with %s and preserves the payload', async (token) => {
    vi.mocked(getCurrentSession).mockResolvedValue(session('initiating-user', token))
    vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 200 }))
    await send('initiating-user')
    expect(getCurrentSession).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledOnce()
    const [url, options] = vi.mocked(fetch).mock.calls[0]!
    expect(new URL(String(url)).pathname).toBe(path)
    expect(new URL(String(url)).search).toBe('')
    expect(String(url)).not.toContain('initiating-user')
    expect(options?.method).toBe('POST')
    expect(options).not.toHaveProperty('expectedUserId')
    const headers = new Headers(options?.headers)
    expect([...headers.keys()]).toEqual(name === 'text'
      ? ['accept', 'authorization', 'content-type'] : ['accept', 'authorization'])
    expect(headers.get('Authorization')).toBe(`Bearer ${token}`)
    await checkBody(options?.body)
  })

  it('rejects A-to-B while SDK session lookup is pending', async () => {
    let resolve!: (value: Session) => void
    vi.mocked(getCurrentSession).mockReturnValueOnce(new Promise((done) => { resolve = done }))
    const operation = send('initiating-user')
    const rejected = expect(operation).rejects.toMatchObject({ status: 401 })
    expect(getCurrentSession).toHaveBeenCalledOnce()
    expect(fetch).not.toHaveBeenCalled()
    resolve(session('different-user'))
    await rejected
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([null, { access_token: 'synthetic-token' } as Session])('rejects unavailable SDK identity (%s)', async (current) => {
    vi.mocked(getCurrentSession).mockResolvedValue(current)
    await expect(send('initiating-user')).rejects.toMatchObject({ status: 401 })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([undefined, null, '', '  ', 123, {}, false])('rejects invalid runtime initiating identity (%s)', async (id) => {
    vi.mocked(getCurrentSession).mockResolvedValue(session())
    await expect(send(id as string)).rejects.toMatchObject({ status: 401 })
    expect(getCurrentSession).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })
})
