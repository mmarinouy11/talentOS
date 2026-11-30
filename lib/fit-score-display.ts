// Client-safe: how a stored fit score should be shown. A failed score is never shown as 0.
export const PENDING_SCORE_PREFIX = 'Pending score'
export const SCORE_UNAVAILABLE_PREFIX = 'Score unavailable'

export type FitScoreState = 'scored' | 'pending' | 'unavailable' | 'unscored'

export function fitScoreState(cp: {
  fitScore: number | null; fitSummary?: string | null
  technicalFitScore?: number | null; seniorityFitScore?: number | null; domainFitScore?: number | null; communicationFitScore?: number | null
}): FitScoreState {
  const anyDim = [cp.technicalFitScore, cp.seniorityFitScore, cp.domainFitScore, cp.communicationFitScore].some((d) => d != null && d > 0)
  if (cp.fitScore != null) return cp.fitScore === 0 && anyDim ? 'unavailable' : 'scored'
  if (cp.fitSummary?.startsWith(PENDING_SCORE_PREFIX)) return 'pending'
  if (cp.fitSummary?.startsWith(SCORE_UNAVAILABLE_PREFIX)) return 'unavailable'
  return 'unscored'
}
