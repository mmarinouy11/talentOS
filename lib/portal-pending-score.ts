import { db } from './db'
import { scoreCandidateForPosition } from './fit-scorer'

// Portal submissions (vendor, referral, direct apply) whose fit score failed are kept as "Pending score":
// fitScore stays null and fitSummary carries the marker. Scoring is retried in the background (3 attempts);
// the minimum-score rule is applied only once there is a real score.
import { PENDING_SCORE_PREFIX, SCORE_UNAVAILABLE_PREFIX } from './fit-score-display'
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000]

export async function markPendingScore(candidatePositionId: string, reason: string) {
  await db.candidatePosition.update({
    where: { id: candidatePositionId },
    data: { fitScore: null, fitSummary: `${PENDING_SCORE_PREFIX} — scoring failed (${reason}); retrying in the background.` },
  })
}

// Background retries. Below the minimum once scored → the submission is moved to Rejected (not deleted: the
// partner / applicant was already told it was received), with the reason in the stage history.
export function retryPortalScoring(candidatePositionId: string, opts: { threshold: number; source: 'vendor-portal' | 'refer' | 'apply' }) {
  const attempt = (n: number) => {
    setTimeout(async () => {
      try {
        const outcome = await scoreCandidateForPosition(candidatePositionId)
        if (outcome.ok) {
          console.log(`[${opts.source}] Pending score resolved for candidatePosition ${candidatePositionId}: ${Math.round(outcome.fitScore)} (attempt ${n + 1})`)
          if (outcome.fitScore < opts.threshold) await rejectBelowMinimum(candidatePositionId, outcome.fitScore, opts.threshold)
          return
        }
        if (outcome.reason === 'candidate-position not found') return // submission was removed meanwhile
        console.error(`[${opts.source}] Retry ${n + 1}/3 failed for candidatePosition ${candidatePositionId}: ${outcome.reason}`)
        if (n + 1 < RETRY_DELAYS_MS.length) {
          await markPendingScore(candidatePositionId, outcome.reason)
          attempt(n + 1)
        } else {
          await db.candidatePosition.update({
            where: { id: candidatePositionId },
            data: { fitScore: null, fitSummary: `${SCORE_UNAVAILABLE_PREFIX} — scoring failed 3 times (${outcome.reason}). Use Re-score.` },
          }).catch(() => {})
        }
      } catch (err) {
        console.error(`[${opts.source}] Retry ${n + 1}/3 crashed for candidatePosition ${candidatePositionId}:`, err instanceof Error ? err.message : err)
      }
    }, RETRY_DELAYS_MS[n])
  }
  attempt(0)
}

async function rejectBelowMinimum(candidatePositionId: string, score: number, threshold: number) {
  const cp = await db.candidatePosition.findUnique({ where: { id: candidatePositionId }, select: { stage: true, status: true, position: { select: { recruiterId: true } } } })
  if (!cp || cp.status !== 'ACTIVE' || (cp.stage !== 'APPLIED' && cp.stage !== 'CONTACTED')) return // a recruiter already moved it: leave it
  await db.$transaction([
    db.candidatePosition.update({ where: { id: candidatePositionId }, data: { stage: 'REJECTED', status: 'REJECTED', stageEnteredAt: new Date() } }),
    db.stageHistory.create({
      data: {
        candidatePositionId, fromStage: cp.stage, toStage: 'REJECTED', movedById: cp.position.recruiterId,
        notes: `Below the minimum fit score (${Math.round(score)} < ${Math.round(threshold)}), scored after submission.`,
      },
    }),
  ])
  console.log(`[portal] candidatePosition ${candidatePositionId} rejected after delayed scoring (${Math.round(score)} < ${Math.round(threshold)})`)
}
