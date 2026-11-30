import { auth } from '@/lib/auth'
import { NextRequest, NextResponse } from 'next/server'
import { computeRecruiterPerformance } from '@/lib/recruiter-performance'

export async function GET(req: NextRequest) {
  const session = await auth()
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if ((session.user as { role?: string }).role !== 'ADMIN') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const { searchParams } = new URL(req.url)
  try {
    return NextResponse.json(await computeRecruiterPerformance(searchParams.get('month')))
  } catch (err) {
    console.error('[recruiter-performance] Error:', err)
    return NextResponse.json({ error: 'Failed to load recruiter performance data' }, { status: 500 })
  }
}
