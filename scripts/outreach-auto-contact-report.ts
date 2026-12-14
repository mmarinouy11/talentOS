// READ-ONLY report: how much past outreach numbers are inflated by scheduling emails that auto-moved
// Applied → Contacted (auto-move for scheduling emails was turned off; past data is not changed).
//
//   npx tsx scripts/outreach-auto-contact-report.ts --recruiter=adriana     (name or email, case-insensitive)
//
// For the recruiter's candidate-positions it counts the auto moves to Contacted ("Auto: email sent to candidate")
// that coincide with a scheduling email to that candidate-position (within 5 minutes), and of those how many were
// moved to Screening (or beyond) the SAME day (Montevideo). Prints counts only; never writes anything.
import { formatInTimeZone } from 'date-fns-tz'
import { db } from '../lib/db'

const TZ = 'America/Montevideo'
const FORWARD = new Set(['SCREENING', 'TECHNICAL_INTERVIEW', 'MANAGER_INTERVIEW', 'CLIENT_INTERVIEW', 'OFFER', 'HIRED'])
const arg = process.argv.find((a) => a.startsWith('--recruiter='))?.split('=')[1]?.trim()

async function main() {
  if (!arg) { console.error('Usage: --recruiter=<name or email>'); process.exit(1) }
  const users = await db.user.findMany({
    where: { OR: [{ name: { contains: arg, mode: 'insensitive' } }, { email: { contains: arg, mode: 'insensitive' } }] },
    select: { id: true, name: true },
  })
  if (users.length !== 1) {
    console.error(users.length === 0 ? 'No user matches.' : `Several users match: ${users.map((u) => u.name).join(', ')} — be more specific.`)
    process.exit(1)
  }
  const user = users[0]
  const autoMoves = await db.stageHistory.findMany({
    where: { toStage: 'CONTACTED', notes: 'Auto: email sent to candidate', candidatePosition: { recruiterId: user.id } },
    select: { candidatePositionId: true, movedAt: true, candidatePosition: { select: { stage: true } } },
  })
  let bySchedulingEmail = 0, sameDayScreening = 0, stillContacted = 0, sameDayAndStillContacted = 0
  for (const m of autoMoves) {
    const win = 5 * 60_000
    const email = await db.emailLog.findFirst({
      where: { candidatePositionId: m.candidatePositionId, template: 'scheduling_request', sentAt: { gte: new Date(m.movedAt.getTime() - win), lte: new Date(m.movedAt.getTime() + win) } },
      select: { id: true },
    })
    if (!email) continue
    bySchedulingEmail++
    const day = formatInTimeZone(m.movedAt, TZ, 'yyyy-MM-dd')
    const next = await db.stageHistory.findFirst({
      where: { candidatePositionId: m.candidatePositionId, movedAt: { gt: m.movedAt } },
      orderBy: { movedAt: 'asc' }, select: { toStage: true, movedAt: true },
    })
    const isContactedNow = m.candidatePosition.stage === 'CONTACTED'
    if (isContactedNow) stillContacted++
    if (next && FORWARD.has(next.toStage) && formatInTimeZone(next.movedAt, TZ, 'yyyy-MM-dd') === day) {
      sameDayScreening++
      if (isContactedNow) sameDayAndStillContacted++
    }
  }
  console.log(`Recruiter: ${user.name}`)
  console.log(`Auto moves to Contacted (any email):                        ${autoMoves.length}`)
  console.log(`  …caused by a scheduling email:                            ${bySchedulingEmail}`)
  console.log(`  …then moved to Screening or beyond the SAME day:          ${sameDayScreening}`)
  console.log(`  …caused by a scheduling email and still in Contacted now: ${stillContacted}`)
  if (sameDayAndStillContacted) console.log(`  (moved forward the same day but back in Contacted now:   ${sameDayAndStillContacted})`)
}

main().catch((e) => { console.error(e); process.exit(1) }).finally(() => db.$disconnect())
