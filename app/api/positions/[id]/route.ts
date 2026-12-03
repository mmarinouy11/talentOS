import { auth } from '@/lib/auth'
import { scheduleRedeploymentMatching } from '@/lib/redeployment-matching'
import { db } from '@/lib/db'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { parseJDInBackground } from '@/lib/jd-parser'
import { computePositionDGM } from '@/lib/dgm'
import { sendEmailViaSystemGmail, trySendEmailViaSystemGmail } from '@/lib/email'
import { resolveEmailTemplate } from '@/lib/email-resolver'

const CLOSED_DEFAULT_SUBJECT = 'Position update: {{positionTitle}}'
const CLOSED_DEFAULT_HTML = `<p>Hi {{vendorContactName}},</p>\n<p>The <strong>{{positionTitle}}</strong> position has been closed and is no longer accepting submissions.</p>\n<p>Thank you for your partnership.</p>\n<p>Best,<br/>Tenarai LATAM</p>`

const patchSchema = z.object({
  title: z.string().min(1).optional(),
  client: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
  status: z.enum(['OPEN', 'ON_HOLD', 'CLOSED', 'FILLED', 'CANCELLED']).optional(),
  cancelledReason: z.string().min(1).optional().nullable(),
  cancelledNote: z.string().max(2000).optional().nullable(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
  target_date_asap: z.boolean().optional(),
  target_date: z.string().datetime().optional().nullable(),
  location: z.array(z.string()).min(1).optional(),
  recruiterId: z.string().optional(),
  hiring_manager_email: z.string().email().optional().nullable(),
  hiring_manager_name: z.string().optional().nullable(),
  sales_contact_email: z.string().email().optional().nullable(),
  clientRate: z.number().optional().nullable(),
  internalCostBudget: z.number().optional().nullable(),
  vendorMinFitScore: z.number().int().min(0).max(100).optional().nullable(),
  directMinFitScore: z.number().int().min(0).max(100).optional().nullable(),
  headcount: z.number().int().min(1).optional().nullable(),
  screeningQuestions: z.array(z.string()).optional(),
  coreSkills: z.array(z.string()).optional(),
  talentId: z.string().optional().nullable(),
  timezone: z.string().optional().nullable(),
  reportingEmails: z.array(z.string().email()).optional(),
  reportingDays: z.array(z.string()).optional(),
})

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth()
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params

  const position = await db.position.findFirst({
    where: { id, deletedAt: null },
    include: {
      recruiter: { select: { id: true, name: true, email: true } },
      candidatePositions: {
        include: {
          candidate: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              seniority: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      },
      _count: { select: { candidatePositions: true } },
    },
  })

  if (!position) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  return NextResponse.json(position)
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth()
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params

  const existing = await db.position.findFirst({ where: { id, deletedAt: null } })
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const isAdmin = (session.user as { role?: string }).role === 'ADMIN'

  const body = await request.json()
  const parsed = patchSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }

  const userId = (session.user as { id?: string }).id ?? null
  const cancelling = parsed.data.status === 'CANCELLED' && existing.status !== 'CANCELLED'
  // Cancel: ADMINs any position, RECRUITERs only positions they are the assigned (lead) recruiter of
  if (cancelling) {
    if (!isAdmin && existing.recruiterId !== userId) {
      return NextResponse.json({ error: 'Only an admin or the position\'s recruiter can cancel it' }, { status: 403 })
    }
    if (!parsed.data.cancelledReason) {
      return NextResponse.json({ error: 'cancelledReason is required when cancelling a position' }, { status: 400 })
    }
  }
  // Reopening (any status change away from Cancelled) stays ADMIN-only
  if (existing.status === 'CANCELLED' && parsed.data.status && parsed.data.status !== 'CANCELLED' && !isAdmin) {
    return NextResponse.json({ error: 'Only admins can reopen a cancelled position' }, { status: 403 })
  }

  const clientRate = parsed.data.clientRate !== undefined ? parsed.data.clientRate : existing.clientRate
  const internalCostBudget =
    parsed.data.internalCostBudget !== undefined ? parsed.data.internalCostBudget : existing.internalCostBudget
  const { dgm, dgmAtRisk } = await computePositionDGM(clientRate, internalCostBudget)

  const { cancelledReason, cancelledNote, ...restData } = parsed.data
  const cancelledAt = cancelling ? new Date() : undefined

  const position = await db.position.update({
    where: { id },
    data: {
      ...restData,
      ...(existing.type === 'PROACTIVE' ? { headcount: null } : {}),
      dgm,
      dgmAtRisk,
      ...(cancelling ? { cancelledReason, cancelledAt, cancelledById: userId, cancelledNote: cancelledNote?.trim() || null } : {}),
    },
  })

  // A recruiter cancelled: tell every active ADMIN (system Gmail; failures are logged, never block the cancel)
  if (cancelling && !isAdmin) {
    notifyAdminsOfCancellation(position.id, userId).catch((err) => console.error('[positions] Cancel notification failed:', err instanceof Error ? err.message : err))
  }

  if (parsed.data.description) parseJDInBackground(position.id)
  // Reopened, or skills / seniority / JD changed: redeployment matches may change (JD edits also re-run after parsing)
  const reopened = parsed.data.status === 'OPEN' && existing.status !== 'OPEN'
  if (reopened || parsed.data.coreSkills !== undefined || parsed.data.description !== undefined || parsed.data.status !== undefined) {
    scheduleRedeploymentMatching(`position ${position.id} updated`)
  }

  return NextResponse.json(position)
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth()
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if ((session.user as { role?: string }).role !== 'ADMIN') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { id } = await params

  const existing = await db.position.findFirst({
    where: { id, deletedAt: null },
    include: {
      positionVendors: {
        include: { vendor: { select: { name: true, pocName: true, pocEmail: true } } },
      },
    },
  })
  if (!existing) return NextResponse.json({ error: 'Position not found' }, { status: 404 })

  await db.position.update({ where: { id }, data: { deletedAt: new Date() } })

  // Notify assigned vendors (non-fatal)
  let notifiedCount = 0
  for (const pv of existing.positionVendors) {
    if (!pv.vendor.pocEmail) continue
    try {
      const { subject, html } = await resolveEmailTemplate(
        'TEMPLATE_POSITION_CLOSED',
        CLOSED_DEFAULT_SUBJECT,
        CLOSED_DEFAULT_HTML,
        { vendorContactName: pv.vendor.pocName ?? pv.vendor.name, positionTitle: existing.title, client: existing.client }
      )
      await sendEmailViaSystemGmail({ to: pv.vendor.pocEmail, subject, html })
      notifiedCount++
    } catch {
      // non-fatal
    }
  }

  return NextResponse.json({ success: true, notifiedVendors: notifiedCount })
}

