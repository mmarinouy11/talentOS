import { db } from './db'
import { trySendEmailViaSystemGmail } from './email'
import { recruiterCalculationNotes } from './recruiter-calculation-notes'
import { computeRecruiterPerformance, type RecruiterMetrics, type RecruiterPerformanceData } from './recruiter-performance'

// Weekly "your results" email: one email per recruiter (To = that recruiter only, BCC = active ADMINs),
// their own row of the Recruiter Performance report, month to date, same numbers as the report.

export const WEEKLY_EMAIL_ENABLED_KEY = 'RECRUITER_WEEKLY_EMAIL_ENABLED'
export const WEEKLY_LAST_SEND_KEY = 'RECRUITER_WEEKLY_LAST_SEND'
const TZ = 'America/Montevideo'

export type WeeklyResult = { recruiterId: string; name: string; outcome: 'sent' | 'skipped' | 'failed'; reason?: string }
export type WeeklySendRecord = { at: string; outcome: 'sent' | 'disabled' | 'error'; detail?: string; results: WeeklyResult[] }

export async function seedRecruiterWeeklyEmailSetting() {
  await db.systemSettings.upsert({
    where: { key: WEEKLY_EMAIL_ENABLED_KEY },
    update: {},
    create: { key: WEEKLY_EMAIL_ENABLED_KEY, value: 'true', description: 'Fridays 17:00 America/Montevideo: each recruiter with activity this month gets their own results by email (ADMINs in BCC).' },
  })
}

async function isEnabled(): Promise<boolean> {
  await seedRecruiterWeeklyEmailSetting()
  const row = await db.systemSettings.findUnique({ where: { key: WEEKLY_EMAIL_ENABLED_KEY } })
  return (row?.value ?? 'true').trim().toLowerCase() !== 'false'
}

// Activity in month to date: qualified candidates, submissions (candidates added), interviews or closures
export function hasMonthActivity(m: RecruiterMetrics): boolean {
  const a = m.activity
  // Outreach counts too: contacted this month, or candidates still awaiting a response
  return m.qualified.count > 0 || a.manual + a.direct + a.partner + a.redeployment > 0 || a.interviewsScheduled > 0 || m.drillDown.closuresList.length > 0
    || m.outreach.contacted > 0 || m.outreach.awaitingOverdue.length > 0
}

// ── Rendering (email-safe inline HTML; charcoal / cream / lime, no green) ──
const C = { charcoal: '#2F2C29', cream: '#F5F0EB', lime: '#8CF000', muted: '#6B6560', border: '#E5E0D8', amber: '#B45309' }
type Status = 'met' | 'near' | 'below' | 'na'
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const fmtDay = (iso: string) => new Date(iso).toLocaleDateString('en-US', { timeZone: TZ, month: 'short', day: 'numeric' })

function ratioStatus(value: number | null, target: number): Status {
  if (value == null) return 'na'
  if (target <= 0 || value >= target) return 'met'
  return value >= target * 0.8 ? 'near' : 'below'
}
function badge(s: Status): string {
  const map: Record<Status, [string, string, string]> = {
    met: ['✓ Met', C.charcoal, '#FFFFFF'],
    near: ['◐ Close', '#FEF3C7', C.amber],
    below: ['○ Below', C.cream, C.muted],
    na: ['N/A', C.cream, C.muted],
  }
  const [label, bg, fg] = map[s]
  return `<span style="display:inline-block;padding:2px 8px;border-radius:10px;background:${bg};color:${fg};font-size:12px;font-weight:bold;white-space:nowrap;">${label}</span>`
}

function startOfWeek(now: Date): Date {
  const d = new Date(now); d.setHours(0, 0, 0, 0)
  const dow = (d.getDay() + 6) % 7 // Monday = 0
  d.setDate(d.getDate() - dow)
  return d
}

