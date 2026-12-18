import { db } from './db'
import { elapsedBusinessDaysInTz } from './business-days'
import { getVirtuallyClosedPositionIds } from './virtually-closed'

// Outreach (informational, NOT part of achievement). One calculation shared by the Recruiter Performance report
// and the weekly recruiter email.
// - Contacted: candidate-positions whose first move to CONTACTED happened in the month, credited to the
//   candidate-position's recruiter
// - Outcome (first after contact): moved forward to Screening or beyond, or closed (Rejected / On Hold) — a close
//   with reason NOT_INTERESTED counts as a response. No outcome yet → "in progress", excluded from the rates
// - Response rate = (forward + not interested) ÷ contacted with an outcome
// - Contact → Screening = forward ÷ contacted with an outcome
// - Avg days to response = business days from Contacted to the response (forward or not interested)
const TZ = 'America/Montevideo'
const FORWARD = new Set(['SCREENING', 'TECHNICAL_INTERVIEW', 'MANAGER_INTERVIEW', 'CLIENT_INTERVIEW', 'OFFER', 'HIRED'])
const CLOSED = new Set(['REJECTED', 'WITHDRAWN'])

export interface OutreachStats {
  contacted: number
  withOutcome: number
  inProgress: number
  responded: number
  forward: number
  notInterested: number
  responseRate: number | null // %
  contactToScreening: number | null // %
  avgDaysToResponse: number | null // business days
  // Currently in Contacted longer than CONTACTED_FOLLOWUP_DAYS business days (any contact date)
  awaitingOverdue: { cpId: string; positionId: string; candidateName: string; positionTitle: string; positionClient: string; businessDays: number }[]
}

const empty = (): OutreachStats => ({
  contacted: 0, withOutcome: 0, inProgress: 0, responded: 0, forward: 0, notInterested: 0,
  responseRate: null, contactToScreening: null, avgDaysToResponse: null, awaitingOverdue: [],
})

export async function computeOutreach(monthStart: Date, monthEnd: Date, now: Date, followupDays: number): Promise<Map<string, OutreachStats>> {
  const out = new Map<string, OutreachStats>()
  const get = (rid: string) => { let s = out.get(rid); if (!s) { s = empty(); out.set(rid, s) } return s }

  // First contact per candidate-position, when it falls in the month
  const firstContacts = await db.$queryRaw<{ cpId: string; recruiterId: string; contactedAt: Date; live: boolean }[]>`
    SELECT sh."candidatePositionId" AS "cpId", cp."recruiterId", MIN(sh."movedAt") AS "contactedAt",
      (cp."status" = 'ACTIVE' AND p."status" = 'OPEN' AND p."deletedAt" IS NULL) AS "live"
    FROM "StageHistory" sh
    JOIN "CandidatePosition" cp ON cp.id = sh."candidatePositionId"
    JOIN "Candidate" c ON c.id = cp."candidateId"
    JOIN "Position" p ON p.id = cp."positionId"
    WHERE sh."toStage" = 'CONTACTED' AND cp."recruiterId" IS NOT NULL AND c."deletedAt" IS NULL
    GROUP BY sh."candidatePositionId", cp."recruiterId", cp."status", p."status", p."deletedAt"
    HAVING MIN(sh."movedAt") >= ${monthStart} AND MIN(sh."movedAt") <= ${monthEnd}
  `
  const ids = firstContacts.map((r) => r.cpId)
  const later = ids.length > 0 ? await db.stageHistory.findMany({
    where: { candidatePositionId: { in: ids } },
    select: { candidatePositionId: true, toStage: true, movedAt: true, reason: true },
    orderBy: { movedAt: 'asc' },
  }) : []
  const byCp = new Map<string, typeof later>()
  for (const h of later) byCp.set(h.candidatePositionId, [...(byCp.get(h.candidatePositionId) ?? []), h])

  const daysByRecruiter = new Map<string, number[]>()
  for (const fc of firstContacts) {
    const s = get(fc.recruiterId)
    s.contacted++
    const contactedAt = new Date(fc.contactedAt)
    const outcome = (byCp.get(fc.cpId) ?? []).find((h) => h.movedAt > contactedAt && (FORWARD.has(h.toStage) || CLOSED.has(h.toStage)))
    // No outcome yet: "in progress" only while the candidate-position is Active on an OPEN position (not cancelled,
    // closed, filled or on hold); otherwise it stays counted as contacted but is not in progress
    if (!outcome) { if (fc.live) s.inProgress++; continue }
    s.withOutcome++
    const isForward = FORWARD.has(outcome.toStage)
    const isNotInterested = CLOSED.has(outcome.toStage) && outcome.reason === 'NOT_INTERESTED'
    if (isForward) s.forward++
    if (isNotInterested) s.notInterested++
    if (isForward || isNotInterested) {
      s.responded++
      daysByRecruiter.set(fc.recruiterId, [...(daysByRecruiter.get(fc.recruiterId) ?? []), elapsedBusinessDaysInTz(contactedAt, outcome.movedAt, TZ)])
    }
  }

  // Awaiting response now, past the follow-up window
  const current = await db.candidatePosition.findMany({
    where: { stage: 'CONTACTED', status: 'ACTIVE', candidate: { deletedAt: null }, position: { deletedAt: null, status: 'OPEN' } },
    select: {
      id: true, recruiterId: true, stageEnteredAt: true, positionId: true,
      candidate: { select: { firstName: true, lastName: true } }, position: { select: { title: true, client: true } },
    },
  })
  // Positions covered by an offer (virtually closed) get no follow-up reminders
  const covered = await getVirtuallyClosedPositionIds([...new Set(current.map((c) => c.positionId))])
  for (const cp of current) {
    if (covered.has(cp.positionId)) continue
    const bd = elapsedBusinessDaysInTz(cp.stageEnteredAt, now, TZ)
    if (bd < followupDays) continue
    get(cp.recruiterId).awaitingOverdue.push({
      cpId: cp.id, positionId: cp.positionId, candidateName: `${cp.candidate.firstName} ${cp.candidate.lastName}`.trim(),
      positionTitle: cp.position.title, positionClient: cp.position.client, businessDays: bd,
    })
  }

  for (const [rid, s] of out) {
    if (s.withOutcome > 0) {
      s.responseRate = Math.round((s.responded / s.withOutcome) * 100)
      s.contactToScreening = Math.round((s.forward / s.withOutcome) * 100)
    }
    const days = daysByRecruiter.get(rid) ?? []
    s.avgDaysToResponse = days.length > 0 ? Math.round((days.reduce((a, b) => a + b, 0) / days.length) * 10) / 10 : null
    s.awaitingOverdue.sort((a, b) => b.businessDays - a.businessDays)
  }
  return out
}

export const emptyOutreach = empty
