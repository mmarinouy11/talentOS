'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'

// Computes the Better match suggestion when the page opens; refreshes the page only if it changed
export function BetterMatchLoader({ candidatePositionId }: { candidatePositionId: string }) {
  const router = useRouter()
  useEffect(() => {
    let cancelled = false
    fetch(`/api/candidate-positions/${candidatePositionId}/better-match`, { method: 'POST' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled && d?.changed) router.refresh() })
      .catch(() => {})
    return () => { cancelled = true }
  }, [candidatePositionId, router])
  return null
}
