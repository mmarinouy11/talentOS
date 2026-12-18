import { createHash } from 'crypto'
import type { Prisma, SourceType } from '@prisma/client'
import { db } from './db'
import { callClaudeJSON, callClaudeJSONBlocks, MODELS } from './anthropic'
import { locationAllowed } from './location'
import { loadCvTextForScoring, FIT_CV_TEXT_MAX_CHARS } from './cv-text'
import { withAiFeature } from './ai-usage'
import { HIRED_CANDIDATE_POSITION_WHERE, isPositionFulfilled } from './position-fulfillment'
import { getVirtuallyClosedPositionIds } from './virtually-closed'

// Bump whenever the fit prompt, rubric or output shape changes: invalidates every cached score
export const FIT_PROMPT_VERSION = 'fit-v3'

const SYSTEM_PROMPT = `You are a recruiting intelligence system. Score how well a candidate matches a job position.
Return ONLY valid JSON with no markdown:
{
  "technicalFitScore": 0-100,
  "seniorityFitScore": 0-100,
  "domainFitScore": 0-100,
  "communicationFitScore": 0-100,
  "fitScore": 0-100,
  "fitSummary": "",
  "fitStrengths": [],
  "fitGaps": [],
  "strongestRoles": []
}
Scoring rules:
- technicalFitScore: % of required JD skills that candidate has
- seniorityFitScore: how well candidate seniority matches expected seniority
- domainFitScore: relevance of candidate experience to the role domain
- communicationFitScore: English communication, based ONLY on explicit evidence (see rules below)
- fitScore: weighted average (technical 40%, seniority 25%, domain 20%, communication 15%)
- Be honest — a 60 is a decent match, 80+ is strong, 90+ is exceptional
- fitSummary: 2-3 sentences explaining the overall match
- fitStrengths: 3-5 specific matching points
- fitGaps: 2-4 missing skills or mismatches
- Use ALL the evidence: the parsed profile, the work history and the full CV text. If the CV text shows experience, a domain or a skill, count it even when the summary or skills list omits it. Never state that something is missing when the CV text shows it
- Language neutrality: the CV may be written in Spanish, Portuguese or English. The CV's language must not change ANY dimension. Treat equivalent terms as the same skill or experience (e.g. "pruebas de regresión" = "testes de regressão" = regression testing; "Líder de Pruebas" = Test Lead; "banca" / "bancário" = banking)
- communicationFitScore rules: score only from explicit evidence of English: a stated English level (e.g. "English C1", "Inglés avanzado", "Inglês fluente"), work with English-speaking clients/teams or US/UK companies, or screening notes. Never infer English level from the language the CV is written in, and never call the candidate bilingual or fluent without explicit evidence. With no evidence at all, use 70 (neutral) and add "No evidence of English level" to fitGaps; this is not a penalty
- strongestRoles: 2-3 generic role types where this candidate is strongest overall, independent of this position (e.g. "Backend Engineer (Node.js)", "Data Engineer")`

export interface FitScoreResult {
  fitScore: number
  technicalFitScore: number
  seniorityFitScore: number
  domainFitScore: number
  communicationFitScore: number
  fitSummary: string
  fitStrengths: string[]
  fitGaps: string[]
  strongestRoles: string[]
}

// Default minimum points a suggested position's real score must beat the current one by (SystemSettings BETTER_MATCH_MIN_DELTA)
export const BETTER_MATCH_MIN_DELTA_DEFAULT = 8
// Default absolute floor for a suggested position's real score (SystemSettings BETTER_MATCH_MIN_SCORE)
export const BETTER_MATCH_MIN_SCORE_DEFAULT = 70
// Automatic Better match only below this current score (SystemSettings BETTER_MATCH_TRIGGER_SCORE)
export const BETTER_MATCH_TRIGGER_SCORE_DEFAULT = 80
export const BETTER_MATCH_AUTO_STAGES = ['APPLIED', 'CONTACTED', 'SCREENING'] as const
// Positions the cheap shortlist step may pass on to real scoring
// Only the single best shortlisted position gets a real (SMART) score
const SHORTLIST_SIZE = 1

