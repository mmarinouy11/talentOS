import cron from 'node-cron'
import { sendRecruiterWeeklyEmails } from './recruiter-weekly-email'

let started = false

// Fridays 17:00 America/Montevideo: each recruiter's own results (RECRUITER_WEEKLY_EMAIL_ENABLED)
export function startRecruiterWeeklyCron() {
  if (started) {
    console.log('[recruiter-weekly] Cron already started, skipping duplicate registration')
    return
  }
  started = true
  cron.schedule('0 17 * * 5', () => {
    sendRecruiterWeeklyEmails().catch((err) => console.error('[recruiter-weekly] Send failed:', err instanceof Error ? err.message : err))
  }, { timezone: 'America/Montevideo' })
  console.log('[recruiter-weekly] Scheduled Fridays at 17:00 America/Montevideo')
}
