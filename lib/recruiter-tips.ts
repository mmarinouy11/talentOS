import { getVirtuallyClosedPositionIds } from './virtually-closed'
import { db } from './db'
import { withAiFeature } from './ai-usage'
import { callClaudeJSON } from './anthropic'
import { addBusinessDays, elapsedBusinessDays } from './business-days'
import { STALLED_AMBER_DAYS } from './home-thresholds'
import { FIT_PROMPT_VERSION } from './fit-scorer'
import type { RecruiterTargets } from './recruiter-targets'

// "Tips for next week" in the weekly recruiter email. Deterministic rules find candidate tips from the recruiter's
// own positions and candidates, each with its facts; ranked by impact (deadline risk → pipeline gaps →
// opportunities), top 5. One FAST AI call phrases them using ONLY those facts; a tip whose wording adds numbers not
// in its facts, or a failed call, falls back to the plain template.

export type TipKind =
  | 'first_submission_due' | 'shortlist_overdue'
  | 'low_qualification_rate' | 'tech_rejections_common_gap' | 'stuck_candidates' | 'contacted_overdue'
  | 'redeployment_matches' | 'strong_existing_candidates' | 'covered_by_offer'

export interface TipFact {
  kind: TipKind
  priority: 1 | 2 | 3 // 1 deadline risk, 2 pipeline gap, 3 opportunity
  weight: number // ordering inside a priority (larger first)
  positionTitle: string
  facts: Record<string, string | number>
  template: string
}

const DAY = 86_400_000

