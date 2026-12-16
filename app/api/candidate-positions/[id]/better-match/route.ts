import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { refreshBetterMatch } from '@/lib/fit-scorer'
import { withAiFeature } from '@/lib/ai-usage'

export const maxDuration = 120

// Lazy Better match: called by the candidate-in-position page when it opens
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth()
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { id } = await params
  // ?force=1: on-demand check ("Check for a better match") for candidate-positions outside the automatic rule
  const force = new URL(req.url).searchParams.get('force') === '1'
  return NextResponse.json(await withAiFeature('better-match', () => refreshBetterMatch(id, { force })))
}
