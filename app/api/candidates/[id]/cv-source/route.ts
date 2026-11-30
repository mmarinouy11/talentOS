import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { db } from '@/lib/db'
import { isLinkedInProfileExport } from '@/lib/cv-text'

// Whether the candidate's stored CV is a LinkedIn profile export (loaded lazily by the candidate pages)
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth()
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { id } = await params
  const c = await db.candidate.findUnique({ where: { id }, select: { cvDriveId: true } })
  if (!c) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ linkedInExport: await isLinkedInProfileExport(c.cvDriveId) }, { headers: { 'Cache-Control': 'private, max-age=300' } })
}
