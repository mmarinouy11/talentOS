import { db } from './db'

// Adaptive auto-scoring in Find Candidates (SystemSettings, /settings)
export const FIND_CANDIDATES_DEFAULTS = {
  FIND_CANDIDATES_STRONG_COUNT: { value: '5', description: 'Find Candidates: if a batch of 15 has at least this many strong scores, the next 15 are scored automatically.' },
  FIND_CANDIDATES_STRONG_SCORE: { value: '70', description: 'Find Candidates: fit score that counts as "strong" for automatic extra scoring.' },
  FIND_CANDIDATES_AUTO_MAX: { value: '30', description: 'Find Candidates: maximum candidates scored automatically per search (cached scores are free and not counted).' },
} as const

// One-time: the old default 45 becomes 30 (a value someone set themselves is left alone). Marker key stops it
// from ever running again, so an admin who later chooses 45 keeps it.
const AUTO_MAX_MIGRATION_KEY = 'FIND_CANDIDATES_AUTO_MAX_DEFAULT_30'
async function migrateAutoMaxDefault() {
  const done = await db.systemSettings.findUnique({ where: { key: AUTO_MAX_MIGRATION_KEY } })
  if (done) return
  const changed = await db.systemSettings.updateMany({ where: { key: 'FIND_CANDIDATES_AUTO_MAX', value: '45' }, data: { value: '30' } })
  await db.systemSettings.upsert({
    where: { key: AUTO_MAX_MIGRATION_KEY }, update: {},
    create: { key: AUTO_MAX_MIGRATION_KEY, value: changed.count > 0 ? 'changed 45 → 30' : 'kept', description: 'One-time change of the Find Candidates auto-scoring default (managed automatically).' },
  })
}

export async function getFindCandidatesSettings(): Promise<{ strongCount: number; strongScore: number; autoMax: number }> {
  await migrateAutoMaxDefault()
  await Promise.all(Object.entries(FIND_CANDIDATES_DEFAULTS).map(([key, d]) =>
    db.systemSettings.upsert({ where: { key }, update: {}, create: { key, value: d.value, description: d.description } }),
  ))
  const rows = await db.systemSettings.findMany({ where: { key: { in: Object.keys(FIND_CANDIDATES_DEFAULTS) } } })
  const num = (k: keyof typeof FIND_CANDIDATES_DEFAULTS) => {
    const n = Number(rows.find((r) => r.key === k)?.value)
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : Number(FIND_CANDIDATES_DEFAULTS[k].value)
  }
  return { strongCount: num('FIND_CANDIDATES_STRONG_COUNT'), strongScore: num('FIND_CANDIDATES_STRONG_SCORE'), autoMax: num('FIND_CANDIDATES_AUTO_MAX') }
}
