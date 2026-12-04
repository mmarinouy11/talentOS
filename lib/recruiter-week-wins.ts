import { db } from './db'

// "This week's wins" for the weekly email: this week (Monday 00:00 Montevideo → now) vs the previous week, by the
// candidate-position's recruiter. Qualified = Screening Advance decisions; interviews = scheduled in the week
// (scheduled or completed); offers / hires = moves to Offer / Hired.
const TZ_OFFSET_FALLBACK = '-03:00'

export interface WeekCounts { qualified: number; interviews: number; offers: number; hires: number }
export interface WeekWins { thisWeek: WeekCounts; lastWeek: WeekCounts }

function mondayStart(now: Date): Date {
  // Calendar day in Montevideo, then back to Monday 00:00 Montevideo
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Montevideo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  const local = new Date(`${ymd}T00:00:00${TZ_OFFSET_FALLBACK}`)
  const dow = (new Date(`${ymd}T12:00:00Z`).getUTCDay() + 6) % 7 // Monday = 0
  return new Date(local.getTime() - dow * 86_400_000)
}

const zero = (): WeekCounts => ({ qualified: 0, interviews: 0, offers: 0, hires: 0 })

export async function getWeekWins(now: Date = new Date()): Promise<Map<string, WeekWins>> {
  const thisStart = mondayStart(now)
  const lastStart = new Date(thisStart.getTime() - 7 * 86_400_000)
  const [qualified, interviews, moves] = await Promise.all([
    db.$queryRaw<{ recruiterId: string; at: Date }[]>`
      SELECT cp."recruiterId", COALESCE(i."decidedAt", i."updatedAt") AS at
      FROM "Interview" i JOIN "CandidatePosition" cp ON cp.id = i."candidatePositionId"
      WHERE i."stage" = 'SCREENING' AND i."decision" = 'ADVANCE'
        AND COALESCE(i."decidedAt", i."updatedAt") >= ${lastStart} AND COALESCE(i."decidedAt", i."updatedAt") <= ${now}`,
    db.$queryRaw<{ recruiterId: string; at: Date }[]>`
      SELECT cp."recruiterId", i."scheduledAt" AS at
      FROM "Interview" i JOIN "CandidatePosition" cp ON cp.id = i."candidatePositionId"
      WHERE i."status" IN ('SCHEDULED', 'COMPLETED') AND i."scheduledAt" >= ${lastStart} AND i."scheduledAt" <= ${now}`,
    db.$queryRaw<{ recruiterId: string; at: Date; toStage: string }[]>`
      SELECT cp."recruiterId", sh."movedAt" AS at, sh."toStage"::text AS "toStage"
      FROM "StageHistory" sh JOIN "CandidatePosition" cp ON cp.id = sh."candidatePositionId"
      WHERE sh."toStage" IN ('OFFER', 'HIRED') AND sh."movedAt" >= ${lastStart} AND sh."movedAt" <= ${now}`,
  ])
  const out = new Map<string, WeekWins>()
  const bucket = (rid: string, at: Date) => {
    let w = out.get(rid)
    if (!w) { w = { thisWeek: zero(), lastWeek: zero() }; out.set(rid, w) }
    return new Date(at) >= thisStart ? w.thisWeek : w.lastWeek
  }
  for (const r of qualified) bucket(r.recruiterId, r.at).qualified++
  for (const r of interviews) bucket(r.recruiterId, r.at).interviews++
  for (const r of moves) {
    const b = bucket(r.recruiterId, r.at)
    if (r.toStage === 'OFFER') b.offers++; else b.hires++
  }
  return out
}

export const emptyWeekWins = (): WeekWins => ({ thisWeek: zero(), lastWeek: zero() })
