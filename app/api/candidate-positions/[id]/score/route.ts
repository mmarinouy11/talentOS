import { NextResponse } from 'next/server'
import { withAiFeature } from '@/lib/ai-usage'
import { auth } from '@/lib/auth'
import { db } from '@/lib/db'
import { scoreCandidateForPosition } from '@/lib/fit-scorer'

async function handlePOST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth()
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params

  const exists = await db.candidatePosition.findFirst({ where: { id } })
  if (!exists) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const outcome = await scoreCandidateForPosition(id)
  if (!outcome.ok) {
    // Nothing stored: the previous score (or "Score unavailable") stays as it was
    return NextResponse.json({ error: `Score unavailable: ${outcome.reason}. Try Re-score again.` }, { status: 502 })
  }

  const updated = await db.candidatePosition.findFirst({ where: { id } })
  return NextResponse.json(updated)
}

// AI usage: calls made while handling this request are logged as "re-score"
export async function POST(...args: Parameters<typeof handlePOST>) {
  return withAiFeature('re-score', () => handlePOST(...args))
}
