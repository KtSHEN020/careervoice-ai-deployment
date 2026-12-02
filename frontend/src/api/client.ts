import { getCurrentSession } from '../auth/session'
import { API_BASE_URL } from '../config'

export class ApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly unresolvedMappings: string[]

  constructor(message: string, status: number, code?: string, unresolvedMappings: string[] = []) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.unresolvedMappings = unresolvedMappings
  }
}

export interface ApiRequestOptions extends RequestInit {
  accessToken?: string
  expectedUserId?: string | null
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const normalizedPath = path.startsWith('/')
    ? path
    : `/${path}`

  const {
    accessToken,
    expectedUserId,
    headers,
    ...requestInit
  } = options

  const requestHeaders = new Headers(headers)

  requestHeaders.set('Accept', 'application/json')

  if (expectedUserId !== undefined && !expectedUserId?.trim()) {
    throw new ApiError('The initiating identity is unavailable.', 401)
  }

  if (accessToken || expectedUserId !== undefined) {
    // React may hold an older token after Supabase refreshes
    // the session. Resolve the current token before sending
    // an authenticated API request.
    const currentSession = await getCurrentSession()

    if (currentSession === null) {
      throw new ApiError(
        'The authentication session is no longer available.',
        401,
      )
    }

    if (
      expectedUserId !== undefined
      && currentSession.user?.id !== expectedUserId
    ) {
      throw new ApiError('The authentication identity has changed.', 401)
    }

    requestHeaders.set(
      'Authorization',
      `Bearer ${currentSession.access_token}`,
    )
  }

  const response = await fetch(
    `${API_BASE_URL}${normalizedPath}`,
    {
      ...requestInit,
      headers: requestHeaders,
    },
  )

  if (!response.ok) {
    const payload = response.status === 422 || response.status >= 500
      ? await response.json().catch(() => null)
      : null
    throw new ApiError(
      `API request failed with status ${response.status}.`,
      response.status,
      typeof payload?.detail?.code === 'string' ? payload.detail.code : undefined,
      Array.isArray(payload?.detail?.unresolved_mappings)
        ? payload.detail.unresolved_mappings.filter((item: unknown) => typeof item === 'string')
        : [],
    )
  }

  return (await response.json()) as T
}
