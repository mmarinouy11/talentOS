import { db } from './db'

// Recruiter Performance targets (SystemSettings, /settings → "Recruiter targets"). Seeded with the
// historical values; existing values are never overwritten.
export const RECRUITER_TARGET_DEFAULTS = {
  RECRUITER_QUALIFIED_TARGET: { value: 30, description: 'Recruiter Performance: qualified candidates per month.' },
  RECRUITER_FIRST_SUBMISSION_DAYS: { value: 3, description: 'Recruiter Performance: business days to the 1st submission (qualified candidate) on a position.' },
  RECRUITER_SHORTLIST_COUNT: { value: 3, description: 'Recruiter Performance: shortlist size (qualified candidates) per position.' },
  RECRUITER_SHORTLIST_DAYS: { value: 5, description: 'Recruiter Performance: business days to reach the shortlist.' },
  RECRUITER_TECH_QUALITY_MIN: { value: 60, description: 'Recruiter Performance: tech evaluation pass rate target (%).' },
  RECRUITER_CLOSURES_TARGET: { value: 3, description: 'Recruiter Performance: monthly Closures target (capped by open headcount).' },
  RECRUITER_CLOSURES_STRETCH: { value: 4, description: 'Recruiter Performance: monthly Closures stretch goal.' },
  RECRUITER_WEIGHT_QUALIFIED: { value: 25, description: 'Recruiter Performance: achievement weight of Qualified (%). The four weights must sum 100.' },
  RECRUITER_WEIGHT_TIME_TO_SUBMISSION: { value: 25, description: 'Recruiter Performance: achievement weight of Time to submission (%).' },
  RECRUITER_WEIGHT_TECH_QUALITY: { value: 20, description: 'Recruiter Performance: achievement weight of Tech evaluation quality (%).' },
  RECRUITER_WEIGHT_CLOSURES: { value: 30, description: 'Recruiter Performance: achievement weight of Closures (%).' },
} as const

export type RecruiterTargetKey = keyof typeof RECRUITER_TARGET_DEFAULTS
export const RECRUITER_TARGET_KEYS = Object.keys(RECRUITER_TARGET_DEFAULTS) as RecruiterTargetKey[]
export const RECRUITER_WEIGHT_KEYS = ['RECRUITER_WEIGHT_QUALIFIED', 'RECRUITER_WEIGHT_TIME_TO_SUBMISSION', 'RECRUITER_WEIGHT_TECH_QUALITY', 'RECRUITER_WEIGHT_CLOSURES'] as const

export interface RecruiterTargets {
  qualified: number
  firstSubmissionDays: number
  shortlistCount: number
  shortlistDays: number
  techQualityMin: number // percent
  closuresTarget: number
  closuresStretch: number
  weights: { qualified: number; sla: number; tech: number; closures: number } // percent, sum 100
}

export async function seedRecruiterTargets() {
  await Promise.all(Object.entries(RECRUITER_TARGET_DEFAULTS).map(([key, d]) =>
    db.systemSettings.upsert({ where: { key }, update: {}, create: { key, value: String(d.value), description: d.description } }),
  ))
}

export async function getRecruiterTargets(): Promise<RecruiterTargets> {
  await seedRecruiterTargets()
  const rows = await db.systemSettings.findMany({ where: { key: { in: RECRUITER_TARGET_KEYS } } })
  const v = (k: RecruiterTargetKey, allowZero = false) => {
    const n = Number(rows.find((r) => r.key === k)?.value)
    return Number.isFinite(n) && (allowZero ? n >= 0 : n > 0) ? n : RECRUITER_TARGET_DEFAULTS[k].value
  }
  let weights = {
    qualified: v('RECRUITER_WEIGHT_QUALIFIED', true),
    sla: v('RECRUITER_WEIGHT_TIME_TO_SUBMISSION', true),
    tech: v('RECRUITER_WEIGHT_TECH_QUALITY', true),
    closures: v('RECRUITER_WEIGHT_CLOSURES', true),
  }
  // Stored weights that don't sum 100 (edited outside /settings): fall back to the defaults
  if (Math.round(weights.qualified + weights.sla + weights.tech + weights.closures) !== 100) {
    weights = { qualified: 25, sla: 25, tech: 20, closures: 30 }
  }
  return {
    qualified: v('RECRUITER_QUALIFIED_TARGET'),
    firstSubmissionDays: Math.round(v('RECRUITER_FIRST_SUBMISSION_DAYS')),
    shortlistCount: Math.round(v('RECRUITER_SHORTLIST_COUNT')),
    shortlistDays: Math.round(v('RECRUITER_SHORTLIST_DAYS')),
    techQualityMin: v('RECRUITER_TECH_QUALITY_MIN'),
    closuresTarget: v('RECRUITER_CLOSURES_TARGET'),
    closuresStretch: v('RECRUITER_CLOSURES_STRETCH'),
    weights,
  }
}

// Validates the four weights for a combined save (integers 0–100, sum exactly 100)
export function validateWeights(raw: unknown): { ok: true; values: Record<(typeof RECRUITER_WEIGHT_KEYS)[number], number> } | { ok: false; error: string } {
  const obj = (raw ?? {}) as Record<string, unknown>
  const values = {} as Record<(typeof RECRUITER_WEIGHT_KEYS)[number], number>
  for (const k of RECRUITER_WEIGHT_KEYS) {
    const n = Number(obj[k])
    if (!Number.isFinite(n) || n < 0 || n > 100) return { ok: false, error: `${k} must be a number between 0 and 100` }
    values[k] = n
  }
  const sum = Object.values(values).reduce((a, b) => a + b, 0)
  if (Math.abs(sum - 100) > 1e-9) return { ok: false, error: `The four weights must sum 100 (now ${sum})` }
  return { ok: true, values }
}
