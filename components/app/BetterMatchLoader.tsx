'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'

// Automatic Better match when the page opens (only for qualifying candidate-positions; the server decides).
// Others get a small "Check for a better match" link that runs it on demand.
export function BetterMatchLoader({ candidatePositionId, auto }: { candidatePositionId: string; auto: boolean }) {
  const router = useRouter()
  const [state, setState] = useState<'idle' | 'checking' | 'none'>('idle')
  const run = (force: boolean) => fetch(`/api/candidate-positions/${candidatePositionId}/better-match${force ? '?force=1' : ''}`, { method: 'POST' })
    .then((r) => (r.ok ? r.json() : null))
  useEffect(() => {
    if (!auto) return
    let cancelled = false
    run(false).then((d) => { if (!cancelled && d?.changed) router.refresh() }).catch(() => {})
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidatePositionId, auto])
  if (auto) return null
  return (
    <button
      type="button"
      disabled={state === 'checking'}
      onClick={() => {
        setState('checking')
        run(true).then((d) => { if (d?.changed) router.refresh(); setState(d?.changed ? 'idle' : 'none') }).catch(() => setState('idle'))
      }}
      className="mt-1 text-xs text-[#2F2C29]/60 underline underline-offset-2 hover:text-[#2F2C29] disabled:opacity-60"
    >
      {state === 'checking' ? 'Checking for a better match…' : state === 'none' ? 'No better match found' : 'Check for a better match'}
    </button>
  )
}
