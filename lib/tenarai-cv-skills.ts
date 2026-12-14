// Tenarai CV skills section: which candidate skills to highlight (evidence for the position's CORE skills) and
// role-fit categories. One FAST call at temperature 0 per candidate-position + CV version + core skills, cached in
// TenaraiCvSkillCache. Generation-time only: never used by fit scoring. On any failure → literal matching.
import { createHash } from 'crypto'
import { db } from '@/lib/db'
import { callClaudeJSON } from '@/lib/anthropic'
import { withAiFeature } from '@/lib/ai-usage'
import { skillsMatch } from '@/lib/talent-prefilter'
import type { CvExperienceEntry } from '@/lib/templates/tenarai-cv'

const VERSION = 'tcv-skills-v1'
const MAX_CATEGORIES = 6
const MAX_OTHER = 4

export interface SkillGroup { category: string; skills: string[] }
export interface CoreSkillEvidence { coreSkill: string; shown: boolean; labels: string[]; evidence: string; fromExperience: boolean }
export interface TenaraiSkillsResult {
  highlight: string[] // labels to highlight (lowercased comparison in the template)
  groups: SkillGroup[] | null // null → template's default technical categories
  evidence: CoreSkillEvidence[]
  source: 'ai' | 'cache' | 'literal'
}

const key = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

export function literalHighlight(skills: string[], coreSkills: string[]): string[] {
  return skills.filter((skill) => coreSkills.some((cs) => skillsMatch(skill, cs)))
}

interface AiAnswer {
  coreSkills?: { coreSkill?: unknown; shown?: unknown; labels?: unknown; evidence?: unknown }[]
  categories?: { name?: unknown; skills?: unknown }[]
}

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()) : [])

// Keep only what the candidate really has; every candidate skill ends up in exactly one category
export function validateAnswer(ans: AiAnswer, skills: string[], coreSkills: string[]): Omit<TenaraiSkillsResult, 'source'> {
  const byKey = new Map(skills.map((s) => [key(s), s]))
  const coreByKey = new Map(coreSkills.map((s) => [key(s), s]))
  const evidence: CoreSkillEvidence[] = []
  const highlight = new Set<string>()
  const experienceOnly = new Set<string>() // core skill names added as chips

  for (const item of Array.isArray(ans.coreSkills) ? ans.coreSkills : []) {
    const core = typeof item.coreSkill === 'string' ? coreByKey.get(key(item.coreSkill)) : undefined
    if (!core || evidence.some((e) => e.coreSkill === core)) continue
    const shown = item.shown === true || item.shown === 'yes'
    const labels = strs(item.labels).map((l) => byKey.get(key(l))).filter((l): l is string => !!l)
    const ev = typeof item.evidence === 'string' ? item.evidence.trim().slice(0, 300) : ''
    const fromExperience = shown && labels.length === 0 && ev !== ''
    if (shown) {
      labels.forEach((l) => highlight.add(l))
      if (fromExperience && !byKey.has(key(core))) experienceOnly.add(core)
      else if (fromExperience) highlight.add(byKey.get(key(core))!)
    }
    evidence.push({ coreSkill: core, shown: shown && (labels.length > 0 || fromExperience), labels, evidence: ev, fromExperience })
  }
  experienceOnly.forEach((c) => highlight.add(c))

  // Categories
  const placed = new Set<string>()
  let groups: SkillGroup[] = []
  for (const c of Array.isArray(ans.categories) ? ans.categories : []) {
    const name = typeof c.name === 'string' ? c.name.trim().slice(0, 40) : ''
    if (!name) continue
    const items: string[] = []
    for (const raw of strs(c.skills)) {
      const k = key(raw)
      const label = byKey.get(k) ?? (experienceOnly.has(coreByKey.get(k) ?? '') ? coreByKey.get(k) : undefined)
      if (!label || placed.has(key(label))) continue
      placed.add(key(label)); items.push(label)
    }
    if (items.length === 0) continue
    const existing = groups.find((g) => key(g.category) === key(name))
    if (existing) existing.skills.push(...items); else groups.push({ category: name, skills: items })
  }
  // Experience-only core skills the model didn't place → first category; missing candidate skills → Other
  const missingCore = [...experienceOnly].filter((c) => !placed.has(key(c)))
  if (missingCore.length) {
    if (groups.length) groups[0].skills.push(...missingCore); else groups.push({ category: 'Core skills', skills: missingCore })
    missingCore.forEach((c) => placed.add(key(c)))
  }
  const missing = skills.filter((s) => !placed.has(key(s)))
  let other = groups.find((g) => key(g.category) === 'other')
  groups = groups.filter((g) => g !== other)
  if (missing.length) other = { category: 'Other', skills: [...(other?.skills ?? []), ...missing] }
  // Too many categories → merge the smallest into Other
  while (groups.length > MAX_CATEGORIES - (other ? 1 : 0)) {
    groups.sort((a, b) => b.skills.length - a.skills.length)
    const small = groups.pop()!
    other = { category: 'Other', skills: [...(other?.skills ?? []), ...small.skills] }
  }
  const ordered = [...groups]
  if (other?.skills.length) ordered.push({ category: 'Other', skills: other.skills })
  // A useful grouping needs at least 2 real categories and a small Other
  const usable = groups.length >= 2 && (other?.skills.length ?? 0) <= Math.max(MAX_OTHER, Math.ceil(skills.length * 0.2))
  return { highlight: [...highlight], groups: usable ? ordered : null, evidence }
}