const escHtml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

async function notifyAdminsOfCancellation(positionId: string, userId: string | null) {
  const [position, admins, user] = await Promise.all([
    db.position.findUnique({ where: { id: positionId }, select: { title: true, client: true, cancelledReason: true, cancelledNote: true } }),
    db.user.findMany({ where: { role: 'ADMIN', active: true }, select: { email: true } }),
    userId ? db.user.findUnique({ where: { id: userId }, select: { name: true, email: true } }) : Promise.resolve(null),
  ])
  if (!position) return
  const recruiter = user?.name ?? user?.email ?? 'A recruiter'
  const link = `${(process.env.NEXTAUTH_URL ?? '').replace(/\/$/, '')}/positions/${positionId}`
  const subject = `Position cancelled by ${recruiter}: ${position.title} (${position.client})`
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#2F2C29;line-height:1.5;">
<p><strong>${escHtml(recruiter)}</strong> cancelled a position.</p>
<table cellpadding="4" style="border-collapse:collapse;font-size:14px;">
<tr><td style="color:#6B6560;">Position</td><td><strong>${escHtml(position.title)}</strong></td></tr>
<tr><td style="color:#6B6560;">Client</td><td>${escHtml(position.client)}</td></tr>
<tr><td style="color:#6B6560;">Reason</td><td>${escHtml(position.cancelledReason ?? '—')}</td></tr>
${position.cancelledNote ? `<tr><td style="color:#6B6560;">Note</td><td>${escHtml(position.cancelledNote)}</td></tr>` : ''}
</table>
<p><a href="${escHtml(link)}" style="display:inline-block;background:#2F2C29;color:#8CF000;font-weight:bold;padding:8px 16px;border-radius:6px;text-decoration:none;">Open position</a></p>
<p style="font-size:12px;color:#6B6560;">Only admins can reopen a cancelled position.</p>
</div>`
  for (const a of admins) {
    if (!a.email) continue
    const r = await trySendEmailViaSystemGmail({ to: a.email, subject, html })
    if (!r.sent) console.warn(`[positions] Cancel notification for ${positionId} not sent to an admin: ${r.reason}`)
  }
}
