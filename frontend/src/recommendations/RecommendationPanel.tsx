import {
  useEffect,
  useState,
  type FormEvent,
} from 'react'

import { ApiError } from '../api/client'
import type { RequestLifecycle, RequestTicket } from '../request-lifecycle'
import type {
  NormalizedJob,
} from '../api/jobs'
import type {
  CareerProfile,
} from '../api/profile'
import {
  generateRecommendations,
  type RecommendationResponse,
} from '../api/recommendations'
import type { CareerVoiceSession } from '../auth/careervoice-session'
import {
  UI_TEXT,
  type AppLanguage,
} from '../i18n'
import {
  MAX_RECOMMENDATIONS,
  type RecommendationDraft,
} from './recommendation-state'

interface RecommendationPanelProps {
  session: CareerVoiceSession
  profile: CareerProfile
  jobs: NormalizedJob[]
  language: AppLanguage
  requests: RequestLifecycle

  draft: RecommendationDraft
  setDraft: (
    updater: (
      current: RecommendationDraft,
    ) => RecommendationDraft,
  ) => void

  onComplete: (
    result: RecommendationResponse,
    ticket: RequestTicket,
  ) => void
  onInvalidated: () => void
}

type RecommendationErrorKey = keyof typeof UI_TEXT.en.recommendations.errors

function recommendationErrorKey(error: unknown): RecommendationErrorKey {
  if (error instanceof ApiError) {
    if (error.code === 'local_recommendation_busy') return 'localBusy'
    if (error.code === 'local_recommendation_timeout') return 'localTimeout'
    if (error.code === 'local_recommendation_invalid_response') return 'localInvalid'
    if (error.code === 'local_recommendation_unavailable') return 'localUnavailable'
    if (error.status === 401) return 'expired'
    if (error.status === 403) return 'denied'
    if (error.status === 422) return 'invalid'
    if (error.status === 429) return 'quota'
    if ([502, 503, 504].includes(error.status)) return 'unavailable'
  }
  return 'generic'
}

export function RecommendationPanel({
  session,
  profile,
  jobs,
  language,
  requests,
  draft,
  setDraft,
  onComplete,
  onInvalidated,
}: RecommendationPanelProps) {
  const text =
    UI_TEXT[language].recommendations

  const maximumAvailableRecommendations =
    Math.min(
      MAX_RECOMMENDATIONS,
      jobs.length,
    )

  const recommendationOptions =
    Array.from(
      {
        length:
          maximumAvailableRecommendations,
      },
      (_, index) => index + 1,
    )

  const [activeRequest, setActiveRequest] =
    useState<RequestTicket | null>(null)
  const isSubmitting = activeRequest?.isCurrent() === true
    && requests.isPending()

  useEffect(() => () => requests.invalidate(), [requests])

  const [errorKey, setErrorKey] =
    useState<RecommendationErrorKey | null>(null)

  const [succeeded, setSucceeded] =
    useState(false)

  function invalidateResult() {
    setErrorKey(null)
    setSucceeded(false)
    setActiveRequest(null)
    onInvalidated()
  }

  async function handleSubmit(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault()

    if (requests.isPending()) {
      return
    }

    setErrorKey(null)
    setSucceeded(false)
    onInvalidated()

    if (
      !Number.isInteger(draft.maxResults)
      || draft.maxResults < 1
      || draft.maxResults > MAX_RECOMMENDATIONS
      || draft.maxResults > jobs.length
    ) {
      setErrorKey('invalidResults')
      return
    }

    await requests.run(
      () => generateRecommendations(
        session.supabaseSession.access_token,
        {
          profile,
          jobs,
          scorer: draft.scorer,
          max_results:
            draft.maxResults,
          exclude_rejected:
            draft.excludeRejected,
          output_language:
            language,
        },
        session.supabaseSession.user.id,
      ),
      {
        onStart: setActiveRequest,
        onSuccess: (result, ticket) => {
          setDraft((current) => ticket.isCurrent() ? {
            scorer: result.settings.scorer,
            maxResults: result.settings.max_results,
            excludeRejected: result.settings.exclude_rejected,
          } : current)
          setSucceeded(true)
          onComplete(result, ticket)
        },
        onError: (error) => {
          setErrorKey(recommendationErrorKey(error))
        },
        onFinish: () => setActiveRequest(null),
      },
    )
  }

  return (
    <section className="recommendation-card">
      <p className="profile-kicker">
        {text.kicker}
      </p>

      <h2>
        {text.title}
      </h2>

      <p className="profile-copy">
        {text.description}
      </p>

      <form
        className="recommendation-form"
        onSubmit={handleSubmit}
      >
        <div className="recommendation-field">
          <label htmlFor="recommendation-scorer">
            {text.rankingMethod}
          </label>

          <select
            id="recommendation-scorer"
            value={draft.scorer}
            disabled={isSubmitting}
            onChange={(event) => {
              setDraft((current) => ({
                ...current,
                scorer:
                  event.target.value === 'llm'
                    ? 'llm'
                    : 'rules',
              }))

              invalidateResult()
            }}
          >
            <option value="rules">
              {text.standard}
            </option>

            <option value="llm">
              {text.aiAssisted}
            </option>
          </select>

          <p className="recommendation-help">
            {draft.scorer === 'llm'
              ? text.aiHelp
              : text.standardHelp}
          </p>
        </div>

        <div className="recommendation-field">
          <label htmlFor="recommendation-limit">
            {text.maxResults}
          </label>

          <select
            id="recommendation-limit"
            value={draft.maxResults}
            disabled={isSubmitting}
            onChange={(event) => {
                setDraft((current) => ({
                  ...current,
                  maxResults: Number(
                    event.target.value,
                  ),
                }))

                invalidateResult()
              }}
            >
              {recommendationOptions.map(
                (value) => (
                  <option
                    key={value}
                    value={value}
                  >
                    {value}
                  </option>
                ),
              )}
            </select>

          <p className="recommendation-help">
            {text.availableJobs}
            {': '}
            {jobs.length}
            {'. '}
            {text.maximumRecommendations}
            {': '}
            {maximumAvailableRecommendations}
            {'.'}
          </p>
        </div>

        <label className="recommendation-checkbox">
          <input
            type="checkbox"
            checked={
              draft.excludeRejected
            }
            disabled={isSubmitting}
            onChange={(event) => {
              setDraft((current) => ({
                ...current,
                excludeRejected:
                  event.target.checked,
              }))

              invalidateResult()
            }}
          />

          <span>
            <strong>
              {text.excludeRejected}
            </strong>

            <span className="recommendation-checkbox-help">
              {text.excludeRejectedHelp}
            </span>
          </span>
        </label>

        {succeeded && (
          <p className="profile-message profile-message-success">
            {text.success}
          </p>
        )}

        {errorKey !== null && (
          <p className="profile-message profile-message-error">
            {text.errors[errorKey]}
          </p>
        )}

        <button
          className="primary-button"
          type="submit"
          disabled={isSubmitting}
        >
          {isSubmitting
            ? text.generating
            : text.generate}
        </button>
      </form>
    </section>
  )
}
