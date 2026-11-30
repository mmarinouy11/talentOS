import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { db } from '@/lib/db'
import { validateWeights, seedRecruiterTargets } from '@/lib/recruiter-targets'

// The four Recruiter Performance weights are saved together and must sum 100
export async function PATCH(request: Request) {
  const session = await auth()
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if ((session.user as { role?: string }).role !== 'ADMIN') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const parsed = validateWeights(await request.json().catch(() => null))
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
  await seedRecruiterTargets()
  await db.$transaction(Object.entries(parsed.values).map(([key, value]) =>
    db.systemSettings.update({ where: { key }, data: { value: String(value) } })))
  return NextResponse.json({ ok: true, ...parsed.values })
}