// "Outreach (info, not scored)": same values as the report's Outreach columns (lib/outreach-metrics.ts)
function outreachBlock(m: RecruiterMetrics, followupDays: number): string {
  const o = m.outreach
  const cell = (label: string, value: string) => `<td style="padding:8px 10px;font-size:12px;color:${C.charcoal};"><span style="display:block;color:${C.muted};font-size:11px;">${esc(label)}</span><strong>${esc(value)}</strong></td>`
  const pct = (v: number | null) => (v == null ? '—' : `${v}%`)
  const overdue = o.awaitingOverdue.map((x) => `<li>${esc(x.candidateName)} · ${esc(x.positionTitle)} · ${x.businessDays} business days</li>`).join('')
  return `
    <p style="margin:22px 0 6px 0;font-size:13px;font-weight:bold;color:${C.charcoal};text-transform:uppercase;letter-spacing:0.04em;">Outreach (info, not scored)</p>
    <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:${C.cream};border-radius:8px;"><tr>
      ${cell('Contacted', `${o.contacted}${o.inProgress > 0 ? ` (${o.inProgress} in progress)` : ''}`)}
      ${cell('Response rate', pct(o.responseRate))}
      ${cell('Contact → Screening', pct(o.contactToScreening))}
      ${cell('Avg days to response', o.avgDaysToResponse == null ? '—' : `${o.avgDaysToResponse} bd`)}
    </tr></table>
    <p style="margin:8px 0 4px 0;font-size:12px;color:${C.charcoal};">Awaiting response for more than ${followupDays} business days: <strong>${o.awaitingOverdue.length}</strong>${o.awaitingOverdue.length > 0 ? ' — follow up:' : ''}</p>
    ${overdue ? `<ul style="margin:0;padding-left:18px;font-size:13px;color:${C.charcoal};line-height:1.6;">${overdue}</ul>` : ''}`
}

