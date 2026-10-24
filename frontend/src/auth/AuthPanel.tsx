import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react'

import type { Session } from '@supabase/supabase-js'

import { ApiError } from '../api/client'
import {
  UI_TEXT,
  type AppLanguage,
} from '../i18n'
import {
  requestEmailOtp,
  signOutCurrentSession,
  verifyEmailOtp,
} from './authentication'
import {
  resolveCareerVoiceSession,
  type CareerVoiceSession,
} from './careervoice-session'
import { getCurrentSession } from './session'
import { getSupabaseClient } from './supabase'

const OTP_RESEND_COOLDOWN_SECONDS = 60

interface AuthPanelProps {
  language: AppLanguage
  onSessionChange: (
    session: CareerVoiceSession | null,
  ) => void
}

type AuthStage =
  | 'checking'
  | 'email'
  | 'code'
  | 'denied'
  | 'unavailable'

type AuthError =
  | 'expired'
  | 'initialize'
  | 'sendCode'
  | 'verifyCode'
  | 'denied'
  | 'unavailable'
  | 'verifyAccount'
  | 'signOut'
  | null

function authorizationError(
  error: unknown,
): Exclude<
  AuthError,
  'initialize'
  | 'sendCode'
  | 'verifyCode'
  | 'signOut'
  | null
> {
  if (error instanceof ApiError) {
    if (error.status === 401) {
      return 'expired'
    }

    if (error.status === 403) {
      return 'denied'
    }

    if (error.status === 503) {
      return 'unavailable'
    }
  }

  return 'verifyAccount'
}

