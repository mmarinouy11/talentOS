import { getTenaraiCvSkills } from '@/lib/tenarai-cv-skills'
import { auth } from '@/lib/auth'
import { db } from '@/lib/db'
import { NextRequest, NextResponse } from 'next/server'
import { renderTenoraiCv, type CvExperienceEntry, type CvEducationEntry } from '@/lib/templates/tenarai-cv'
import { availabilityLabel } from '@/lib/start-availability'
import { fillCvExperienceFromDrive, cvParseErrorReason } from '@/lib/cv-experience'
import { getTenaraiCvDoc, anonymizeDoc, type CompletenessReport } from '@/lib/tenarai-cv-doc'

// Full-fidelity generation (SMART, long output) or parsing a scanned CV can take a few minutes
export const maxDuration = 300

// Screen-only panels (shown above the preview in TalentOS, never printed / never part of the CV)
const PANEL = 'font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.5;border-radius:6px;padding:12px 16px;'
function completenessPanel(r: CompletenessReport): string {
  const e = (t: string) => escHtml(t)
  const missing = r.original.sections.filter((sec) => !r.generated.sections.some((g) => g.toLowerCase().split(' ').some((w) => w.length > 3 && sec.toLowerCase().includes(w))))
  const warn = r.dropped.length > 0 || r.generated.roles < r.original.roles
  const rows = r.dropped.map((d) => `<li><strong>${e(d.section)}:</strong> ${e(d.text)} <span style="color:#5E5751;">(${e(d.reason)})</span></li>`).join('')
  return `<div style="${PANEL}background:${warn ? '#FFF7E6' : '#F5F0EB'};border:1px solid ${warn ? '#F0C36D' : '#E5E0D8'};color:#2F2C29;">
<strong>Completeness check</strong> <span style="color:#5E5751;">(only visible in TalentOS, not part of the CV)</span><br/>
Roles: ${r.original.roles || '?'} in the original → ${r.generated.roles} in this CV · Bullets: ${r.original.bullets || '?'} → ${r.generated.bullets}<br/>
Sections in the original: ${e(r.original.sections.join(', ') || '—')}<br/>
Sections in this CV: ${e(r.generated.sections.join(', ') || '—')}${missing.length ? `<br/><strong>Possibly missing:</strong> ${e(missing.join(', '))}` : ''}
${r.dropped.length ? `<div style="margin-top:6px;"><strong>Items to check (${r.dropped.length})</strong> — dropped content and roles missing a title or start date; check before sending:<ul style="margin:4px 0 0 18px;">${rows}</ul></div>` : '<div style="margin-top:6px;">Nothing was dropped.</div>'}
</div>`
}
function fallbackPanel(reason: string): string {
  return `<div style="${PANEL}background:#FFF7E6;border:1px solid #F0C36D;color:#2F2C29;"><strong>Built from the parsed profile, not the full original CV</strong> — ${escHtml(reason)}. Some content may be missing; reload to try again. <span style="color:#5E5751;">(Only visible in TalentOS.)</span></div>`
}

function str(v: unknown): string {
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number') return String(v)
  return ''
}

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.map(str).filter(Boolean) : []
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

// cvExperience/cvEducation are Json columns written by Claude: coerce every field
function sanitizeExperience(v: unknown): CvExperienceEntry[] {
  if (!Array.isArray(v)) return []
  return v.filter(isObject)
    .map((e) => ({
      title: str(e.title),
      company: str(e.company),
      client: str(e.client) || null,
      employmentType: str(e.employmentType) || null,
      startDate: str(e.startDate),
      endDate: str(e.endDate),
      bullets: strList(e.bullets),
    }))
    .filter((e) => e.title || e.company || e.bullets.length > 0)
}

function sanitizeEducation(v: unknown): CvEducationEntry[] {
  if (!Array.isArray(v)) return []
  return v.filter(isObject)
    .map((e) => ({ degree: str(e.degree), institution: str(e.institution), year: str(e.year) || undefined }))
    .filter((e) => e.degree || e.institution)
}

function escHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

