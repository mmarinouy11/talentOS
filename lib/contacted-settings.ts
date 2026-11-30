import { db } from './db'

// Business days a candidate may stay in Contacted before the recruiter should follow up (home + weekly email)
export const CONTACTED_FOLLOWUP_DAYS_KEY = 'CONTACTED_FOLLOWUP_DAYS'
const DEFAULT_FOLLOWUP_DAYS = 5

export async function getContactedFollowupDays(): Promise<number> {
  const row = await db.systemSettings.upsert({
    where: { key: CONTACTED_FOLLOWUP_DAYS_KEY },
    update: {},
    create: { key: CONTACTED_FOLLOWUP_DAYS_KEY, value: String(DEFAULT_FOLLOWUP_DAYS), description: 'Business days a candidate can stay in Contacted before it is highlighted for follow-up (home screen and weekly recruiter email).' },
  })
  const n = Number(row.value)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : DEFAULT_FOLLOWUP_DAYS
}
