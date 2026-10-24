import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { RecommendationResultsPanel } from './RecommendationResultsPanel'
import { recommendationResponse } from '../test/workflow-fixtures'
import { UI_TEXT } from '../i18n'

const pairs = [
  ['matched_skills', 'Python, Git'], ['matched_target_role', 'Backend developer'],
  ['matched_experience', 'junior'], ['matched_location', 'Adelaide'],
  ['matched_work_type', 'hybrid'], ['matched_liked_area', 'software'],
  ['matched_career_goal', 'software development'],
] as const
const event = (code: string, value: string) => ({ code, parameters: { value } })
function resultWithMetadata() {
  const result = recommendationResponse()
  const item = result.recommendations[0]!
  item.recommendation_level = 'poor_match'
  item.reasons = pairs.map(([code]) => `Original ${code}`)
  item.penalties = ['Original dislike', 'Original dislike', 'Original conflict']
  item.rule_explanations = {
    reasons: pairs.map(([code, value]) => event(code, value)),
    penalties: [event('disliked_area', 'sales'), event('disliked_area', 'sales'), event('hard_constraint', 'avoid sales roles')],
  }
  return result
}

it.each(['en', 'zh-CN'] as const)('localizes all four canonical levels in %s', (language) => {
  const result = recommendationResponse()
  const { rerender } = render(<RecommendationResultsPanel result={result} language={language} />)
  for (const level of ['strong_match', 'good_match', 'partial_match', 'poor_match'] as const) {
    result.recommendations[0]!.recommendation_level = level
    rerender(<RecommendationResultsPanel result={result} language={language} />)
    expect(screen.getByText(UI_TEXT[language].recommendationResults.levels[level])).toBeDefined()
    expect(screen.queryByText(level)).toBeNull()
  }
})

it('renders all nine events and switches language without changing the result or fetching', () => {
  const result = resultWithMetadata()
  const before = JSON.stringify(result)
  const { rerender } = render(<RecommendationResultsPanel result={result} language="en" />)
  expect(screen.getByText('Matches skills: Python, Git')).toBeDefined()
  expect(screen.getByText('Matches target role: Backend developer')).toBeDefined()
  expect(screen.getByText('Matches experience level: Junior')).toBeDefined()
  expect(screen.getByText('Matches preferred location: Adelaide')).toBeDefined()
  expect(screen.getByText('Matches preferred work type: Hybrid')).toBeDefined()
  expect(screen.getByText('Matches liked area: software')).toBeDefined()
  expect(screen.getByText('Supports career goal: software development')).toBeDefined()
  expect(screen.getAllByText('Contains disliked area: sales')).toHaveLength(2)
  expect(screen.getByText('Conflicts with hard constraint: avoid sales roles')).toBeDefined()
  rerender(<RecommendationResultsPanel result={result} language="zh-CN" />)
  for (const value of ['匹配技能：Python, Git', '匹配目标岗位：Backend developer', '匹配经验水平：初级',
    '匹配偏好地区：Adelaide', '匹配偏好工作方式：混合办公', '匹配感兴趣领域：software',
    '支持职业目标：software development', '与不可妥协要求冲突：avoid sales roles']) {
    expect(screen.getByText(value)).toBeDefined()
  }
  expect(screen.getAllByText('包含不喜欢的领域：sales')).toHaveLength(2)
  expect(screen.getByText('90')).toBeDefined()
  rerender(<RecommendationResultsPanel result={result} language="en" />)
  expect(screen.getByText('Matches preferred location: Adelaide')).toBeDefined()
  expect(JSON.stringify(result)).toBe(before)
  expect(vi.mocked(fetch)).not.toHaveBeenCalled()
})

it.each([undefined, null, {}, { reasons: [null] }, { reasons: [event('unknown', 'data')] },
  { reasons: [{ code: 'matched_location', parameters: {} }] },
  { reasons: [event('matched_location', '')] },
  { reasons: [{ code: 'matched_location', parameters: { value: null } }] },
  { reasons: [event('matched_experience', 'unsupported_internal_code')] },
])('falls back safely for legacy or malformed metadata (%j)', (metadata) => {
  const result = recommendationResponse()
  result.recommendations[0]!.reasons = ['Original explanation']
  result.recommendations[0]!.rule_explanations = metadata
  render(<RecommendationResultsPanel result={result} language="zh-CN" />)
  expect(screen.getByText('Original explanation')).toBeDefined()
  expect(screen.queryByText(/undefined|null|unsupported_internal_code/)).toBeNull()
})

it('preserves arbitrary AI prose even when metadata resembles a rule event', () => {
  const result = resultWithMetadata()
  result.recommendations[0]!.scoring_method = 'llm'
  render(<RecommendationResultsPanel result={result} language="zh-CN" />)
  expect(screen.getByText('Original matched_skills')).toBeDefined()
  expect(screen.queryByText('匹配技能：Python, Git')).toBeNull()
})
