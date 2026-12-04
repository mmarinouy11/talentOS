import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { buildRecruiterPreview, getLastWeeklySend, getLastMonthlySend } from '@/lib/recruiter-weekly-email'

// ADMIN: ?recruiterId=… → the weekly email for that recruiter as HTML (rendered in the browser);
// without recruiterId → the last weekly send record
export async function GET(req: NextRequest) {
  const session = await auth()
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if ((session.user as { role?: string }).role !== 'ADMIN') return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const recruiterId = req.nextUrl.searchParams.get('recruiterId')
  if (!recruiterId) return NextResponse.json({ lastSend: await getLastWeeklySend(), lastMonthlySend: await getLastMonthlySend() })
  const kind = req.nextUrl.searchParams.get('kind') === 'monthly' ? 'monthly' : 'weekly'
  const preview = await buildRecruiterPreview(recruiterId, kind)
  if (!preview) return new NextResponse('Recruiter not found in Recruiter Performance', { status: 404 })
  const note = preview.hasActivity ? '' : '<p style="font-family:Arial;font-size:13px;color:#B45309;max-width:680px;margin:12px auto;">Preview only: this recruiter has no activity this month, so this email would be skipped.</p>'
  return new NextResponse(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${preview.subject.replace(/</g, '&lt;')}</title></head><body style="margin:0;">${note}${preview.html}</body></html>`, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}
