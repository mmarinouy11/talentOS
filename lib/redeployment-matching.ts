import type { GlobalOpportunity } from '@prisma/client'
import { db } from './db'
import { withAiFeature } from './ai-usage'
import { fitPromptAndHash, runFitPrompt, getOrComputeFitScore, FIT_PROMPT_VERSION, type PositionLike } from './fit-scorer'
import { getAssignablePositionsForCandidates } from './assignable-positions'
import { getGlobalOpportunitySettings } from './global-opportunity-settings'

const CONCURRENCY = 3
// Pairs that already have a score but whose inputs changed (e.g. FIT_PROMPT_VERSION bump) are re-scored gradually:
// at most this many per run, the rest deferred to a follow-up run. New pairs are always scored.
const MAX_RESCORES_PER_RUN = 30
const FOLLOW_UP_MS = 15 * 60_000

export interface OpportunityGroup {
  groupKey: string
  designation: string
  accountName: string | null
  groupAccountName: string | null
  location: string
  workMode: string | null
  grade: string | null
  experience: string | null
  primarySkill: string | null
  subSkills: string[]
  mandatorySkills: string[]
  jobSummary: string | null
  jobDescription: string | null
  openings: number
  requisitionIds: string[]
  plannedOnboardingDate: Date | null
  stageName: string | null
  confidenceLevel: string | null
}

// Active opportunities folded by groupKey (first requisition by id is the representative)
export function groupOpportunities(rows: GlobalOpportunity[]): OpportunityGroup[] {
  const groups = new Map<string, OpportunityGroup>()
  for (const o of [...rows].sort((a, b) => a.requisitionId.localeCompare(b.requisitionId))) {
    const g = groups.get(o.groupKey)
    if (!g) {
      groups.set(o.groupKey, {
        groupKey: o.groupKey, designation: o.designation, accountName: o.accountName, groupAccountName: o.groupAccountName,
        location: o.location, workMode: o.workMode, grade: o.grade, experience: o.experience, primarySkill: o.primarySkill,
        subSkills: [...o.subSkills], mandatorySkills: [...o.mandatorySkills], jobSummary: o.jobSummary, jobDescription: o.jobDescription,
        openings: o.openings, requisitionIds: [o.requisitionId], plannedOnboardingDate: o.plannedOnboardingDate,
        stageName: o.stageName, confidenceLevel: o.confidenceLevel,
      })
      continue
    }
    g.openings += o.openings
    g.requisitionIds.push(o.requisitionId)
    if (o.plannedOnboardingDate && (!g.plannedOnboardingDate || o.plannedOnboardingDate < g.plannedOnboardingDate)) g.plannedOnboardingDate = o.plannedOnboardingDate
    for (const s of o.subSkills) if (!g.subSkills.includes(s)) g.subSkills.push(s)
  }
  return [...groups.values()]
}

export async function getActiveOpportunityGroups(): Promise<OpportunityGroup[]> {
  return groupOpportunities(await db.globalOpportunity.findMany({ where: { active: true } }))
}

