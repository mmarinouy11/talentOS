'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

interface Setting {
  id: string
  key: string
  value: string
  description: string | null
}

const LABELS: Record<string, { label: string; type?: string; min?: number; max?: number }> = {
  MIN_DGM_PERCENT: { label: 'Minimum DGM Threshold (%)', type: 'number', min: 0, max: 100 },
  MONTHLY_HOURS_BASELINE: { label: 'Monthly Hours Baseline', type: 'number', min: 1, max: 744 },
  DEFAULT_DURATION_SCREENING_MANAGER: { label: 'Default Duration — Screening & Manager (minutes)', type: 'number', min: 5, max: 480 },
  DEFAULT_DURATION_OTHER: { label: 'Default Duration — Technical & Client (minutes)', type: 'number', min: 5, max: 480 },
  TECHNICAL_FEEDBACK_SKILL_LIMIT: { label: 'Technical Feedback Skill Limit', type: 'number', min: 1, max: 20 },
  VENDOR_MIN_FIT_SCORE: { label: 'Minimum Fit Score — Partner Submissions', type: 'number', min: 0, max: 100 },
  DIRECT_MIN_FIT_SCORE: { label: 'Minimum Fit Score — Direct Applications', type: 'number', min: 0, max: 100 },
  BETTER_MATCH_MIN_DELTA: { label: 'Better Match — Minimum Score Difference', type: 'number', min: 0, max: 100 },
  BETTER_MATCH_MIN_SCORE: { label: 'Better Match — Minimum Score', type: 'number', min: 0, max: 100 },
  BETTER_MATCH_TRIGGER_SCORE: { label: 'Better Match — Compute automatically below score', type: 'number', min: 0, max: 100 },
  BULK_UPLOAD_PRESELECT_SCORE: { label: 'Bulk CV Upload — Preselect Score', type: 'number', min: 0, max: 100 },
  REDEPLOYMENT_SHEET_ID: { label: 'Redeployment — Roster Sheet ID' },
  REDEPLOYMENT_SHEET_TAB: { label: 'Redeployment — Roster Tab (name or gid)' },
  REDEPLOYMENT_CV_FOLDER_ID: { label: 'Redeployment — CV Folder ID' },
  REDEPLOYMENT_REHIRE_VALUES: { label: 'Redeployment — Rehire Values (comma-separated)' },
  REDEPLOYMENT_PAST_DAYS: { label: 'Redeployment — Released Up To (days ago)', type: 'number', min: 0, max: 3650 },
  REDEPLOYMENT_FUTURE_DAYS: { label: 'Redeployment — Releasing Within (days)', type: 'number', min: 0, max: 3650 },
  REDEPLOYMENT_LWD_FORMAT: { label: 'Redeployment — LWD Text Format (MDY or DMY)' },
  GLOBAL_OPP_EXTRA_LOCATIONS: { label: 'Global Opportunities — Extra Locations (comma-separated)' },
  GLOBAL_MATCH_TOP_N: { label: 'Global Matches — Groups Scored per Person', type: 'number', min: 1, max: 20 },
  GLOBAL_MATCH_MIN_SCORE: { label: 'Global Matches — Minimum Score Shown', type: 'number', min: 0, max: 100 },
  REDEPLOYMENT_DIGEST_RECIPIENTS: { label: 'Redeployment Digest — Recipients (comma-separated emails)' },
  REDEPLOYMENT_HIRE_WEIGHT: { label: 'Recruiter Performance — Redeployment Hire Weight', type: 'number', min: 0, max: 10 },
  RECRUITER_QUALIFIED_TARGET: { label: 'Qualified Candidates per Month', type: 'number', min: 1, max: 500 },
  RECRUITER_FIRST_SUBMISSION_DAYS: { label: '1st Submission — Business Days', type: 'number', min: 1, max: 60 },
  RECRUITER_SHORTLIST_COUNT: { label: 'Shortlist — Candidates', type: 'number', min: 1, max: 20 },
  RECRUITER_SHORTLIST_DAYS: { label: 'Shortlist — Business Days', type: 'number', min: 1, max: 60 },
  RECRUITER_TECH_QUALITY_MIN: { label: 'Tech Evaluation Quality — Minimum Pass Rate (%)', type: 'number', min: 1, max: 100 },
  RECRUITER_CLOSURES_TARGET: { label: 'Closures Target per Month', type: 'number', min: 1, max: 50 },
  RECRUITER_CLOSURES_STRETCH: { label: 'Closures Stretch per Month', type: 'number', min: 1, max: 50 },
  RECRUITER_WEEKLY_EMAIL_ENABLED: { label: 'Weekly Results Email to Recruiters (true / false)' },
  RECRUITER_MONTHLY_EMAIL_ENABLED: { label: 'Month-close Email to Recruiters (true / false)' },
  CONTACTED_FOLLOWUP_DAYS: { label: 'Contacted — Follow-up After (business days)', type: 'number', min: 1, max: 60 },
  FIND_CANDIDATES_STRONG_COUNT: { label: 'Find Candidates — Strong Scores Needed to Auto-score More', type: 'number', min: 0, max: 15 },
  FIND_CANDIDATES_STRONG_SCORE: { label: 'Find Candidates — Strong Score Threshold', type: 'number', min: 0, max: 100 },
  FIND_CANDIDATES_AUTO_MAX: { label: 'Find Candidates — Max Auto-scored per Search', type: 'number', min: 0, max: 200 },
}

