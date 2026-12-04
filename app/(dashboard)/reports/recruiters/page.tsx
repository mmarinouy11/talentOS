'use client'

import { Fragment, useState, useEffect, useCallback, useMemo, createContext, useContext, type ReactNode } from 'react'
import type { RecruiterTargets } from '@/lib/recruiter-targets'
import { recruiterCalculationNotes } from '@/lib/recruiter-calculation-notes'
import { metricProgress, PROGRESS_LABEL, type MetricProgress, type ProgressStatus } from '@/lib/recruiter-progress'
import { RedeployBadge } from '@/components/app/RedeployBadge'
import Link from 'next/link'
import { ProactiveBadge } from '@/components/app/ProactiveBadge'
import { useRouter } from 'next/navigation'
import { ChevronUp, ChevronDown, ChevronLeft } from 'lucide-react'

type SlaResult = {
  result: 'met' | 'partial' | 'missed' | 'in_progress' | 'elsewhere' | 'pending' | 'na'
  count: number; need: number; windowBd: number; days: number | null; decisionDate: string | null
}
interface SlaAgg {
  attainment: number | null; avgDays: number | null; met: number; decided: number
  inProgress: number; inProgressCount: number; inProgressNeed: number
}
interface CandRef { name: string; cpId: string; positionId: string; positionTitle: string }

interface RecruiterKPI {
  id: string
  name: string | null
  email: string
  demand: {
    assignedPositions: number
    positionsWithActivity: number
    openHeadcountAssigned: number
  }
  qualified: { count: number; requisition: number; proactive: number; perActivePosition: number | null; pace: number | null; target: number }
  timeToSubmission: { first: SlaAgg; shortlist: SlaAgg }
  techPassRate: { rate: number | null; advances: number; total: number }
  nearClose?: number
  // Informational only (not in achievement): lib/outreach-metrics.ts
  outreach: {
    contacted: number; withOutcome: number; inProgress: number; responded: number; forward: number; notInterested: number
    responseRate: number | null; contactToScreening: number | null; avgDaysToResponse: number | null
    awaitingOverdue: { cpId: string; positionId: string; candidateName: string; positionTitle: string; businessDays: number }[]
  }
  // count is weighted: hires + redeployHires × redeployWeight
  closures: { count: number; hires: number; redeployHires: number; redeployWeight: number; target: number; stretch: number; isLowDemand: boolean; isNA: boolean }
  achievement: {
    score: number | null
    naKpis: string[]
    breakdown: { key: string; label: string; weight: number; attainment: number | null; effectiveWeight: number; contribution: number | null }[]
  }
  drillDown: {
    positions: { id: string; title: string; status: string; headcount: number; kickoff: string; firstSLA: SlaResult; shortlistSLA: SlaResult; activityOnly: boolean }[]
    qualifiedCandidates: (CandRef & { date: string; proactive: boolean })[]
    techEvaluations: (CandRef & { result: 'Passed' | 'Failed'; date: string; source: 'decision' | 'stage move' })[]
    closuresList: (CandRef & { hireDate: string; startDate: string | null; redeploymentHire?: boolean })[]
  }
  activity: {
    manual: number; direct: number; partner: number; redeployment: number
    interviewsScheduled: number; screeningHrsPerDay: number
    advances: number; rejects: number; advanceRate: number | null
    avgFitScore: number | null; activePositions: number
    daysToScreeningDone: number | null
    dailySourcing: Record<string, number>
  }
}

interface ReportData {
  month: string
  isCurrentMonth: boolean
  metrics: RecruiterKPI[]
  targets: RecruiterTargets
  redeployWeight: number
  followupDays: number
  elapsedBD: number
  totalBD: number
}

// Targets come from SystemSettings via the report API (Settings → Recruiter targets)
const DEFAULT_TARGETS: RecruiterTargets = {
  qualified: 30, firstSubmissionDays: 3, shortlistCount: 3, shortlistDays: 5, techQualityMin: 60,
  closuresTarget: 3, closuresStretch: 4, weights: { qualified: 25, sla: 25, tech: 20, closures: 30 },
}
const TargetsCtx = createContext<RecruiterTargets>(DEFAULT_TARGETS)
const useTargets = () => useContext(TargetsCtx)
const ProgressCtx = createContext<{ elapsedBD: number; totalBD: number; isCurrentMonth: boolean }>({ elapsedBD: 0, totalBD: 0, isCurrentMonth: false })

// "vs expected so far" (same calculation as the weekly email): shown for the current month only
function ProgressTag({ p }: { p?: MetricProgress }) {
  if (!p || p.status === 'na') return null
  const cls: Record<ProgressStatus, string> = { on_track: 'bg-[#2F2C29] text-white', close: 'bg-amber-100 text-amber-800', focus: 'bg-[#F5F0EB] text-[#2F2C29]', na: '' }
  return <div className="mt-1"><span title={p.why} className={`inline-flex rounded-full px-1.5 py-0.5 text-[10px] font-medium ${cls[p.status]}`}>{PROGRESS_LABEL[p.status]}</span>{p.key === 'qualified' && <span className="ml-1 text-[10px] text-gray-400">{p.expected.split(' (')[0]}</span>}</div>
}
const slaLabels = (t: RecruiterTargets) => ({
  first: `1st submission in ${t.firstSubmissionDays}bd`,
  shortlist: `${t.shortlistCount} shortlisted in ${t.shortlistDays}bd`,
})

