import { db } from '@/lib/db'
import { google } from 'googleapis'
import { isPlaceholderEmail } from '@/lib/import-jobs'

function encodeSubject(subject: string): string {
  if (/[^\x00-\x7F]/.test(subject)) {
    return `=?UTF-8?B?${Buffer.from(subject, 'utf-8').toString('base64')}?=`
  }
  return subject
}

function buildRawEmail({ from, to, subject, html, bcc }: { from: string; to: string; subject: string; html: string; bcc?: string[] }): string {
  const encodedBody = Buffer.from(html, 'utf-8').toString('base64')
  const raw = [
    `From: ${from}`,
    `To: ${to}`,
    // Gmail delivers to Bcc recipients and strips the header from what To sees
    ...(bcc && bcc.length > 0 ? [`Bcc: ${bcc.join(', ')}`] : []),
    `Subject: ${encodeSubject(subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    encodedBody,
  ].join('\r\n')
  return Buffer.from(raw).toString('base64url')
}

export class GmailTokenExpiredError extends Error {
  constructor() {
    super('Gmail connection expired — please reconnect at Profile → Gmail Connection.')
    this.name = 'GmailTokenExpiredError'
  }
}

function isInvalidGrant(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as Record<string, unknown>
  if (e.code === 'invalid_grant') return true
  const msg = String(e.message ?? '')
  return msg.includes('invalid_grant') || msg.includes('Token has been expired or revoked')
}

export async function sendEmailViaGmail(
  userId: string,
  { to, subject, html }: { to: string; subject: string; html: string },
): Promise<string> {
  if (isPlaceholderEmail(to)) {
    console.log('[email] Skipped send to placeholder email:', to)
    return to
  }
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { gmailAccessToken: true, gmailRefreshToken: true, gmailTokenExpiry: true, gmailConnectedEmail: true },
  })

  if (!user?.gmailRefreshToken) throw new Error('Gmail not connected for this user')

  const oauth2Client = new google.auth.OAuth2(
    process.env.GMAIL_OAUTH_CLIENT_ID,
    process.env.GMAIL_OAUTH_CLIENT_SECRET,
    `${process.env.NEXTAUTH_URL}/api/auth/gmail/callback`,
  )

  oauth2Client.setCredentials({
    access_token: user.gmailAccessToken,
    refresh_token: user.gmailRefreshToken,
    expiry_date: user.gmailTokenExpiry?.getTime(),
  })

  oauth2Client.on('tokens', async (tokens) => {
    await db.user.update({
      where: { id: userId },
      data: {
        gmailAccessToken: tokens.access_token ?? undefined,
        gmailTokenExpiry: tokens.expiry_date ? new Date(tokens.expiry_date) : undefined,
      },
    })
  })

  const from = user.gmailConnectedEmail ?? 'me'
  const raw = buildRawEmail({ from, to, subject, html })

  const gmail = google.gmail({ version: 'v1', auth: oauth2Client })
  try {
    await gmail.users.messages.send({ userId: 'me', requestBody: { raw } })
  } catch (err) {
    if (isInvalidGrant(err)) {
      await db.user.update({
        where: { id: userId },
        data: {
          gmailAccessToken: null,
          gmailRefreshToken: null,
          gmailTokenExpiry: null,
          gmailConnectedEmail: null,
        },
      })
      throw new GmailTokenExpiredError()
    }
    throw err
  }

  return from
}

export class GmailNotConnectedError extends Error {
  constructor() { super('Gmail not connected for this user'); this.name = 'GmailNotConnectedError' }
}

// multipart/mixed message (HTML body + optional attachment) with To and CC lists
function buildRawEmailWithAttachment(args: {
  from: string; to: string[]; cc: string[]; subject: string; html: string
  attachment?: { name: string; mimeType: string; data: Buffer } | null
  attachments?: { name: string; mimeType: string; data: Buffer }[]
}): string {
  const boundary = `----talentos-${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`
  const wrap = (b64: string) => b64.replace(/.{1,76}/g, (l) => `${l}\r\n`).trimEnd()
  const encodeName = (n: string) => (/[^\x20-\x7E]/.test(n) || /["\\]/.test(n) ? `=?UTF-8?B?${Buffer.from(n, 'utf-8').toString('base64')}?=` : n)
  const lines = [
    `From: ${args.from}`,
    `To: ${args.to.join(', ')}`,
    ...(args.cc.length > 0 ? [`Cc: ${args.cc.join(', ')}`] : []),
    `Subject: ${encodeSubject(args.subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap(Buffer.from(args.html, 'utf-8').toString('base64')),
  ]
  for (const att of [...(args.attachment ? [args.attachment] : []), ...(args.attachments ?? [])]) {
    const name = encodeName(att.name)
    lines.push(
      `--${boundary}`,
      `Content-Type: ${att.mimeType}; name="${name}"`,
      `Content-Disposition: attachment; filename="${name}"`,
      'Content-Transfer-Encoding: base64',
      '',
      wrap(att.data.toString('base64')),
    )
  }
  lines.push(`--${boundary}--`, '')
  return Buffer.from(lines.join('\r\n')).toString('base64url')
}

// Sends from the user's own connected Gmail (lands in their Sent folder, replies go to them) and returns the
// Gmail message id. Throws GmailNotConnectedError / GmailTokenExpiredError (connection cleared) / Gmail errors.
export async function sendEmailViaGmailWithAttachment(
  userId: string,
  args: { to: string[]; cc: string[]; subject: string; html: string; attachment?: { name: string; mimeType: string; data: Buffer } | null; attachments?: { name: string; mimeType: string; data: Buffer }[] },
): Promise<{ messageId: string | null; from: string }> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { gmailAccessToken: true, gmailRefreshToken: true, gmailTokenExpiry: true, gmailConnectedEmail: true },
  })
  if (!user?.gmailRefreshToken) throw new GmailNotConnectedError()

  const oauth2Client = new google.auth.OAuth2(
    process.env.GMAIL_OAUTH_CLIENT_ID,
    process.env.GMAIL_OAUTH_CLIENT_SECRET,
    `${process.env.NEXTAUTH_URL}/api/auth/gmail/callback`,
  )
  oauth2Client.setCredentials({
    access_token: user.gmailAccessToken,
    refresh_token: user.gmailRefreshToken,
    expiry_date: user.gmailTokenExpiry?.getTime(),
  })
  oauth2Client.on('tokens', async (tokens) => {
    await db.user.update({
      where: { id: userId },
      data: {
        gmailAccessToken: tokens.access_token ?? undefined,
        gmailTokenExpiry: tokens.expiry_date ? new Date(tokens.expiry_date) : undefined,
      },
    })
  })

  const from = user.gmailConnectedEmail ?? 'me'
  const raw = buildRawEmailWithAttachment({ from, ...args })
  const gmail = google.gmail({ version: 'v1', auth: oauth2Client })
  try {
    const res = await gmail.users.messages.send({ userId: 'me', requestBody: { raw } })
    return { messageId: res.data.id ?? null, from }
  } catch (err) {
    if (isInvalidGrant(err)) {
      await db.user.update({
        where: { id: userId },
        data: { gmailAccessToken: null, gmailRefreshToken: null, gmailTokenExpiry: null, gmailConnectedEmail: null },
      })
      throw new GmailTokenExpiredError()
    }
    throw err
  }
}

