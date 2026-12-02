import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'

import './App.css'

import type { Session } from '@supabase/supabase-js'

import type {
  CareerProfile,
  ProfileExtractionResponse,
} from './api/profile'
import { signOutCurrentSession } from './auth/authentication'
import { AuthPanel } from './auth/AuthPanel'
import type { CareerVoiceSession } from './auth/careervoice-session'
import {
  loadAppLanguage,
  saveAppLanguage,
  UI_TEXT,
  type AppLanguage,
} from './i18n'
import { LanguageToggle } from './LanguageToggle'
import { AppSidebar } from './layout/AppSidebar'
import { ProfileInputPanel } from './profile/ProfileInputPanel'
import { ProfileReviewPanel } from './profile/ProfileReviewPanel'
import type {
  JobSearchResponse,
} from './api/jobs'
import { JobSearchPanel } from './jobs/JobSearchPanel'
import {
  createJobSearchDraft,
  type JobSearchDraft,
} from './jobs/job-search-state'
import { JobResultsPanel } from './jobs/JobResultsPanel'
import type {
  RecommendationResponse,
} from './api/recommendations'
import { RecommendationPanel } from './recommendations/RecommendationPanel'
import {
  RecommendationResultsPanel,
} from './recommendations/RecommendationResultsPanel'
import {
  createRecommendationDraft,
  type RecommendationDraft,
} from './recommendations/recommendation-state'
import type { AppStep } from './navigation/app-step'
import { AppTopbar } from './layout/AppTopbar'
import { getSupabaseClient } from './auth/supabase'
import { createWorkflowLifecycle, type RequestTicket } from './request-lifecycle'

import {
  classifySessionEvent,
} from './auth/session-events'