// "Preparing CV…" shell: fetches the real CV (?render=1) and swaps it in, so slow parses show progress
function loadingPage(renderUrl: string) {
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Preparing CV… | Tenarai LATAM</title></head>
<body style="margin:0;background:#FFFFFF;font-family:Arial, Helvetica, sans-serif;color:#2F2C29;">
<div style="max-width:560px;margin:120px auto;text-align:center;">
<div style="width:28px;height:28px;margin:0 auto 16px auto;border:3px solid #E5E0D8;border-top-color:#8CF000;border-radius:50%;animation:s 0.9s linear infinite;"></div>
<p style="font-size:15px;margin:0;">Preparing CV…</p>
<p style="font-size:12px;color:#5E5751;margin:8px 0 0 0;">Reading the candidate's CV can take up to two minutes.</p>
</div>
<style>@keyframes s{to{transform:rotate(360deg)}}</style>
<script>
fetch(${JSON.stringify(renderUrl)}, { credentials: 'same-origin' })
  .then(function (r) { return r.text() })
  .then(function (html) { document.open(); document.write(html); document.close() })
  .catch(function () { document.body.innerHTML = '<p style="font-family:Arial;margin:80px auto;max-width:560px;">Could not load the CV. <a href="">Retry</a></p>' })
</script>
</body></html>`
  return new NextResponse(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
}

// Experience could not be built: no silent fallback. Retry, or explicitly generate without experience.
function experienceErrorPage(reason: string, retryUrl: string, withoutUrl: string) {
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>CV not generated | Tenarai LATAM</title></head>
<body style="margin:0;background:#FFFFFF;font-family:Arial, Helvetica, sans-serif;color:#2F2C29;">
<div style="max-width:600px;margin:80px auto;padding:32px;border:1px solid #E5E0D8;border-radius:8px;">
<h1 style="font-size:20px;margin:0 0 12px 0;color:#000000;">Couldn't build the experience section</h1>
<p style="font-size:14px;line-height:1.6;margin:0 0 20px 0;">Reason: ${escHtml(reason)}</p>
<a href="${escHtml(retryUrl)}" style="display:inline-block;background:#2F2C29;color:#8CF000;font-weight:700;font-size:13px;padding:9px 16px;border-radius:4px;text-decoration:none;margin-right:10px;">Retry</a>
<a href="${escHtml(withoutUrl)}" style="display:inline-block;border:1px solid #2F2C29;color:#2F2C29;font-size:13px;padding:8px 16px;border-radius:4px;text-decoration:none;">Generate without experience</a>
<p style="font-size:12px;color:#5E5751;margin:16px 0 0 0;">"Generate without experience" shows "Detailed experience available upon request." in that section.</p>
</div></body></html>`
  return new NextResponse(html, { status: 422, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
}

function errorPage(status: number, title: string, message: string) {
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escHtml(title)} | Tenarai LATAM</title></head>
<body style="margin:0;background:#FFFFFF;font-family:Arial, Helvetica, sans-serif;color:#2F2C29;">
<div style="max-width:560px;margin:80px auto;padding:32px;border:1px solid #E5E0D8;border-radius:8px;">
<h1 style="font-size:20px;margin:0 0 12px 0;color:#000000;">${escHtml(title)}</h1>
<p style="font-size:14px;line-height:1.6;margin:0 0 20px 0;">${escHtml(message)}</p>
<a href="javascript:history.back()" style="font-size:13px;color:#5E5751;">← Go back</a>
</div></body></html>`
  return new NextResponse(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth()
  if (!session?.user) return errorPage(401, 'Not signed in', 'Sign in to view this CV.')

  const { id } = await params
  const withoutExperience = req.nextUrl.searchParams.get('withoutExperience') === '1'
  const base = `/api/candidate-positions/${id}/tenarai-cv`
  const qs = (render: boolean, without: boolean) => {
    const p = new URLSearchParams()
    if (render) p.set('render', '1')
    if (without) p.set('withoutExperience', '1')
    const s = p.toString()
    return s ? `${base}?${s}` : base
  }
  // First request: show "Preparing CV…" while the real render (which may parse the CV) runs
  if (req.nextUrl.searchParams.get('render') !== '1') return loadingPage(qs(true, withoutExperience))

  try {
    const cp = await db.candidatePosition.findFirst({
      where: { id },
      include: {
        candidate: {
          select: {
            id: true, firstName: true, lastName: true, country: true, summary: true,
            skills: true, languages: true, seniority: true, yearsOfExperience: true, startAvailability: true,
            cvExperience: true, cvEducation: true, cvDriveId: true, deletedAt: true,
          },
        },
        position: {
          select: { title: true, client: true, jdSkills: true, coreSkills: true, deletedAt: true },
        },
      },
    })
    if (!cp || !cp.candidate || !cp.position) {
      return errorPage(404, 'CV not found', 'This candidate is no longer linked to this position.')
    }

    const { candidate, position } = cp
    if (candidate.deletedAt) {
      return errorPage(410, 'Candidate removed', 'This candidate was deleted or merged into another record, so the CV is not available from here.')
    }
    if (position.deletedAt) {
      return errorPage(410, 'Position removed', 'This position was deleted, so the CV is not available from here.')
    }

    const firstName0 = str(candidate.firstName)
    const lastName0 = str(candidate.lastName)
    const coreSkills0 = strList(position.coreSkills)
    const years0 = candidate.yearsOfExperience
    const header = {
      anonymizedName: [firstName0, lastName0 ? `${lastName0.charAt(0).toUpperCase()}.` : ''].filter(Boolean).join(' ') || 'Candidate',
      positionTitle: str(position.title) || 'Open position',
      country: str(candidate.country) || null,
      seniority: null,
      availability: availabilityLabel(candidate.startAvailability),
      yearsOfExperience: typeof years0 === 'number' && Number.isFinite(years0) && years0 > 0 ? years0 : null,
    }
    const htmlResponse = (html: string) => new NextResponse(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })

    // Preferred path: full-fidelity CV from the original CV text (cached per candidate-position + CV file)
    let fallbackReason: string | null = candidate.cvDriveId ? null : 'there is no CV file on this candidate'
    if (candidate.cvDriveId && !withoutExperience) {
      try {
        const doc = anonymizeDoc(await getTenaraiCvDoc({ candidatePositionId: cp.id, cvDriveId: candidate.cvDriveId, positionTitle: str(position.title), coreSkills: coreSkills0 }), lastName0)
        return htmlResponse(renderTenoraiCv({
          ...header,
          summary: doc.summary,
          skills: doc.skills,
          matchingSkillSet: new Set(doc.highlight.map((x) => x.toLowerCase())),
          skillGroups: doc.skillGroups,
          languages: doc.languages.map((l) => (l.level ? `${l.name} — ${l.level}` : l.name)),
          experience: doc.experience,
          education: doc.education,
          highlights: doc.highlights,
          certifications: doc.certifications,
          publications: doc.publications,
          screenPanelHtml: completenessPanel(doc.report),
        }))
      } catch (err) {
        fallbackReason = `full CV generation failed: ${cvParseErrorReason(err)}`
        console.error(`[tenarai-cv] Full generation failed for candidatePosition ${id}, using the parsed profile:`, err instanceof Error ? err.message : err)
      }
    }

    let experience = sanitizeExperience(candidate.cvExperience)
    let education = sanitizeEducation(candidate.cvEducation)
    let skills = strList(candidate.skills)
    let summary = str(candidate.summary) || null

    // No stored work history: parse the stored CV now (fills only empty fields), then re-read.
    // If experience still can't be built, stop with the reason unless the user chose to go without it.
    if (experience.length === 0 && !withoutExperience) {
      const result = candidate.cvDriveId ? await fillCvExperienceFromDrive(candidate.id) : { status: 'no-cv' as const }
      if (result.status === 'filled') {
        const fresh = await db.candidate.findUnique({ where: { id: candidate.id }, select: { cvExperience: true, cvEducation: true, skills: true, summary: true } })
        experience = sanitizeExperience(fresh?.cvExperience)
        education = sanitizeEducation(fresh?.cvEducation)
        skills = strList(fresh?.skills)
        summary = str(fresh?.summary) || null
      }
      if (experience.length === 0) {
        const reason = result.status === 'failed' ? result.reason
          : result.status === 'no-cv' ? 'there is no CV file on this candidate'
            : 'no work experience was found in the CV'
        console.error(`[tenarai-cv] No experience for candidatePosition ${id} (candidate ${candidate.id}): ${reason}`)
        return experienceErrorPage(reason, qs(false, false), qs(false, true))
      }
    }

    const firstName = str(candidate.firstName)
    const lastName = str(candidate.lastName)
    const anonymizedName = [firstName, lastName ? `${lastName.charAt(0).toUpperCase()}.` : ''].filter(Boolean).join(' ') || 'Candidate'

    // Core-skill highlight with evidence + role-fit categories (one cached FAST call; literal matching on failure)
    const coreSkills = strList(position.coreSkills)
    const skillInfo = await getTenaraiCvSkills({
      candidatePositionId: cp.id,
      cvVersion: str(candidate.cvDriveId),
      positionTitle: str(position.title),
      coreSkills,
      skills,
      experience,
    })
    const matchingSkillSet = new Set(skillInfo.highlight.map((s) => s.toLowerCase()))

    const years = candidate.yearsOfExperience
    const html = renderTenoraiCv({
      anonymizedName,
      positionTitle: str(position.title) || 'Open position',
      country: str(candidate.country) || null,
      seniority: null,
      availability: availabilityLabel(candidate.startAvailability),
      yearsOfExperience: typeof years === 'number' && Number.isFinite(years) && years > 0 ? years : null,
      summary,
      skills,
      matchingSkillSet,
      skillGroups: skillInfo.groups,
      languages: strList(candidate.languages),
      experience,
      education,
      screenPanelHtml: fallbackReason && !withoutExperience ? fallbackPanel(fallbackReason) : undefined,
    })

    return new NextResponse(html, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    console.error(`[tenarai-cv] Error: candidatePosition ${id}`, err)
    return errorPage(500, 'Could not generate the CV', `Something went wrong while building this CV (reference ${id}). Please try again, and contact an admin if it keeps failing.`)
  }
}
