import cron from 'node-cron'
import { sendRecruiterWeeklyEmails, sendRecruiterMonthCloseEmails } from './recruiter-weekly-email'
import { formatInTimeZone } from 'date-fns-tz'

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
  // Month-close: first business day of the month, 09:00 Montevideo (runs days 1–3, sends only on the first weekday)
  cron.schedule('0 9 1-3 * *', () => {
    if (!isFirstBusinessDayOfMonth(new Date())) return
    sendRecruiterMonthCloseEmails().catch((err) => console.error('[recruiter-monthly] Send failed:', err instanceof Error ? err.message : err))
  }, { timezone: 'America/Montevideo' })
  console.log('[recruiter-monthly] Scheduled first business day of each month at 09:00 America/Montevideo')
}

// Weekday (Mon–Fri) in Montevideo and no earlier weekday this month
export function isFirstBusinessDayOfMonth(now: Date): boolean {
  const day = Number(formatInTimeZone(now, 'America/Montevideo', 'd'))
  const dow = Number(formatInTimeZone(now, 'America/Montevideo', 'i')) // 1 = Monday … 7 = Sunday
  if (dow > 5) return false
  // days 1..day-1 were all weekend days
  for (let back = 1; back < day; back++) {
    const prevDow = ((dow - back - 1) % 7 + 7) % 7 + 1
    if (prevDow <= 5) return false
  }
  return true
}
