import type {
  AuthChangeEvent,
  Session,
} from '@supabase/supabase-js'

export type SessionEventAction =
  | 'ignore'
  | 'update'
  | 'reset'

export function classifySessionEvent(
  event: AuthChangeEvent,
  session: Session | null,
  currentSession: Session | null,
): SessionEventAction {
  if (event === 'SIGNED_OUT') {
    return 'reset'
  }

  if (
    event !== 'SIGNED_IN'
    && event !== 'TOKEN_REFRESHED'
  ) {
    return 'ignore'
  }

  // AuthPanel is responsible for authorizing new users.
  // A Supabase session alone does not grant CareerVoice access.
  if (currentSession === null || session === null) {
    return 'ignore'
  }

  if (session.user.id !== currentSession.user.id) {
    return 'reset'
  }

  // Exact credentials identify a reconfirmation; changed credentials remain ambiguous.
  if (
    event === 'SIGNED_IN'
    && currentSession.access_token
    && currentSession.refresh_token
    && session.access_token === currentSession.access_token
    && session.refresh_token === currentSession.refresh_token
  ) {
    return 'ignore'
  }

  return 'update'
}