function SettingRow({ setting }: { setting: Setting }) {
  const meta = LABELS[setting.key] ?? { label: setting.key }
  const [value, setValue] = useState(setting.value)
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null)

  async function save() {
    setSaving(true)
    setFeedback(null)
    try {
      const res = await fetch(`/api/settings/${setting.key}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        setFeedback({ ok: false, msg: data.error ?? 'Failed to save' })
      } else {
        setFeedback({ ok: true, msg: 'Saved' })
      }
    } catch {
      setFeedback({ ok: false, msg: 'Network error' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-5">
      <Label htmlFor={setting.key}>{meta.label}</Label>
      {setting.description && (
        <p className="text-xs text-gray-500 mt-0.5 mb-2">{setting.description}</p>
      )}
      <div className="flex items-center gap-3 mt-1">
        <Input
          id={setting.key}
          type={meta.type ?? 'text'}
          min={meta.min}
          max={meta.max}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="max-w-xs"
        />
        <Button type="button" onClick={save} disabled={saving || value === setting.value}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
        {feedback && (
          <span className={`text-sm ${feedback.ok ? 'text-green-600' : 'text-red-600'}`}>
            {feedback.msg}
          </span>
        )}
      </div>
    </div>
  )
}

const DISPLAY_ORDER = [
  'MIN_DGM_PERCENT',
  'MONTHLY_HOURS_BASELINE',
  'DEFAULT_DURATION_SCREENING_MANAGER',
  'DEFAULT_DURATION_OTHER',
  'VENDOR_MIN_FIT_SCORE',
  'DIRECT_MIN_FIT_SCORE',
  'BETTER_MATCH_MIN_DELTA',
  'BETTER_MATCH_MIN_SCORE',
  'BETTER_MATCH_TRIGGER_SCORE',
  'BULK_UPLOAD_PRESELECT_SCORE',
  'REDEPLOYMENT_SHEET_ID',
  'REDEPLOYMENT_SHEET_TAB',
  'REDEPLOYMENT_CV_FOLDER_ID',
  'REDEPLOYMENT_REHIRE_VALUES',
  'REDEPLOYMENT_PAST_DAYS',
  'REDEPLOYMENT_FUTURE_DAYS',
  'REDEPLOYMENT_LWD_FORMAT',
  'GLOBAL_OPP_EXTRA_LOCATIONS',
  'GLOBAL_MATCH_TOP_N',
  'GLOBAL_MATCH_MIN_SCORE',
  'REDEPLOYMENT_DIGEST_RECIPIENTS',
  'REDEPLOYMENT_HIRE_WEIGHT',
  'CONTACTED_FOLLOWUP_DAYS',
  'FIND_CANDIDATES_STRONG_COUNT',
  'FIND_CANDIDATES_STRONG_SCORE',
  'FIND_CANDIDATES_AUTO_MAX',
]

// Settings → "Recruiter targets" (Recruiter Performance report + weekly recruiter email)
const RECRUITER_GROUP = [
  'RECRUITER_QUALIFIED_TARGET', 'RECRUITER_FIRST_SUBMISSION_DAYS', 'RECRUITER_SHORTLIST_COUNT', 'RECRUITER_SHORTLIST_DAYS',
  'RECRUITER_TECH_QUALITY_MIN', 'RECRUITER_CLOSURES_TARGET', 'RECRUITER_CLOSURES_STRETCH', 'RECRUITER_WEEKLY_EMAIL_ENABLED', 'RECRUITER_MONTHLY_EMAIL_ENABLED',
]
const WEIGHT_KEYS = [
  ['RECRUITER_WEIGHT_QUALIFIED', 'Qualified'],
  ['RECRUITER_WEIGHT_TIME_TO_SUBMISSION', 'Time to submission'],
  ['RECRUITER_WEIGHT_TECH_QUALITY', 'Tech evaluation quality'],
  ['RECRUITER_WEIGHT_CLOSURES', 'Closures'],
] as const

// The four weights are saved together; the save is rejected unless they sum 100
function WeightsCard({ settings }: { settings: Setting[] }) {
  const initial = Object.fromEntries(WEIGHT_KEYS.map(([k]) => [k, settings.find((s) => s.key === k)?.value ?? ''])) as Record<string, string>
  const [values, setValues] = useState(initial)
  const [saved, setSaved] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null)
  const sum = Object.values(values).reduce((a, v) => a + (Number(v) || 0), 0)
  const dirty = WEIGHT_KEYS.some(([k]) => values[k] !== saved[k])
  async function save() {
    if (sum !== 100) { setFeedback({ ok: false, msg: `Weights must sum 100 (now ${sum})` }); return }
    setSaving(true); setFeedback(null)
    try {
      const res = await fetch('/api/settings/recruiter-weights', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) setFeedback({ ok: false, msg: data.error ?? 'Failed to save' })
      else { setSaved(values); setFeedback({ ok: true, msg: 'Saved' }) }
    } catch {
      setFeedback({ ok: false, msg: 'Network error' })
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-5">
      <Label>Achievement Weights (%)</Label>
      <p className="text-xs text-gray-500 mt-0.5 mb-2">Weight of each KPI in the achievement score. The four must sum 100.</p>
      <div className="grid grid-cols-2 gap-3">
        {WEIGHT_KEYS.map(([k, label]) => (
          <label key={k} className="text-sm text-gray-700">
            {label}
            <Input type="number" min={0} max={100} value={values[k]} onChange={(e) => setValues({ ...values, [k]: e.target.value })} className="mt-1" />
          </label>
        ))}
      </div>
      <div className="flex items-center gap-3 mt-3">
        <Button type="button" onClick={save} disabled={saving || !dirty}>{saving ? 'Saving…' : 'Save weights'}</Button>
        <span className={`text-sm ${sum === 100 ? 'text-gray-500' : 'text-red-600'}`}>Total {sum}%</span>
        {feedback && <span className={`text-sm ${feedback.ok ? 'text-[#2F2C29]' : 'text-red-600'}`}>{feedback.msg}</span>}
      </div>
    </div>
  )
}

export function SettingsForm({ settings }: { settings: Setting[] }) {
  const recruiterRows = RECRUITER_GROUP.map((key) => settings.find((s) => s.key === key)).filter(Boolean) as Setting[]
  const hasWeights = WEIGHT_KEYS.some(([k]) => settings.some((s) => s.key === k))
  const excluded = new Set([...RECRUITER_GROUP, ...WEIGHT_KEYS.map(([k]) => k), 'RECRUITER_WEEKLY_LAST_SEND', 'FIND_CANDIDATES_AUTO_MAX_DEFAULT_30', 'RECRUITER_MONTHLY_LAST_SEND', 'EMAIL_HEADER_IMAGE_URL', 'SENDER_EMAIL', 'PIPELINE_REPORT_ENABLED', 'PIPELINE_REPORT_EMAILS', 'PIPELINE_REPORT_SEND_TIME', 'PIPELINE_REPORT_PERIOD_DAYS', 'PIPELINE_REPORT_CADENCE', 'PIPELINE_REPORT_WEEKLY_DAY', 'REDEPLOYMENT_LAST_SYNC', 'REDEPLOYMENT_LAST_DIGEST_AT', 'REDEPLOYMENT_LAST_DIGEST_RESULT', 'REDEPLOYMENT_HIRE_BACKFILL'])
  const ordered = [
    ...DISPLAY_ORDER.map((key) => settings.find((s) => s.key === key)).filter(Boolean) as Setting[],
    ...settings.filter((s) => !excluded.has(s.key) && !DISPLAY_ORDER.includes(s.key)),
  ]
  if (ordered.length === 0) {
    return <p className="text-sm text-gray-400">No settings configured.</p>
  }
  return (
    <div className="space-y-4 max-w-2xl">
      {ordered.map((s) => (
        <SettingRow key={s.id} setting={s} />
      ))}
      {(recruiterRows.length > 0 || hasWeights) && (
        <>
          <h3 className="pt-4 text-base font-semibold text-gray-900">Recruiter targets</h3>
          <p className="text-sm text-gray-500 -mt-2">Recruiter Performance report and the weekly results email.</p>
          {recruiterRows.map((s) => <SettingRow key={s.id} setting={s} />)}
          {hasWeights && <WeightsCard settings={settings} />}
        </>
      )}
    </div>
  )
}
