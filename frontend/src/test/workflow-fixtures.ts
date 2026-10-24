import type { AuthChangeEvent, Session, SupabaseClient } from '@supabase/supabase-js'
import { vi } from 'vitest'
import type { JobSearchResponse, NormalizedJob } from '../api/jobs'
import type { ProfileExtractionResponse } from '../api/profile'
import type { RecommendationResponse } from '../api/recommendations'
import { getSupabaseClient } from '../auth/supabase'
import { API_BASE_URL } from '../config'

export const JOBS_PATH = '/api/v1/jobs/search'
export const MATCHES_PATH = '/api/v1/recommendations'

export function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

export const profileResponse: ProfileExtractionResponse = {
  extractor: 'rules',
  output_language: 'en',
  profile: {
    target_roles: ['Backend developer'], skills: ['Python'], experience_level: 'junior',
    preferred_locations: ['Adelaide'], preferred_work_types: ['hybrid'],
    liked_areas: [], disliked_areas: [], hard_constraints: [], career_goals: [], notes: [],
  },
}

function job(id: string): NormalizedJob {
  return {
    job_id: id, title: `${id} Python developer`, company: `${id} Test Company`,
    location: 'Adelaide', work_type: 'hybrid', seniority: 'junior',
    description: `${id} synthetic description`, required_skills: ['Python'],
    preferred_skills: [], responsibilities: ['Build test applications'], tags: [],
    source: 'adzuna', source_url: '', collected_at: '2026-10-17T00:00:00Z',
  }
}

export function jobResponse(...ids: string[]): JobSearchResponse {
  return {
    settings: { roles: ['Backend developer'], location: 'Adelaide', max_results_per_role: 5, source: 'adzuna' },
    jobs: ids.map(job), output_language: 'en',
  }
}

export function recommendationResponse(id = 'J1'): RecommendationResponse {
  return {
    settings: { scorer: 'rules', max_results: 1, exclude_rejected: true },
    recommendations: [{
      job_id: id, title: `R1 for ${id}`, company: 'Synthetic Recommendation Company',
      match_score: 90, recommendation_level: 'strong', reasons: [`R1 matches ${id}`],
      missing_skills: [], penalties: [], uncertainties: [], is_rejected_by_constraints: false,
      scoring_method: 'rules', score_breakdown: {}, matched_details: {},
    }],
    total_jobs_scored: 2, total_jobs_scored_with_llm: null, llm_candidate_limit: null,
    total_recommendations_returned: 1, scoring_method: 'rules', output_language: 'en',
  }
}

export function syntheticSession(account: 'A' | 'B', sessionId = '1'): Session {
  return {
    access_token: `synthetic-test-only-${account}-${sessionId}`, refresh_token: 'synthetic-component-test-only',
    token_type: 'bearer', expires_in: 3600,
    user: { id: `synthetic-user-${account}`, email: account === 'A' ? 'component@example.invalid' : 'component-b@example.invalid', app_metadata: {}, user_metadata: {}, aud: 'authenticated', created_at: '2026-10-17T00:00:00Z' },
  }
}

export function installWorkflowServices() {
  let session: Session | null = syntheticSession('A')
  const usersByToken = new Map([[session.access_token, { ...session.user }]])
  const subscribers = new Set<(event: AuthChangeEvent, session: Session | null) => void>()
  function emit(event: AuthChangeEvent, nextSession: Session | null) {
    session = nextSession
    if (nextSession) usersByToken.set(nextSession.access_token, { ...nextSession.user })
    for (const subscriber of [...subscribers]) subscriber(event, nextSession)
  }
  const auth = {
    getSession: vi.fn(async () => ({ data: { session }, error: null })),
    onAuthStateChange: vi.fn((callback: (event: AuthChangeEvent, session: Session | null) => void) => {
      subscribers.add(callback)
      return { data: { subscription: { unsubscribe: vi.fn(() => subscribers.delete(callback)) } } }
    }),
    signInWithOtp: vi.fn(async () => ({ error: null })),
    verifyOtp: vi.fn(async ({ email }: { email: string }) => {
      const account = email === 'component@example.invalid' ? 'A'
        : email === 'component-b@example.invalid' ? 'B' : null
      if (account === null) throw new Error('Unknown synthetic account.')
      const nextSession = syntheticSession(account, 'otp-login')
      emit('SIGNED_IN', nextSession)
      return { data: { session: nextSession }, error: null }
    }),
    signOut: vi.fn(async () => {
      emit('SIGNED_OUT', null)
      return { error: null }
    }),
  }
  vi.mocked(getSupabaseClient).mockReturnValue({ auth } as unknown as SupabaseClient)

  const failClosedFetch = globalThis.fetch
  if (!vi.isMockFunction(failClosedFetch)) throw new Error('Network guards must be installed first.')
  const routes = new Map<string, (init?: RequestInit) => Response | Promise<Response>>()
  const queues = new Map<string, Promise<Response>[]>()
  const requests: Array<{ path: string; method: string; body: unknown }> = []
  routes.set('GET /api/v1/me', (init) => {
    const authorization = new Headers(init?.headers).get('Authorization')
    const user = authorization?.startsWith('Bearer ')
      ? usersByToken.get(authorization.slice('Bearer '.length)) : undefined
    return user
      ? jsonResponse({ id: `synthetic-app-${user.id}`, email: user.email, enabled: true })
      : jsonResponse({}, 401)
  })
  routes.set('GET /api/v1/usage', () => jsonResponse({
    usage_date: '2026-10-17', daily_ai_unit_limit: 40, ai_units_used: 0, remaining_ai_units: 40,
    ai_quota_exempt: false, ai_profile_extractions: 0, voice_transcriptions: 0,
    document_recognitions: 0, ai_ranking_runs: 0, job_searches: 0,
  }))
  routes.set('POST /api/v1/profile/extract', () => jsonResponse(profileResponse))

  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    if (url.origin !== API_BASE_URL || url.search) return failClosedFetch(input, init)
    const key = `${method} ${url.pathname}`
    requests.push({ path: url.pathname, method, body: init?.body instanceof FormData ? init.body : init?.body ? JSON.parse(String(init.body)) : null })
    const queue = queues.get(key)
    if (queue?.length) return queue.shift()!
    const route = routes.get(key)
    return route ? route(init) : failClosedFetch(input, init)
  }))

  return {
    auth,
    emit,
    requestsFor: (path: string) => requests.filter((request) => request.path === path),
    enqueue(path: string, response: Response | Promise<Response>, method = 'POST') {
      const key = `${method} ${path}`
      const queue = queues.get(key) ?? []
      queue.push(Promise.resolve(response))
      queues.set(key, queue)
    },
  }
}