export function AuthPanel({
  language,
  onSessionChange,
}: AuthPanelProps) {
  const text = UI_TEXT[language].auth

  const [stage, setStage] =
    useState<AuthStage>('checking')

  const [email, setEmail] =
    useState('')

  const [code, setCode] =
    useState('')

  const [
    pendingSession,
    setPendingSession,
  ] = useState<Session | null>(null)

  const [
    isSubmitting,
    setIsSubmitting,
  ] = useState(false)

  const [
    error,
    setError,
  ] = useState<AuthError>(null)

  const [
    codeSent,
    setCodeSent,
  ] = useState(false)

  const [
    resendCooldown,
    setResendCooldown,
  ] = useState(0)

  const attemptVersion = useRef(0)
  const authorizingUserId = useRef<string | null>(null)
  const sessionEventVersion = useRef(0)
  const latestEventSession = useRef<Session | null>(null)

  const beginAttempt = useCallback(() => {
    const version = ++attemptVersion.current
    return () => attemptVersion.current === version
  }, [])

  function errorMessage(): string {
    if (error === null) {
      return ''
    }

    if (error === 'expired') {
      return text.errors.expired
    }

    if (error === 'initialize') {
      return text.errors.initialize
    }

    if (error === 'sendCode') {
      return text.errors.sendCode
    }

    if (error === 'verifyCode') {
      return text.errors.verifyCode
    }

    if (error === 'denied') {
      return text.errors.denied
    }

    if (error === 'unavailable') {
      return text.errors.unavailable
    }

    if (error === 'signOut') {
      return text.errors.signOut
    }

    return text.errors.verifyAccount
  }

  const authorizeSession = useCallback(
    async (
      supabaseSession: Session,
      isCurrent: () => boolean,
    ) => {
      if (!isCurrent()) return
      authorizingUserId.current = supabaseSession.user.id

      async function sessionIsCurrent() {
        if (!isCurrent()) return null
        const eventVersion = sessionEventVersion.current
        const resolvedSession = await getCurrentSession()
        if (!isCurrent()) return null
        const currentSession = sessionEventVersion.current === eventVersion
          ? resolvedSession : latestEventSession.current
        if (currentSession?.user.id === supabaseSession.user.id) return currentSession

        // A session lookup can itself finish after an account transition.
        attemptVersion.current += 1
        authorizingUserId.current = null
        setPendingSession(null)
        setIsSubmitting(false)
        setError(currentSession === null ? 'expired' : null)
        setStage('email')
        onSessionChange(null)
        return null
      }

      setPendingSession(
        supabaseSession,
      )

      setError(null)

      try {
        const careerVoiceSession =
          await resolveCareerVoiceSession(
            supabaseSession,
          )

        if (!await sessionIsCurrent() || !isCurrent()) return
        setPendingSession(null)

        onSessionChange(
          careerVoiceSession,
        )
      } catch (authorizationFailure) {
        const eventVersion = sessionEventVersion.current
        const currentSession = await sessionIsCurrent()
        if (!currentSession || !isCurrent()) return
        const latestSession = sessionEventVersion.current === eventVersion
          ? currentSession : latestEventSession.current
        if (latestSession === null || latestSession.user.id !== supabaseSession.user.id) return

        // The API client can refresh before fetch; a changed token makes this failure inconclusive.
        if (latestSession.access_token !== supabaseSession.access_token) {
          setPendingSession(latestSession)
          setError('verifyAccount')
          setStage('unavailable')
          onSessionChange(null)
          return
        }

        const nextError =
          authorizationError(
            authorizationFailure,
          )

        setError(nextError)

        if (nextError === 'expired') {
          try {
            await signOutCurrentSession()
          } catch {
            // The local session is already unusable.
            // Continue back to the login screen.
          }

          if (!isCurrent()) return
          setPendingSession(null)
          setStage('email')
          onSessionChange(null)
          return
        }

        if (nextError === 'denied') {
          setStage('denied')
          onSessionChange(null)
          return
        }

        setStage('unavailable')
        onSessionChange(null)
      }
    },
    [onSessionChange],
  )

  useEffect(() => {
    const isCurrent = beginAttempt()
    let unsubscribe = () => {}

    async function restoreSession() {
      try {
        const { data: { subscription } } = getSupabaseClient().auth.onAuthStateChange(
          (event, session) => {
            if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'SIGNED_OUT') {
              sessionEventVersion.current += 1
              latestEventSession.current = session
            }
            const accountChanged = (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED')
              && authorizingUserId.current !== null
              && session?.user.id !== authorizingUserId.current
            if (event !== 'SIGNED_OUT' && !accountChanged) return

            // Invalidate synchronously, before any older promise can resume.
            attemptVersion.current += 1
            authorizingUserId.current = null
            setPendingSession(null)
            setIsSubmitting(false)
            setEmail('')
            setCode('')
            setCodeSent(false)
            setResendCooldown(0)
            if (accountChanged) setError(null)
            setStage('email')
            onSessionChange(null)
          },
        )
        unsubscribe = () => subscription.unsubscribe()
        const session =
          await getCurrentSession()

        if (!isCurrent()) {
          return
        }

        setIsSubmitting(false)
        if (session === null) {
          setStage('email')
          onSessionChange(null)
          return
        }

        await authorizeSession(
          session,
          isCurrent,
        )
      } catch {
        if (!isCurrent()) {
          return
        }

        setError('initialize')
        setStage('email')
        onSessionChange(null)
      }
    }

    void restoreSession()

    return () => {
      attemptVersion.current += 1
      unsubscribe()
    }
  }, [
    authorizeSession,
    beginAttempt,
    onSessionChange,
  ])

  useEffect(() => {
    if (resendCooldown <= 0) {
      return
    }

    const timer = window.setTimeout(() => {
      setResendCooldown(
        (current) =>
          Math.max(0, current - 1),
      )
    }, 1000)

    return () => {
      window.clearTimeout(timer)
    }
  }, [resendCooldown])

  async function handleRequestCode(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault()

    const isCurrent = beginAttempt()
    setError(null)
    setCodeSent(false)

    const normalizedEmail =
      email.trim()

    if (!normalizedEmail) {
      setError('sendCode')
      return
    }

    setIsSubmitting(true)

    try {
      await requestEmailOtp(
        normalizedEmail,
      )

      if (!isCurrent()) return
      setEmail(normalizedEmail)
      setCode('')
      setCodeSent(true)
      setResendCooldown(
        OTP_RESEND_COOLDOWN_SECONDS,
      )
      setStage('code')
    } catch {
      if (isCurrent()) setError('sendCode')
    } finally {
      if (isCurrent()) setIsSubmitting(false)
    }
  }

  async function handleVerifyCode(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault()

    const isCurrent = beginAttempt()
    setError(null)

    const normalizedCode =
      code.trim()

    if (!normalizedCode) {
      setError('verifyCode')
      return
    }

    setIsSubmitting(true)

    try {
      const session =
        await verifyEmailOtp(
          email,
          normalizedCode,
        )

      await authorizeSession(
        session,
        isCurrent,
      )
    } catch {
      if (isCurrent()) setError('verifyCode')
    } finally {
      if (isCurrent()) setIsSubmitting(false)
    }
  }

  async function handleResendCode() {
    if (
      isSubmitting
      || resendCooldown > 0
    ) {
      return
    }

    const isCurrent = beginAttempt()
    setError(null)
    setCodeSent(false)
    setIsSubmitting(true)

    try {
      await requestEmailOtp(email)

      if (!isCurrent()) return
      setCode('')
      setCodeSent(true)

      setResendCooldown(
        OTP_RESEND_COOLDOWN_SECONDS,
      )
    } catch {
      if (isCurrent()) setError('sendCode')
    } finally {
      if (isCurrent()) setIsSubmitting(false)
    }
  }

  function handleDifferentEmail() {
    beginAttempt()
    setEmail('')
    setCode('')
    setCodeSent(false)
    setResendCooldown(0)
    setPendingSession(null)
    setError(null)
    setStage('email')
  }

  async function handleRetry() {
    const isCurrent = beginAttempt()
    setError(null)
    setIsSubmitting(true)

    try {
      let session =
        pendingSession

      if (session === null) {
        session =
          await getCurrentSession()
      }

      if (!isCurrent()) return
      if (session === null) {
        setStage('email')
        onSessionChange(null)
        return
      }

      await authorizeSession(
        session,
        isCurrent,
      )
    } catch {
      if (!isCurrent()) return
      setError('verifyAccount')
      setStage('unavailable')
    } finally {
      if (isCurrent()) setIsSubmitting(false)
    }
  }

  async function handleSignOut() {
    const isCurrent = beginAttempt()
    setError(null)
    setIsSubmitting(true)

    try {
      await signOutCurrentSession()

      if (!isCurrent()) return
      setPendingSession(null)
      setEmail('')
      setCode('')
      setCodeSent(false)
      setResendCooldown(0)
      setStage('email')

      onSessionChange(null)
    } catch {
      if (isCurrent()) setError('signOut')
    } finally {
      if (isCurrent()) setIsSubmitting(false)
    }
  }

  if (stage === 'checking') {
    return (
      <section className="auth-card">
        <p className="auth-status">
          {text.checking}
        </p>
      </section>
    )
  }

  if (stage === 'email') {
    return (
      <section className="auth-card">
        <p className="auth-kicker">
          {text.privateTesting}
        </p>

        <h2>
          {text.signInTitle}
        </h2>

        <p className="auth-copy">
          {text.approvedEmail}
        </p>

        <form
          className="auth-form"
          onSubmit={
            handleRequestCode
          }
        >
          <div className="auth-field">
            <label htmlFor="auth-email">
              {text.email}
            </label>

            <input
              id="auth-email"
              name="email"
              type="email"
              autoComplete="email"
              value={email}
              disabled={isSubmitting}
              onChange={(event) => {
                setEmail(
                  event.target.value,
                )
              }}
              required
            />
          </div>

          {error !== null && (
            <p className="auth-message auth-message-error">
              {errorMessage()}
            </p>
          )}

          <button
            className="primary-button"
            type="submit"
            disabled={isSubmitting}
          >
            {isSubmitting
              ? text.sending
              : text.sendCode}
          </button>
        </form>
      </section>
    )
  }

  if (stage === 'code') {
    return (
      <section className="auth-card">
        <p className="auth-kicker">
          {text.verification}
        </p>

        <h2>
          {text.enterCode}
        </h2>

        <p className="auth-copy">
          {text.codeSentTo}
          {' '}
          <strong>
            {email}
          </strong>
        </p>

        {codeSent && (
          <p className="auth-message auth-message-success">
            {text.codeSent}
          </p>
        )}

        <form
          className="auth-form"
          onSubmit={
            handleVerifyCode
          }
        >
          <div className="auth-field">
            <label htmlFor="auth-code">
              {text.code}
            </label>

            <input
              id="auth-code"
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              disabled={isSubmitting}
              onChange={(event) => {
                setCode(
                  event.target.value,
                )
              }}
              required
            />
          </div>

          {error !== null && (
            <p className="auth-message auth-message-error">
              {errorMessage()}
            </p>
          )}

          <button
            className="primary-button"
            type="submit"
            disabled={isSubmitting}
          >
            {isSubmitting
              ? text.verifying
              : text.verify}
          </button>
        </form>

        <div className="auth-resend-section">
          <div className="auth-resend-row">
            <span>
              {text.didntReceiveCode}
            </span>

            <button
              className="secondary-button"
              type="button"
              disabled={
                isSubmitting
                || resendCooldown > 0
              }
              onClick={() => {
                void handleResendCode()
              }}
            >
              {isSubmitting
                ? text.resending
                : text.resendCode}
            </button>
          </div>

          {resendCooldown > 0 && (
            <p className="auth-resend-note">
              {text.resendAvailableIn}
              {' '}
              {resendCooldown}
              {' '}
              {text.seconds}
            </p>
          )}

          <button
            className="secondary-button"
            type="button"
            disabled={isSubmitting}
            onClick={
              handleDifferentEmail
            }
          >
            {text.differentEmail}
          </button>
        </div>
      </section>
    )
  }

  if (stage === 'denied') {
    return (
      <section className="auth-card">
        <p className="auth-kicker">
          {text.accessUnavailable}
        </p>

        <h2>
          {text.accessNotEnabled}
        </h2>

        <p className="auth-message auth-message-error">
          {errorMessage()}
        </p>

        <button
          className="secondary-button"
          type="button"
          disabled={isSubmitting}
          onClick={() => {
            void handleSignOut()
          }}
        >
          {isSubmitting
            ? text.signingOut
            : text.signOut}
        </button>
      </section>
    )
  }

  return (
    <section className="auth-card">
      <p className="auth-kicker">
        {text.serviceUnavailable}
      </p>

      <h2>
        {text.verifyFailedTitle}
      </h2>

      {error !== null && (
        <p className="auth-message auth-message-error">
          {errorMessage()}
        </p>
      )}

      <div className="auth-actions">
        <button
          className="primary-button"
          type="button"
          disabled={isSubmitting}
          onClick={() => {
            void handleRetry()
          }}
        >
          {isSubmitting
            ? text.tryingAgain
            : text.tryAgain}
        </button>

        <button
          className="secondary-button"
          type="button"
          disabled={isSubmitting}
          onClick={() => {
            void handleSignOut()
          }}
        >
          {text.signOut}
        </button>
      </div>
    </section>
  )
}