export async function detectRecruiterTips(
  recruiterId: string,
  T: RecruiterTargets,
  opts: { followupDays: number; minMatchScore: number; contactedOverdue: { positionTitle: string; candidateName: string; businessDays: number }[] },
  now: Date = new Date(),
): Promise<TipFact[]> {
  const tips: TipFact[] = []
  const allPositions = await db.position.findMany({
    where: { recruiterId, status: 'OPEN', type: 'REQUISITION', deletedAt: null },
    select: { id: true, title: true, client: true, createdAt: true, convertedAt: true },
  })
  // Virtually closed (hired + active offers cover the headcount): no rule tips at all, only one "covered by an
  // offer" tip when other candidates are still active there
  const covered = await getVirtuallyClosedPositionIds(allPositions.map((p) => p.id))
  const positions = allPositions.filter((p) => !covered.has(p.id))
  if (covered.size > 0) {
    const others = await db.candidatePosition.groupBy({
      by: ['positionId'],
      where: { positionId: { in: [...covered] }, status: 'ACTIVE', stage: { notIn: ['OFFER', 'HIRED'] }, candidate: { deletedAt: null } },
      _count: { _all: true },
    })
    for (const r of others) {
      const p = allPositions.find((x) => x.id === r.positionId)
      const n = r._count._all
      if (!p || n === 0) continue
      const title = `${p.title} (${p.client})`
      tips.push({
        kind: 'covered_by_offer', priority: 2, weight: n, positionTitle: title,
        facts: { otherActiveCandidates: n },
        template: `${title} is covered by an offer: close or put on hold the other ${n} active candidate${n === 1 ? '' : 's'}.`,
      })
    }
  }
  const posIds = positions.map((p) => p.id)
  const titleOf = new Map(positions.map((p) => [p.id, `${p.title} (${p.client})`]))

  if (posIds.length > 0) {
    // Qualified (Screening Advance) per position, all time
    const qualifiedRows = await db.$queryRaw<{ positionId: string; n: bigint }[]>`
      SELECT cp."positionId", COUNT(*) AS n FROM "Interview" i JOIN "CandidatePosition" cp ON cp.id = i."candidatePositionId"
      WHERE i."stage" = 'SCREENING' AND i."decision" = 'ADVANCE' AND cp."positionId" = ANY(${posIds})
      GROUP BY cp."positionId"`
    const qualified = new Map(qualifiedRows.map((r) => [r.positionId, Number(r.n)]))

    for (const p of positions) {
      const kickoff = new Date(p.convertedAt ?? p.createdAt)
      const bd = elapsedBusinessDays(kickoff, now)
      const q = qualified.get(p.id) ?? 0
      const title = titleOf.get(p.id)!
      // 1. No submission yet, close to or past the first-submission deadline
      if (q === 0 && bd >= T.firstSubmissionDays - 1) {
        const past = now > addBusinessDays(kickoff, T.firstSubmissionDays)
        tips.push({
          kind: 'first_submission_due', priority: 1, weight: bd, positionTitle: title,
          facts: { businessDaysSinceKickoff: bd, firstSubmissionTargetDays: T.firstSubmissionDays, qualifiedSoFar: 0, deadline: past ? 'passed' : 'due now' },
          template: `${title}: no qualified candidate yet after ${bd} business days (target ${T.firstSubmissionDays}). Prioritize one strong submission this week.`,
        })
      } else if (q > 0 && q < T.shortlistCount && bd > T.shortlistDays) {
        // 8. Aging past the shortlist SLA
        tips.push({
          kind: 'shortlist_overdue', priority: 1, weight: bd, positionTitle: title,
          facts: { qualifiedSoFar: q, shortlistTarget: T.shortlistCount, businessDaysSinceKickoff: bd, shortlistTargetDays: T.shortlistDays },
          template: `${title}: ${q} of ${T.shortlistCount} qualified after ${bd} business days. Aim to complete the shortlist next week.`,
        })
      }
    }

    // 2. Low qualification rate: ≥5 screening decisions in the last 30 days, under 30% advanced
    const since30 = new Date(now.getTime() - 30 * DAY)
    const screening = await db.$queryRaw<{ positionId: string; adv: bigint; total: bigint }[]>`
      SELECT cp."positionId", COUNT(*) FILTER (WHERE i."decision" = 'ADVANCE') AS adv, COUNT(*) AS total
      FROM "Interview" i JOIN "CandidatePosition" cp ON cp.id = i."candidatePositionId"
      WHERE i."stage" = 'SCREENING' AND i."decision" IN ('ADVANCE', 'REJECT') AND cp."positionId" = ANY(${posIds})
        AND COALESCE(i."decidedAt", i."updatedAt") >= ${since30}
      GROUP BY cp."positionId"`
    for (const r of screening) {
      const total = Number(r.total), adv = Number(r.adv)
      if (total >= 5 && adv / total < 0.3) {
        const title = titleOf.get(r.positionId)!
        tips.push({
          kind: 'low_qualification_rate', priority: 2, weight: total - adv, positionTitle: title,
          facts: { screenedLast30Days: total, qualifiedLast30Days: adv },
          template: `${title}: ${adv} of ${total} screened candidates qualified in the last 30 days. Re-check the must-have skills with the hiring manager before sourcing more.`,
        })
      }
    }

    // 3. Repeated technical rejections with a common gap (fit-score gaps of the rejected candidates)
    const since60 = new Date(now.getTime() - 60 * DAY)
    const rejections = await db.interview.findMany({
      where: { stage: 'TECHNICAL_INTERVIEW', decision: 'REJECT', candidatePosition: { positionId: { in: posIds } }, OR: [{ decidedAt: { gte: since60 } }, { decidedAt: null, updatedAt: { gte: since60 } }] },
      select: { feedbackConcerns: true, candidatePosition: { select: { positionId: true, fitGaps: true } } },
    })
    const byPos = new Map<string, { n: number; gaps: Map<string, { text: string; n: number }> }>()
    for (const r of rejections) {
      const e = byPos.get(r.candidatePosition.positionId) ?? { n: 0, gaps: new Map() }
      e.n++
      const seen = new Set<string>()
      for (const g of [...r.candidatePosition.fitGaps, ...r.feedbackConcerns]) {
        const key = g.toLowerCase().replace(/[^a-z0-9áéíóúñ ]/g, '').trim()
        if (!key || seen.has(key)) continue
        seen.add(key)
        const cur = e.gaps.get(key) ?? { text: g.trim(), n: 0 }
        cur.n++
        e.gaps.set(key, cur)
      }
      byPos.set(r.candidatePosition.positionId, e)
    }
    for (const [pid, e] of byPos) {
      if (e.n < 2) continue
      const top = [...e.gaps.values()].sort((a, b) => b.n - a.n)[0]
      if (!top || top.n < 2) continue
      const title = titleOf.get(pid)!
      tips.push({
        kind: 'tech_rejections_common_gap', priority: 2, weight: e.n, positionTitle: title,
        facts: { technicalRejectionsLast60Days: e.n, commonGap: top.text, candidatesWithThatGap: top.n },
        template: `${title}: ${e.n} technical rejections in the last 60 days, ${top.n} mentioning "${top.text}". Add a screening question on it.`,
      })
    }

    // 6. Redeployment matches for these positions (new, at or above the minimum match score)
    const matches = await db.opportunityMatch.groupBy({
      by: ['positionId'],
      where: {
        targetType: 'TALENTOS_POSITION', positionId: { in: posIds }, status: 'NEW', score: { gte: opts.minMatchScore },
        redeploymentProfile: { status: 'ACTIVE', excludedFromMatching: false },
      },
      _count: { _all: true }, _max: { score: true },
    })
    for (const r of matches) {
      if (!r.positionId) continue
      const title = titleOf.get(r.positionId)!
      tips.push({
        kind: 'redeployment_matches', priority: 3, weight: r._count._all, positionTitle: title,
        facts: { redeploymentMatches: r._count._all, bestMatchScore: Math.round(r._max.score ?? 0) },
        template: `${title}: ${r._count._all} Redeployment match${r._count._all === 1 ? '' : 'es'} (best score ${Math.round(r._max.score ?? 0)}). Review them in Redeployment → Matches.`,
      })
    }

    // 7. Candidates already in TalentOS with a current cached score ≥ 80, not in the pipeline
    const cache = await db.fitScoreCache.findMany({
      where: { positionId: { in: posIds }, promptVersion: FIT_PROMPT_VERSION, candidate: { deletedAt: null } },
      select: { candidateId: true, positionId: true, result: true },
    })
    const links = new Set((await db.candidatePosition.findMany({ where: { positionId: { in: posIds } }, select: { candidateId: true, positionId: true } })).map((l) => `${l.candidateId}:${l.positionId}`))
    const strong = new Map<string, Set<string>>()
    for (const c of cache) {
      const score = Number((c.result as Record<string, unknown> | null)?.fitScore)
      if (!(score >= 80) || links.has(`${c.candidateId}:${c.positionId}`)) continue
      strong.set(c.positionId, (strong.get(c.positionId) ?? new Set()).add(c.candidateId))
    }
    for (const [pid, set] of strong) {
      const title = titleOf.get(pid)!
      tips.push({
        kind: 'strong_existing_candidates', priority: 3, weight: set.size, positionTitle: title,
        facts: { candidatesScoring80Plus: set.size },
        template: `${title}: ${set.size} candidate${set.size === 1 ? '' : 's'} already in TalentOS score 80+ and aren't in the pipeline. Run Find Candidates.`,
      })
    }
  }

  // 4. Candidates stuck in a stage longer than the home aging threshold, nothing scheduled
  const active = await db.candidatePosition.findMany({
    where: {
      recruiterId, status: 'ACTIVE', stage: { in: ['SCREENING', 'TECHNICAL_INTERVIEW', 'MANAGER_INTERVIEW', 'CLIENT_INTERVIEW', 'OFFER'] },
      candidate: { deletedAt: null }, position: { deletedAt: null, status: 'OPEN' },
    },
    select: { stage: true, stageEnteredAt: true, positionId: true, position: { select: { title: true, client: true } }, interviews: { where: { status: { not: 'CANCELLED' }, scheduledAt: { gt: now } }, select: { id: true } } },
  })
  const stuck = new Map<string, { title: string; n: number; maxDays: number; stages: Map<string, number> }>()
  const coveredActive = await getVirtuallyClosedPositionIds([...new Set(active.map((cp) => cp.positionId))])
  for (const cp of active) {
    if (coveredActive.has(cp.positionId)) continue
    const days = Math.floor((now.getTime() - cp.stageEnteredAt.getTime()) / DAY)
    if (days < STALLED_AMBER_DAYS || cp.interviews.length > 0) continue
    const e = stuck.get(cp.positionId) ?? { title: `${cp.position.title} (${cp.position.client})`, n: 0, maxDays: 0, stages: new Map() }
    e.n++; e.maxDays = Math.max(e.maxDays, days); e.stages.set(cp.stage, (e.stages.get(cp.stage) ?? 0) + 1)
    stuck.set(cp.positionId, e)
  }
  const stageName: Record<string, string> = { SCREENING: 'Screening', TECHNICAL_INTERVIEW: 'Technical interview', MANAGER_INTERVIEW: 'Manager interview', CLIENT_INTERVIEW: 'Client interview', OFFER: 'Offer' }
  for (const e of stuck.values()) {
    const stage = [...e.stages.entries()].sort((a, b) => b[1] - a[1])[0][0]
    tips.push({
      kind: 'stuck_candidates', priority: 2, weight: e.maxDays, positionTitle: e.title,
      facts: { candidatesWithoutNextStep: e.n, longestDaysInStage: e.maxDays, mainStage: stageName[stage] ?? stage },
      template: `${e.title}: ${e.n} candidate${e.n === 1 ? '' : 's'} with no next step for ${STALLED_AMBER_DAYS}+ days (longest ${e.maxDays}, mostly ${stageName[stage] ?? stage}). Chase the feedback or schedule the next round.`,
    })
  }

  // 5. Contacted candidates past the follow-up window
  const contacted = new Map<string, { n: number; maxBd: number }>()
  for (const o of opts.contactedOverdue) {
    const e = contacted.get(o.positionTitle) ?? { n: 0, maxBd: 0 }
    e.n++; e.maxBd = Math.max(e.maxBd, o.businessDays)
    contacted.set(o.positionTitle, e)
  }
  for (const [title, e] of contacted) {
    tips.push({
      kind: 'contacted_overdue', priority: 2, weight: e.maxBd, positionTitle: title,
      facts: { stage: 'Contacted', status: 'waiting for a response', contactedWaiting: e.n, longestBusinessDaysWaiting: e.maxBd, followUpAfterBusinessDays: opts.followupDays },
      template: `${title}: ${e.n} contacted candidate${e.n === 1 ? '' : 's'} waiting more than ${opts.followupDays} business days (longest ${e.maxBd}). Follow up once, or close as "No response".`,
    })
  }

  return tips.sort((a, b) => a.priority - b.priority || b.weight - a.weight).slice(0, 5)
}

