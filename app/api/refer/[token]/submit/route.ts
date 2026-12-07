import { z } from 'zod'
import { withAiFeature } from '@/lib/ai-usage'
import { markPendingScore, retryPortalScoring } from '@/lib/portal-pending-score'
import { cvTextForParser } from '@/lib/cv-parser'
import { fillCvExperienceFromDrive } from '@/lib/cv-experience'
import { START_AVAILABILITY_VALUES } from '@/lib/start-availability'
import { db } from '@/lib/db'
import { findCandidateMatches } from '@/lib/candidate-identity'
import { normalizeLinkedinHandle } from '@/lib/linkedin'
import { NextResponse } from 'next/server'
import { extractPdfText } from '@/lib/pdf-extract'
import { callClaudeJSON } from '@/lib/anthropic'
import { trashDriveFileQuietly, uploadFileToDrive } from '@/lib/google'
import { scoreCandidateForPosition } from '@/lib/fit-scorer'
import { sendEmailViaSystemGmail } from '@/lib/email'
import { resolveEmailTemplate } from '@/lib/email-resolver'
import { locationAllowed } from '@/lib/location'

const REFERRAL_SUBMITTED_DEFAULT_SUBJECT = 'New referral: {{candidateName}} — {{positionTitle}}'
const REFERRAL_SUBMITTED_DEFAULT_HTML = `<p>Hi {{recruiterName}},</p>\n<p><strong>{{vendorName}}</strong> referred a new candidate, <strong>{{candidateName}}</strong>, for <strong>{{positionTitle}}</strong>.</p>\n<p>Referred by: <strong>{{referrerName}}</strong></p>\n<p><a href="{{link}}" style="display:inline-block;background-color:#000000;color:#ffffff;padding:12px 24px;border-radius:6px;text-decoration:none;font-weight:500;">View Candidate</a></p>\n<p>Best,<br/>Tenarai LATAM</p>`

const CV_PARSE_SYSTEM = `You are a CV parser. Extract structured information from the CV text provided.
Return ONLY valid JSON with these exact fields:
{
  "seniority": one of "JUNIOR"|"MID"|"SENIOR"|"STAFF"|"PRINCIPAL" or null,
  "yearsOfExperience": number or null,
  "skills": array of strings,
  "languages": array of strings,
  "summary": string or null,
  "linkedinUrl": the candidate's own LinkedIn profile URL (linkedin.com/in/...) if it appears in the CV, else null
}`