type ScoringCandidate = {
  id: string; firstName: string; lastName: string; seniority: string | null; yearsOfExperience: number | null
  skills: string[]; languages: string[]; summary: string | null; country: string | null; cvDriveId: string | null
  cvExperience?: Prisma.JsonValue | null
  sourcedByType?: SourceType | null
}

// Parsed work history as compact text for the scoring prompt
function workHistoryText(v: Prisma.JsonValue | null | undefined): string {
  if (!Array.isArray(v) || v.length === 0) return 'Not available'
  const str = (x: unknown) => (typeof x === 'string' ? x.trim() : typeof x === 'number' ? String(x) : '')
  return v.map((e) => {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return ''
    const r = e as Record<string, unknown>
    const head = [str(r.title), str(r.company)].filter(Boolean).join(' — ')
    const dates = [str(r.startDate), str(r.endDate)].filter(Boolean).join(' – ')
    const bullets = Array.isArray(r.bullets) ? r.bullets.map(str).filter(Boolean).map((b) => `  • ${b}`).join('\n') : ''
    return [`- ${head}${dates ? ` (${dates})` : ''}`, bullets].filter(Boolean).join('\n')
  }).filter(Boolean).join('\n')
}
type ScoringPosition = {
  id: string; title: string; client: string; coreSkills: string[]; jdSkills: string[]; jdSeniority: string | null
  jdLanguages: string[]; jdSummary: string | null; description: string
}

function buildFitPrompt(candidate: ScoringCandidate, position: ScoringPosition): string {
  const coreSkills = position.coreSkills ?? []
  const nonCoreSkills = (position.jdSkills ?? []).filter((s) => !coreSkills.includes(s))

  const skillsSection = coreSkills.length > 0
    ? `CRITICAL REQUIREMENTS (must-have skills): ${coreSkills.join(', ')}
If the candidate is missing most of these critical skills, their overall fit score must be significantly penalized — ideally below 40% regardless of other strengths.

Additional skills: ${nonCoreSkills.join(', ') || 'Not specified'}`
    : `Required Skills: ${position.jdSkills.join(', ') || 'Not specified'}`

  return `POSITION:
Title: ${position.title}
Client: ${position.client}
${skillsSection}
Expected Seniority: ${position.jdSeniority ?? 'Not specified'}
Required Languages: ${position.jdLanguages.join(', ') || 'Not specified'}
Job Summary: ${position.jdSummary ?? 'Not specified'}
Full JD: ${position.description}

CANDIDATE:
Name: ${candidate.firstName} ${candidate.lastName}
Seniority: ${candidate.seniority ?? 'Not specified'}
Years of Experience: ${candidate.yearsOfExperience ?? 'Not specified'}
Skills: ${candidate.skills.join(', ') || 'Not specified'}
Languages: ${candidate.languages.join(', ') || 'Not specified'}
Summary: ${candidate.summary ?? 'Not specified'}

WORK HISTORY (parsed from the CV):
${workHistoryText(candidate.cvExperience)}`
}

// Prompt caching: the same text as before (so scores and the inputs hash are unchanged), sent as cacheable blocks —
// system prompt + rubric (identical for every call), then the position block (identical across candidates in Find
// Candidates, matching and bulk uploads), then the candidate block + CV text. Breakpoints after the first two.
const JSON_SUFFIX = '\nRespond ONLY with valid JSON. No markdown, no backticks, no explanation.'
function callFitModel(fullPrompt: string): Promise<Record<string, unknown>> {
  const split = fullPrompt.indexOf('\n\nCANDIDATE:')
  const positionPart = split > 0 ? fullPrompt.slice(0, split) : ''
  const candidatePart = split > 0 ? fullPrompt.slice(split) : fullPrompt
  return callClaudeJSONBlocks<Record<string, unknown>>(
    'SMART',
    [{ type: 'text', text: SYSTEM_PROMPT + JSON_SUFFIX, cache_control: { type: 'ephemeral' } }],
    [
      ...(positionPart ? [{ type: 'text' as const, text: positionPart, cache_control: { type: 'ephemeral' as const } }] : []),
      { type: 'text', text: candidatePart },
    ],
    { temperature: 0 },
  )
}

