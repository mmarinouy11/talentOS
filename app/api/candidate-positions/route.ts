import { auth } from '@/lib/auth'
import { withAiFeature } from '@/lib/ai-usage'
import { db } from '@/lib/db'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { scoreCandidateForPosition } from '@/lib/fit-scorer'
import { addCandidateToPosition } from '@/lib/candidate-position-create'

const schema = z.object({
  candidateId: z.string(),
  positionId: z.string(),
  notes: z.string().optional().nullable(),
  recruiterId: z.string().optional().nullable(),
})

async function handlePOST(request: Request) {
  const session = await auth()
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await request.json()
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }

  const { candidateId, positionId, notes, recruiterId } = parsed.data

  const existing = await db.candidatePosition.findFirst({
    where: { candidateId, positionId },
  })
  if (existing) {
    return NextResponse.json({ error: 'Candidate already added to this position.' }, { status: 409 })
  }

  const userId = (session.user as { id?: string }).id!
  const resolvedRecruiterId = recruiterId ?? userId

  const cp = await addCandidateToPosition({ candidateId, positionId, recruiterId: resolvedRecruiterId, movedById: userId, notes })

  scoreCandidateForPosition(cp.id).catch(console.error)

  return NextResponse.json(cp, { status: 201 })
}

// AI usage: calls made while handling this request are logged as "add-to-position"
export async function POST(...args: Parameters<typeof handlePOST>) {
  return withAiFeature('add-to-position', () => handlePOST(...args))
}