// Numbers in a phrased tip must all appear in its facts (or its template); otherwise the template is used
function numbersAllowed(text: string, tip: TipFact): boolean {
  const allowed = new Set((JSON.stringify(tip.facts) + ' ' + tip.template + ' ' + tip.positionTitle).match(/\d+/g) ?? [])
  return (text.match(/\d+/g) ?? []).every((n) => allowed.has(n))
}

// Pipeline stage / status words: a phrased tip may only use the ones present in its facts or template, and must keep
// the stage/status the facts give (e.g. "Contacted", "waiting for a response"); otherwise the template is used
const STAGE_TERMS = ['applied', 'contacted', 'screening', 'technical interview', 'manager interview', 'client interview', 'offer stage', 'hired', 'rejected', 'on hold', 'withdrawn', 'waiting for a response', 'no response', 'not interested']

export function stageWordsKept(text: string, tip: TipFact): boolean {
  const lower = text.toLowerCase()
  const source = (JSON.stringify(tip.facts) + ' ' + tip.template).toLowerCase()
  const required = [tip.facts.stage, tip.facts.status, tip.facts.mainStage].filter((v): v is string => typeof v === 'string').map((v) => v.toLowerCase())
  if (!required.every((w) => lower.includes(w))) return false
  const has = (hay: string, term: string) => new RegExp(`\\b${term.replace(/ /g, '\\s+')}\\b`).test(hay)
  return STAGE_TERMS.every((term) => !has(lower, term) || has(source, term))
}