// The full CV text is appended only when an AI call is made. It is not part of the hash: it is derived from the
// CV file, whose ID is already hashed, so cache lookups never need to download the CV.
async function withCvText(prompt: string, cvDriveId: string | null): Promise<{ prompt: string; note: string | null }> {
  const cv = await loadCvTextForScoring(cvDriveId)
  if (!cv.text) return { prompt: `${prompt}\n\nFULL CV TEXT: Not available${cv.note ? ` (${cv.note})` : ''}`, note: cv.note }
  const header = cv.truncated
    ? `FULL CV TEXT (all pages, truncated to the first ${FIT_CV_TEXT_MAX_CHARS.toLocaleString('en-US')} characters):`
    : 'FULL CV TEXT (all pages):'
  return { prompt: `${prompt}\n\n${header}\n${cv.text}`, note: cv.note }
}

// Scoring notes that are not the model's opinion (e.g. truncated CV text) are added to the summary and gaps
function addNote(result: FitScoreResult, note: string | null): FitScoreResult {
  if (!note) return result
  return {
    ...result,
    fitSummary: `${result.fitSummary}${result.fitSummary ? ' ' : ''}(Note: ${note}.)`,
    fitGaps: result.fitGaps.includes(note) ? result.fitGaps : [...result.fitGaps, note],
  }
}

// Hash of everything that determines a score: the full prompt (candidate profile + position JD/requirements),
// the CV file, the prompt version and the model
function fitInputsHash(prompt: string, candidate: ScoringCandidate): string {
  return createHash('sha256')
    .update([FIT_PROMPT_VERSION, MODELS.SMART, SYSTEM_PROMPT, candidate.cvDriveId ?? '', prompt].join('\u0000'))
    .digest('hex')
}

// Model output values may be numbers or numeric text ("72", "72%", " 72.5 "); anything else is invalid
export function parseScore(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string') {
    const m = v.trim().match(/^(-?\d+(?:\.\d+)?)\s*%?$/)
    if (m) return Number(m[1])
  }
  return null
}
function strs(v: unknown, max = 10): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()).slice(0, max) : []
}

// Same weights as the rubric in SYSTEM_PROMPT
export const FIT_WEIGHTS = { technical: 0.4, seniority: 0.25, domain: 0.2, communication: 0.15 } as const
export function overallFromDimensions(d: { technical: number; seniority: number; domain: number; communication: number }): number {
  return Math.round((d.technical * FIT_WEIGHTS.technical + d.seniority * FIT_WEIGHTS.seniority + d.domain * FIT_WEIGHTS.domain + d.communication * FIT_WEIGHTS.communication) * 10) / 10
}

export class FitScoreFailedError extends Error {
  constructor(reason: string) { super(reason); this.name = 'FitScoreFailedError' }
}

// Validates a model result. The overall is recomputed from the dimensions when missing, invalid, or 0 while
// some dimension is > 0. Without a usable overall AND all four dimensions → null (a failed score: never stored).
export function normalizeResult(raw: Record<string, unknown> | null | undefined): FitScoreResult | null {
  if (!raw || typeof raw !== 'object') return null
  const dims = {
    technical: parseScore(raw.technicalFitScore),
    seniority: parseScore(raw.seniorityFitScore),
    domain: parseScore(raw.domainFitScore),
    communication: parseScore(raw.communicationFitScore),
  }
  const allDims = Object.values(dims).every((x) => x != null)
  const anyDimPositive = Object.values(dims).some((x) => x != null && x > 0)
  let overall = parseScore(raw.fitScore)
  if (overall == null || overall < 0 || overall > 100 || (overall === 0 && anyDimPositive)) {
    if (!allDims) return null
    overall = overallFromDimensions(dims as { technical: number; seniority: number; domain: number; communication: number })
  }
  return {
    fitScore: overall,
    technicalFitScore: dims.technical ?? 0,
    seniorityFitScore: dims.seniority ?? 0,
    domainFitScore: dims.domain ?? 0,
    communicationFitScore: dims.communication ?? 0,
    fitSummary: typeof raw.fitSummary === 'string' ? raw.fitSummary : '',
    fitStrengths: strs(raw.fitStrengths),
    fitGaps: strs(raw.fitGaps),
    strongestRoles: strs(raw.strongestRoles, 3),
  }
}

