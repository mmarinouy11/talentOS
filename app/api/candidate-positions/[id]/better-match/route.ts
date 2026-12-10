import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { refreshBetterMatch } from '@/lib/fit-scorer'

export const maxDuration = 120

// Lazy Better match: called by the candidate-in-position page when it opens
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth()
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { id } = await params
  return NextResponse.json(await refreshBetterMatch(id))
}
