import { db } from './db'
import { trySendEmailViaSystemGmail } from './email'
import { recruiterCalculationNotes } from './recruiter-calculation-notes'
import { computeRecruiterPerformance, type RecruiterMetrics, type RecruiterPerformanceData } from './recruiter-performance'
import { metricProgress, PROGRESS_LABEL, type ProgressStatus } from './recruiter-progress'
import { getWeekWins, emptyWeekWins, type WeekWins } from './recruiter-week-wins'
import { detectRecruiterTips, phraseTips } from './recruiter-tips'
import { getGlobalOpportunitySettings } from './global-opportunity-settings'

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
export function hasMonthActivity(m: RecruiterMetrics, opts: { includeAwaiting?: boolean } = {}): boolean {
  const a = m.activity
  // Outreach counts too: contacted this month, or candidates still awaiting a response
  return m.qualified.count > 0 || a.manual + a.direct + a.partner + a.redeployment > 0 || a.interviewsScheduled > 0 || m.drillDown.closuresList.length > 0
    || m.outreach.contacted > 0 || ((opts.includeAwaiting ?? true) && m.outreach.awaitingOverdue.length > 0)
}

// ── Rendering (email-safe inline HTML; charcoal / cream / lime, amber for "Close"; never red or green) ──
const C = { charcoal: '#2F2C29', cream: '#F5F0EB', lime: '#8CF000', muted: '#6B6560', border: '#E5E0D8', amber: '#B45309' }
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function badge(s: ProgressStatus): string {
  const map: Record<ProgressStatus, [string, string]> = {
    on_track: [C.charcoal, '#FFFFFF'],
    close: ['#FEF3C7', C.amber],
    focus: [C.cream, C.charcoal],
    na: [C.cream, C.muted],
  }
  const [bg, fg] = map[s]
  return `<span style="display:inline-block;padding:2px 8px;border-radius:10px;background:${bg};color:${fg};font-size:12px;font-weight:bold;white-space:nowrap;">${PROGRESS_LABEL[s]}</span>`
}
const trend = (now: number, before: number) => (now > before ? '↑' : now < before ? '↓' : '=')
const h = (title: string) => `<p style="margin:24px 0 8px 0;font-size:13px;font-weight:bold;color:${C.charcoal};text-transform:uppercase;letter-spacing:0.04em;">${esc(title)}</p>`
const ul = (items: string[]) => `<ul style="margin:0;padding-left:18px;font-size:13px;color:${C.charcoal};line-height:1.6;">${items.map((i) => `<li style="margin-bottom:4px;">${i}</li>`).join('')}</ul>`
const monthLabel = (month: string) => { const [y, mo] = month.split('-').map(Number); return new Date(y, mo - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) }
const homeUrl = () => `${(process.env.NEXTAUTH_URL ?? '').replace(/\/$/, '')}/`

function frame(title: string, subtitle: string, body: string): string {
  const home = homeUrl()
  return `<div style="background:${C.cream};padding:24px 0;font-family:Arial,Helvetica,sans-serif;">
  <div style="max-width:680px;margin:0 auto;background:#FFFFFF;border-radius:10px;border:1px solid ${C.border};overflow:hidden;">
    <div style="background:${C.charcoal};padding:18px 24px;border-bottom:4px solid ${C.lime};">
      <p style="margin:0;font-size:18px;font-weight:bold;color:#FFFFFF;">${esc(title)}</p>
      <p style="margin:6px 0 0 0;font-size:12px;color:#D9D4CE;">${esc(subtitle)}</p>
    </div>
    <div style="padding:8px 24px 24px 24px;">
      ${body}
      ${home !== '/' ? `<p style="margin:26px 0 0 0;"><a href="${esc(home)}" style="display:inline-block;background:${C.charcoal};color:${C.lime};font-weight:bold;font-size:13px;padding:10px 18px;border-radius:6px;text-decoration:none;">Open TalentOS</a></p>` : ''}
    </div>
  </div>
</div>`
}