/**
 * The single source of truth for a candidate's fit against a position. Every scoring path
 * (adding to a position, re-score, better-match suggestions, future Redeployment matching) must go through here.
 * Same inputs → the cached result, so the numbers are identical everywhere and no new AI call is made.
 */
export async function getOrComputeFitScore(
  candidateId: string,
  positionId: string,
  opts: { cacheOnly?: boolean } = {},
): Promise<FitScoreResult | null> {
  const [candidate, position] = await Promise.all([
    db.candidate.findUnique({ where: { id: candidateId } }),
    db.position.findUnique({ where: { id: positionId } }),
  ])
  if (!candidate || !position) return null

  const prompt = buildFitPrompt(candidate, position)
  const inputsHash = fitInputsHash(prompt, candidate)

  const cached = await db.fitScoreCache.findUnique({
    where: { candidateId_positionId_inputsHash: { candidateId, positionId, inputsHash } },
  })
  // A cached row that doesn't validate (stored before results were checked) is ignored and recomputed
  const cachedResult = cached ? normalizeResult(cached.result as Record<string, unknown>) : null
  if (cachedResult) return cachedResult
  // cacheOnly: report whether a current score exists without spending an AI call
  if (opts.cacheOnly) return null

  const full = await withCvText(prompt, candidate.cvDriveId)
  const raw = await callFitModel(full.prompt)
  const normalized = normalizeResult(raw)
  // Failed score (no usable overall nor dimensions): never cached or stored
  if (!normalized) throw new FitScoreFailedError('the AI response had no usable fit score')
  const result = addNote(normalized, full.note)

  try {
    if (cached) {
      // Invalid legacy row with the same inputs: replace it
      await db.fitScoreCache.update({ where: { id: cached.id }, data: { result: result as unknown as Prisma.InputJsonValue, model: MODELS.SMART, promptVersion: FIT_PROMPT_VERSION } })
    } else {
      await db.fitScoreCache.create({
        data: { candidateId, positionId, inputsHash, result: result as unknown as Prisma.InputJsonValue, model: MODELS.SMART, promptVersion: FIT_PROMPT_VERSION },
      })
    }
  } catch {
    // A concurrent scoring stored the same inputs first: use that row so both callers agree
    const winner = await db.fitScoreCache.findUnique({
      where: { candidateId_positionId_inputsHash: { candidateId, positionId, inputsHash } },
    })
    const w = winner ? normalizeResult(winner.result as Record<string, unknown>) : null
    if (w) return w
  }
  return result
}

// Same prompt, rubric, model and temperature for a non-TalentOS target (e.g. a global opportunity group mapped to
// the position shape). Returns the prompt and its inputs hash so callers can skip unchanged pairs.
export type PositionLike = Omit<ScoringPosition, 'id'>

export async function fitPromptAndHash(candidateId: string, target: PositionLike): Promise<{ prompt: string; inputsHash: string; cvDriveId: string | null } | null> {
  const candidate = await db.candidate.findUnique({ where: { id: candidateId } })
  if (!candidate) return null
  const prompt = buildFitPrompt(candidate, { ...target, id: '' })
  return { prompt, inputsHash: fitInputsHash(prompt, candidate), cvDriveId: candidate.cvDriveId }
}

// Same as getOrComputeFitScore's AI call: the full CV text is appended to the prompt from fitPromptAndHash
export async function runFitPrompt(built: { prompt: string; cvDriveId: string | null }): Promise<FitScoreResult> {
  const full = await withCvText(built.prompt, built.cvDriveId)
  const raw = await callFitModel(full.prompt)
  const normalized = normalizeResult(raw)
  if (!normalized) throw new FitScoreFailedError('the AI response had no usable fit score')
  return addNote(normalized, full.note)
}