function experienceText(experience: CvExperienceEntry[]): string {
  return experience.slice(0, 12).map((e) => `- ${e.title} at ${e.company} (${e.startDate} – ${e.endDate})\n${e.bullets.slice(0, 8).map((b) => `  • ${b}`).join('\n')}`).join('\n').slice(0, 12000)
}

export async function getTenaraiCvSkills(input: {
  candidatePositionId: string
  cvVersion: string // e.g. cvDriveId
  positionTitle: string
  coreSkills: string[]
  skills: string[]
  experience: CvExperienceEntry[]
}): Promise<TenaraiSkillsResult> {
  const { coreSkills, skills, experience } = input
  const literal = (): TenaraiSkillsResult => ({ highlight: literalHighlight(skills, coreSkills), groups: null, evidence: [], source: 'literal' })
  if (skills.length === 0 && coreSkills.length === 0) return literal()

  const cacheKey = createHash('sha256').update(JSON.stringify([
    VERSION, input.cvVersion, input.positionTitle, [...coreSkills].map(key).sort(), skills, experience,
  ])).digest('hex')

  try {
    const cached = await db.tenaraiCvSkillCache.findUnique({ where: { candidatePositionId_cacheKey: { candidatePositionId: input.candidatePositionId, cacheKey } } })
    if (cached) return { ...(cached.result as unknown as Omit<TenaraiSkillsResult, 'source'>), source: 'cache' }
  } catch (err) {
    console.error('[tenarai-cv] skills cache read failed:', err)
  }

  const system = `You prepare the skills section of an anonymized CV that a staffing company sends to a client for one position.
Rules:
- Use ONLY the candidate's skills list and work history below. Never invent skills.
- For EACH core skill of the position decide if the candidate shows it ("shown": true/false).
  "labels": the candidate's skill labels (copied EXACTLY from their list) that demonstrate that core skill; may be empty.
  "evidence": one short snippet (max 20 words) quoted or closely paraphrased from the skills list or work history; empty when not shown.
  If the core skill is shown ONLY in the work history (no label in the list fits), set "shown": true, "labels": [] and give the evidence.
- Group ALL of the candidate's skills (every label, copied exactly, each in exactly one category) into 3 to 6 categories that make sense for this position's domain. Examples: Workday/HRIS roles → "Workday modules", "Integrations & data", "HR processes", "Project & change management"; software developers → "Languages", "Frameworks", "Cloud & DevOps", "AI & Data", "Methodologies", "Soft Skills".
  Also place every core skill that is shown ONLY in the work history into the most fitting category, written exactly as the core skill name.
  Use "Other" only as a last resort, with at most a few items.
Return JSON: {"coreSkills":[{"coreSkill":"...","shown":true,"labels":["..."],"evidence":"..."}],"categories":[{"name":"...","skills":["..."]}]}`

  const prompt = `Position: ${input.positionTitle}
Core skills of the position: ${JSON.stringify(coreSkills)}

Candidate skills list: ${JSON.stringify(skills)}

Candidate work history:
${experienceText(experience) || '(none)'}`

  try {
    const ans = await withAiFeature('tenarai-cv', () => callClaudeJSON<AiAnswer>(prompt, 'FAST', system, { temperature: 0, maxTokens: 4096, failOnTruncation: true }))
    const result = validateAnswer(ans, skills, coreSkills)
    try {
      await db.tenaraiCvSkillCache.upsert({
        where: { candidatePositionId_cacheKey: { candidatePositionId: input.candidatePositionId, cacheKey } },
        create: { candidatePositionId: input.candidatePositionId, cacheKey, result: result as object },
        update: { result: result as object },
      })
    } catch (err) {
      console.error('[tenarai-cv] skills cache write failed:', err)
    }
    return { ...result, source: 'ai' }
  } catch (err) {
    console.error(`[tenarai-cv] skills call failed for candidate-position ${input.candidatePositionId}, using literal matching:`, err instanceof Error ? err.message : err)
    return literal()
  }
}