function metricTable(rows: { label: string; value: string; expected: string; status: ProgressStatus; weight: number | null }[], headers: [string, string, string]): string {
  const td = `padding:9px 10px;border-bottom:1px solid ${C.border};font-size:13px;color:${C.charcoal};vertical-align:top;`
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;">
    <tr>${['Metric', headers[0], headers[1], headers[2], 'Weight'].map((x, i) => `<th style="padding:7px 10px;text-align:${i === 4 ? 'right' : 'left'};font-size:11px;color:${C.muted};text-transform:uppercase;border-bottom:2px solid ${C.lime};">${x}</th>`).join('')}</tr>
    ${rows.map((r) => `<tr><td style="${td}font-weight:bold;">${esc(r.label)}</td><td style="${td}">${esc(r.value)}</td><td style="${td}color:${C.muted};">${esc(r.expected)}</td><td style="${td}">${badge(r.status)}</td><td style="${td}color:${C.muted};text-align:right;">${r.weight != null ? `${r.weight}%` : ''}</td></tr>`).join('')}
  </table>`
}

function notesBlock(data: RecruiterPerformanceData): string {
  return `<p style="margin:26px 0 4px 0;font-size:11px;font-weight:bold;color:${C.muted};text-transform:uppercase;letter-spacing:0.04em;">How this is calculated</p>
      <ul style="margin:0;padding-left:16px;font-size:11px;color:${C.muted};line-height:1.5;">${recruiterCalculationNotes(data.targets, data.redeployWeight, data.followupDays).map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`
}

// "Outreach (info, not scored)": same values as the report's Outreach columns (lib/outreach-metrics.ts)
function outreachBlock(m: RecruiterMetrics, followupDays: number): string {
  const o = m.outreach
  const cell = (label: string, value: string) => `<td style="padding:8px 10px;font-size:12px;color:${C.charcoal};"><span style="display:block;color:${C.muted};font-size:11px;">${esc(label)}</span><strong>${esc(value)}</strong></td>`
  const pct = (v: number | null) => (v == null ? '—' : `${v}%`)
  const overdue = o.awaitingOverdue.map((x) => `${esc(x.candidateName)} · ${esc(x.positionTitle)} · ${x.businessDays} business days`)
  return `${h('Outreach (info, not scored)')}
    <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:${C.cream};border-radius:8px;"><tr>
      ${cell('Contacted', `${o.contacted}${o.inProgress > 0 ? ` (${o.inProgress} in progress)` : ''}`)}
      ${cell('Response rate', pct(o.responseRate))}
      ${cell('Contact → Screening', pct(o.contactToScreening))}
      ${cell('Avg days to response', o.avgDaysToResponse == null ? '—' : `${o.avgDaysToResponse} bd`)}
    </tr></table>
    <p style="margin:8px 0 4px 0;font-size:12px;color:${C.charcoal};">Awaiting response for more than ${followupDays} business days: <strong>${o.awaitingOverdue.length}</strong>${o.awaitingOverdue.length > 0 ? ' — follow up:' : ''}</p>
    ${overdue.length ? ul(overdue) : ''}`
}

export interface WeeklyExtras { wins: WeekWins; tips: string[] }

// Weekly email: wins → where to focus → tips → month so far (vs expected) → outreach → how it's calculated.
// No overall achievement % here (that comes in the month-close email).
export function renderRecruiterEmail(m: RecruiterMetrics, data: RecruiterPerformanceData, extras: WeeklyExtras): { subject: string; html: string } {
  const name = m.name ?? m.email
  const month = monthLabel(data.month)
  const progress = metricProgress(m, data.targets, data)
  const w = extras.wins
  const winsItems = ([
    ['qualified', 'qualified candidate', 'qualified candidates'],
    ['interviews', 'interview', 'interviews'],
    ['offers', 'offer', 'offers'],
    ['hires', 'hire', 'hires'],
  ] as const).filter(([k]) => w.thisWeek[k] > 0).map(([k, one, many]) =>
    // Trend only when up or equal; a lower week shows just the number
    `<strong>${w.thisWeek[k]}</strong> ${w.thisWeek[k] === 1 ? one : many}${w.thisWeek[k] >= w.lastWeek[k] ? ` <span style="color:${C.muted};">${trend(w.thisWeek[k], w.lastWeek[k])} vs ${w.lastWeek[k]} last week</span>` : ''}`)
  const focus = progress.filter((p) => p.status === 'focus' || p.status === 'close')
    .sort((a, b) => (a.status === b.status ? b.weight - a.weight : a.status === 'focus' ? -1 : 1)).slice(0, 3)
  const body = [
    winsItems.length > 0 ? `${h("This week's wins")}${ul(winsItems)}` : '',
    focus.length > 0 ? `${h('Where to focus')}${ul(focus.map((p) => `<strong>${esc(p.label)}</strong> — ${esc(p.goal)}`))}` : '',
    extras.tips.length > 0 ? `${h('Tips for next week')}${ul(extras.tips.map(esc))}` : '',
    `${h('Your month so far')}${metricTable(progress.map((p) => ({ ...p, weight: p.key === 'shortlist' ? null : p.weight })), ['So far', 'Expected / target', 'Status'])}`,
    outreachBlock(m, data.followupDays),
    notesBlock(data),
  ].join('\n')
  return {
    subject: `${name} — your recruiting week, ${month}`,
    html: frame(`${name} — your recruiting week`, `${month} · ${data.elapsedBD} of ${data.totalBD} business days elapsed`, body),
  }
}

// Month-close email: final achievement for the closed month, each metric vs target, comparison with the month
// before, highlights and 2–3 focus points for the new month.
export function renderMonthCloseEmail(m: RecruiterMetrics, data: RecruiterPerformanceData, prev: RecruiterMetrics | null): { subject: string; html: string } {
  const name = m.name ?? m.email
  const month = monthLabel(data.month)
  const progress = metricProgress(m, data.targets, data)
  const att = (mm: RecruiterMetrics | null, key: string) => mm?.achievement.breakdown.find((b) => b.key === key)?.attainment ?? null
  const keyFor: Record<string, string> = { qualified: 'qualified', first: 'sla', shortlist: 'sla', tech: 'tech', closures: 'closures' }
  const score = m.achievement.score
  const prevScore = prev?.achievement.score ?? null
  const rows = progress.map((p) => {
    const now = att(m, keyFor[p.key]); const before = att(prev, keyFor[p.key])
    return { ...p, weight: p.key === 'shortlist' ? null : p.weight, expected: `${p.expected}${now != null && before != null && p.key !== 'shortlist' ? ` · ${trend(now, before)} vs last month` : ''}` }
  })
  const scored = m.achievement.breakdown.filter((b) => b.attainment != null)
  const best = [...scored].sort((a, b) => (b.attainment ?? 0) - (a.attainment ?? 0))[0]
  const hires = m.drillDown.closuresList.map((c) => `${esc(c.name)} · ${esc(c.positionTitle)}${c.redeploymentHire ? ' (Redeploy)' : ''}`)
  const highlights = [
    ...(hires.length > 0 ? [`<strong>${hires.length} hire${hires.length === 1 ? '' : 's'}</strong>: ${hires.join('; ')}`] : []),
    ...(best && (best.attainment ?? 0) > 0 ? [`Your strongest metric: <strong>${esc(best.label)}</strong> at ${best.attainment}% of target`] : []),
  ]
  const focus = progress.filter((p) => p.status === 'focus' || p.status === 'close')
    .sort((a, b) => (a.status === b.status ? b.weight - a.weight : a.status === 'focus' ? -1 : 1)).slice(0, 3)
  const scoreLine = `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin-top:16px;background:${C.cream};border-radius:8px;"><tr>
      <td style="padding:14px 16px;font-size:13px;color:${C.muted};">Final achievement · ${esc(month)}</td>
      <td style="padding:14px 16px;text-align:right;"><span style="font-size:26px;font-weight:bold;color:${C.charcoal};">${score != null ? `${score}%` : 'N/A'}</span>${score != null && prevScore != null ? ` <span style="font-size:13px;color:${C.muted};">${trend(score, prevScore)} vs ${prevScore}% last month</span>` : ''}</td>
    </tr></table>${m.achievement.naKpis.length > 0 ? `<p style="margin:6px 0 0 0;font-size:11px;color:${C.muted};">Not applicable this month: ${esc(m.achievement.naKpis.join(', '))} (its weight is spread over the others).</p>` : ''}`
  const body = [
    scoreLine,
    highlights.length > 0 ? `${h("The month's highlights")}${ul(highlights)}` : '',
    `${h('Each metric vs target')}${metricTable(rows, ['Result', 'Target', 'Status'])}`,
    focus.length > 0 ? `${h('Focus for the new month')}${ul(focus.map((p) => `<strong>${esc(p.label)}</strong> — ${esc(p.goal)}`))}` : '',
    notesBlock(data),
  ].join('\n')
  return { subject: `${name} — your recruiting month, ${month}`, html: frame(`${name} — your recruiting month`, `${month} · month close`, body) }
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

export const MONTHLY_EMAIL_ENABLED_KEY = 'RECRUITER_MONTHLY_EMAIL_ENABLED'
export const MONTHLY_LAST_SEND_KEY = 'RECRUITER_MONTHLY_LAST_SEND'
export type RecruiterEmailKind = 'weekly' | 'monthly'

export async function seedRecruiterMonthlyEmailSetting() {
  await db.systemSettings.upsert({
    where: { key: MONTHLY_EMAIL_ENABLED_KEY },
    update: {},
    create: { key: MONTHLY_EMAIL_ENABLED_KEY, value: 'true', description: 'First business day of the month, 09:00 America/Montevideo: each recruiter with activity in the closed month gets their final results (ADMINs in BCC).' },
  })
}

async function kindEnabled(kind: RecruiterEmailKind): Promise<boolean> {
  if (kind === 'weekly') return isEnabled()
  await seedRecruiterMonthlyEmailSetting()
  const row = await db.systemSettings.findUnique({ where: { key: MONTHLY_EMAIL_ENABLED_KEY } })
  return (row?.value ?? 'true').trim().toLowerCase() !== 'false'
}

async function saveKindRecord(kind: RecruiterEmailKind, record: WeeklySendRecord) {
  if (kind === 'weekly') return saveRecord(record)
  await db.systemSettings.upsert({
    where: { key: MONTHLY_LAST_SEND_KEY },
    update: { value: JSON.stringify(record) },
    create: { key: MONTHLY_LAST_SEND_KEY, value: JSON.stringify(record), description: 'Result of the last month-close recruiter email (managed automatically).' },
  })
}

export async function getLastMonthlySend(): Promise<WeeklySendRecord | null> {
  const row = await db.systemSettings.findUnique({ where: { key: MONTHLY_LAST_SEND_KEY } })
  if (!row) return null
  try { return JSON.parse(row.value) as WeeklySendRecord } catch { return null }
}

const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
const prevMonthOf = (month: string) => { const [y, m] = month.split('-').map(Number); return ym(new Date(y, m - 2, 1)) }

// Everything needed to render one kind of email for any recruiter (computed once per run)
async function prepare(kind: RecruiterEmailKind, now: Date) {
  if (kind === 'weekly') {
    const [data, wins, gos] = await Promise.all([computeRecruiterPerformance(null, now), getWeekWins(now), getGlobalOpportunitySettings()])
    return {
      data,
      render: async (m: RecruiterMetrics) => {
        const facts = await detectRecruiterTips(m.id, data.targets, {
          followupDays: data.followupDays, minMatchScore: gos.minScore,
          contactedOverdue: m.outreach.awaitingOverdue.map((o) => ({ positionTitle: o.positionClient ? `${o.positionTitle} (${o.positionClient})` : o.positionTitle, candidateName: o.candidateName, businessDays: o.businessDays })),
        }, now).catch((err) => { console.error(`[recruiter-weekly] Tips failed for ${m.id}:`, err instanceof Error ? err.message : err); return [] })
        const tips = await phraseTips(facts)
        return renderRecruiterEmail(m, data, { wins: wins.get(m.id) ?? emptyWeekWins(), tips })
      },
    }
  }
  const closed = prevMonthOf(ym(now))
  const [data, before] = await Promise.all([computeRecruiterPerformance(closed, now), computeRecruiterPerformance(prevMonthOf(closed), now)])
  const prevById = new Map(before.metrics.map((x) => [x.id, x]))
  return { data, render: async (m: RecruiterMetrics) => renderMonthCloseEmail(m, data, prevById.get(m.id) ?? null) }
}

// Weekly (Fridays) and month-close runs: one email per recruiter with activity in the period; never claims success
// when nothing went out
async function runRecruiterEmails(kind: RecruiterEmailKind, now: Date): Promise<WeeklySendRecord> {
  const tag = kind === 'weekly' ? '[recruiter-weekly]' : '[recruiter-monthly]'
  if (!(await kindEnabled(kind))) {
    const record: WeeklySendRecord = { at: now.toISOString(), outcome: 'disabled', detail: `${kind === 'weekly' ? WEEKLY_EMAIL_ENABLED_KEY : MONTHLY_EMAIL_ENABLED_KEY} is false`, results: [] }
    await saveKindRecord(kind, record)
    console.log(`${tag} Skipped: disabled`)
    return record
  }
  try {
    const { data, render } = await prepare(kind, now)
    const bcc = await adminBcc()
    const results: WeeklyResult[] = []
    for (const m of data.metrics) {
      const name = m.name ?? m.email ?? m.id
      if (!hasMonthActivity(m, { includeAwaiting: kind === 'weekly' })) {
        results.push({ recruiterId: m.id, name, outcome: 'skipped', reason: kind === 'weekly' ? 'no activity this month' : 'no activity in the closed month' })
        console.log(`${tag} Skipped ${m.id}: no activity`)
        continue
      }
      if (!m.email) {
        results.push({ recruiterId: m.id, name, outcome: 'failed', reason: 'recruiter has no email address' })
        continue
      }
      try {
        const { subject, html } = await render(m)
        const r = await trySendEmailViaSystemGmail({ to: m.email, subject, html, bcc })
        results.push(r.sent ? { recruiterId: m.id, name, outcome: 'sent' } : { recruiterId: m.id, name, outcome: 'failed', reason: r.reason })
        if (!r.sent) console.warn(`${tag} Not sent to ${m.id}: ${r.reason}`)
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'unknown error'
        results.push({ recruiterId: m.id, name, outcome: 'failed', reason })
        console.error(`${tag} Failed for ${m.id}: ${reason}`)
      }
    }
    const sent = results.filter((r) => r.outcome === 'sent').length
    const record: WeeklySendRecord = {
      at: now.toISOString(), outcome: 'sent',
      detail: `${kind === 'monthly' ? `${monthLabel(data.month)}: ` : ''}${sent} sent · ${results.filter((r) => r.outcome === 'skipped').length} skipped · ${results.filter((r) => r.outcome === 'failed').length} failed`,
      results,
    }
    await saveKindRecord(kind, record)
    console.log(`${tag} ${record.detail}`)
    return record
  } catch (err) {
    const record: WeeklySendRecord = { at: now.toISOString(), outcome: 'error', detail: err instanceof Error ? err.message : 'unknown error', results: [] }
    await saveKindRecord(kind, record)
    console.error(`${tag} Failed:`, record.detail)
    return record
  }
}

export function sendRecruiterWeeklyEmails(now: Date = new Date()) { return runRecruiterEmails('weekly', now) }
export function sendRecruiterMonthCloseEmails(now: Date = new Date()) { return runRecruiterEmails('monthly', now) }

// ADMIN tools: preview (HTML) and "send preview to me" (only to the admin, no BCC, no record)
export async function buildRecruiterPreview(recruiterId: string, kind: RecruiterEmailKind = 'weekly') {
  const { data, render } = await prepare(kind, new Date())
  const m = data.metrics.find((x) => x.id === recruiterId)
  if (!m) return null
  return { ...(await render(m)), hasActivity: hasMonthActivity(m, { includeAwaiting: kind === 'weekly' }) }
}
