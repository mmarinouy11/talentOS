// "Expected so far" per metric (client-safe, pure). One calculation shared by the weekly recruiter email, the
// Recruiter Performance report and the month-close email.
// - Qualified: expected = round(target × business days elapsed ÷ business days in the month) (full target when the
//   month is over)
// - 1st submission / shortlist: on-time rate vs 100% (positions still in progress don't count)
// - Tech quality: pass rate vs the threshold
// - Closures: not prorated. Current month: "Not applicable yet" until 50% of the business days have elapsed;
//   then on track ≥ target, close when so far + near-close pipeline (Client interview / Offer) reaches it, else focus
// Status: on track (≥ expected/target), close (within 20%), focus (below). Neutral wording only.
import type { RecruiterTargets } from './recruiter-targets'

export type ProgressStatus = 'on_track' | 'close' | 'focus' | 'na'
export const PROGRESS_LABEL: Record<ProgressStatus, string> = { on_track: 'On track', close: 'Close', focus: 'Focus area', na: 'Not applicable yet' }

export interface ProgressInput {
  qualified: { count: number; proactive: number }
  timeToSubmission: {
    first: { attainment: number | null; met: number; decided: number; inProgress: number }
    shortlist: { attainment: number | null; met: number; decided: number; inProgress: number }
  }
  techPassRate: { rate: number | null; advances: number; total: number }
  closures: { count: number; target: number; isNA: boolean; isLowDemand: boolean; redeployHires: number; redeployWeight: number }
  nearClose?: number
}

export interface MetricProgress {
  key: 'qualified' | 'first' | 'shortlist' | 'tech' | 'closures'
  label: string
  value: string
  expected: string
  status: ProgressStatus
  weight: number
  // one neutral sentence describing the gap (month-close email)
  why: string
  // forward-looking goal for "Where to focus" (weekly email)
  goal: string
}

function statusFor(value: number | null, expected: number): ProgressStatus {
  if (value == null) return 'na'
  if (expected <= 0 || value >= expected) return 'on_track'
  return value >= expected * 0.8 ? 'close' : 'focus'
}

export function expectedQualified(target: number, elapsedBD: number, totalBD: number, isCurrentMonth: boolean): number {
  if (!isCurrentMonth || totalBD <= 0) return Math.round(target)
  return Math.round((target * Math.min(elapsedBD, totalBD)) / totalBD)
}