async function getHeaderHtml(html: string): Promise<string> {
  const headerSetting = await db.systemSettings.findUnique({ where: { key: 'EMAIL_HEADER_IMAGE_URL' } })
  const headerImageUrl = headerSetting?.value || null
  return headerImageUrl
    ? `<img src="${headerImageUrl}" alt="" style="max-width:600px;width:100%;display:block;margin-bottom:16px;" />${html}`
    : html
}

// Shared by both senders: 'placeholder' / 'not-connected' when nothing was sent, 'sent' on success; Gmail errors throw
async function deliverViaSystemGmail({ to, subject, html, bcc }: { to: string; subject: string; html: string; bcc?: string[] }): Promise<'sent' | 'placeholder' | 'not-connected'> {
  if (isPlaceholderEmail(to)) return 'placeholder'
  const account = await db.systemEmailAccount.findUnique({ where: { purpose: 'system_notifications' } })
  if (!account?.refreshToken) return 'not-connected'

  const finalHtml = await getHeaderHtml(html)

  const oauth2Client = new google.auth.OAuth2(
    process.env.GMAIL_OAUTH_CLIENT_ID,
    process.env.GMAIL_OAUTH_CLIENT_SECRET,
    `${process.env.NEXTAUTH_URL}/api/auth/system-gmail/callback`,
  )

  oauth2Client.setCredentials({
    access_token: account.accessToken,
    refresh_token: account.refreshToken,
    expiry_date: account.tokenExpiry?.getTime(),
  })

  oauth2Client.on('tokens', async (tokens) => {
    await db.systemEmailAccount.update({
      where: { purpose: 'system_notifications' },
      data: {
        accessToken: tokens.access_token ?? undefined,
        tokenExpiry: tokens.expiry_date ? new Date(tokens.expiry_date) : undefined,
      },
    })
  })

  const from = account.connectedEmail ?? 'me'
  const raw = buildRawEmail({ from, to, subject, html: finalHtml, bcc: (bcc ?? []).filter((b) => b && !isPlaceholderEmail(b) && b.toLowerCase() !== to.toLowerCase()) })

  const gmail = google.gmail({ version: 'v1', auth: oauth2Client })
  await gmail.users.messages.send({ userId: 'me', requestBody: { raw } })
  return 'sent'
}

