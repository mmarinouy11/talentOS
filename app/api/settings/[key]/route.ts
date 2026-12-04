import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { db } from '@/lib/db'
import { RECRUITER_WEIGHT_KEYS } from '@/lib/recruiter-targets'

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ key: string }> }
) {
  const session = await auth()
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const user = session.user as { role?: string }
  if (user.role !== 'ADMIN') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { key } = await params
  const { value } = await request.json()
  // Weights must keep summing 100: they are only saved together (PATCH /api/settings/recruiter-weights)
  if ((RECRUITER_WEIGHT_KEYS as readonly string[]).includes(key)) {
    return NextResponse.json({ error: 'Save the four Recruiter Performance weights together (they must sum 100).' }, { status: 400 })
  }
  if ((key === 'RECRUITER_WEEKLY_EMAIL_ENABLED' || key === 'RECRUITER_MONTHLY_EMAIL_ENABLED') && !['true', 'false'].includes(String(value).trim().toLowerCase())) {
    return NextResponse.json({ error: 'Use true or false' }, { status: 400 })
  }
  if (key.startsWith('RECRUITER_') && key !== 'RECRUITER_WEEKLY_EMAIL_ENABLED' && key !== 'RECRUITER_MONTHLY_EMAIL_ENABLED') {
    const n = Number(value)
    if (!Number.isFinite(n) || n <= 0) return NextResponse.json({ error: 'Enter a positive number' }, { status: 400 })
  }

  const setting = await db.systemSettings.update({
    where: { key },
    data: { value: String(value) },
  })
  return NextResponse.json(setting)
}
