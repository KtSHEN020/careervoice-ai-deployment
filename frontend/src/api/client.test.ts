import type { Session } from '@supabase/supabase-js'

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { getCurrentSession } from '../auth/session'
import { ApiError, apiRequest } from './client'
import { searchJobs, type JobSearchRequest } from './jobs'
import {
  generateRecommendations,
  type RecommendationRequest,
} from './recommendations'
import { getCurrentUser } from './me'
import { getDailyUsage } from './usage'

vi.mock('../auth/session', () => ({
  getCurrentSession: vi.fn(),
}))

function sessionWithToken(
  accessToken: string,
  userId = 'user-1',
): Session {
  return {
    access_token: accessToken,
    user: { id: userId },
  } as Session
}

function stubSuccessfulFetch() {
  const fetchMock = vi.fn<typeof fetch>().mockImplementation(
    async () =>
      new Response(
        JSON.stringify({ ok: true }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
          },
        },
      ),
  )

  vi.stubGlobal('fetch', fetchMock)

  return fetchMock
}

beforeEach(() => {
  vi.clearAllMocks()
})

const profile = {
  target_roles: ['developer'],
  skills: [],
  experience_level: null,
  preferred_locations: [],
  preferred_work_types: [],
  liked_areas: [],
  disliked_areas: [],
  hard_constraints: [],
  career_goals: [],
  notes: [],
}

const jobRequest: JobSearchRequest = {
  profile,
  roles: ['developer'],
  location: null,
  max_results_per_role: 5,
  source: 'adzuna',
  output_language: 'en',
}

const recommendationRequest: RecommendationRequest = {
  profile,
  jobs: [],
  scorer: 'rules',
  max_results: 5,
  exclude_rejected: false,
  output_language: 'en',
}