async function numberSetting(key: string, fallback: number): Promise<number> {
  const row = await db.systemSettings.findUnique({ where: { key } })
  const n = row ? Number(row.value) : NaN
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

export function getBetterMatchMinDelta(): Promise<number> {
  return numberSetting('BETTER_MATCH_MIN_DELTA', BETTER_MATCH_MIN_DELTA_DEFAULT)
}

export function getBetterMatchMinScore(): Promise<number> {
  return numberSetting('BETTER_MATCH_MIN_SCORE', BETTER_MATCH_MIN_SCORE_DEFAULT)
}

export function getBetterMatchTriggerScore(): Promise<number> {
  return numberSetting('BETTER_MATCH_TRIGGER_SCORE', BETTER_MATCH_TRIGGER_SCORE_DEFAULT)
}

// Automatic computation only for early-stage ACTIVE candidate-positions whose current score is below the trigger
export function qualifiesForAutoBetterMatch(cp: { status: string; stage: string; fitScore: number | null }, trigger: number): boolean {
  return cp.status === 'ACTIVE' && cp.fitScore != null && cp.fitScore < trigger && (BETTER_MATCH_AUTO_STAGES as readonly string[]).includes(cp.stage)
}

// Absolute floor for suggesting a position: its own minimum for the candidate's source
// (vendor/referral → vendorMinFitScore, direct → directMinFitScore), else BETTER_MATCH_MIN_SCORE
export function betterMatchFloor(
  position: { vendorMinFitScore: number | null; directMinFitScore: number | null },
  sourcedByType: SourceType | null | undefined,
  fallback: number,
): number {
  if (sourcedByType === 'VENDOR' || sourcedByType === 'REFERRAL') return position.vendorMinFitScore ?? fallback
  if (sourcedByType === 'DIRECT') return position.directMinFitScore ?? fallback
  return fallback
}

// The better-match rule, shared by scoring and scripts/recompute-better-match.ts
export function passesBetterMatch(realSuggested: number, currentScore: number, minDelta: number, floor: number): boolean {
  return realSuggested >= Math.round(currentScore) + minDelta && realSuggested >= floor
}

const MAX_OTHER_POSITIONS = 10
// A suggested position must beat the current one by at least this many points
const SUGGESTION_MIN_DELTA = 10

type OtherPosition = {
  id: string; title: string; seniority: string | null; coreSkills: string[]; topSkills: string[]
  vendorMinFitScore: number | null; directMinFitScore: number | null
}

// Other OPEN positions (requisition or proactive, not fulfilled) the candidate could fit: location allows
// their country and at least one JD/core skill overlaps their skills. Most overlap first, max 10.
async function findOtherPositions(
  currentPositionId: string,
  candidate: { country: string | null; skills: string[] },
): Promise<OtherPosition[]> {
  const candidateSkills = new Set(candidate.skills.map((s) => s.trim().toLowerCase()).filter(Boolean))
  if (candidateSkills.size === 0) return []
  // Unknown country: only positions open to anyone qualify (an empty string would match every location)
  const country = candidate.country?.trim() || '__unknown_country__'

  const positions = await db.position.findMany({
    where: { deletedAt: null, status: 'OPEN', type: { in: ['REQUISITION', 'PROACTIVE'] }, id: { not: currentPositionId } },
    select: {
      id: true, title: true, headcount: true, location: true, jdSeniority: true, coreSkills: true, jdSkills: true,
      vendorMinFitScore: true, directMinFitScore: true,
      _count: { select: { candidatePositions: { where: HIRED_CANDIDATE_POSITION_WHERE } } },
    },
  })

  // Virtually closed positions (hired + active offers cover the headcount) are never suggested
  const covered = await getVirtuallyClosedPositionIds(positions.map((p) => p.id))
  return positions
    .filter((p) => !isPositionFulfilled(p.headcount, p._count.candidatePositions) && !covered.has(p.id))
    .filter((p) => locationAllowed(p.location, country))
    .map((p) => {
      const skills = [...new Set([...p.coreSkills, ...p.jdSkills].map((s) => s.trim().toLowerCase()))]
      return { p, overlap: skills.filter((s) => candidateSkills.has(s)).length }
    })
    .filter(({ overlap }) => overlap > 0)
    .sort((a, b) => b.overlap - a.overlap)
    .slice(0, MAX_OTHER_POSITIONS)
    .map(({ p }) => ({
      id: p.id,
      vendorMinFitScore: p.vendorMinFitScore,
      directMinFitScore: p.directMinFitScore,
      title: p.title,
      seniority: p.jdSeniority,
      coreSkills: p.coreSkills,
      topSkills: p.jdSkills.filter((s) => !p.coreSkills.includes(s)).slice(0, 8),
    }))
}

const SHORTLIST_PROMPT = `You shortlist open positions for a candidate. Return ONLY JSON: { "positionIds": [] } with at most ${SHORTLIST_SIZE} ids from the list, best fit first. Do not score.`

// Cheap step: narrows the other positions to at most 2 for real scoring. Its output is never shown.
async function shortlistOtherPositions(candidate: ScoringCandidate, others: OtherPosition[]): Promise<OtherPosition[]> {
  if (others.length <= SHORTLIST_SIZE) return others
  try {
    const list = others
      .map((o) => `- id: ${o.id} | ${o.title} | seniority: ${o.seniority ?? 'n/a'} | core: ${o.coreSkills.join(', ') || 'n/a'} | skills: ${o.topSkills.join(', ') || 'n/a'}`)
      .join('\n')
    const res = await callClaudeJSON<{ positionIds?: unknown }>(
      `CANDIDATE:\nSeniority: ${candidate.seniority ?? 'n/a'}\nYears: ${candidate.yearsOfExperience ?? 'n/a'}\nSkills: ${candidate.skills.join(', ') || 'n/a'}\nSummary: ${candidate.summary ?? 'n/a'}\n\nPOSITIONS:\n${list}`,
      'FAST', SHORTLIST_PROMPT, { temperature: 0 },
    )
    const ids = strs(res.positionIds, SHORTLIST_SIZE)
    const picked = ids.map((id) => others.find((o) => o.id === id)).filter((o): o is OtherPosition => !!o)
    if (picked.length > 0) return picked
  } catch (err) {
    console.error('[fit-scorer] Shortlist failed, falling back to skill overlap:', err)
  }
  return others.slice(0, SHORTLIST_SIZE)
}

export type BetterMatch = { positionId: string; score: number; reason: string | null }

// Real scores only: the best shortlisted position whose real fit beats currentScore by the configured delta
export async function findBetterMatch(
  candidate: ScoringCandidate,
  currentPositionId: string,
  currentScore: number,
  othersIn?: OtherPosition[],
): Promise<BetterMatch | null> {
  const others = othersIn ?? await findOtherPositions(currentPositionId, candidate)
  if (others.length === 0) return null
  const [shortlist, minDelta, minScore] = await Promise.all([
    shortlistOtherPositions(candidate, others), getBetterMatchMinDelta(), getBetterMatchMinScore(),
  ])

  let best: BetterMatch | null = null
  for (const o of shortlist) {
    const r = await getOrComputeFitScore(candidate.id, o.id)
    if (!r) continue
    const score = Math.round(r.fitScore)
    const floor = betterMatchFloor(o, candidate.sourcedByType, minScore)
    if (passesBetterMatch(score, currentScore, minDelta, floor) && (!best || score > best.score)) {
      best = { positionId: o.id, score, reason: r.fitSummary.trim() || null }
    }
  }
  return best
}

// Writes a (cached) fit result onto a CandidatePosition; no AI call
export async function applyFitResult(candidatePositionId: string, result: FitScoreResult): Promise<void> {
  await db.candidatePosition.update({
    where: { id: candidatePositionId },
    data: {
      fitScore: result.fitScore,
      technicalFitScore: result.technicalFitScore,
      seniorityFitScore: result.seniorityFitScore,
      domainFitScore: result.domainFitScore,
      communicationFitScore: result.communicationFitScore,
      fitSummary: result.fitSummary,
      fitStrengths: result.fitStrengths,
      fitGaps: result.fitGaps,
      fitScoredAt: new Date(),
      fitPromptVersion: FIT_PROMPT_VERSION,
      strongestRoles: result.strongestRoles,
    },
  })
}

export type ScoreOutcome = { ok: true; fitScore: number } | { ok: false; reason: string }

// Scores a candidate-position and stores the result. A failed score is never stored (the previous score, if any,
// is kept) and is logged with the candidate-position ID and the reason.
export async function scoreCandidateForPosition(candidatePositionId: string): Promise<ScoreOutcome> {
  const cp = await db.candidatePosition.findFirst({
    where: { id: candidatePositionId },
    include: { candidate: true },
  })
  if (!cp) return { ok: false, reason: 'candidate-position not found' }

  let result: FitScoreResult | null
  try {
    result = await getOrComputeFitScore(cp.candidateId, cp.positionId)
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'unknown error'
    console.error(`[fit-scorer] Scoring failed for candidatePosition ${candidatePositionId}: ${reason}`)
    return { ok: false, reason }
  }
  if (!result) {
    console.error(`[fit-scorer] Scoring failed for candidatePosition ${candidatePositionId}: candidate or position not found`)
    return { ok: false, reason: 'candidate or position not found' }
  }

  await applyFitResult(candidatePositionId, result)
  // Better match is lazy: computed only when someone opens the candidate-in-position page (refreshBetterMatch)
  return { ok: true, fitScore: result.fitScore }
}

// Lazy Better match (candidate-in-position page only; never during bulk, portal, background or Find Candidates
// scoring). Automatic only for ACTIVE candidate-positions in Applied / Contacted / Screening whose current score is
// below BETTER_MATCH_TRIGGER_SCORE; others only on demand ("Check for a better match", force=true).
// Computed once per candidate-position and kept until its inputs change: candidate profile/CV (updatedAt, cvDriveId),
// the current score, or the set of open positions considered. The real scores themselves are cached in FitScoreCache.
// The inputs key lives in memory, so after a restart the first check repeats only the cheap shortlist call.
const betterMatchMemo = new Map<string, string>()

export type BetterMatchOutcome = { changed: boolean; skipped?: 'not-eligible' | 'unchanged' | 'no-score' }

export async function refreshBetterMatch(candidatePositionId: string, opts: { force?: boolean } = {}): Promise<BetterMatchOutcome> {
  const cp = await db.candidatePosition.findFirst({
    where: { id: candidatePositionId },
    include: { candidate: true },
  })
  if (!cp || cp.fitScore == null || cp.status !== 'ACTIVE') return { changed: false, skipped: 'no-score' }
  if (!opts.force && !qualifiesForAutoBetterMatch(cp, await getBetterMatchTriggerScore())) return { changed: false, skipped: 'not-eligible' }

  const others = await findOtherPositions(cp.positionId, cp.candidate)
  const inputsKey = [
    cp.candidate.updatedAt.getTime(), cp.candidate.cvDriveId ?? '', cp.fitScore, cp.fitScoredAt?.getTime() ?? 0,
    others.map((o) => o.id).sort().join(','),
  ].join('|')
  if (betterMatchMemo.get(cp.id) === inputsKey) return { changed: false, skipped: 'unchanged' }

  let match: BetterMatch | null = null
  try {
    match = await withAiFeature('better-match', () => findBetterMatch(cp.candidate, cp.positionId, cp.fitScore!, others))
  } catch (err) {
    console.error(`[fit-scorer] Better-match lookup failed for candidatePosition ${candidatePositionId}:`, err)
    return { changed: false }
  }
  betterMatchMemo.set(cp.id, inputsKey)
  if (betterMatchMemo.size > 5000) betterMatchMemo.delete(betterMatchMemo.keys().next().value as string)
  const next = { suggestedPositionId: match?.positionId ?? null, suggestedPositionScore: match?.score ?? null, suggestedPositionReason: match?.reason ?? null }
  const changed = next.suggestedPositionId !== cp.suggestedPositionId || next.suggestedPositionScore !== cp.suggestedPositionScore
  if (changed || next.suggestedPositionReason !== cp.suggestedPositionReason) {
    await db.candidatePosition.update({ where: { id: candidatePositionId }, data: next })
  }
  return { changed }
}
