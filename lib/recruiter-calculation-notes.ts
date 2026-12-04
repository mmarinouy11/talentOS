import type { RecruiterTargets } from './recruiter-targets'

// "How this is calculated": shared by the Recruiter Performance report and the weekly recruiter email so both
// always say the same thing. Mirrors lib/recruiter-performance.ts; every number comes from the current settings.
export function recruiterCalculationNotes(T: RecruiterTargets, redeployWeight: number, followupDays = 5): string[] {
  const w = T.weights
  return [
    `Qualified: candidates advanced at the Screening interview, counted in the month of that decision, for the recruiter owning the candidate-position (proactive positions included). Target ${T.qualified}/month; pace = count so far ÷ business days elapsed × business days in the month.`,
    `1st submission: % of your assigned requisitions with a qualified candidate within ${T.firstSubmissionDays} business days (Mon–Fri) of kickoff (creation date, or conversion date for positions converted from proactive).`,
    `Shortlist: ${T.shortlistCount} qualified within ${T.shortlistDays} business days; partial credit (e.g. 2 of ${T.shortlistCount}) when the deadline passes short.`,
    `Both count in the month the outcome is decided (target reached or deadline passed); positions still inside the window are "in progress" and don't affect the %. Average days (met positions only) is informational.`,
    `Tech quality: passed ÷ (passed + failed) technical evaluations of candidates you screened, one per candidate-position (latest in the month); pass = tech Advance or a move past the technical stage, fail = tech Reject; Hold/pending ignored. Target ≥${T.techQualityMin}%.`,
    `Closures: candidate-positions moved to Hired in the month on requisitions, credited to the candidate-position's recruiter; Redeployment hires count ×${redeployWeight}. Target ${T.closuresTarget} (stretch ${T.closuresStretch}, not scored), capped by your open headcount ("low demand"); N/A with no open headcount.`,
    `Achievement: Qualified ${w.qualified}% · Time to submission ${w.sla}% (average of the two measures) · Tech quality ${w.tech}% · Closures ${w.closures}%. Each metric is % of its target, capped at 100%; N/A metrics are left out and the remaining weights scaled up to 100%.`,
    `Outreach (informational only, not part of achievement): candidates you moved to Contacted this month. Response rate = (moved forward to Screening or beyond + closed as "Not interested") ÷ contacted with an outcome; Contact → Screening = moved forward ÷ contacted with an outcome; still waiting = in progress, excluded. Avg days to response in business days from Contacted. Awaiting response is highlighted after ${followupDays} business days.`,
    `Expected so far (weekly email and the report's current month): Qualified is compared with target × business days elapsed ÷ business days in the month; 1st submission, shortlist and tech quality are rates compared with their targets; Closures are not prorated: On track as soon as the target is reached; otherwise "Not applicable yet" until half of the month's business days have elapsed, then Close if closures so far plus candidates in Offer/Client stage reach the target, otherwise Focus area. On track = at or above, Close = within 20%, Focus area = below. The final achievement % comes in the month-close email on the first business day of the next month.`,
    `Report icons: ✓ target reached · ◐ close (within 20% of target, or on pace for Qualified in the current month) · ○ focus area. Achievement: ✓ from 90%, ◐ from 70%.`,
  ]
}