function App() {
  const [requests] = useState(createWorkflowLifecycle)
  const currentSession = useRef<Session | null>(null)

  const invalidateWorkflow = useCallback(() => {
    requests.invalidateFrom('profile')
  }, [requests])

  useEffect(() => () => {
    requests.reset()
  }, [requests])

  const [language, setLanguage] =
    useState<AppLanguage>(
      loadAppLanguage,
    )

  const [
    careerVoiceSession,
    setCareerVoiceSession,
  ] = useState<CareerVoiceSession | null>(
    null,
  )

  const [
    extractedProfile,
    setExtractedProfile,
  ] =
    useState<ProfileExtractionResponse | null>(
      null,
    )

  const [
    profileConfirmed,
    setProfileConfirmed,
  ] = useState(false)

  const [
    jobSearchResult,
    setJobSearchResult,
  ] = useState<JobSearchResponse | null>(
    null,
  )

  const [
    jobSearchDraft,
    setJobSearchDraft,
  ] = useState<JobSearchDraft | null>(
    null,
  )

  const [
    recommendationResult,
    setRecommendationResult,
  ] =
    useState<RecommendationResponse | null>(
      null,
    )

  const [
    recommendationDraft,
    setRecommendationDraft,
  ] = useState<RecommendationDraft | null>(
    null,
  )

  const [
    usageRefreshKey,
    setUsageRefreshKey,
  ] = useState(0)

  const [signOutError, setSignOutError] =
    useState('')

  const [
    sidebarOpen,
    setSidebarOpen,
  ] = useState(true)

  const [
  activeStep,
  setActiveStep,
] = useState<AppStep>('profile')

  const text = UI_TEXT[language]
  const resetAuthenticatedWorkflow = useCallback(() => {
    requests.reset()
    currentSession.current = null
    setCareerVoiceSession(null)
    setExtractedProfile(null)
    setProfileConfirmed(false)
    setJobSearchResult(null)
    setJobSearchDraft(null)
    setRecommendationResult(null)
    setRecommendationDraft(null)
    setActiveStep('profile')
    setSidebarOpen(true)
    setSignOutError('')
  }, [requests])

  const currentUserId =
    careerVoiceSession?.supabaseSession.user.id ?? null

  useEffect(() => {
    // AuthPanel handles login and initial session restoration.
    // Subscribe here only after CareerVoice authorization succeeds.
    if (currentUserId === null) {
      return
    }

    const {
      data: { subscription },
    } = getSupabaseClient().auth.onAuthStateChange(
      (event, supabaseSession) => {
        const action = classifySessionEvent(
          event,
          supabaseSession,
          currentSession.current,
        )
        requests.handleSessionEvent(event, action)

        if (action === 'reset') {
          // Sign-out or a different Supabase identity.
          // Clear profile, jobs, recommendations, and login state.
          resetAuthenticatedWorkflow()
          return
        }

        if (
          action === 'update'
          && supabaseSession !== null
        ) {
          // Capture before React commits so back-to-back SDK events see the latest credentials.
          currentSession.current = { ...supabaseSession, user: { ...supabaseSession.user } }
          setCareerVoiceSession((current) => {
            if (
              current === null
              || current.supabaseSession.user.id
                !== supabaseSession.user.id
            ) {
              return current
            }

            if (
              event !== 'SIGNED_IN'
              && current.supabaseSession.access_token
              === supabaseSession.access_token
            ) {
              return current
            }

            return {
              ...current,
              supabaseSession,
            }
          })
        }
      },
    )

    return () => {
      subscription.unsubscribe()
    }
  }, [currentUserId, resetAuthenticatedWorkflow, requests])

  function handleSessionChange(
    session: CareerVoiceSession | null,
  ) {
    resetAuthenticatedWorkflow()
    setCareerVoiceSession(session)

    if (session !== null) {
      const supabaseSession = session.supabaseSession
      currentSession.current = { ...supabaseSession, user: { ...supabaseSession.user } }
      setSidebarOpen(true)
      setActiveStep('profile')
    }
  }

  function handleStepChange(nextStep: AppStep) {
    if (nextStep !== activeStep) {
      invalidateWorkflow()
      setActiveStep(nextStep)
    }
  }

  function handleLanguageChange(
    nextLanguage: AppLanguage,
  ) {
    setLanguage(nextLanguage)
    saveAppLanguage(nextLanguage)
    setSignOutError('')
  }

  function handleProfileExtracted(
    result: ProfileExtractionResponse,
    ticket: RequestTicket,
  ) {
    if (!ticket.isCurrent()) {
      return
    }
    requests.invalidateFrom('jobs')
    setExtractedProfile(result)
    setJobSearchDraft(
      createJobSearchDraft(result.profile),
    )
    setProfileConfirmed(false)
    setJobSearchResult(null)
    setRecommendationResult(null)
    setRecommendationDraft(null)
    setActiveStep('profile')

    setUsageRefreshKey(
      (current) => current + 1,
    )
  }

  function handleProfileChange(
    profile: CareerProfile,
  ) {
    invalidateWorkflow()
    setJobSearchDraft(
      createJobSearchDraft(profile),
    )
    setExtractedProfile(
      (current) => {
        if (current === null) {
          return null
        }

        return {
          ...current,
          profile,
        }
      },
    )

    setProfileConfirmed(false)
    setJobSearchResult(null)
    setRecommendationResult(null)
    setRecommendationDraft(null)
    setActiveStep('profile')
  }

  function handleJobSearchComplete(
    result: JobSearchResponse,
    ticket: RequestTicket,
  ) {
    if (!ticket.isCurrent()) {
      return
    }
    requests.invalidateFrom('recommendations')
    setJobSearchResult(result)
    setRecommendationResult(null)
    setRecommendationDraft(
      createRecommendationDraft(
        result.jobs.length,
      ),
    )

    setUsageRefreshKey(
      (current) => current + 1,
    )
  }

  function handleRecommendationComplete(
    result: RecommendationResponse,
    ticket: RequestTicket,
  ) {
    if (!ticket.isCurrent()) {
      return
    }
    setRecommendationResult(result)

    setUsageRefreshKey(
      (current) => current + 1,
    )
  }

  function handleProfileConfirm() {
    requests.profile.invalidate()
    setProfileConfirmed(true)
  }

  const unresolvedMappings = activeStep === 'jobs'
    ? jobSearchResult?.unresolved_mappings
    : activeStep === 'matches'
      ? recommendationResult?.unresolved_mappings
      : undefined

  async function handleSignOut() {
    await requests.signOut.run(signOutCurrentSession, {
      onStart: () => {
        invalidateWorkflow()
        setSignOutError('')
      },
      onSuccess: resetAuthenticatedWorkflow,
      onError: () => setSignOutError(text.app.signOutError),
    })
  }

  if (careerVoiceSession === null) {
    return (
      <main className="auth-page">
        <section className="auth-page-content">
          <LanguageToggle
            language={language}
            onChange={handleLanguageChange}
          />

          <h1 className="auth-page-title">
            CareerVoice AI
          </h1>

          <AuthPanel
            language={language}
            onSessionChange={
              handleSessionChange
            }
          />
        </section>
      </main>
    )
  }

  const canOpenJobs =
    extractedProfile !== null
    && profileConfirmed

  const canOpenMatches =
    jobSearchResult !== null
    && jobSearchResult.jobs.length > 0

  return (
    <main
      className={
        sidebarOpen
          ? 'authenticated-shell'
          : 'authenticated-shell authenticated-shell-sidebar-closed'
      }
    >
      <AppSidebar
        session={careerVoiceSession}
        language={language}
        usageRefreshKey={
          usageRefreshKey
        }
        isOpen={sidebarOpen}
        activeStep={activeStep}
        profileComplete={profileConfirmed}
        jobsComplete={
          jobSearchResult !== null
        }
        matchesComplete={
          recommendationResult !== null
        }
        canOpenJobs={canOpenJobs}
        canOpenMatches={canOpenMatches}
        onStepChange={handleStepChange}
        onClose={() => {
          setSidebarOpen(false)
        }}
      />

      {sidebarOpen && (
        <button
          className="sidebar-overlay"
          type="button"
          aria-label={text.sidebar.hide}
          onClick={() => {
            setSidebarOpen(false)
          }}
        />
      )}

      <section className="app-content">
        <div className="app-header">
          {!sidebarOpen && (
            <button
              className="sidebar-open-button"
              type="button"
              aria-label={text.sidebar.show}
              title={text.sidebar.show}
              onClick={() => {
                setSidebarOpen(true)
              }}
            >
              ☰
            </button>
          )}
          <AppTopbar
            session={careerVoiceSession}
            language={language}
            signOutError={signOutError}
            onLanguageChange={handleLanguageChange}
            onSignOut={() => {
              void handleSignOut()
            }}
          />
        </div>

        <div className="hero">
          <h1 className="sr-only">
            CareerVoice AI
          </h1>

          {!!unresolvedMappings?.length && (
            <p role="status">
              {text.app.unresolvedMappings} · {unresolvedMappings.join(' · ')}
            </p>
          )}

          {activeStep === 'profile' && (
            <>
              <ProfileInputPanel
                requests={requests.profile}
                session={careerVoiceSession}
                language={language}
                onProfileExtracted={
                  handleProfileExtracted
                }
                onUsageChanged={() => {
                  setUsageRefreshKey(
                    (current) => current + 1,
                  )
                }}
              />

              {extractedProfile !== null && (
                <ProfileReviewPanel
                  profile={
                    extractedProfile.profile
                  }
                  language={language}
                  confirmed={
                    profileConfirmed
                  }
                  onChange={
                    handleProfileChange
                  }
                  onConfirm={
                    handleProfileConfirm
                  }
                />
              )}

              <nav
                className="step-navigation step-navigation-next-only"
                aria-label={text.sidebar.navigation}
              >
                <button
                  className="primary-button step-navigation-button"
                  type="button"
                  disabled={!canOpenJobs}
                  onClick={() => {
                    handleStepChange('jobs')
                  }}
                >
                  {text.navigation.nextToJobs}
                </button>
              </nav>
            </>
          )}

          {activeStep === 'jobs'
            && canOpenJobs
            && extractedProfile !== null
            && jobSearchDraft !== null && (
            <>
              <JobSearchPanel
                requests={requests.jobs}
                session={careerVoiceSession}
                profile={extractedProfile.profile}
                language={language}
                draft={jobSearchDraft}
                setDraft={(updater) => {
                  setJobSearchDraft((current) => {
                    if (current === null) {
                      return null
                    }

                    return updater(current)
                  })
                }}
                onSearchComplete={
                  handleJobSearchComplete
                }
                onSearchInvalidated={() => {
                  requests.invalidateFrom('jobs')
                  setJobSearchResult(null)
                  setRecommendationResult(null)
                  setRecommendationDraft(null)
                }}
              />

              {jobSearchResult !== null && (
                <JobResultsPanel
                  jobs={jobSearchResult.jobs}
                  language={language}
                />
              )}

              <nav
                className="step-navigation"
                aria-label={text.sidebar.navigation}
              >
                <button
                  className="secondary-button step-navigation-button"
                  type="button"
                  onClick={() => {
                    handleStepChange('profile')
                  }}
                >
                  {text.navigation.backToProfile}
                </button>

                <button
                  className="primary-button step-navigation-button"
                  type="button"
                  disabled={!canOpenMatches}
                  onClick={() => {
                    handleStepChange('matches')
                  }}
                >
                  {text.navigation.nextToMatches}
                </button>
              </nav>
            </>
          )}

          {activeStep === 'matches'
            && canOpenMatches
            && extractedProfile !== null
            && jobSearchResult !== null
            && recommendationDraft !== null && (
            <>
              <RecommendationPanel
                requests={requests.recommendations}
                session={careerVoiceSession}
                profile={extractedProfile.profile}
                jobs={jobSearchResult.jobs}
                language={language}
                draft={recommendationDraft}
                setDraft={(updater) => {
                  setRecommendationDraft((current) => {
                    if (current === null) {
                      return null
                    }

                    return updater(current)
                  })
                }}
                onComplete={
                  handleRecommendationComplete
                }
                onInvalidated={() => {
                  requests.invalidateFrom('recommendations')
                  setRecommendationResult(null)
                }}
              />

              {recommendationResult !== null && (
                <RecommendationResultsPanel
                  result={recommendationResult}
                  jobs={jobSearchResult.jobs}
                  language={language}
                />
              )}

              <nav
                className="step-navigation"
                aria-label={text.sidebar.navigation}
              >
                <button
                  className="secondary-button step-navigation-button"
                  type="button"
                  onClick={() => {
                    handleStepChange('jobs')
                  }}
                >
                  {text.navigation.backToJobs}
                </button>
              </nav>
            </>
          )}
        </div>
      </section>
    </main>
  )
}

export default App
