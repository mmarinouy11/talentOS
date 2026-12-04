import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { db } from '@/lib/db'
import { trySendEmailViaSystemGmail } from '@/lib/email'
import { buildRecruiterPreview } from '@/lib/recruiter-weekly-email'

// ADMIN: "Send preview to me" — that recruiter's weekly email, sent ONLY to the current admin (no BCC)
export async function POST(request: Request) {
  const session = await auth()
  const user = session?.user as { id?: string; role?: string } | undefined
  if (!user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (user.role !== 'ADMIN') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const body = await request.json().catch(() => ({})) as { recruiterId?: unknown; kind?: unknown }
  if (typeof body.recruiterId !== 'string') return NextResponse.json({ error: 'Choose a recruiter' }, { status: 400 })
  const me = await db.user.findUnique({ where: { id: user.id }, select: { email: true } })
  if (!me?.email) return NextResponse.json({ error: 'Your user has no email address' }, { status: 400 })
  const preview = await buildRecruiterPreview(body.recruiterId, body.kind === 'monthly' ? 'monthly' : 'weekly')
  if (!preview) return NextResponse.json({ error: 'Recruiter not found in Recruiter Performance' }, { status: 404 })
  const r = await trySendEmailViaSystemGmail({ to: me.email, subject: `[Preview] ${preview.subject}`, html: preview.html })
  if (!r.sent) return NextResponse.json({ error: `Not sent: ${r.reason}` }, { status: 502 })
  return NextResponse.json({ ok: true, sentTo: me.email })
}