// Fire-and-forget sender (pipeline report etc.): unchanged behaviour — skips quietly when nothing can be sent
export async function sendEmailViaSystemGmail({
  to,
  subject,
  html,
}: {
  to: string
  subject: string
  html: string
}): Promise<void> {
  const outcome = await deliverViaSystemGmail({ to, subject, html })
  if (outcome === 'placeholder') console.log('[email] Skipped send to placeholder email:', to)
  if (outcome === 'not-connected') console.log('[system-gmail] No system Gmail connected, skipping notification')
}

export type SystemEmailResult = { sent: true } | { sent: false; reason: string }

// Reports whether the email actually went out (never throws), for callers that must not claim "sent" on a skip
export async function trySendEmailViaSystemGmail(args: { to: string; subject: string; html: string; bcc?: string[] }): Promise<SystemEmailResult> {
  try {
    const outcome = await deliverViaSystemGmail(args)
    if (outcome === 'sent') return { sent: true }
    return { sent: false, reason: outcome === 'not-connected' ? 'no system Gmail account connected' : 'placeholder email address' }
  } catch (err) {
    return { sent: false, reason: err instanceof Error ? err.message : 'unknown error sending email' }
  }
}

export async function sendEmail({
  to,
  subject,
  html,
  template,
  candidateId,
  candidatePositionId,
  interviewId,
  sentById,
  userId,
}: {
  to: string | null
  subject: string
  html: string
  template: string
  candidateId?: string
  candidatePositionId?: string
  interviewId?: string
  sentById?: string
  userId?: string
}): Promise<{ success: boolean; error?: string; gmailExpired?: boolean }> {
  if (!to) {
    console.log('[email] Skipped send: candidate has no email address')
    return { success: false, error: 'no_email' }
  }
  if (isPlaceholderEmail(to)) {
    console.log('[email] Skipped send to placeholder email:', to)
    return { success: false, error: 'placeholder_email' }
  }
  if (!userId) {
    return { success: false, error: 'No sender specified — a Gmail account is required to send emails.' }
  }

  const user = await db.user.findUnique({ where: { id: userId }, select: { gmailRefreshToken: true } })
  if (!user?.gmailRefreshToken) {
    await db.emailLog.create({
      data: { to, subject, template, status: 'failed', errorMsg: 'Gmail not connected', candidateId, candidatePositionId, interviewId, sentById },
    })
    return {
      success: false,
      error: 'This recruiter has not connected a Gmail account. Connect Gmail in Profile settings to send emails.',
    }
  }

  const finalHtml = await getHeaderHtml(html)

  try {
    await sendEmailViaGmail(userId, { to, subject, html: finalHtml })
    await db.emailLog.create({
      data: { to, subject, template, status: 'sent', candidateId, candidatePositionId, interviewId, sentById },
    })
    // Rejection emails never move the candidate to Contacted; other candidate emails (e.g. scheduling) do
    if (candidatePositionId && !NO_AUTO_CONTACT_TEMPLATES.has(template)) await autoMoveToContacted(candidatePositionId, sentById ?? userId)
    return { success: true }
  } catch (err) {
    const isExpired = err instanceof GmailTokenExpiredError
    const errorMsg = isExpired
      ? 'Your Gmail connection has expired and needs to be reconnected. Please go to Profile → Gmail Connection and reconnect your account.'
      : (err instanceof Error ? err.message : String(err))
    await db.emailLog.create({
      data: { to, subject, template, status: 'failed', errorMsg, candidateId, candidatePositionId, interviewId, sentById },
    })
    return { success: false, error: errorMsg, gmailExpired: isExpired }
  }
}

// Email templates that never trigger the Applied → Contacted auto-move
// Scheduling emails don't count as outreach: a candidate being scheduled already showed interest
const NO_AUTO_CONTACT_TEMPLATES = new Set(['rejection', 'scheduling_request'])

// A recruiter emailed the candidate from TalentOS: an ACTIVE candidate-position still at APPLIED moves to CONTACTED
// (never backwards, never from any other stage). Best-effort: never fails the send.
export async function autoMoveToContacted(candidatePositionId: string, movedById: string): Promise<boolean> {
  try {
    return await db.$transaction(async (tx) => {
      const moved = await tx.candidatePosition.updateMany({
        where: { id: candidatePositionId, stage: 'APPLIED', status: 'ACTIVE' },
        data: { stage: 'CONTACTED', stageEnteredAt: new Date() },
      })
      if (moved.count === 0) return false
      await tx.stageHistory.create({
        data: { candidatePositionId, fromStage: 'APPLIED', toStage: 'CONTACTED', movedById, notes: 'Auto: email sent to candidate' },
      })
      return true
    })
  } catch (err) {
    console.error(`[email] Auto-move to Contacted failed for candidatePosition ${candidatePositionId}:`, err instanceof Error ? err.message : err)
    return false
  }
}
