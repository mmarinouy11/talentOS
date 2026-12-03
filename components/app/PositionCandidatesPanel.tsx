'use client'

import { useState, useCallback, useMemo, useRef, useEffect } from 'react'
import { RedeployBadge, LwdChip } from './RedeployBadge'
import { AvailabilityLabel } from './AvailabilityLabel'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { AddCandidateToPositionModal } from './AddCandidateToPositionModal'
import { TalentSearchModal } from './TalentSearchModal'
import type { Stage, CandidateStatus } from '@prisma/client'
import { isCandidateInactive } from '@/lib/candidate-status'
import { ChevronUp, ChevronDown, ChevronsUpDown } from 'lucide-react'

function MultiSelectDropdown({
  label,
  options,
  selected,
  onChange,
}: {
  label: string
  options: { value: string; label: string }[]
  selected: Set<string>
  onChange: (next: Set<string>) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function handler(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  function toggle(value: string) {
    const next = new Set(selected)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    onChange(next)
  }

  const count = selected.size
  const buttonLabel = count === 0 ? label : count === 1 ? `${label}: ${options.find((o) => selected.has(o.value))?.label ?? ''}` : `${label} (${count})`

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`flex items-center gap-1.5 py-1.5 px-3 text-sm border rounded-lg focus:outline-none focus:ring-2 focus:ring-[#8CF000] bg-white whitespace-nowrap transition-colors ${count > 0 ? 'border-[#8CF000] text-gray-900' : 'border-gray-200 text-gray-600'}`}
      >
        {buttonLabel}
        <svg className={`h-3.5 w-3.5 text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>
      {open && (
        <div className="absolute z-20 mt-1 left-0 min-w-[180px] bg-white border border-gray-200 rounded-lg shadow-lg py-1">
          {options.map((opt) => (
            <label key={opt.value} className="flex items-center gap-2.5 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={selected.has(opt.value)}
                onChange={() => toggle(opt.value)}
                className="h-3.5 w-3.5 rounded accent-[#8CF000]"
              />
              {opt.label}
            </label>
          ))}
          {count > 0 && (
            <div className="border-t border-gray-100 mt-1 pt-1 px-3 pb-0.5">
              <button
                type="button"
                onClick={() => onChange(new Set())}
                className="text-xs text-gray-400 hover:text-gray-700 underline"
              >
                Clear
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

const STAGE_LABELS: Record<Stage, string> = {
  APPLIED: 'Applied',
  CONTACTED: 'Contacted',
  SCREENING: 'Screening',
  TECHNICAL_INTERVIEW: 'Technical',
  MANAGER_INTERVIEW: 'Manager Interview',
  CLIENT_INTERVIEW: 'Client Interview',
  OFFER: 'Offer',
  HIRED: 'Hired',
  REJECTED: 'Rejected',
  WITHDRAWN: 'On Hold',
}

const STAGE_FILTER_LABELS: Record<Stage, string> = {
  APPLIED: 'Applied',
  CONTACTED: 'Contacted',
  SCREENING: 'Screening',
  TECHNICAL_INTERVIEW: 'Technical Interview',
  MANAGER_INTERVIEW: 'Manager Interview',
  CLIENT_INTERVIEW: 'Client Interview',
  OFFER: 'Offer',
  HIRED: 'Hired',
  REJECTED: 'Rejected',
  WITHDRAWN: 'On Hold',
}

// Lower number = more advanced stage = sorts first in ascending order
const STAGE_ORDER: Record<string, number> = {
  HIRED: 0,
  OFFER: 1,
  CLIENT_INTERVIEW: 2,
  MANAGER_INTERVIEW: 3,
  TECHNICAL_INTERVIEW: 4,
  SCREENING: 5,
  APPLIED: 6,
  REJECTED: 7,
  WITHDRAWN: 8,
}

type SortDir = 'asc' | 'desc'
type SortKey = 'name' | 'email' | 'seniority' | 'stage' | 'fitScore' | 'dateAdded' | 'recruiter'

function SortableHeader({
  label,
  active,
  direction,
  onClick,
  className = 'text-left',
}: {
  label: string
  active: boolean
  direction: SortDir
  onClick: () => void
  className?: string
}) {
  return (
    <th
      onClick={onClick}
      className={`${className} px-4 py-3 font-medium text-gray-600 cursor-pointer select-none hover:bg-gray-100 hover:text-gray-900 transition-colors`}
    >
      <span className="inline-flex items-center gap-1">
        {label}
        {active
          ? direction === 'asc'
            ? <ChevronUp size={14} className="text-gray-700" />
            : <ChevronDown size={14} className="text-gray-700" />
          : <ChevronsUpDown size={14} className="text-gray-300" />
        }
      </span>
    </th>
  )
}

function scoreColor(score: number): string {
  if (score >= 85) return 'text-green-600'
  if (score >= 70) return 'text-yellow-600'
  if (score >= 50) return 'text-orange-600'
  return 'text-red-600'
}

function Spinner() {
  return (
    <svg className="animate-spin h-4 w-4 text-gray-400 inline" fill="none" viewBox="0 0 24 24">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
    </svg>
  )
}

type InterviewStatus = 'PENDING' | 'AWAITING_SCHEDULE' | 'SCHEDULED' | 'COMPLETED' | 'CANCELLED'
type InterviewDecision = 'ADVANCE' | 'REJECT' | 'HOLD'

const ROUND_STATUS_COLORS: Record<InterviewStatus, string> = {
  PENDING: 'bg-amber-100 text-amber-700',
  AWAITING_SCHEDULE: 'bg-amber-100 text-amber-700',
  SCHEDULED: 'bg-blue-100 text-blue-700',
  COMPLETED: 'bg-green-100 text-green-700',
  CANCELLED: 'bg-red-100 text-red-700',
}

const ROUND_STATUS_LABELS: Record<InterviewStatus, string> = {
  PENDING: 'Pending',
  AWAITING_SCHEDULE: 'Awaiting Schedule',
  SCHEDULED: 'Scheduled',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
}

const DECISION_COLORS: Record<InterviewDecision, string> = {
  ADVANCE: 'bg-green-100 text-green-700',
  REJECT: 'bg-red-100 text-red-700',
  HOLD: 'bg-amber-100 text-amber-700',
}

const DECISION_LABELS: Record<InterviewDecision, string> = {
  ADVANCE: 'Advance',
  REJECT: 'Reject',
  HOLD: 'Hold',
}

interface CandidatePosition {
  id: string
  stage: Stage
  status: CandidateStatus
  fitScore: number | null
  // 'pending' / 'unavailable' are shown instead of a number (never as 0)
  fitScoreState?: 'scored' | 'pending' | 'unavailable' | 'unscored'
  createdAt: string
  recruiterName?: string | null
  latestInterviewStatus?: string | null
  latestInterviewDecision?: string | null
  latestInterviewScheduledAt?: string | null
  compensationOutOfRange?: boolean
  candidate: {
    id: string
    firstName: string
    lastName: string
    email: string | null
    country: string | null
    seniority: string | null
    startAvailability?: string | null
    availabilityUpdatedAt?: string | null
    // Set (possibly '') for an ACTIVE redeployment profile
    redeployLwd?: string | null
  }
}

interface Props {
  positionId: string
  positionTitle?: string
  positionTimezone?: string
  candidatePositions: CandidatePosition[]
  activeCandidates: number
  currentUserId?: string
}

export function PositionCandidatesPanel({ positionId, positionTitle = '', positionTimezone = 'America/Montevideo', candidatePositions: initial, activeCandidates, currentUserId }: Props) {
  const [rows, setRows] = useState<CandidatePosition[]>(initial)
  const [showModal, setShowModal] = useState(false)
  const [showTalentSearch, setShowTalentSearch] = useState(false)
  const [liveScores, setLiveScores] = useState<Record<string, number | null>>({})
  const [scoringIds, setScoringIds] = useState<Set<string>>(new Set())
  const [inactiveExpanded, setInactiveExpanded] = useState(false)

  const STORAGE_KEY = `pos-filters-${positionId}`

  function readFilters() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY)
      if (!raw) return null
      return JSON.parse(raw) as {
        search: string
        filterCountry: string[]
        filterStage: string[]
        filterRoundStatus: string[]
        filterMinScore: string
      }
    } catch { return null }
  }

  const saved = readFilters()

  const [sortKey, setSortKey] = useState<SortKey>('stage')
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [search, setSearch] = useState(saved?.search ?? '')
  const [filterCountry, setFilterCountry] = useState<Set<string>>(new Set(saved?.filterCountry ?? []))
  const [filterStage, setFilterStage] = useState<Set<string>>(new Set(saved?.filterStage ?? []))
  const [filterRoundStatus, setFilterRoundStatus] = useState<Set<string>>(new Set(saved?.filterRoundStatus ?? []))
  const [filterMinScore, setFilterMinScore] = useState(saved?.filterMinScore ?? '')

  useEffect(() => {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
        search,
        filterCountry: [...filterCountry],
        filterStage: [...filterStage],
        filterRoundStatus: [...filterRoundStatus],
        filterMinScore,
      }))
    } catch { /* sessionStorage unavailable */ }
  }, [STORAGE_KEY, search, filterCountry, filterStage, filterRoundStatus, filterMinScore])

  function toggleSort(key: SortKey) {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    else { setSortKey(key); setSortDir('asc') }
  }

  const startPolling = useCallback((cpId: string) => {
    setScoringIds((prev) => new Set([...prev, cpId]))
    const interval = setInterval(async () => {
      try {
        const res = await fetch(`/api/candidate-positions/${cpId}`)
        if (!res.ok) { clearInterval(interval); return }
        const data = await res.json()
        if (data.fitScore != null) {
          clearInterval(interval)
          setLiveScores((prev) => ({ ...prev, [cpId]: data.fitScore }))
          setScoringIds((prev) => { const next = new Set(prev); next.delete(cpId); return next })
        }
      } catch { clearInterval(interval) }
    }, 3000)
    setTimeout(() => clearInterval(interval), 120_000)
  }, [])

  function handleCandidateAdded(newRow: CandidatePosition) {
    setRows((prev) => [...prev, newRow])
    startPolling(newRow.id)
  }

  function handleTalentAdded(added: { id: string; candidateId: string; candidate: { id: string; firstName: string; lastName: string; email: string | null; country: string | null; seniority: string | null } }[]) {
    for (const cp of added) {
      const row: CandidatePosition = {
        id: cp.id,
        stage: 'APPLIED',
        status: 'ACTIVE',
        fitScore: null,
        createdAt: new Date().toISOString(),
        candidate: cp.candidate,
      }
      setRows((prev) => prev.some((r) => r.id === cp.id) ? prev : [...prev, row])
      startPolling(cp.id)
    }
  }

  async function handleRemove(cpId: string, name: string) {
    if (!confirm(`Remove ${name} from this position?`)) return
    const res = await fetch(`/api/candidate-positions/${cpId}`, { method: 'DELETE' })
    if (res.ok) setRows((prev) => prev.filter((r) => r.id !== cpId))
  }

  const existingCandidateIds = new Set(rows.map((cp) => cp.candidate.id))

  function roundReadiness(cp: CandidatePosition): number {
    const status = cp.latestInterviewStatus
    const decision = cp.latestInterviewDecision
    if (!status) return 8 // NO_ROUND
    if (status === 'COMPLETED') {
      if (decision === 'ADVANCE') return 0
      if (!decision) return 1
      if (decision === 'HOLD') return 2
      if (decision === 'REJECT') return 6
    }
    if (status === 'SCHEDULED') return 3
    if (status === 'AWAITING_SCHEDULE') return 4
    if (status === 'PENDING') return 5
    if (status === 'CANCELLED') return 7
    return 8
  }

  function sortRows(list: CandidatePosition[]) {
    return [...list].sort((a, b) => {
      let av: number | string | null = null
      let bv: number | string | null = null

      if (sortKey === 'name') {
        av = `${a.candidate.firstName} ${a.candidate.lastName}`
        bv = `${b.candidate.firstName} ${b.candidate.lastName}`
      } else if (sortKey === 'email') {
        av = a.candidate.email ?? null
        bv = b.candidate.email ?? null
      } else if (sortKey === 'seniority') {
        av = a.candidate.seniority ?? ''
        bv = b.candidate.seniority ?? ''
      } else if (sortKey === 'stage') {
        av = STAGE_ORDER[a.stage] ?? 8
        bv = STAGE_ORDER[b.stage] ?? 8
        if (av === bv) {
          // Secondary: round readiness
          const rDiff = roundReadiness(a) - roundReadiness(b)
          if (rDiff !== 0) return rDiff
          // Tertiary: fitScore desc
          const aFit = liveScores[a.id] ?? a.fitScore ?? -1
          const bFit = liveScores[b.id] ?? b.fitScore ?? -1
          return bFit - aFit
        }
      } else if (sortKey === 'fitScore') {
        av = liveScores[a.id] ?? a.fitScore ?? -1
        bv = liveScores[b.id] ?? b.fitScore ?? -1
      } else if (sortKey === 'dateAdded') {
        av = new Date(a.createdAt).getTime()
        bv = new Date(b.createdAt).getTime()
      } else if (sortKey === 'recruiter') {
        av = a.recruiterName ?? null
        bv = b.recruiterName ?? null
      }

      if (av == null) return 1
      if (bv == null) return -1
      if (typeof av === 'string' && typeof bv === 'string') {
        return sortDir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av)
      }
      if (av < bv) return sortDir === 'asc' ? -1 : 1
      if (av > bv) return sortDir === 'asc' ? 1 : -1
      return 0
    })
  }

  const uniqueCountries = useMemo(() => {
    const set = new Set<string>()
    for (const cp of rows) { if (cp.candidate.country) set.add(cp.candidate.country) }
    return [...set].sort()
  }, [rows])

  const uniqueStages = useMemo(() => {
    const order: Stage[] = ['APPLIED','CONTACTED','SCREENING','TECHNICAL_INTERVIEW','MANAGER_INTERVIEW','CLIENT_INTERVIEW','OFFER','HIRED','REJECTED','WITHDRAWN']
    const set = new Set(rows.map((cp) => cp.stage))
    return order.filter((s) => set.has(s))
  }, [rows])

  const uniqueRoundStatuses = useMemo(() => {
    const order = ['PENDING','AWAITING_SCHEDULE','SCHEDULED','COMPLETED','CANCELLED','NO_ROUND']
    const set = new Set(rows.map((cp) => cp.latestInterviewStatus ?? 'NO_ROUND'))
    return order.filter((s) => set.has(s))
  }, [rows])

  const minScore = filterMinScore !== '' ? parseFloat(filterMinScore) : null

  const filtersActive = filterCountry.size > 0 || filterStage.size > 0 || filterRoundStatus.size > 0 || filterMinScore !== ''

  function clearFilters() {
    setFilterCountry(new Set()); setFilterStage(new Set()); setFilterRoundStatus(new Set()); setFilterMinScore('')
  }

  const { activeRows, inactiveRows } = useMemo(() => {
    const q = search.trim().toLowerCase()
    const match = (cp: CandidatePosition) => {
      if (q) {
        const name = `${cp.candidate.firstName} ${cp.candidate.lastName}`.toLowerCase()
        const country = (cp.candidate.country ?? '').toLowerCase()
        if (!name.includes(q) && !country.includes(q)) return false
      }
      if (filterCountry.size > 0 && !filterCountry.has(cp.candidate.country ?? '')) return false
      if (filterStage.size > 0 && !filterStage.has(cp.stage)) return false
      if (filterRoundStatus.size > 0) {
        const status = cp.latestInterviewStatus ?? 'NO_ROUND'
        if (!filterRoundStatus.has(status)) return false
      }
      if (minScore !== null && (cp.fitScore == null || cp.fitScore < minScore)) return false
      return true
    }
    const active = rows.filter((cp) => !isCandidateInactive(cp) && match(cp))
    const inactive = rows.filter((cp) => isCandidateInactive(cp) && match(cp))
    return { activeRows: sortRows(active), inactiveRows: sortRows(inactive) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, sortKey, sortDir, liveScores, search, filterCountry, filterStage, filterRoundStatus, minScore, filtersActive])

  function fitCell(cp: CandidatePosition) {
    if (liveScores[cp.id] != null) {
      const score = liveScores[cp.id]!
      return <span className={`font-medium ${scoreColor(score)}`}>{Math.round(score)}</span>
    }
    if (scoringIds.has(cp.id)) return <Spinner />
    if (cp.fitScoreState === 'pending') return <span className="text-xs font-medium text-amber-600" title="Scoring failed at submission; retrying in the background">Pending score</span>
    if (cp.fitScoreState === 'unavailable') return <span className="text-xs text-gray-500" title="Open the candidate and use Re-score">Score unavailable</span>
    if (cp.fitScore != null) {
      return <span className={`font-medium ${scoreColor(cp.fitScore)}`}>{Math.round(cp.fitScore)}</span>
    }
    return <span className="text-gray-400">—</span>
  }

  function sh(label: string, key: SortKey, className?: string) {
    return <SortableHeader label={label} active={sortKey === key} direction={sortDir} onClick={() => toggleSort(key)} className={className} />
  }

  function renderRow(cp: CandidatePosition) {
    return (
      <tr key={cp.id} className="hover:bg-[#F5F0EB] cursor-pointer" onClick={() => { window.location.href = `/positions/${positionId}/candidates/${cp.id}` }}>
        <td className="px-4 py-3 font-medium text-gray-900">
          <Link href={`/positions/${positionId}/candidates/${cp.id}`} className="hover:underline" onClick={(e) => e.stopPropagation()}>
            {cp.candidate.firstName} {cp.candidate.lastName}
          </Link>
          {cp.candidate.redeployLwd != null && (
            <span className="ml-1.5 inline-flex gap-1 align-middle"><RedeployBadge />{cp.candidate.redeployLwd && <LwdChip lwd={cp.candidate.redeployLwd} />}</span>
          )}
          {cp.compensationOutOfRange && (
            <span className="ml-1.5 text-red-600" title="Compensation out of range">💰</span>
          )}
        </td>
        <td className="px-4 py-3 text-gray-500 whitespace-nowrap">{(() => {
          const d = new Date(cp.createdAt)
          const days = Math.floor((Date.now() - d.getTime()) / 86_400_000)
          const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
          return days === 0 ? 'Today' : `${label} (${days}d)`
        })()}</td>
        <td className="px-4 py-3 text-gray-600 whitespace-nowrap">
          {cp.recruiterName
            ? <span title={cp.recruiterName}>{cp.recruiterName.trim().split(/\s+/)[0]}</span>
            : <span className="text-gray-400">—</span>}
        </td>
        <td className="px-4 py-3 text-gray-600">{cp.candidate.country ?? '—'}</td>
        <td className="px-4 py-3 text-gray-600">{cp.candidate.seniority ?? '—'}</td>
        <td className="px-4 py-3 text-gray-600">
          <AvailabilityLabel value={cp.candidate.startAvailability} updatedAt={cp.candidate.availabilityUpdatedAt} empty="—" />
        </td>
        <td className="px-4 py-3">
          <span className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">
            {STAGE_LABELS[cp.stage]}
          </span>
        </td>
        <td className="px-4 py-3">
          {cp.latestInterviewStatus ? (
            <div className="flex flex-col gap-0.5">
              <span className="inline-flex items-center gap-1.5 flex-wrap">
                <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${ROUND_STATUS_COLORS[cp.latestInterviewStatus as InterviewStatus] ?? 'bg-gray-100 text-gray-700'}`}>
                  {ROUND_STATUS_LABELS[cp.latestInterviewStatus as InterviewStatus] ?? cp.latestInterviewStatus}
                </span>
                {cp.latestInterviewDecision && (
                  <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${DECISION_COLORS[cp.latestInterviewDecision as InterviewDecision] ?? 'bg-gray-100 text-gray-700'}`}>
                    {DECISION_LABELS[cp.latestInterviewDecision as InterviewDecision] ?? cp.latestInterviewDecision}
                  </span>
                )}
              </span>
              {cp.latestInterviewStatus === 'SCHEDULED' && cp.latestInterviewScheduledAt && (
                <span className="text-xs text-gray-400">
                  {new Date(cp.latestInterviewScheduledAt).toLocaleString('en-US', {
                    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
                    timeZone: positionTimezone, timeZoneName: 'short',
                  })}
                </span>
              )}
            </div>
          ) : (
            <span className="text-gray-400">—</span>
          )}
        </td>
        <td className="px-4 py-3 text-right">{fitCell(cp)}</td>
        <td className="px-4 py-3 text-right">
          <button
            onClick={(e) => { e.stopPropagation(); handleRemove(cp.id, `${cp.candidate.firstName} ${cp.candidate.lastName}`) }}
            className="text-gray-400 hover:text-red-600 transition-colors"
            title="Remove from position"
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </button>
        </td>
      </tr>
    )
  }

  const thead = (
    <thead>
      <tr className="border-b-[2px] border-b-[#8CF000] bg-gray-50">
        {sh('Name', 'name')}
        {sh('Date Added', 'dateAdded')}
        {sh('Recruiter', 'recruiter')}
        <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wide">Country</th>
        {sh('Seniority', 'seniority')}
        <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wide">Availability</th>
        {sh('Stage', 'stage')}
        <th className="px-4 py-3 text-left font-medium text-gray-600">Round Status</th>
        {sh('Fit', 'fitScore', 'text-right')}
        <th className="px-4 py-3" />
      </tr>
    </thead>
  )

  return (
    <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
      <div className="border-b border-gray-100 px-6 py-3 flex items-center justify-between">
        <div>
          <span className="text-sm font-medium text-gray-900">Candidates ({rows.length})</span>
          <span className="ml-4 text-sm text-gray-500">{activeCandidates} active</span>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setShowTalentSearch(true)}>Find Candidates</Button>
          <Button size="sm" onClick={() => setShowModal(true)}>Add Candidate</Button>
        </div>
      </div>

      {/* Search + Filters */}
      {rows.length > 0 && (
        <div className="px-4 py-3 border-b border-gray-100 space-y-2">
          {/* Search row */}
          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative">
              <svg className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 1 1 5 11a6 6 0 0 1 12 0z" />
              </svg>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search candidates..."
                className="pl-9 pr-8 py-1.5 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#8CF000] focus:border-transparent w-56"
              />
              {search && (
                <button onClick={() => setSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600" aria-label="Clear search">×</button>
              )}
            </div>

            {/* Country */}
            {uniqueCountries.length > 1 && (
              <MultiSelectDropdown
                label="Country"
                options={uniqueCountries.map((c) => ({ value: c, label: c }))}
                selected={filterCountry}
                onChange={setFilterCountry}
              />
            )}

            {/* Stage */}
            {uniqueStages.length > 1 && (
              <MultiSelectDropdown
                label="Stage"
                options={uniqueStages.map((s) => ({ value: s, label: STAGE_FILTER_LABELS[s] }))}
                selected={filterStage}
                onChange={setFilterStage}
              />
            )}

            {/* Round Status */}
            {uniqueRoundStatuses.length > 1 && (
              <MultiSelectDropdown
                label="Round Status"
                options={uniqueRoundStatuses.map((s) => ({
                  value: s,
                  label: s === 'NO_ROUND' ? 'No Round' : (ROUND_STATUS_LABELS[s as InterviewStatus] ?? s),
                }))}
                selected={filterRoundStatus}
                onChange={setFilterRoundStatus}
              />
            )}

            {/* Min Fit Score */}
            <div className="flex items-center gap-1">
              <span className="text-xs text-gray-500 whitespace-nowrap">Min score</span>
              <input
                type="number"
                min={0}
                max={100}
                value={filterMinScore}
                onChange={(e) => setFilterMinScore(e.target.value)}
                placeholder="0–100"
                className="w-16 py-1.5 px-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#8CF000]"
              />
            </div>

            {(filtersActive || search) && (
              <button onClick={() => { clearFilters(); setSearch('') }} className="text-xs text-gray-500 hover:text-gray-800 underline whitespace-nowrap">
                Clear all
              </button>
            )}
          </div>
        </div>
      )}

      {rows.length === 0 ? (
        <div className="py-12 text-center text-sm text-gray-400">No candidates yet.</div>
      ) : activeRows.length === 0 && inactiveRows.length === 0 ? (
        <div className="py-12 text-center text-sm text-gray-400">No candidates match your search.</div>
      ) : (
        <div>
          {/* Active group */}
          {activeRows.length > 0 && (
            <>
              <div className="px-6 py-2 bg-gray-50 border-b border-gray-100">
                <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                  Active ({activeRows.length}{filtersActive || search ? ` of ${rows.filter((cp) => !isCandidateInactive(cp)).length}` : ''})
                </span>
              </div>
              <table className="w-full text-sm">
                {thead}
                <tbody className="divide-y divide-gray-50">
                  {activeRows.map(renderRow)}
                </tbody>
              </table>
            </>
          )}

          {/* Not Moving Forward For Now group */}
          {inactiveRows.length > 0 && (
            <div className={activeRows.length > 0 ? 'border-t border-gray-200' : ''}>
              <button
                aria-label="Toggle Not Moving Forward For Now section"
                className="w-full px-6 py-2 bg-gray-50 flex items-center gap-2 hover:bg-gray-100 transition-colors text-left"
                onClick={() => setInactiveExpanded((v) => !v)}
              >
                {inactiveExpanded
                  ? <ChevronDown size={14} className="text-gray-400 shrink-0" />
                  : <ChevronUp size={14} className="text-gray-400 shrink-0 rotate-180" />
                }
                <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                  Not Moving Forward For Now ({inactiveRows.length}{filtersActive || search ? ` of ${rows.filter((cp) => isCandidateInactive(cp)).length}` : ''})
                </span>
              </button>
              {inactiveExpanded && (
                <table className="w-full text-sm">
                  {thead}
                  <tbody className="divide-y divide-gray-50">
                    {inactiveRows.map(renderRow)}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      )}

      {showModal && (
        <AddCandidateToPositionModal
          positionId={positionId}
          existingCandidateIds={existingCandidateIds}
          currentUserId={currentUserId}
          onCandidateAdded={handleCandidateAdded}
          onClose={() => setShowModal(false)}
        />
      )}

      {showTalentSearch && (
        <TalentSearchModal
          positionId={positionId}
          positionTitle={positionTitle}
          onClose={() => setShowTalentSearch(false)}
          onAdded={handleTalentAdded}
        />
      )}
    </div>
  )
}