export function renderRecruiterEmail(m: RecruiterMetrics, data: RecruiterPerformanceData, now: Date = new Date()): { subject: string; html: string } {
  const T = data.targets
  const [y, mo] = data.month.split('-').map(Number)
  const monthName = new Date(y, mo - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
  const name = m.name ?? m.email
  const q = m.qualified
  const qStatus: Status = data.isCurrentMonth && q.pace != null
    ? (q.count >= q.target ? 'met' : q.pace >= q.target ? 'near' : ratioStatus(q.count, q.target) === 'near' ? 'near' : 'below')
    : ratioStatus(q.count, q.target)
  const slaStatus = (att: number | null): Status => (att == null ? 'na' : att === 100 ? 'met' : att >= 80 ? 'near' : 'below')
  const first = m.timeToSubmission.first
  const short = m.timeToSubmission.shortlist
  const slaText = (agg: typeof first) => agg.decided === 0 && agg.inProgress === 0 ? 'No positions due yet'
    : [agg.decided > 0 ? `${agg.attainment}% on time (${agg.met} of ${agg.decided}${agg.avgDays != null ? `, avg ${agg.avgDays} bd` : ''})` : null,
      agg.inProgress > 0 ? `${agg.inProgress} in progress` : null].filter(Boolean).join(' · ')
  const t = m.techPassRate
  const c = m.closures
  const a = m.achievement
  const aStatus: Status = a.score == null ? 'na' : a.score >= 90 ? 'met' : a.score >= 70 ? 'near' : 'below'
  const weightOf = (key: string) => a.breakdown.find((b) => b.key === key)?.weight ?? 0

  const rows: [string, string, string, Status, number][] = [
    ['Qualified candidates', `${q.count}${q.proactive > 0 ? ` (${q.proactive} proactive)` : ''}`, `${q.target} / month${q.pace != null ? ` · pace ${q.pace}` : ''}`, qStatus, weightOf('qualified')],
    [`1st submission in ${T.firstSubmissionDays} bd`, slaText(first), `within ${T.firstSubmissionDays} business days`, slaStatus(first.decided > 0 ? first.attainment : null), weightOf('sla')],
    [`${T.shortlistCount} shortlisted in ${T.shortlistDays} bd`, slaText(short), `${T.shortlistCount} within ${T.shortlistDays} business days`, slaStatus(short.decided > 0 ? short.attainment : null), weightOf('sla')],
    ['Tech evaluation quality', t.rate != null ? `${t.rate}% (${t.advances} of ${t.total} passed)` : 'No tech evaluations yet', `≥ ${T.techQualityMin}%`, ratioStatus(t.rate, T.techQualityMin), weightOf('tech')],
    ['Closures', c.isNA ? 'No open headcount' : `${c.count}${c.redeployHires > 0 ? ` (${c.hires} hires · ${c.redeployHires} redeploy ×${c.redeployWeight})` : ''}`, c.isNA ? '—' : `${c.target}${c.isLowDemand ? ' (low demand)' : ` · stretch ${c.stretch}`}`, c.isNA ? 'na' : ratioStatus(c.count, c.target), weightOf('closures')],
  ]
  const td = `padding:10px 12px;border-bottom:1px solid ${C.border};font-size:13px;color:${C.charcoal};vertical-align:top;`
  const metricRows = rows.map(([label, value, target, s, w], i) => `<tr>
    <td style="${td}font-weight:bold;">${esc(label)}</td>
    <td style="${td}">${esc(value)}</td>
    <td style="${td}color:${C.muted};">${esc(target)}</td>
    <td style="${td}">${badge(s)}</td>
    <td style="${td}color:${C.muted};text-align:right;">${i === 2 ? '' : `${w}%`}</td>
  </tr>`).join('')

  const positions = m.drillDown.positions.filter((p) => !p.activityOnly && (p.firstSLA.result === 'in_progress' || p.firstSLA.result === 'missed'))
  const weekStart = startOfWeek(now)
  const qualifiedWeek = m.drillDown.qualifiedCandidates.filter((x) => new Date(x.date) >= weekStart).sort((x, z) => z.date.localeCompare(x.date))
  const closures = [...m.drillDown.closuresList].sort((x, z) => z.hireDate.localeCompare(x.hireDate))
  const list = (title: string, items: string[], empty: string) => `
    <p style="margin:22px 0 6px 0;font-size:13px;font-weight:bold;color:${C.charcoal};text-transform:uppercase;letter-spacing:0.04em;">${esc(title)}</p>
    ${items.length === 0 ? `<p style="margin:0;font-size:13px;color:${C.muted};">${esc(empty)}</p>`
      : `<ul style="margin:0;padding-left:18px;font-size:13px;color:${C.charcoal};line-height:1.6;">${items.join('')}</ul>`}`
  const posItems = positions.map((p) => `<li>${esc(p.title)} — ${p.firstSLA.result === 'missed' ? `<span style="color:${C.amber};font-weight:bold;">late</span>` : 'pending'} (kickoff ${fmtDay(p.kickoff)})</li>`)
  const qItems = qualifiedWeek.map((x) => `<li>${esc(x.name)} · ${esc(x.positionTitle)}${x.proactive ? ' (proactive)' : ''} · ${fmtDay(x.date)}</li>`)
  const cItems = closures.map((x) => `<li>${esc(x.name)} · ${esc(x.positionTitle)} · hired ${fmtDay(x.hireDate)}${x.redeploymentHire ? ` <span style="background:${C.lime};color:${C.charcoal};font-size:11px;font-weight:bold;padding:1px 6px;border-radius:8px;">Redeploy ×${c.redeployWeight}</span>` : ''}</li>`)
  const home = `${(process.env.NEXTAUTH_URL ?? '').replace(/\/$/, '')}/`
  const subject = `${name} — your recruiting results, ${monthName} (to date)`

  const html = `<div style="background:${C.cream};padding:24px 0;font-family:Arial,Helvetica,sans-serif;">
  <div style="max-width:680px;margin:0 auto;background:#FFFFFF;border-radius:10px;border:1px solid ${C.border};overflow:hidden;">
    <div style="background:${C.charcoal};padding:18px 24px;border-bottom:4px solid ${C.lime};">
      <p style="margin:0;font-size:18px;font-weight:bold;color:#FFFFFF;">${esc(name)} — your recruiting results, ${esc(monthName)} (to date)</p>
      <p style="margin:6px 0 0 0;font-size:12px;color:#D9D4CE;">${data.elapsedBD} of ${data.totalBD} business days elapsed</p>
    </div>
    <div style="padding:20px 24px;">
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:${C.cream};border-radius:8px;"><tr>
        <td style="padding:14px 16px;font-size:13px;color:${C.muted};">Achievement</td>
        <td style="padding:14px 16px;text-align:right;"><span style="font-size:26px;font-weight:bold;color:${C.charcoal};">${a.score != null ? `${a.score}%` : 'N/A'}</span> ${badge(aStatus)}</td>
      </tr></table>
      ${a.naKpis.length > 0 ? `<p style="margin:6px 0 0 0;font-size:11px;color:${C.muted};">Not applicable this month: ${esc(a.naKpis.join(', '))} (its weight is spread over the others).</p>` : ''}
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin-top:16px;border-collapse:collapse;">
        <tr>
          ${['Metric', 'This month', 'Target', 'Status', 'Weight'].map((h, i) => `<th style="padding:8px 12px;text-align:${i === 4 ? 'right' : 'left'};font-size:11px;color:${C.muted};text-transform:uppercase;border-bottom:2px solid ${C.lime};">${h}</th>`).join('')}
        </tr>
        ${metricRows}
      </table>
      <p style="margin:8px 0 0 0;font-size:11px;color:${C.muted};">✓ Met = target reached · ◐ Close = within 20% of the target${data.isCurrentMonth ? ' or on pace' : ''} · ○ Below · bd = business days (Mon–Fri)</p>
      ${outreachBlock(m, data.followupDays)}
      ${list('First submission pending or late', posItems, 'None — every assigned position has its first submission on time.')}
      ${list('Qualified candidates this week', qItems, 'None yet this week.')}
      ${list('Closures this month', cItems, 'No closures yet this month.')}
      <p style="margin:26px 0 4px 0;font-size:11px;font-weight:bold;color:${C.muted};text-transform:uppercase;letter-spacing:0.04em;">How this is calculated</p>
      <ul style="margin:0;padding-left:16px;font-size:11px;color:${C.muted};line-height:1.5;">${recruiterCalculationNotes(T, data.redeployWeight, data.followupDays).map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
      ${home !== '/' ? `<p style="margin:26px 0 0 0;"><a href="${esc(home)}" style="display:inline-block;background:${C.charcoal};color:${C.lime};font-weight:bold;font-size:13px;padding:10px 18px;border-radius:6px;text-decoration:none;">Open TalentOS</a></p>` : ''}
    </div>
  </div>
</div>`
  return { subject, html }
}

// ── Sending ──
async function adminBcc(): Promise<string[]> {
  const admins = await db.user.findMany({ where: { role: 'ADMIN', active: true }, select: { email: true } })
  return [...new Set(admins.map((a) => a.email).filter((e): e is string => !!e))]
}

async function saveRecord(record: WeeklySendRecord) {
  await db.systemSettings.upsert({
    where: { key: WEEKLY_LAST_SEND_KEY },
    update: { value: JSON.stringify(record) },
    create: { key: WEEKLY_LAST_SEND_KEY, value: JSON.stringify(record), description: 'Result of the last weekly recruiter results email (managed automatically).' },
  })
}

export async function getLastWeeklySend(): Promise<WeeklySendRecord | null> {
  const row = await db.systemSettings.findUnique({ where: { key: WEEKLY_LAST_SEND_KEY } })
  if (!row) return null
  try { return JSON.parse(row.value) as WeeklySendRecord } catch { return null }
}

// Friday run: one email per recruiter with activity this month; never claims success when nothing went out
export async function sendRecruiterWeeklyEmails(now: Date = new Date()): Promise<WeeklySendRecord> {
  if (!(await isEnabled())) {
    const record: WeeklySendRecord = { at: now.toISOString(), outcome: 'disabled', detail: `${WEEKLY_EMAIL_ENABLED_KEY} is false`, results: [] }
    await saveRecord(record)
    console.log('[recruiter-weekly] Skipped: disabled')
    return record
  }
  try {
    const data = await computeRecruiterPerformance(null, now)
    const bcc = await adminBcc()
    const results: WeeklyResult[] = []
    for (const m of data.metrics) {
      const name = m.name ?? m.email ?? m.id
      if (!hasMonthActivity(m)) {
        results.push({ recruiterId: m.id, name, outcome: 'skipped', reason: 'no activity this month' })
        console.log(`[recruiter-weekly] Skipped ${m.id}: no activity this month`)
        continue
      }
      if (!m.email) {
        results.push({ recruiterId: m.id, name, outcome: 'failed', reason: 'recruiter has no email address' })
        continue
      }
      const { subject, html } = renderRecruiterEmail(m, data, now)
      const r = await trySendEmailViaSystemGmail({ to: m.email, subject, html, bcc })
      results.push(r.sent ? { recruiterId: m.id, name, outcome: 'sent' } : { recruiterId: m.id, name, outcome: 'failed', reason: r.reason })
      if (!r.sent) console.warn(`[recruiter-weekly] Not sent to ${m.id}: ${r.reason}`)
    }
    const sent = results.filter((r) => r.outcome === 'sent').length
    const record: WeeklySendRecord = {
      at: now.toISOString(),
      outcome: 'sent',
      detail: `${sent} sent · ${results.filter((r) => r.outcome === 'skipped').length} skipped · ${results.filter((r) => r.outcome === 'failed').length} failed`,
      results,
    }
    await saveRecord(record)
    console.log(`[recruiter-weekly] ${record.detail}`)
    return record
  } catch (err) {
    const record: WeeklySendRecord = { at: now.toISOString(), outcome: 'error', detail: err instanceof Error ? err.message : 'unknown error', results: [] }
    await saveRecord(record)
    console.error('[recruiter-weekly] Failed:', record.detail)
    return record
  }
}

// ADMIN tools: preview (HTML) and "send preview to me" (only to the admin, no BCC, no record)
export async function buildRecruiterPreview(recruiterId: string) {
  const data = await computeRecruiterPerformance(null)
  const m = data.metrics.find((x) => x.id === recruiterId)
  if (!m) return null
  return { ...renderRecruiterEmail(m, data), hasActivity: hasMonthActivity(m) }
}