async function handlePOST(
  request: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params

  const vendor = await db.vendor.findUnique({ where: { referralToken: token } })
  if (!vendor || !vendor.active || vendor.type !== 'REFERRAL_NETWORK') {
    return NextResponse.json({ error: 'Invalid token' }, { status: 403 })
  }

  const formData = await request.formData()
  const cvFile = formData.get('cv') as File | null
  const positionId = formData.get('positionId') as string | null
  const referrerName = (formData.get('referrerName') as string | null)?.trim() ?? ''
  const firstName = (formData.get('firstName') as string | null)?.trim() ?? ''
  const lastName = (formData.get('lastName') as string | null)?.trim() ?? ''
  const emailRaw = (formData.get('email') as string | null)?.trim().toLowerCase() ?? ''
  const phone = (formData.get('phone') as string | null)?.trim() ?? ''
  const countryRaw = (formData.get('country') as string | null)?.trim() ?? ''
  // Optional; an empty or unknown value is treated as not given
  const availabilityParsed = z.enum(START_AVAILABILITY_VALUES).safeParse(formData.get('startAvailability') || undefined)
  const startAvailability = availabilityParsed.success ? availabilityParsed.data : null
  const linkedinUrl = (formData.get('linkedinUrl') as string | null)?.trim() ?? ''
  const note = (formData.get('note') as string | null)?.trim() ?? ''

  // Parse optional availability slots
  const slotsRaw = formData.get('availabilitySlots') as string | null
  let availabilitySlots: Date[] = []
  if (slotsRaw) {
    try {
      const parsed = JSON.parse(slotsRaw)
      if (Array.isArray(parsed)) {
        availabilitySlots = parsed.map((s: string) => new Date(s)).filter((d) => !isNaN(d.getTime()))
      }
    } catch { /* ignore */ }
  }

  if (!cvFile || !positionId || !referrerName || !firstName || !lastName || !emailRaw || !countryRaw) {
    return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
  }

  // Confirm position is assigned to this vendor
  const assignment = await db.positionVendor.findUnique({
    where: { positionId_vendorId: { positionId, vendorId: vendor.id } },
  })
  if (!assignment) {
    return NextResponse.json({ error: 'Position not assigned to this vendor' }, { status: 403 })
  }

  const position = await db.position.findFirst({
    where: { id: positionId, deletedAt: null, status: 'OPEN', type: 'REQUISITION' },
    include: { recruiter: { select: { id: true, name: true, email: true } } },
  })
  if (!position) {
    return NextResponse.json({ error: 'Position not found or not open' }, { status: 404 })
  }

  // CHECK 1 — Duplicate
  const dup = await findCandidateMatches({ email: emailRaw, linkedinUrl })
  const existingCandidate = dup.kind === 'exact' || dup.kind === 'conflict' ? dup.candidates[0] : null
  if (existingCandidate) {
    const existingCP = await db.candidatePosition.findFirst({
      where: { positionId, candidateId: existingCandidate.id },
    })
    const what = dup.kind === 'exact' && !dup.matchedBy.includes('email') ? 'LinkedIn profile' : 'email'
    const message = existingCP
      ? `A candidate with this ${what} has already been submitted for this position.`
      : `A candidate with this ${what} already exists in our system.`
    return NextResponse.json({
      rejected: true,
      reason: 'duplicate',
      message,
      checks: [
        { name: 'Eligibility Check', passed: false, detail: message },
      ],
    })
  }

  // Parse CV
  const buffer = Buffer.from(await cvFile.arrayBuffer())
  let cvText = ''
  try {
    cvText = await extractPdfText(buffer)
  } catch {
    return NextResponse.json({ error: 'Could not read the CV file. Please upload a valid PDF.' }, { status: 422 })
  }

  type ParsedCV = {
    seniority: 'JUNIOR' | 'MID' | 'SENIOR' | 'STAFF' | 'PRINCIPAL' | null
    yearsOfExperience: number | null
    skills: string[]
    languages: string[]
    summary: string | null
    linkedinUrl?: string | null
  }
  const defaultParsed: ParsedCV = { seniority: null, yearsOfExperience: null, skills: [], languages: [], summary: null, linkedinUrl: null }

  const [driveResult, parsedResult] = await Promise.all([
    uploadFileToDrive(buffer, `${Date.now()}_${cvFile.name}`, cvFile.type, process.env.GOOGLE_DRIVE_FOLDER_ID!)
      .catch(() => null),
    cvText
      ? callClaudeJSON<ParsedCV>(
          `Parse this CV and return the structured JSON:\n\n${cvTextForParser(cvText, 'referral portal submission')}`,
          'FAST',
          CV_PARSE_SYSTEM
        ).catch(() => null)
      : Promise.resolve(null),
  ])

  const parsed: ParsedCV = parsedResult ?? defaultParsed
  const cvDriveId = driveResult?.fileId
  const cvOriginalName = driveResult ? cvFile.name : null

  // CHECK 1c — Duplicate by the LinkedIn profile found in the CV (strict, same as an email match)
  const cvLinkedinHandle = normalizeLinkedinHandle(parsed.linkedinUrl)
  if (cvLinkedinHandle && cvLinkedinHandle !== normalizeLinkedinHandle(linkedinUrl)) {
    const cvDup = await findCandidateMatches({ linkedinUrl: parsed.linkedinUrl })
    if (cvDup.kind === 'exact') {
      const existingCP = await db.candidatePosition.findFirst({
        where: { positionId, candidateId: cvDup.candidates[0].id },
      })
      const message = existingCP
        ? 'A candidate with the LinkedIn profile in this CV has already been submitted for this position.'
        : 'A candidate with the LinkedIn profile in this CV already exists in our system.'
      await trashDriveFileQuietly(cvDriveId, 'refer')
      return NextResponse.json({
        rejected: true,
        reason: 'duplicate',
        message,
        checks: [
          { name: 'Eligibility Check', passed: false, detail: message },
        ],
      })
    }
  }

  const storedLinkedinUrl = normalizeLinkedinHandle(linkedinUrl) ? linkedinUrl : cvLinkedinHandle ? parsed.linkedinUrl!.trim() : linkedinUrl

  const candidate = await db.candidate.create({
    data: {
      firstName,
      lastName,
      email: emailRaw,
      phone: phone || null,
      country: countryRaw,
      linkedinUrl: storedLinkedinUrl || null,
      linkedinHandle: normalizeLinkedinHandle(storedLinkedinUrl),
      seniority: parsed.seniority ?? undefined,
      yearsOfExperience: parsed.yearsOfExperience ?? null,
      skills: parsed.skills ?? [],
      languages: parsed.languages ?? [],
      summary: parsed.summary ?? null,
      cvDriveId: cvDriveId ?? null,
      cvOriginalName: cvOriginalName ?? null,
      sourcedByType: 'REFERRAL',
      ...(startAvailability ? { startAvailability, availabilityUpdatedAt: new Date() } : {}),
      sourcedByVendorId: vendor.id,
      recruiterId: position.recruiterId,
    },
  })
  // Store the parsed work history now (shared parser, background) so the Tenarai CV never depends on an on-demand parse
  void fillCvExperienceFromDrive(candidate.id).then((r) => { if (r.status === 'failed') console.error(`[portal] Work history not stored for candidate ${candidate.id}: ${r.reason}`) }).catch(() => {})

  const referralNotes = note
    ? `Referred by: ${referrerName}\n${note}`
    : `Referred by: ${referrerName}`

  const cp = await db.candidatePosition.create({
    data: {
      candidateId: candidate.id,
      positionId,
      recruiterId: position.recruiterId,
      notes: referralNotes,
    },
  })

  // Location check
  if (position.location && position.location.length > 0) {
    if (countryRaw && !locationAllowed(position.location, countryRaw)) {
      await db.candidatePosition.delete({ where: { id: cp.id } })
      await db.candidate.delete({ where: { id: candidate.id } })
      await trashDriveFileQuietly(cvDriveId, 'refer')
      return NextResponse.json({
        rejected: true,
        reason: 'location',
        message: "This candidate's country does not match the requirements for this position.",
        checks: [
          { name: 'Eligibility Check', passed: true, detail: 'No prior submission found for this candidate.' },
          { name: 'Location', passed: false, detail: `This position is only open to candidates from: ${position.location.join(', ')}.` },
        ],
      })
    }
  }

  // Fit score check
  const scoreOutcome = await scoreCandidateForPosition(cp.id)

  const thresholdSetting = await db.systemSettings.findUnique({ where: { key: 'VENDOR_MIN_FIT_SCORE' } })
  const globalThreshold = thresholdSetting ? parseFloat(thresholdSetting.value) : 70
  const threshold = position.vendorMinFitScore ?? globalThreshold

  // A failed score never rejects: the submission is kept as "Pending score" and retried in the background;
  // the minimum-score rule is applied once there is a real score
  const scorePending = !scoreOutcome.ok
  if (!scoreOutcome.ok) {
    console.error(`[refer] Fit scoring failed for candidatePosition ${cp.id}: ${scoreOutcome.reason} — kept as Pending score`)
    await markPendingScore(cp.id, scoreOutcome.reason)
    retryPortalScoring(cp.id, { threshold, source: 'refer' })
  }
  const fitScore = scoreOutcome.ok ? scoreOutcome.fitScore : 0
  if (!scorePending && fitScore < threshold) {
    await db.candidatePosition.delete({ where: { id: cp.id } })
    await db.candidate.delete({ where: { id: candidate.id } })
    await trashDriveFileQuietly(cvDriveId, 'refer')
    return NextResponse.json({
      rejected: true,
      reason: 'low_score',
      message: 'This candidate does not meet the technical requirements for this position based on their profile and skills.',
      checks: [
        { name: 'Eligibility Check', passed: true, detail: 'No prior submission found for this candidate.' },
        { name: 'Profile Match', passed: false, detail: `Score: ${Math.round(fitScore)}% (below minimum: ${Math.round(threshold)}%)` },
      ],
    })
  }

  // Notify recruiter
  const baseUrl = process.env.NEXTAUTH_URL ?? ''
  const candidateName = `${firstName} ${lastName}`
  try {
    const { subject, html } = await resolveEmailTemplate(
      'TEMPLATE_REFERRAL_CANDIDATE_SUBMITTED',
      REFERRAL_SUBMITTED_DEFAULT_SUBJECT,
      REFERRAL_SUBMITTED_DEFAULT_HTML,
      {
        recruiterName: position.recruiter.name ?? position.recruiter.email,
        candidateName,
        positionTitle: position.title,
        vendorName: vendor.name,
        referrerName,
        link: `${baseUrl}/candidates/${candidate.id}`,
      }
    )
    await sendEmailViaSystemGmail({ to: position.recruiter.email, subject, html })
  } catch (err) {
    console.error('[refer] Failed to notify recruiter:', err)
  }

  // Auto-create SCREENING interview round
  try {
    await db.interview.create({
      data: {
        candidatePositionId: cp.id,
        stage: 'SCREENING',
        roundLabel: 'Screening',
        roundNumber: 1,
        isInternal: false,
        status: availabilitySlots.length > 0 ? 'PENDING' : 'AWAITING_SCHEDULE',
        schedulingMode: availabilitySlots.length > 0 ? 'MANUAL_SLOTS' : null,
        proposedSlots: availabilitySlots,
      },
    })
  } catch (err) {
    console.error('[refer] Failed to create interview:', err)
  }

  return NextResponse.json({ rejected: false, message: 'Referral submitted successfully! Thank you.' })
}

// AI usage: calls made while handling this request are logged as "portal"
export async function POST(...args: Parameters<typeof handlePOST>) {
  return withAiFeature('portal', () => handlePOST(...args))
}
