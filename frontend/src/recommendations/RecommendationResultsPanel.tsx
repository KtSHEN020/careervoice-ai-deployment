import { isSafeListingUrl, type NormalizedJob } from '../api/jobs'
import type {
  RecommendationItem,
  RecommendationResponse,
} from '../api/recommendations'
import {
  UI_TEXT,
  localizeRecommendationExplanations,
  type AppLanguage,
} from '../i18n'

interface RecommendationResultsPanelProps {
  jobs?: NormalizedJob[]
  result: RecommendationResponse
  language: AppLanguage
}

function formatScore(
  score: number,
  language: AppLanguage,
): string {
  return new Intl.NumberFormat(
    language,
    {
      maximumFractionDigits: 2,
    },
  ).format(score)
}

interface RecommendationItemCardProps {
  job?: NormalizedJob
  recommendation: RecommendationItem
  rank: number
  language: AppLanguage
}

function RecommendationItemCard({
  job,
  recommendation,
  rank,
  language,
}: RecommendationItemCardProps) {
  const text =
    UI_TEXT[language].recommendationResults

  const isLocal = recommendation.scoring_method === 'qwen'
  const eligibilityUnverified = isLocal
    && recommendation.uncertainties.length > 0
    && !recommendation.is_rejected_by_constraints
  const level = eligibilityUnverified ? text.eligibilityUnverified : Object.hasOwn(text.levels, recommendation.recommendation_level)
    ? text.levels[recommendation.recommendation_level as keyof typeof text.levels]
    : text.unclassified
  const reasons = localizeRecommendationExplanations(
    recommendation.rule_explanations, 'reasons', recommendation.reasons,
    recommendation.scoring_method, language,
  )
  const penalties = localizeRecommendationExplanations(
    recommendation.rule_explanations, 'penalties', recommendation.penalties,
    recommendation.scoring_method, language,
  )

  const scoringMethod =
    recommendation.scoring_method === 'llm'
      ? text.aiAssisted
      : recommendation.scoring_method === 'qwen' ? text.localQwen : text.standard

  return (
    <article
      className={
        recommendation
          .is_rejected_by_constraints
          ? 'recommendation-result-item recommendation-result-rejected'
          : 'recommendation-result-item'
      }
    >
      <div className="recommendation-result-header">
        <div>
          <p className="recommendation-rank">
            {text.rank}
            {' '}
            {rank}
          </p>

          <h3>
            {recommendation.title}
          </h3>

          <p className="recommendation-company">
            {recommendation.company}
          </p>
          {job && <p className="recommendation-company">{job.location}</p>}
          {job && isSafeListingUrl(job.source_url) && (
            <a className="job-listing-link" href={job.source_url} target="_blank" rel="noreferrer">
              {UI_TEXT[language].jobResults.viewListing}
            </a>
          )}
        </div>

        <div className="recommendation-score-block">
          <span className="recommendation-score">
            {formatScore(
              recommendation.match_score,
              language,
            )}
          </span>

          <span className="recommendation-score-label">
            {isLocal ? text.potentialSuitability : text.matchScore}
          </span>
        </div>
      </div>

      <div className="recommendation-meta">
        {recommendation.recommendation_level && (
          <span className="recommendation-level">
            {level}
          </span>
        )}

        <span>
          <strong>
            {text.rankingMethod}:
          </strong>
          {' '}
          {scoringMethod}
        </span>
      </div>

      {recommendation
        .is_rejected_by_constraints && (
        <div className="recommendation-constraint-warning">
          <strong>
            {text.constraintConflict}
          </strong>

          <span>
            {
              text.constraintConflictDescription
            }
          </span>
        </div>
      )}

      {recommendation.reasons.length > 0 && (
        <section className="recommendation-result-section">
          <h4>
            {text.reasons}
          </h4>

          <ul>
            {reasons.map(
              (reason, index) => (
                <li
                  key={`${reason}-${index}`}
                >
                  {reason}
                </li>
              ),
            )}
          </ul>
        </section>
      )}

      {recommendation.missing_skills.length
        > 0 && (
        <section className="recommendation-result-section">
          <h4>
            {text.missingSkills}
          </h4>

          <div className="recommendation-chip-list">
            {recommendation.missing_skills.map(
              (skill, index) => (
                <span
                  className="recommendation-chip"
                  key={`${skill}-${index}`}
                >
                  {skill}
                </span>
              ),
            )}
          </div>
        </section>
      )}

      {recommendation.penalties.length > 0 && (
        <details className="recommendation-details">
          <summary>
            {text.penalties}
          </summary>

          <ul>
            {penalties.map(
              (penalty, index) => (
                <li
                  key={`${penalty}-${index}`}
                >
                  {penalty}
                </li>
              ),
            )}
          </ul>
        </details>
      )}

      {recommendation.uncertainties.length
        > 0 && (
        <details className="recommendation-details">
          <summary>
            {text.uncertainties}
          </summary>

          <ul>
            {recommendation.uncertainties.map(
              (uncertainty, index) => (
                <li
                  key={`${uncertainty}-${index}`}
                >
                  {uncertainty}
                </li>
              ),
            )}
          </ul>
        </details>
      )}
    </article>
  )
}

export function RecommendationResultsPanel({
  jobs = [],
  result,
  language,
}: RecommendationResultsPanelProps) {
  const text =
    UI_TEXT[language].recommendationResults

  const scoringMethod =
    result.scoring_method === 'llm'
      ? text.aiAssisted
      : result.scoring_method === 'qwen' ? text.localQwen : text.standard

  return (
    <section className="recommendation-results-card">
      <div className="recommendation-results-heading">
        <div>
          <p className="profile-kicker">
            {text.kicker}
          </p>

          <h2>
            {text.title}
          </h2>
        </div>

        <p className="recommendation-results-count">
          <strong>
            {
              result
                .total_recommendations_returned
            }
          </strong>
          {' '}
          {text.returned}
        </p>
      </div>

      <div className="recommendation-results-summary">
        <span>
          <strong>
            {text.jobsScored}:
          </strong>
          {' '}
          {result.total_jobs_scored}
        </span>

        <span>
          <strong>
            {text.rankingMethod}:
          </strong>
          {' '}
          {scoringMethod}
        </span>

        {result.total_jobs_scored_with_llm
          !== null && (
          <span>
            <strong>
              {text.jobsScoredWithAi}:
            </strong>
            {' '}
            {
              result
                .total_jobs_scored_with_llm
            }
          </span>
        )}
      </div>

      {result.recommendations.length === 0 ? (
        <p className="recommendation-results-empty">
          {text.empty}
        </p>
      ) : (
        <div className="recommendation-results-list">
          {result.recommendations.map(
            (recommendation, index) => (
              <RecommendationItemCard
                key={
                  `${recommendation.job_id}-${index}`
                }
                recommendation={
                  recommendation
                }
                job={jobs.find((job) => job.job_id === recommendation.job_id)}
                rank={index + 1}
                language={language}
              />
            ),
          )}
        </div>
      )}
    </section>
  )
}