describe.each([
  {
    name: 'job search',
    path: '/api/v1/jobs/search',
    payload: jobRequest,
    send: (userId: string) => searchJobs('original-token', jobRequest, userId),
  },
  {
    name: 'recommendations',
    path: '/api/v1/recommendations',
    payload: recommendationRequest,
    send: (userId: string) =>
      generateRecommendations('original-token', recommendationRequest, userId),
  },
])('$name request identity protection', ({ path, payload, send }) => {
  it.each(['original-token', 'refreshed-token'])(
    'allows the initiating user with %s',
    async (token) => {
      const fetchMock = stubSuccessfulFetch()
      vi.mocked(getCurrentSession).mockResolvedValue(sessionWithToken(token))

      await send('user-1')

      expect(fetchMock).toHaveBeenCalledOnce()
      const [url, options] = fetchMock.mock.calls[0]!
      expect(String(url).endsWith(path)).toBe(true)
      expect(options?.method).toBe('POST')
      expect(new Headers(options?.headers).get('Authorization')).toBe(`Bearer ${token}`)
      expect(JSON.parse(options?.body as string)).toEqual(payload)
      expect(options).not.toHaveProperty('expectedUserId')
      expect(String(url)).not.toContain('user-1')
    },
  )

  it('rejects a different user before fetch', async () => {
    const fetchMock = stubSuccessfulFetch()
    vi.mocked(getCurrentSession).mockResolvedValue(
      sessionWithToken('other-token', 'user-2'),
    )

    await expect(send('user-1')).rejects.toMatchObject({ name: 'ApiError', status: 401 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a missing session before fetch', async () => {
    const fetchMock = stubSuccessfulFetch()
    vi.mocked(getCurrentSession).mockResolvedValue(null)

    await expect(send('user-1')).rejects.toMatchObject({ name: 'ApiError', status: 401 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([undefined, null, '', '   '])(
    'fails closed without an initiating identity (%s)',
    async (userId) => {
      const fetchMock = stubSuccessfulFetch()
      vi.mocked(getCurrentSession).mockResolvedValue(sessionWithToken('current-token'))

      // Exercise missing identity at runtime despite the required TypeScript argument.
      await expect(send(userId as string)).rejects.toMatchObject({ name: 'ApiError', status: 401 })
      expect(getCurrentSession).not.toHaveBeenCalled()
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it('rejects an identity change while session lookup is pending', async () => {
    const fetchMock = stubSuccessfulFetch()
    let resolveSession!: (session: Session) => void
    vi.mocked(getCurrentSession).mockReturnValue(new Promise((resolve) => {
      resolveSession = resolve
    }))
    const initiatingSession = sessionWithToken('original-token')

    const operation = send(initiatingSession.user.id)
    const rejection = expect(operation).rejects.toMatchObject({ name: 'ApiError', status: 401 })
    expect(fetchMock).not.toHaveBeenCalled()

    initiatingSession.user.id = 'user-2'
    resolveSession(initiatingSession)

    await rejection
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a resolved session without an identity', async () => {
    const fetchMock = stubSuccessfulFetch()
    vi.mocked(getCurrentSession).mockResolvedValue({ access_token: 'test-token' } as Session)

    await expect(send('user-1')).rejects.toMatchObject({ name: 'ApiError', status: 401 })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('unprotected API consumer compatibility', () => {
  it('preserves account and usage requests without an expected identity', async () => {
    const fetchMock = stubSuccessfulFetch()
    vi.mocked(getCurrentSession).mockResolvedValue(
      sessionWithToken('current-token', 'user-2'),
    )

    await getCurrentUser('old-token')
    await getDailyUsage('old-token')

    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const [, options] of fetchMock.mock.calls) {
      expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer current-token')
    }
  })

  it('preserves HTTP error handling', async () => {
    vi.mocked(getCurrentSession).mockResolvedValue(sessionWithToken('current-token'))
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(getDailyUsage('old-token')).rejects.toMatchObject({ name: 'ApiError', status: 503 })
    expect(fetchMock).toHaveBeenCalledOnce()
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('apiRequest authentication', () => {
  it('uses the current token instead of a stale token', async () => {
    const fetchMock = stubSuccessfulFetch()

    vi.mocked(getCurrentSession).mockResolvedValue(
      sessionWithToken('refreshed-token'),
    )

    await apiRequest('/api/v1/me', {
      accessToken: 'expired-token',
    })

    expect(fetchMock).toHaveBeenCalledOnce()

    const headers = new Headers(
      fetchMock.mock.calls[0]?.[1]?.headers,
    )

    expect(headers.get('Authorization')).toBe(
      'Bearer refreshed-token',
    )
  })

  it('retrieves the current token for every request', async () => {
    const fetchMock = stubSuccessfulFetch()

    vi.mocked(getCurrentSession)
      .mockResolvedValueOnce(
        sessionWithToken('first-token'),
      )
      .mockResolvedValueOnce(
        sessionWithToken('second-token'),
      )

    await apiRequest('/api/v1/usage', {
      accessToken: 'original-token',
    })

    await apiRequest('/api/v1/usage', {
      accessToken: 'original-token',
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)

    const firstHeaders = new Headers(
      fetchMock.mock.calls[0]?.[1]?.headers,
    )

    const secondHeaders = new Headers(
      fetchMock.mock.calls[1]?.[1]?.headers,
    )

    expect(firstHeaders.get('Authorization')).toBe(
      'Bearer first-token',
    )

    expect(secondHeaders.get('Authorization')).toBe(
      'Bearer second-token',
    )
  })

  it('rejects authenticated requests without a session', async () => {
    const fetchMock = stubSuccessfulFetch()

    vi.mocked(getCurrentSession).mockResolvedValue(null)

    await expect(
      apiRequest('/api/v1/usage', {
        accessToken: 'expired-token',
      }),
    ).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
    } satisfies Partial<ApiError>)

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('allows unauthenticated requests', async () => {
    const fetchMock = stubSuccessfulFetch()

    await apiRequest('/health')

    expect(getCurrentSession).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledOnce()

    const headers = new Headers(
      fetchMock.mock.calls[0]?.[1]?.headers,
    )

    expect(headers.has('Authorization')).toBe(false)
  })

  it('preserves multipart uploads without forcing Content-Type', async () => {
    const fetchMock = stubSuccessfulFetch()

    vi.mocked(getCurrentSession).mockResolvedValue(
      sessionWithToken('current-token'),
    )

    const formData = new FormData()
    formData.append('output_language', 'en')

    await apiRequest('/api/v1/profile/transcribe-voice', {
      method: 'POST',
      accessToken: 'old-token',
      body: formData,
    })

    const requestOptions = fetchMock.mock.calls[0]?.[1]
    const headers = new Headers(requestOptions?.headers)

    expect(requestOptions?.body).toBe(formData)
    expect(headers.has('Content-Type')).toBe(false)
    expect(headers.get('Authorization')).toBe(
      'Bearer current-token',
    )
  })
})