const normSkill = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#]/g, '')
const STOP = new Set(['and', 'or', 'the', 'of', 'for', 'with', 'sr', 'jr', 'senior', 'junior', 'lead', 'ii', 'iii', 'i'])
const words = (s: string | null) => new Set((s ?? '').toLowerCase().split(/[^a-z0-9+#.]+/).filter((w) => w.length > 1 && !STOP.has(w)))

// Deterministic, no AI, never displayed: skill overlap (×2) + title word overlap
function prefilter(personSkills: string[], lastJobTitle: string | null, targetSkills: string[], targetTitle: string): number {
  const mine = personSkills.map(normSkill).filter((s) => s.length >= 2)
  const theirs = targetSkills.map(normSkill).filter((s) => s.length >= 2)
  const overlap = new Set(theirs.filter((t) => mine.some((m) => m === t || m.includes(t) || t.includes(m)))).size
  const titleA = words(lastJobTitle)
  const titleHits = [...words(targetTitle)].filter((w) => titleA.has(w)).length
  return overlap * 2 + titleHits
}

function prefilterScore(personSkills: string[], lastJobTitle: string | null, g: OpportunityGroup): number {
  return prefilter(personSkills, lastJobTitle, [...g.mandatorySkills, ...(g.primarySkill ? [g.primarySkill] : []), ...g.subSkills], g.designation)
}

// The opportunity group in the shape the fit-score prompt expects for a position
export function groupAsPosition(g: OpportunityGroup): PositionLike {
  const other = [...(g.primarySkill ? [g.primarySkill] : []), ...g.subSkills]
  return {
    title: g.designation,
    client: g.accountName ?? g.groupAccountName ?? 'Not specified',
    coreSkills: g.mandatorySkills,
    jdSkills: [...new Set([...g.mandatorySkills, ...other])],
    jdSeniority: [g.grade && `Grade ${g.grade}`, g.experience && `${g.experience} experience`].filter(Boolean).join(', ') || null,
    jdLanguages: [],
    jdSummary: g.jobSummary,
    description: g.jobDescription ?? g.jobSummary ?? '',
  }
}

// Targets excluded for everyone (MatchTargetExclusion): skipped by matching, their matches hidden
export async function getExcludedTargets(): Promise<{ groupKeys: Set<string>; positionIds: Set<string> }> {
  const rows = await db.matchTargetExclusion.findMany({ select: { targetType: true, groupKey: true, positionId: true } })
  return {
    groupKeys: new Set(rows.filter((r) => r.targetType === 'GLOBAL_GROUP' && r.groupKey).map((r) => r.groupKey!)),
    positionIds: new Set(rows.filter((r) => r.targetType === 'TALENTOS_POSITION' && r.positionId).map((r) => r.positionId!)),
  }
}

export interface MatchingSummary { people: number; groups: number; positions: number; pairs: number; scored: number; rescored: number; deferred: number; unchanged: number; failed: number }

const g = globalThis as unknown as { __redeploymentMatching?: { running: boolean; again: boolean } }
const state = (g.__redeploymentMatching ??= { running: false, again: false })

// Safe to call any time: a call during a run schedules one more run afterwards
export async function runRedeploymentMatching(): Promise<MatchingSummary | null> {
  if (state.running) { state.again = true; return null }
  state.running = true
  try {
    let summary: MatchingSummary
    do {
      state.again = false
      summary = await withAiFeature('redeployment-matching', () => match())
    } while (state.again)
    return summary
  } finally {
    state.running = false
  }
}

// Budget for re-scoring pairs that already have a score (counted in summary.rescored; over budget → deferred)
function takeRescore(summary: MatchingSummary): boolean {
  if (summary.rescored >= MAX_RESCORES_PER_RUN) { summary.deferred++; return false }
  summary.rescored++
  return true
}

async function match(): Promise<MatchingSummary> {
  const settings = await getGlobalOpportunitySettings()
  const [profiles, allGroups] = await Promise.all([
    db.redeploymentProfile.findMany({
      // Excluded people get no matches at all (no AI calls)
      where: { status: 'ACTIVE', excludedFromMatching: false, candidateId: { not: null }, candidate: { deletedAt: null } },
      select: { id: true, candidateId: true, primarySkill: true, subSkill: true, lastJobTitle: true, candidate: { select: { skills: true } } },
    }),
    getActiveOpportunityGroups(),
  ])
  const excluded = await getExcludedTargets()
  const groups = allGroups.filter((g) => !excluded.groupKeys.has(g.groupKey))
  const summary: MatchingSummary = { people: profiles.length, groups: groups.length, positions: 0, pairs: 0, scored: 0, rescored: 0, deferred: 0, unchanged: 0, failed: 0 }
  await matchTalentOsPositions(profiles, settings.topN, summary, excluded.positionIds)
  if (groups.length === 0) { finishRun(summary); return summary }

  const pairs: { profileId: string; candidateId: string; group: OpportunityGroup }[] = []
  for (const p of profiles) {
    const skills = [...(p.candidate?.skills ?? []), ...[p.primarySkill, p.subSkill].filter((s): s is string => !!s)]
    groups
      .map((gr) => ({ gr, s: prefilterScore(skills, p.lastJobTitle, gr) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, settings.topN)
      .forEach(({ gr }) => pairs.push({ profileId: p.id, candidateId: p.candidateId!, group: gr }))
  }
  summary.pairs += pairs.length

  const queue = [...pairs]
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let pair = queue.shift(); pair; pair = queue.shift()) {
      try {
        const built = await fitPromptAndHash(pair.candidateId, groupAsPosition(pair.group))
        if (!built) continue
        const existing = await db.opportunityMatch.findUnique({
          where: { redeploymentProfileId_groupKey: { redeploymentProfileId: pair.profileId, groupKey: pair.group.groupKey } },
          select: { inputsHash: true },
        })
        if (existing?.inputsHash === built.inputsHash) { summary.unchanged++; continue }
        if (existing && !takeRescore(summary)) continue
        const r = await runFitPrompt(built)
        const scoreData = {
          score: Math.max(0, Math.min(100, Math.round(r.fitScore))),
          rationale: r.fitSummary,
          strengths: r.fitStrengths,
          gaps: r.fitGaps,
          inputsHash: built.inputsHash,
          scoredAt: new Date(),
          promptVersion: FIT_PROMPT_VERSION,
        }
        // Re-scoring only updates the score fields: PROPOSED / DISMISSED and notes are kept
        await db.opportunityMatch.upsert({
          where: { redeploymentProfileId_groupKey: { redeploymentProfileId: pair.profileId, groupKey: pair.group.groupKey } },
          create: { redeploymentProfileId: pair.profileId, groupKey: pair.group.groupKey, ...scoreData },
          update: scoreData,
        })
        if (!existing) summary.scored++
      } catch (err) {
        // Left unscored; retried on the next run
        summary.failed++
        console.error(`[redeployment-matching] Pair ${pair.profileId}/${pair.group.groupKey} failed:`, err instanceof Error ? err.message : err)
      }
    }
  }))
  finishRun(summary)
  return summary
}

// Logs the run; when re-scores were deferred, schedules a follow-up run so they finish gradually
function finishRun(summary: MatchingSummary) {
  console.log(`[redeployment-matching] Done: re-scored ${summary.rescored} changed pair(s)${summary.deferred > 0 ? `, ${summary.deferred} deferred to the next run` : ''}`, JSON.stringify(summary))
  if (summary.deferred > 0) scheduleFollowUp()
}

const followUp = globalThis as unknown as { __redeploymentMatchFollowUp?: ReturnType<typeof setTimeout> }
function scheduleFollowUp() {
  if (followUp.__redeploymentMatchFollowUp) return
  followUp.__redeploymentMatchFollowUp = setTimeout(() => {
    followUp.__redeploymentMatchFollowUp = undefined
    console.log('[redeployment-matching] Follow-up run (deferred re-scores)')
    runRedeploymentMatching().catch((err) => console.error('[redeployment-matching] Follow-up run failed:', err instanceof Error ? err.message : err))
  }, FOLLOW_UP_MS)
}

type PoolProfile = { id: string; candidateId: string | null; primarySkill: string | null; subSkill: string | null; lastJobTitle: string | null; candidate: { skills: string[] } | null }

// TalentOS positions that can take each person (lib/assignable-positions), prefiltered the same way, scored with
// getOrComputeFitScore so the numbers equal Find Candidates / add-to-position (FitScoreCache)
async function matchTalentOsPositions(profiles: PoolProfile[], topN: number, summary: MatchingSummary, excludedPositions: Set<string>) {
  const withCandidate = profiles.filter((p): p is PoolProfile & { candidateId: string } => !!p.candidateId)
  const assignable = await getAssignablePositionsForCandidates(withCandidate.map((p) => p.candidateId), { excludeVirtuallyClosed: true })
  for (const [k, list] of assignable) assignable.set(k, list.filter((p) => !excludedPositions.has(p.id)))
  const positionIds = [...new Set([...assignable.values()].flat().map((p) => p.id))]
  summary.positions = positionIds.length
  if (positionIds.length === 0) return
  const positions = new Map((await db.position.findMany({
    where: { id: { in: positionIds } },
    select: { id: true, title: true, client: true, coreSkills: true, jdSkills: true, jdSeniority: true, jdLanguages: true, jdSummary: true, description: true },
  })).map((p) => [p.id, p]))

  const pairs: { profileId: string; candidateId: string; positionId: string }[] = []
  for (const p of withCandidate) {
    const skills = [...(p.candidate?.skills ?? []), ...[p.primarySkill, p.subSkill].filter((s): s is string => !!s)]
    ;(assignable.get(p.candidateId) ?? [])
      .map((a) => positions.get(a.id))
      .filter((pos): pos is NonNullable<typeof pos> => !!pos)
      .map((pos) => ({ pos, s: prefilter(skills, p.lastJobTitle, [...pos.coreSkills, ...pos.jdSkills], pos.title) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, topN)
      .forEach(({ pos }) => pairs.push({ profileId: p.id, candidateId: p.candidateId, positionId: pos.id }))
  }
  summary.pairs += pairs.length

  const queue = [...pairs]
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let pair = queue.shift(); pair; pair = queue.shift()) {
      try {
        const pos = positions.get(pair.positionId)!
        // Same prompt as getOrComputeFitScore → same hash: unchanged pairs are skipped without touching the cache
        const built = await fitPromptAndHash(pair.candidateId, pos)
        if (!built) continue
        const existing = await db.opportunityMatch.findUnique({
          where: { redeploymentProfileId_positionId: { redeploymentProfileId: pair.profileId, positionId: pair.positionId } },
          select: { inputsHash: true },
        })
        if (existing?.inputsHash === built.inputsHash) { summary.unchanged++; continue }
        if (existing && !takeRescore(summary)) continue
        const r = await getOrComputeFitScore(pair.candidateId, pair.positionId)
        if (!r) continue
        const scoreData = {
          score: Math.max(0, Math.min(100, Math.round(r.fitScore))),
          rationale: r.fitSummary,
          strengths: r.fitStrengths,
          gaps: r.fitGaps,
          inputsHash: built.inputsHash,
          scoredAt: new Date(),
          promptVersion: FIT_PROMPT_VERSION,
        }
        await db.opportunityMatch.upsert({
          where: { redeploymentProfileId_positionId: { redeploymentProfileId: pair.profileId, positionId: pair.positionId } },
          create: { redeploymentProfileId: pair.profileId, targetType: 'TALENTOS_POSITION', positionId: pair.positionId, ...scoreData },
          update: scoreData,
        })
        if (!existing) summary.scored++
      } catch (err) {
        summary.failed++
        console.error(`[redeployment-matching] Pair ${pair.profileId}/position ${pair.positionId} failed:`, err instanceof Error ? err.message : err)
      }
    }
  }))
}

// Debounced background run (position created / reopened / JD changed): bursts of edits trigger one run
const DEBOUNCE_MS = 60_000
const timerHolder = globalThis as unknown as { __redeploymentMatchTimer?: ReturnType<typeof setTimeout> }
export function scheduleRedeploymentMatching(reason: string) {
  if (timerHolder.__redeploymentMatchTimer) clearTimeout(timerHolder.__redeploymentMatchTimer)
  timerHolder.__redeploymentMatchTimer = setTimeout(() => {
    timerHolder.__redeploymentMatchTimer = undefined
    console.log(`[redeployment-matching] Scheduled run (${reason})`)
    runRedeploymentMatching().catch((err) => console.error('[redeployment-matching] Scheduled run failed:', err instanceof Error ? err.message : err))
  }, DEBOUNCE_MS)
}