const PHRASE_SYSTEM = `You write short coaching tips for a recruiter's weekly email.
Rules: one tip per input item, same order. Each tip: 1-2 sentences, positive and constructive, second person ("you"),
names the position exactly as given and one concrete action. Use ONLY the facts given: never add numbers, names,
dates or claims that are not in the facts. No words like "failing", "poor" or "bad".
Keep every stage and status EXACTLY as written in the facts ("stage", "status", "mainStage", e.g. "Contacted",
"waiting for a response"): repeat those words, and never replace them with another stage or status (such as "on hold",
"rejected" or "screening").
Return JSON: {"tips": ["...", "..."]}`

export async function phraseTips(tips: TipFact[]): Promise<string[]> {
  if (tips.length === 0) return []
  try {
    const input = tips.map((t, i) => ({ n: i + 1, position: t.positionTitle, kind: t.kind, facts: t.facts }))
    const res = await withAiFeature('recruiter-tips', () => callClaudeJSON<{ tips?: unknown }>(JSON.stringify(input), 'FAST', PHRASE_SYSTEM, { temperature: 0 }))
    const out = Array.isArray(res.tips) ? res.tips : []
    return tips.map((t, i) => {
      const s = typeof out[i] === 'string' ? (out[i] as string).trim() : ''
      return s && s.includes(t.positionTitle.split(' (')[0]) && numbersAllowed(s, t) && stageWordsKept(s, t) ? s : t.template
    })
  } catch (err) {
    console.warn('[recruiter-tips] Phrasing failed, using templates:', err instanceof Error ? err.message : err)
    return tips.map((t) => t.template)
  }
}
