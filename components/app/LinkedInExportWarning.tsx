'use client'

import { useEffect, useState } from 'react'

// Shown when the candidate's CV is a LinkedIn profile export. Informational only: the fit score is unchanged.
export function LinkedInExportWarning({ candidateId }: { candidateId: string }) {
  const [show, setShow] = useState(false)
  useEffect(() => {
    let cancelled = false
    fetch(`/api/candidates/${candidateId}/cv-source`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled && d?.linkedInExport) setShow(true) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [candidateId])
  if (!show) return null
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      LinkedIn profile export — usually missing detail; ask for a full CV.
    </div>
  )
}