type Status = 'met' | 'near' | 'below' | 'na'

function currentMonthStr() {
  const n = new Date()
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}`
}

function monthOptions(): { value: string; label: string }[] {
  const out = []
  const n = new Date()
  for (let i = 0; i < 18; i++) {
    const d = new Date(n.getFullYear(), n.getMonth() - i, 1)
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    out.push({ value, label: d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) })
  }
  return out
}

function ratioStatus(value: number | null, target: number): Status {
  if (value == null) return 'na'
  if (target <= 0) return 'met'
  if (value >= target) return 'met'
  if (value >= target * 0.8) return 'near'
  return 'below'
}

function StatusIcon({ s }: { s: Status }) {
  if (s === 'met') return <span className="text-[#2F2C29] font-medium">✓</span>
  if (s === 'near') return <span className="text-amber-500">◐</span>
  if (s === 'below') return <span className="text-gray-400">○</span>
  return null
}

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
const Dash = () => <span className="text-gray-300">—</span>

function QualifiedSplit({ requisition, proactive }: { requisition: number; proactive: number }) {
  if (proactive === 0) return <>{requisition}</>
  return <>{requisition} <span className="text-gray-500 font-normal">+ {proactive} proactive</span></>
}

function SlaBadge({ sla }: { sla: SlaResult }) {
  if (sla.result === 'na') return <Dash />
  if (sla.result === 'elsewhere') {
    const m = sla.decisionDate ? new Date(sla.decisionDate).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : ''
    return <span className="text-gray-400 text-xs">— counted in {m}</span>
  }
  if (sla.result === 'pending') return <span className="text-gray-400 text-xs">— decided in a later month</span>
  if (sla.need === 1) {
    if (sla.result === 'met') return <span className="text-[#2F2C29] font-medium">✓ met · {sla.days}bd</span>
    if (sla.result === 'in_progress') return <span className="text-amber-500">◐ in progress (≤{sla.windowBd}bd)</span>
    return <span className="text-gray-500">○ missed{sla.days != null ? ` · ${sla.days}bd` : ''}</span>
  }
  const label = `${sla.count} of ${sla.need}`
  if (sla.result === 'met') return <span className="text-[#2F2C29] font-medium">✓ {label} · {sla.windowBd}bd</span>
  if (sla.result === 'in_progress') return <span className="text-amber-500">◐ {label} · in progress</span>
  if (sla.result === 'partial') return <span className="text-amber-500">◐ {label} · {sla.windowBd}bd</span>
  return <span className="text-gray-500">○ {label} · {sla.windowBd}bd</span>
}

function SlaCell({ agg, target }: { agg: SlaAgg; target: number }) {
  if (agg.decided === 0 && agg.inProgress === 0) return <Dash />
  const s: Status = agg.attainment == null ? 'na' : agg.attainment === 100 ? 'met' : agg.attainment >= 80 ? 'near' : 'below'
  return (
    <div title={`Target ≤${target} business days`}>
      {agg.decided > 0 && (
        <div className="tabular-nums whitespace-nowrap">
          <StatusIcon s={s} /> {agg.attainment}%
          <span className="text-gray-400 text-xs"> · {agg.avgDays != null ? `avg ${agg.avgDays}bd` : 'none met'}</span>
        </div>
      )}
      {agg.inProgress > 0 && (
        <div className="text-xs text-amber-500">
          {agg.inProgressNeed > agg.inProgress
            ? `${agg.inProgressCount} of ${agg.inProgressNeed} · in progress`
            : `${agg.inProgress} in progress`}
        </div>
      )}
    </div>
  )
}

function MiniBarChart({ data, month }: { data: Record<string, number>; month: string }) {
  const [y, m] = month.split('-').map(Number)
  const last = new Date(y, m, 0).getDate()
  const days = Array.from({ length: last }, (_, i) => {
    const key = `${month}-${String(i + 1).padStart(2, '0')}`
    return { key, label: `${i + 1}`, count: data[key] ?? 0 }
  })
  const max = Math.max(...days.map((d) => d.count), 1)
  return (
    <div className="flex items-end gap-0.5 h-16">
      {days.map((d) => (
        <div key={d.key} className="flex-1 flex flex-col items-center group relative">
          <div className="w-full bg-[#8CF000] rounded-sm" style={{ height: `${Math.max(2, (d.count / max) * 56)}px`, opacity: d.count === 0 ? 0.15 : 1 }} />
          {d.count > 0 && (
            <div className="absolute bottom-full mb-1 left-1/2 -translate-x-1/2 bg-gray-800 text-white text-xs rounded px-1.5 py-0.5 whitespace-nowrap opacity-0 group-hover:opacity-100 pointer-events-none z-10">
              Day {d.label}: {d.count}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

const th = 'px-3 py-3 text-xs font-medium text-gray-500 uppercase tracking-wide whitespace-nowrap'
const hdrEdge = 'border-b-[2px] border-b-[#8CF000]'


const dTh = 'px-3 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wide whitespace-nowrap'
const dTd = 'px-3 py-2 align-middle'
const dTr = 'hover:bg-[#F5F0EB] transition-colors'
const byDateDesc = <T,>(get: (x: T) => string) => (a: T, b: T) => new Date(get(b)).getTime() - new Date(get(a)).getTime()
const titleCase = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ')

function Section({ title, empty, emptyText, children }: { title: string; empty: boolean; emptyText: string; children: ReactNode }) {
  return (
    <div>
      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">{title}</p>
      {empty ? <p className="text-sm text-gray-400">{emptyText}</p> : children}
    </div>
  )
}

function DTable({ widths, headers, children }: { widths: string[]; headers: ReactNode[]; children: ReactNode }) {
  return (
    <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
      <table className="w-full text-sm table-fixed">
        <colgroup>{widths.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
        <thead>
          <tr className={`bg-gray-50 ${hdrEdge}`}>
            {headers.map((h, i) => <th key={i} className={dTh}>{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">{children}</tbody>
      </table>
    </div>
  )
}

function TruncLink({ href, text }: { href: string; text: string }) {
  return (
    <Link href={href} target="_blank" rel="noopener noreferrer" title={text} className="block truncate text-gray-800 hover:underline">
      {text}
    </Link>
  )
}

function ResultBadge({ result }: { result: 'Passed' | 'Failed' }) {
  return result === 'Passed'
    ? <span className="inline-flex items-center rounded-full bg-lime-100 px-2 py-0.5 text-xs font-medium text-lime-800">Passed</span>
    : <span className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">Failed</span>
}

function DrillDown({ r }: { r: RecruiterKPI }) {
  const { first: FIRST_SLA_LABEL, shortlist: SHORTLIST_SLA_LABEL } = slaLabels(useTargets())
  const d = r.drillDown
  const assigned = d.positions.filter((p) => !p.activityOnly).sort(byDateDesc((p) => p.kickoff))
  const activityOnly = d.positions.filter((p) => p.activityOnly).sort((a, b) =>
    (a.status === 'OPEN' ? 0 : 1) - (b.status === 'OPEN' ? 0 : 1) || a.title.localeCompare(b.title))
  const qualified = [...d.qualifiedCandidates].sort(byDateDesc((c) => c.date))
  const tech = [...d.techEvaluations].sort(byDateDesc((t) => t.date))
  const closures = [...d.closuresList].sort(byDateDesc((c) => c.hireDate))
  const candHref = (c: CandRef) => `/positions/${c.positionId}/candidates/${c.cpId}`
  const posHref = (id: string) => `/positions/${id}`
  const sla = r.timeToSubmission

  return (
    <div className="space-y-6">
      <Section title="Achievement breakdown" empty={false} emptyText="">
        <DTable widths={['46%', '18%', '18%', '18%']} headers={['KPI', 'Attain.', 'Weight', 'Contrib.']}>
          {r.achievement.breakdown.map((b) => (
            <Fragment key={b.key}>
              <tr className={`${dTr} ${b.attainment == null ? 'text-gray-400' : 'text-gray-700'}`}>
                <td className={dTd}>{b.label}</td>
                <td className={`${dTd} tabular-nums`}>{b.attainment != null ? `${b.attainment}%` : 'N/A'}</td>
                <td className={`${dTd} tabular-nums`}>
                  {b.weight}%
                  {b.attainment != null && b.effectiveWeight !== b.weight && <span className="text-gray-400 text-xs"> → {b.effectiveWeight}%</span>}
                </td>
                <td className={`${dTd} tabular-nums`}>{b.contribution != null ? b.contribution.toFixed(1) : '—'}</td>
              </tr>
              {b.key === 'sla' && ([[FIRST_SLA_LABEL, sla.first], [SHORTLIST_SLA_LABEL, sla.shortlist]] as const).map(([label, agg]) => (
                <tr key={label} className={`${dTr} text-xs text-gray-500`}>
                  <td className={`${dTd} pl-7`}>{label}</td>
                  <td className={`${dTd} tabular-nums`}>{agg.attainment != null ? `${agg.attainment}%` : 'N/A'}</td>
                  <td className={dTd} /><td className={dTd} />
                </tr>
              ))}
            </Fragment>
          ))}
          <tr className="font-semibold text-gray-900 bg-gray-50">
            <td className={dTd}>Total</td><td className={dTd} /><td className={dTd} />
            <td className={`${dTd} tabular-nums`}>{r.achievement.score != null ? `${r.achievement.score}%` : 'N/A'}</td>
          </tr>
        </DTable>
      </Section>

      <Section title={`Assigned positions (${assigned.length})`} empty={assigned.length === 0} emptyText="No assigned positions">
        <DTable widths={['30%', '10%', '6%', '10%', '22%', '22%']} headers={['Position', 'Status', 'HC', 'Kickoff', FIRST_SLA_LABEL, SHORTLIST_SLA_LABEL]}>
          {assigned.map((p) => (
            <tr key={p.id} className={dTr}>
              <td className={dTd}><TruncLink href={posHref(p.id)} text={p.title} /></td>
              <td className={`${dTd} text-gray-500 text-xs`}>{titleCase(p.status)}</td>
              <td className={`${dTd} tabular-nums text-gray-700`}>{p.headcount}</td>
              <td className={`${dTd} text-gray-500 whitespace-nowrap`}>{fmtDate(p.kickoff)}</td>
              <td className={`${dTd} text-xs`}><SlaBadge sla={p.firstSLA} /></td>
              <td className={`${dTd} text-xs`}><SlaBadge sla={p.shortlistSLA} /></td>
            </tr>
          ))}
        </DTable>
      </Section>

      <Section title={`Activity-only positions (${activityOnly.length})`} empty={activityOnly.length === 0} emptyText="No activity-only positions">
        <DTable widths={['52%', '16%', '12%', '20%']} headers={['Position', 'Status', 'HC', 'Kickoff']}>
          {activityOnly.map((p) => (
            <tr key={p.id} className={dTr}>
              <td className={dTd}><TruncLink href={posHref(p.id)} text={p.title} /></td>
              <td className={`${dTd} text-gray-500 text-xs`}>{titleCase(p.status)}</td>
              <td className={`${dTd} tabular-nums text-gray-700`}>{p.headcount}</td>
              <td className={`${dTd} text-gray-500 whitespace-nowrap`}>{fmtDate(p.kickoff)}</td>
            </tr>
          ))}
        </DTable>
      </Section>

      <Section title={`Qualified this month (${qualified.length})`} empty={qualified.length === 0} emptyText="No qualified candidates this month">
        <DTable widths={['35%', '45%', '20%']} headers={['Candidate', 'Position', 'Date']}>
          {qualified.map((c) => (
            <tr key={`${c.cpId}-${c.date}`} className={dTr}>
              <td className={dTd}>
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="min-w-0 truncate"><TruncLink href={candHref(c)} text={c.name} /></span>
                  {c.proactive && <ProactiveBadge className="shrink-0" />}
                </div>
              </td>
              <td className={`${dTd} text-gray-500`}><span className="block truncate" title={c.positionTitle}>{c.positionTitle}</span></td>
              <td className={`${dTd} text-gray-500 whitespace-nowrap`}>{fmtDate(c.date)}</td>
            </tr>
          ))}
        </DTable>
      </Section>

      <Section title={`Tech evaluations this month (${tech.length})`} empty={tech.length === 0} emptyText="No tech evaluations this month">
        <p className="text-sm text-gray-700 mb-2">
          {r.techPassRate.advances} of {r.techPassRate.total} passed ({r.techPassRate.rate}%)
        </p>
        <DTable widths={['26%', '34%', '13%', '12%', '15%']} headers={['Candidate', 'Position', 'Result', 'Date', 'Source']}>
          {tech.map((t) => (
            <tr key={t.cpId} className={dTr}>
              <td className={dTd}><TruncLink href={candHref(t)} text={t.name} /></td>
              <td className={`${dTd} text-gray-500`}><span className="block truncate" title={t.positionTitle}>{t.positionTitle}</span></td>
              <td className={dTd}><ResultBadge result={t.result} /></td>
              <td className={`${dTd} text-gray-500 whitespace-nowrap`}>{fmtDate(t.date)}</td>
              <td className={`${dTd} text-gray-500 text-xs`}>{t.source}</td>
            </tr>
          ))}
        </DTable>
      </Section>

      <Section title={`Closures this month (${closures.length})`} empty={closures.length === 0} emptyText="No closures this month">
        <DTable widths={['30%', '40%', '15%', '15%']} headers={['Candidate', 'Position', 'Hired', 'Start date']}>
          {closures.map((c) => (
            <tr key={c.cpId} className={dTr}>
              <td className={dTd}><div className="flex items-center gap-1.5 min-w-0"><TruncLink href={candHref(c)} text={c.name} />{c.redeploymentHire && <RedeployBadge />}</div></td>
              <td className={`${dTd} text-gray-500`}><span className="block truncate" title={c.positionTitle}>{c.positionTitle}</span></td>
              <td className={`${dTd} text-gray-500 whitespace-nowrap`}>{fmtDate(c.hireDate)}</td>
              <td className={`${dTd} text-gray-500 whitespace-nowrap`}>{c.startDate ? fmtDate(c.startDate) : '—'}</td>
            </tr>
          ))}
        </DTable>
      </Section>
    </div>
  )
}

type WeeklyResult = { recruiterId: string; name: string; outcome: 'sent' | 'skipped' | 'failed'; reason?: string }
type WeeklySend = { at: string; outcome: 'sent' | 'disabled' | 'error'; detail?: string; results: WeeklyResult[] }

// ADMIN: weekly and month-close recruiter emails — preview for a recruiter, send that preview to me, last sends
function WeeklyEmailTools({ recruiters }: { recruiters: { id: string; name: string }[] }) {
  const [recruiterId, setRecruiterId] = useState(recruiters[0]?.id ?? '')
  const [busy, setBusy] = useState<'weekly' | 'monthly' | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [last, setLast] = useState<{ weekly: WeeklySend | null; monthly: WeeklySend | null } | undefined>(undefined)
  const [showResults, setShowResults] = useState<'weekly' | 'monthly' | null>(null)
  useEffect(() => {
    fetch('/api/reports/recruiter-performance/email-preview').then((r) => r.json())
      .then((d) => setLast({ weekly: d.lastSend ?? null, monthly: d.lastMonthlySend ?? null }))
      .catch(() => setLast({ weekly: null, monthly: null }))
  }, [])
  async function sendToMe(kind: 'weekly' | 'monthly') {
    if (!recruiterId) return
    setBusy(kind); setMsg(null)
    try {
      const res = await fetch('/api/reports/recruiter-performance/email-preview/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recruiterId, kind }) })
      const d = await res.json().catch(() => ({}))
      setMsg(res.ok ? { ok: true, text: `${kind === 'weekly' ? 'Weekly' : 'Month-close'} preview sent to ${d.sentTo}` } : { ok: false, text: d.error ?? 'Not sent' })
    } catch {
      setMsg({ ok: false, text: 'Not sent: connection error' })
    } finally {
      setBusy(null)
    }
  }
  const when = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: 'America/Montevideo', dateStyle: 'medium', timeStyle: 'short' })
  const preview = (kind: 'weekly' | 'monthly') => `/api/reports/recruiter-performance/email-preview?recruiterId=${encodeURIComponent(recruiterId)}&kind=${kind}`
  const btn = 'rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-[#F5F0EB]'
  const sendBtn = 'rounded-lg bg-[#2F2C29] px-3 py-1.5 text-sm font-medium text-[#8CF000] disabled:opacity-50'
  const lastLine = (kind: 'weekly' | 'monthly', label: string) => {
    const l = last?.[kind]
    return (
      <>
        <p className="text-xs text-gray-500">
          {label}:{' '}
          {last === undefined ? 'loading…' : !l ? 'not run yet' : (
            <>
              {when(l.at)} · {l.outcome === 'disabled' ? 'not sent (disabled in Settings)' : l.outcome === 'error' ? <span className="text-red-600">error: {l.detail}</span> : l.detail}
              {l.results.length > 0 && <> · <button type="button" className="underline underline-offset-2" onClick={() => setShowResults(showResults === kind ? null : kind)}>{showResults === kind ? 'hide' : 'per recruiter'}</button></>}
            </>
          )}
        </p>
        {l && showResults === kind && (
          <ul className="text-xs text-gray-600 space-y-0.5">
            {l.results.map((r) => (
              <li key={r.recruiterId}>
                {r.name}: {r.outcome === 'sent' ? 'sent' : r.outcome === 'skipped' ? `skipped: ${r.reason ?? 'no activity'}` : <span className="text-red-600">failed: {r.reason ?? 'unknown error'}</span>}
              </li>
            ))}
          </ul>
        )}
      </>
    )
  }
  return (
    <div className="rounded-xl border border-gray-200 bg-white px-4 py-3 space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium text-gray-700">Recruiter emails</span>
        <span className="text-xs text-gray-500">Weekly: Fridays 17:00 · Month-close: first business day 09:00 · own results only · ADMINs in BCC</span>
        <select value={recruiterId} onChange={(e) => setRecruiterId(e.target.value)} className="ml-auto rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-sm" aria-label="Recruiter">
          {recruiters.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <a href={preview('weekly')} target="_blank" rel="noopener noreferrer" className={btn}>Preview email</a>
        <button type="button" onClick={() => sendToMe('weekly')} disabled={busy !== null || !recruiterId} className={sendBtn}>{busy === 'weekly' ? 'Sending…' : 'Send preview to me'}</button>
        <span className="mx-1 h-5 w-px bg-gray-200" />
        <a href={preview('monthly')} target="_blank" rel="noopener noreferrer" className={btn}>Preview month-close email</a>
        <button type="button" onClick={() => sendToMe('monthly')} disabled={busy !== null || !recruiterId} className={sendBtn}>{busy === 'monthly' ? 'Sending…' : 'Send month-close preview to me'}</button>
      </div>
      {msg && <p className={`text-xs ${msg.ok ? 'text-[#2F2C29]' : 'text-red-600'}`}>{msg.text}</p>}
      {lastLine('weekly', 'Last weekly send')}
      {lastLine('monthly', 'Last month-close send')}
    </div>
  )
}

function ScorecardRow({ r, isCurrentMonth, open, onToggle }: { r: RecruiterKPI; isCurrentMonth: boolean; open: boolean; onToggle: () => void }) {
  const q = r.qualified
  const qStatus: Status = isCurrentMonth && q.pace != null
    ? (q.count >= q.target ? 'met' : q.pace >= q.target ? 'near' : ratioStatus(q.count, q.target) === 'near' ? 'near' : 'below')
    : ratioStatus(q.count, q.target)
  const t = r.techPassRate
  const c = r.closures
  const a = r.achievement
  const T = useTargets()
  const pctx = useContext(ProgressCtx)
  const prog = pctx.isCurrentMonth ? new Map(metricProgress(r, T, pctx).map((p) => [p.key, p])) : new Map<string, MetricProgress>()

  return (
    <>
      <tr className="hover:bg-[#F5F0EB] cursor-pointer align-top" onClick={onToggle}>
        <td className="px-3 py-3 font-medium text-gray-900">
          <div>{r.name ?? r.email}</div>
          {r.name && <div className="text-xs text-gray-400 font-normal">{r.email}</div>}
        </td>
        <td className="px-3 py-3 text-right tabular-nums text-gray-700">{r.demand.assignedPositions}</td>
        <td className="px-3 py-3 text-right tabular-nums text-gray-700">{r.demand.positionsWithActivity}</td>
        <td className="px-3 py-3 text-right tabular-nums text-gray-700 border-r border-gray-100">{r.demand.openHeadcountAssigned}</td>
        <td className="px-3 py-3">
          <div className="tabular-nums">
            <StatusIcon s={qStatus} /> <QualifiedSplit requisition={q.requisition} proactive={q.proactive} /> / {q.target}
            {isCurrentMonth && q.pace != null && <span className="text-gray-400 text-xs"> · pace {q.pace}</span>}
          </div>
          <div className="text-xs text-gray-400">{q.perActivePosition != null ? `${q.perActivePosition} per active pos.` : 'no active pos.'}</div>
          <ProgressTag p={prog.get('qualified')} />
        </td>
        <td className="px-3 py-3"><SlaCell agg={r.timeToSubmission.first} target={T.firstSubmissionDays} /><ProgressTag p={prog.get('first')} /></td>
        <td className="px-3 py-3"><SlaCell agg={r.timeToSubmission.shortlist} target={T.shortlistDays} /><ProgressTag p={prog.get('shortlist')} /></td>
        <td className="px-3 py-3 tabular-nums">
          {t.rate == null ? <Dash /> : (
            <div>
              <StatusIcon s={ratioStatus(t.rate, T.techQualityMin)} /> {t.rate}%
              <div className="text-xs text-gray-400">{t.advances} of {t.total} · ≥{T.techQualityMin}%</div>
              <ProgressTag p={prog.get('tech')} />
            </div>
          )}
        </td>
        <td className="px-3 py-3 tabular-nums">
          {c.isNA ? <span className="text-gray-400">N/A</span> : (
            <div>
              <StatusIcon s={ratioStatus(c.count, c.target)} /> {c.count} / {c.target}
              {c.redeployHires > 0 && (
                <div
                  className="text-xs text-gray-500"
                  title={`Redeployment hires count ${c.redeployWeight}× in this report (setting REDEPLOYMENT_HIRE_WEIGHT): a hire counts as redeployment when the candidate was in the Redeployment pool (active or out of window) at the time of hire. Hire counts elsewhere are unchanged.`}
                >
                  ({c.hires} hire{c.hires === 1 ? '' : 's'} · {c.redeployHires} redeploy ×{c.redeployWeight})
                </div>
              )}
              {!c.isLowDemand && <span className="text-gray-400 text-xs"> · stretch {c.stretch}</span>}
              {c.isLowDemand && <div className="text-xs text-gray-400">(low demand)</div>}
              {(r.nearClose ?? 0) > 0 && <div className="text-xs text-gray-400">{r.nearClose} in Offer/Client stage</div>}
              <ProgressTag p={prog.get('closures')} />
            </div>
          )}
        </td>
        <td className="px-3 py-3 tabular-nums">
          {a.score == null ? <span className="text-gray-400">N/A</span> : (
            <div>
              <StatusIcon s={a.score >= 90 ? 'met' : a.score >= 70 ? 'near' : 'below'} /> <span className="font-semibold">{a.score}%</span>
              {a.naKpis.length > 0 && <div className="text-xs text-gray-400">N/A: {a.naKpis.join(', ')}</div>}
              <div className="text-[10px] text-gray-400">{pctx.isCurrentMonth ? 'to date' : 'final'}</div>
            </div>
          )}
        </td>
        {/* Outreach (info, not scored) */}
        <td className="px-3 py-3 tabular-nums text-gray-700 border-l border-gray-100">
          {r.outreach.contacted}
          {r.outreach.inProgress > 0 && <div className="text-xs text-gray-400">{r.outreach.inProgress} in progress</div>}
        </td>
        <td className="px-3 py-3 tabular-nums text-gray-700">{r.outreach.responseRate != null ? `${r.outreach.responseRate}%` : <Dash />}</td>
        <td className="px-3 py-3 tabular-nums text-gray-700">{r.outreach.contactToScreening != null ? `${r.outreach.contactToScreening}%` : <Dash />}</td>
        <td className="px-3 py-3 tabular-nums text-gray-700">{r.outreach.avgDaysToResponse != null ? `${r.outreach.avgDaysToResponse} bd` : <Dash />}</td>
        <td className="px-3 py-3 text-gray-400">{open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={15} className="px-4 py-4 bg-gray-50 border-b border-gray-100"><DrillDown r={r} /></td>
        </tr>
      )}
    </>
  )
}

function ActivitySection({ metrics, month }: { metrics: RecruiterKPI[]; month: string }) {
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const totals = metrics.reduce((acc, r) => ({
    manual: acc.manual + r.activity.manual,
    direct: acc.direct + r.activity.direct,
    partner: acc.partner + r.activity.partner,
    redeployment: acc.redeployment + (r.activity.redeployment ?? 0),
    activePositions: acc.activePositions + r.activity.activePositions,
    interviewsScheduled: acc.interviewsScheduled + r.activity.interviewsScheduled,
    advances: acc.advances + r.activity.advances,
    rejects: acc.rejects + r.activity.rejects,
  }), { manual: 0, direct: 0, partner: 0, redeployment: 0, activePositions: 0, interviewsScheduled: 0, advances: 0, rejects: 0 })

  return (
    <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
      <button onClick={() => setOpen((o) => !o)} className="w-full flex items-center justify-between px-5 py-4 text-left hover:bg-gray-50">
        <span className="text-sm font-semibold text-gray-900">Activity</span>
        {open ? <ChevronUp size={16} className="text-gray-400" /> : <ChevronDown size={16} className="text-gray-400" />}
      </button>
      {open && (
        <div className="overflow-x-auto border-t border-gray-100">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 bg-gray-50">
                <th className={`${th} text-left`}>Recruiter</th>
                <th className={`${th} text-right`}>Active Pos.</th>
                <th className={`${th} text-right`}>Manual</th>
                <th className={`${th} text-right`}>Direct</th>
                <th className={`${th} text-right`}>Partner</th>
                <th className={`${th} text-right`}>Redeployment</th>
                <th className={`${th} text-right`}>Int. Scheduled</th>
                <th className={`${th} text-right`} title="Estimated based on 30 min per screening call conducted.">Daily Screen. Effort</th>
                <th className={`${th} text-right`} title="Average days from candidate added to screening completed.">Days to Screen.</th>
                <th className={`${th} text-right`} title="Screening stage decisions only">Advances</th>
                <th className={`${th} text-right`} title="Screening stage decisions only">Rejects</th>
                <th className={`${th} text-right`}>Adv %</th>
                <th className={`${th} text-right`} title="Manually sourced candidates only">Avg Fit</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {metrics.map((r) => {
                const a = r.activity
                const isOpen = expanded === r.id
                return (
                  <Fragment key={r.id}>
                    <tr className="hover:bg-gray-50 cursor-pointer" onClick={() => setExpanded(isOpen ? null : r.id)}>
                      <td className="px-3 py-3 font-medium text-gray-900">{r.name ?? r.email}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{a.activePositions}</td>
                      <td className="px-3 py-3 text-right tabular-nums font-semibold">{a.manual}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{a.direct}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{a.partner}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{a.redeployment ?? 0}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{a.interviewsScheduled}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{a.screeningHrsPerDay > 0 ? `${a.screeningHrsPerDay} hrs/day` : <Dash />}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{a.daysToScreeningDone != null ? `${a.daysToScreeningDone}d` : <Dash />}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{a.advances}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{a.rejects}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{a.advanceRate != null ? `${a.advanceRate}%` : <Dash />}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{a.avgFitScore ?? <Dash />}</td>
                      <td className="px-3 py-3 text-gray-400">{isOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}</td>
                    </tr>
                    {isOpen && (
                      <tr>
                        <td colSpan={14} className="px-4 py-4 bg-gray-50">
                          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Daily sourcing</p>
                          <MiniBarChart data={a.dailySourcing} month={month} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-gray-200 bg-gray-50 font-semibold text-gray-900">
                <td className="px-3 py-3 text-xs text-gray-500 uppercase tracking-wide">Totals</td>
                <td className="px-3 py-3 text-right tabular-nums">{totals.activePositions}</td>
                <td className="px-3 py-3 text-right tabular-nums">{totals.manual}</td>
                <td className="px-3 py-3 text-right tabular-nums">{totals.direct}</td>
                <td className="px-3 py-3 text-right tabular-nums">{totals.partner}</td>
                <td className="px-3 py-3 text-right tabular-nums">{totals.redeployment}</td>
                <td className="px-3 py-3 text-right tabular-nums">{totals.interviewsScheduled}</td>
                <td /><td />
                <td className="px-3 py-3 text-right tabular-nums">{totals.advances}</td>
                <td className="px-3 py-3 text-right tabular-nums">{totals.rejects}</td>
                <td className="px-3 py-3 text-right tabular-nums">
                  {totals.advances + totals.rejects > 0 ? `${Math.round((totals.advances / (totals.advances + totals.rejects)) * 100)}%` : '—'}
                </td>
                <td /><td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  )
}

export default function RecruiterPerformancePage() {
  const router = useRouter()
  const [month, setMonth] = useState(currentMonthStr)
  const [data, setData] = useState<ReportData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const options = useMemo(monthOptions, [])

  const fetchData = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const res = await fetch(`/api/reports/recruiter-performance?month=${month}`)
      if (res.status === 403) { router.replace('/reports'); return }
      if (!res.ok) throw new Error('Failed to load')
      setData(await res.json())
    } catch {
      setError('Failed to load recruiter performance data.')
    } finally {
      setLoading(false)
    }
  }, [month, router])

  useEffect(() => { fetchData() }, [fetchData])

  const totals = useMemo(() => data?.metrics.reduce((acc, r) => ({
    qualified: acc.qualified + r.qualified.requisition,
    qualifiedProactive: acc.qualifiedProactive + r.qualified.proactive,
    closures: acc.closures + r.closures.count,
  }), { qualified: 0, qualifiedProactive: 0, closures: 0 }), [data])

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Link href="/reports" className="text-gray-400 hover:text-gray-700"><ChevronLeft size={20} /></Link>
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Recruiter Performance</h1>
          <p className="text-sm text-gray-500 mt-0.5">Admin only · monthly KPIs vs demand</p>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <label className="text-sm font-medium text-gray-700">Month</label>
        <select
          value={month}
          onChange={(e) => { setMonth(e.target.value); setExpanded(null) }}
          className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#8CF000]"
        >
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {data?.isCurrentMonth && <span className="text-sm text-gray-400">Month to date</span>}
        {loading && <span className="text-sm text-gray-400">Loading…</span>}
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      {data && <WeeklyEmailTools recruiters={data.metrics.map((m) => ({ id: m.id, name: m.name ?? m.email ?? m.id }))} />}

      {data && !loading && (
        <TargetsCtx.Provider value={data.targets ?? DEFAULT_TARGETS}>
        <ProgressCtx.Provider value={{ elapsedBD: data.elapsedBD, totalBD: data.totalBD, isCurrentMonth: data.isCurrentMonth }}>
          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-gray-50">
                    <th rowSpan={2} className={`${th} ${hdrEdge} text-left align-bottom`}>Recruiter</th>
                    <th colSpan={3} className={`${th} text-center border-b border-gray-200 border-r border-r-gray-100`}>Demand</th>
                    <th rowSpan={2} className={`${th} ${hdrEdge} text-left align-bottom`}>Qualified · {data.targets.weights.qualified}%</th>
                    <th colSpan={2} className={`${th} text-center border-b border-gray-200`}>Time to submission · {data.targets.weights.sla}%</th>
                    <th rowSpan={2} className={`${th} ${hdrEdge} text-left align-bottom`} title={`Passed ÷ (passed + failed) tech evaluations of recruiter-screened candidates, one per candidate; target ≥${data.targets.techQualityMin}%`}>Tech Quality · {data.targets.weights.tech}%</th>
                    <th rowSpan={2} className={`${th} ${hdrEdge} text-left align-bottom`}>Closures · {data.targets.weights.closures}%</th>
                    <th rowSpan={2} className={`${th} ${hdrEdge} text-left align-bottom`} title="Weighted KPI attainment, each capped at 100%">Achievement</th>
                    <th colSpan={4} className={`${th} text-center border-b border-gray-200 border-l border-l-gray-100`} title="Informational only: not weighted and not part of the achievement %">Outreach (info)</th>
                    <th rowSpan={2} className={`${th} ${hdrEdge}`} />
                  </tr>
                  <tr className="bg-gray-50">
                    <th className={`${th} ${hdrEdge} text-right`} title="Assigned positions open during the month">Assigned</th>
                    <th className={`${th} ${hdrEdge} text-right`} title="Positions with candidate added, interview scheduled or decision in the month">Active</th>
                    <th className={`${th} ${hdrEdge} text-right border-r border-r-gray-100`} title="Headcount of assigned positions minus hired">Open HC</th>
                    <th className={`${th} ${hdrEdge} text-left`}>{slaLabels(data.targets).first}</th>
                    <th className={`${th} ${hdrEdge} text-left`} title={`Partial credit: share of ${data.targets.shortlistCount} qualified within ${data.targets.shortlistDays} business days`}>{slaLabels(data.targets).shortlist}</th>
                    <th className={`${th} ${hdrEdge} text-left border-l border-l-gray-100`} title="Candidate-positions that entered Contacted this month">Contacted</th>
                    <th className={`${th} ${hdrEdge} text-left`} title="(Moved forward to Screening or beyond + closed as Not interested) ÷ contacted with an outcome">Response</th>
                    <th className={`${th} ${hdrEdge} text-left`} title="Moved forward to Screening or beyond ÷ contacted with an outcome">→ Screening</th>
                    <th className={`${th} ${hdrEdge} text-left`} title="Average business days from Contacted to the response">Avg response</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {data.metrics.map((r) => (
                    <ScorecardRow
                      key={r.id}
                      r={r}
                      isCurrentMonth={data.isCurrentMonth}
                      open={expanded === r.id}
                      onToggle={() => setExpanded((p) => (p === r.id ? null : r.id))}
                    />
                  ))}
                </tbody>
                {totals && (
                  <tfoot>
                    <tr className="border-t-2 border-gray-200 bg-gray-50 font-semibold text-gray-900">
                      <td className="px-3 py-3 text-xs text-gray-500 uppercase tracking-wide">Totals</td>
                      <td colSpan={3} className="border-r border-gray-100" />
                      <td className="px-3 py-3 tabular-nums"><QualifiedSplit requisition={totals.qualified} proactive={totals.qualifiedProactive} /></td>
                      <td /><td /><td />
                      <td className="px-3 py-3 tabular-nums">{totals.closures}</td>
                      <td />
                      <td className="px-3 py-3 tabular-nums border-l border-gray-100">{data.metrics.reduce((n, m) => n + m.outreach.contacted, 0)}</td>
                      <td /><td /><td /><td />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>

          <details className="text-xs text-gray-500">
            <summary className="cursor-pointer text-gray-400">
              <span className="text-[#2F2C29] font-medium">✓</span> met · <span className="text-amber-500">◐</span> close · <span className="text-gray-400">○</span> below · bd = business days (Mon–Fri) · <span className="underline underline-offset-2">How this is calculated</span>
            </summary>
            <ul className="mt-2 list-disc pl-5 space-y-0.5 max-w-4xl">
              {recruiterCalculationNotes(data.targets, data.redeployWeight, data.followupDays).map((n) => <li key={n}>{n}</li>)}
            </ul>
          </details>

          <ActivitySection metrics={data.metrics} month={data.month} />
        </ProgressCtx.Provider>
        </TargetsCtx.Provider>
      )}
    </div>
  )
}