export function metricProgress(
  m: ProgressInput,
  T: RecruiterTargets,
  ctx: { elapsedBD: number; totalBD: number; isCurrentMonth: boolean },
): MetricProgress[] {
  const out: MetricProgress[] = []
  const expQ = expectedQualified(T.qualified, ctx.elapsedBD, ctx.totalBD, ctx.isCurrentMonth)
  const qStatus = statusFor(m.qualified.count, expQ)
  out.push({
    key: 'qualified', label: 'Qualified candidates', weight: T.weights.qualified, status: qStatus,
    value: `${m.qualified.count}${m.qualified.proactive > 0 ? ` (${m.qualified.proactive} proactive)` : ''}`,
    expected: ctx.isCurrentMonth ? `~${expQ} expected so far (${T.qualified}/month)` : `${T.qualified}/month`,
    why: `${m.qualified.count} qualified so far vs ~${expQ} expected at this point of the month.`,
    goal: ctx.isCurrentMonth ? qualifiedGoal(expQ - m.qualified.count, T.qualified, ctx.totalBD)
      : `Aim for ${T.qualified} qualified candidates this month — about ${Math.ceil(T.qualified / 4)} a week.`,
  })
  const sla = (key: 'first' | 'shortlist', label: string, agg: ProgressInput['timeToSubmission']['first'], target: string) => {
    const value = agg.decided > 0 ? agg.attainment : null
    const st = statusFor(value, 100)
    out.push({
      key, label, weight: T.weights.sla, status: st,
      value: agg.decided > 0 ? `${agg.attainment}% on time (${agg.met} of ${agg.decided})${agg.inProgress > 0 ? ` · ${agg.inProgress} in progress` : ''}` : (agg.inProgress > 0 ? `${agg.inProgress} in progress` : 'No positions due yet'),
      expected: target,
      why: `${agg.met} of ${agg.decided} positions decided this month met it (${agg.attainment ?? 0}%).`,
      goal: key === 'first'
        ? `Aim to submit a first qualified candidate on each new position within ${T.firstSubmissionDays} business days.`
        : `Aim to reach ${T.shortlistCount} qualified candidates within ${T.shortlistDays} business days on your open positions.`,
    })
  }
  sla('first', `1st submission in ${T.firstSubmissionDays} bd`, m.timeToSubmission.first, `every position within ${T.firstSubmissionDays} business days`)
  sla('shortlist', `${T.shortlistCount} shortlisted in ${T.shortlistDays} bd`, m.timeToSubmission.shortlist, `${T.shortlistCount} qualified within ${T.shortlistDays} business days`)
  const t = m.techPassRate
  out.push({
    key: 'tech', label: 'Tech evaluation quality', weight: T.weights.tech, status: statusFor(t.rate, T.techQualityMin),
    value: t.rate != null ? `${t.rate}% (${t.advances} of ${t.total} passed)` : 'No tech evaluations yet',
    expected: `≥ ${T.techQualityMin}%`,
    why: `${t.advances} of ${t.total} technical evaluations passed (${t.rate ?? 0}%) vs ${T.techQualityMin}% expected.`,
    goal: `Aim for at least ${T.techQualityMin}% of your screened candidates to pass the technical round — a sharper check on the must-have skills during screening helps.`,
  })
  const c = m.closures
  const near = m.nearClose ?? 0
  // Not prorated; in the current month no status until half the business days have elapsed
  const tooEarly = ctx.isCurrentMonth && ctx.totalBD > 0 && ctx.elapsedBD / ctx.totalBD < 0.5
  // Target already reached → On track at any point of the month
  const cStatus: ProgressStatus = c.isNA ? 'na' : c.count >= c.target ? 'on_track' : tooEarly ? 'na' : c.count + near >= c.target ? 'close' : 'focus'
  out.push({
    key: 'closures', label: 'Closures', weight: T.weights.closures, status: cStatus,
    value: `${c.count} closure${c.count === 1 ? '' : 's'} so far${c.redeployHires > 0 ? ` (redeploy ×${c.redeployWeight})` : ''}${near > 0 ? ` · ${near} candidate${near === 1 ? '' : 's'} in Offer/Client stage` : ''}`,
    expected: c.isNA ? 'No open headcount' : `${c.target} this month${c.isLowDemand ? ' (low demand)' : ''}`,
    why: `${c.count} closure${c.count === 1 ? '' : 's'} so far vs ${c.target} this month${near > 0 ? `, with ${near} candidate${near === 1 ? '' : 's'} in Offer or Client stage` : ''}.`,
    goal: near > 0
      ? `Move your ${near} candidate${near === 1 ? '' : 's'} in Offer or Client stage forward to reach ${c.target} closure${c.target === 1 ? '' : 's'} this month.`
      : `Aim to get candidates to the client stage to reach ${c.target} closure${c.target === 1 ? '' : 's'} this month.`,
  })
  return out
}

// Weekly goal for "Where to focus": capped at one week's share of the monthly target (target × 5 ÷ business days
// in the month, rounded up)
function qualifiedGoal(gap: number, target: number, totalBD: number): string {
  const weekly = Math.ceil((target * 5) / Math.max(1, totalBD))
  const n = Math.max(1, gap)
  if (n > weekly) return `Aim for ${weekly} more qualified candidate${weekly === 1 ? '' : 's'} next week to keep closing the gap to ${target} this month.`
  return `Aim for ${n} more qualified candidate${n === 1 ? '' : 's'} next week to get back on track.`
}
