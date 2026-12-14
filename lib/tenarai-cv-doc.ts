// Tenarai CV built from the FULL original CV text (all pages), not from the short parsed profile.
// One SMART call at temperature 0 per candidate-position + CV file + core skills + title, cached in TenaraiCvDocCache.
// Fidelity is enforced in code: every bullet / highlight / skill / certification must have its key terms in the
// source text (invention check), otherwise it is dropped and listed in the completeness report (shown only in
// TalentOS, above the preview — never in the CV). Never used by fit scoring.
import { createHash } from 'crypto'
import { db } from '@/lib/db'
import { getAnthropic, MODELS, ClaudeOutputTruncatedError } from '@/lib/anthropic'
import { withAiFeature } from '@/lib/ai-usage'
import { downloadFileFromDrive } from '@/lib/google'
import { extractPdfPageLines, extractPdfText } from '@/lib/pdf-extract'
import { cleanCvText } from '@/lib/cv-text'
import { detectCvKind } from '@/lib/cv-experience'
import { validateAnswer, literalHighlight } from '@/lib/tenarai-cv-skills'

// v2: titles/dates always kept (aliases, MM/YYYY, Present); bumping invalidates every cached Tenarai CV
const VERSION = 'tcv-doc-v2'
const MAX_TOKENS = 16000
const MAX_SOURCE_CHARS = 60_000
const MAX_BULLETS = 8

export interface DocRole { title: string; company: string; client: string | null; employmentType: string | null; startDate: string; endDate: string; bullets: string[] }
export interface DocEducation { degree: string; institution: string; year?: string }
export interface DocLanguage { name: string; level: string | null }
export interface DroppedItem { section: string; text: string; reason: string }
export interface CompletenessReport {
  original: { roles: number; bullets: number; sections: string[] }
  generated: { roles: number; bullets: number; sections: string[] }
  dropped: DroppedItem[]
}
export interface TenaraiCvDoc {
  summary: string | null
  highlights: string[]
  experience: DocRole[]
  education: DocEducation[]
  certifications: string[]
  publications: string[]
  languages: DocLanguage[]
  skills: string[]
  skillGroups: { category: string; skills: string[] }[] | null
  highlight: string[]
  report: CompletenessReport
}

// Dates as MM/YYYY when month and year are known; any "current" word → Present
const CURRENT = /^(present|current|currently|now|today|actual|actualidad|actualmente|atual|atualmente|presente|hoy|hoje|ongoing|to date)$/i
const MONTHS: Record<string, string> = { jan: '01', ene: '01', feb: '02', fev: '02', mar: '03', apr: '04', abr: '04', may: '05', mai: '05', jun: '06', jul: '07', aug: '08', ago: '08', sep: '09', set: '09', oct: '10', out: '10', nov: '11', dec: '12', dic: '12', dez: '12' }
export function formatCvDate(d: string): string {
  const t = d.trim().replace(/[.,]$/, '')
  if (!t) return ''
  if (CURRENT.test(t)) return 'Present'
  let m = t.match(/^(\d{1,2})[/.-](\d{4})$/)
  if (m) return `${m[1].padStart(2, '0')}/${m[2]}`
  m = t.match(/^(\d{4})[/.-](\d{1,2})$/)
  if (m) return `${m[2].padStart(2, '0')}/${m[1]}`
  m = t.match(/^([A-Za-zÀ-ÿ]{3,})\.?\s+(?:de\s+)?(\d{4})$/)
  if (m) { const mm = MONTHS[m[1].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().slice(0, 3)]; if (mm) return `${mm}/${m[2]}` }
  return t
}

// ── Invention check ─────────────────────────────────────────────────────────────────────────────────────────────
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'over', 'across', 'including', 'within', 'their', 'other', 'using', 'based', 'through', 'about', 'which', 'while', 'where'])

export function makeSourceIndex(source: string) {
  const text = fold(source)
  const tokens = new Set(text.split(/[^a-z0-9+#.]+/).map((t) => t.replace(/\.+$/, '')).filter(Boolean))
  const digits = text.replace(/[\s,]/g, '')
  return { text, tokens, digits, english: (text.match(/\b(the|and|with|of)\b/g)?.length ?? 0) > 20 }
}
type SourceIndex = ReturnType<typeof makeSourceIndex>

// Key terms: numbers, acronyms / capitalised names (survive translation), and — for English sources — long words
export function unsupportedTerms(item: string, src: SourceIndex): string[] {
  const missing: string[] = []
  for (const n of item.match(/\d[\d,.]*/g) ?? []) {
    const d = n.replace(/[,.]+$/, '').replace(/,/g, '')
    if (d && !src.digits.includes(d)) missing.push(n)
  }
  const words = item.split(/[^A-Za-zÀ-ÿ0-9+#.&/-]+/).filter(Boolean)
  const names = words.filter((w, i) => (/[A-Z].*[A-Z]/.test(w) || (i > 0 && /^[A-Z][a-z]/.test(w))) && !/^\d/.test(w))
  for (const w of names) {
    const parts = fold(w).split(/[/&-]/).map((p) => p.replace(/\.+$/, '')).filter((p) => p.length > 1)
    if (parts.length && parts.every((p) => !src.tokens.has(p) && !src.text.includes(p))) missing.push(w)
  }
  if (src.english) {
    const long = words.map((w) => fold(w).replace(/\.+$/, '')).filter((w) => w.length >= 7 && !STOP.has(w))
    const absent = long.filter((w) => !src.text.includes(w.slice(0, Math.max(6, w.length - 3))))
    if (long.length >= 3 && absent.length / long.length > 0.5) missing.push(...absent.slice(0, 3))
  }
  return missing
}

// Skills / certifications: every meaningful word must appear in the source
function phraseInSource(phrase: string, src: SourceIndex): boolean {
  const ws = fold(phrase).split(/[^a-z0-9+#.]+/).map((w) => w.replace(/\.+$/, '')).filter((w) => w.length > 1 && !STOP.has(w))
  return ws.length > 0 && ws.every((w) => src.tokens.has(w) || src.text.includes(w))
}

// ── Source text ─────────────────────────────────────────────────────────────────────────────────────────────────
type Source = { text: string | null; pdf: Buffer | null }
async function loadSource(cvDriveId: string): Promise<Source> {
  const buffer = await downloadFileFromDrive(cvDriveId)
  const kind = detectCvKind(buffer)
  if (kind === 'docx') {
    const mammoth = await import('mammoth')
    const text = cleanCvText([(await mammoth.extractRawText({ buffer })).value.split(/\r?\n/)])
    return { text: text || null, pdf: null }
  }
  if (kind === 'pdf') {
    const pages = await extractPdfPageLines(buffer).catch(() => null)
    const text = pages ? cleanCvText(pages) : (await extractPdfText(buffer).catch(() => '')).trim()
    return text.length >= 100 ? { text, pdf: null } : { text: null, pdf: buffer }
  }
  throw new Error('CV file type not supported')
}

const SYSTEM = `You turn a candidate's original CV into the content of a client-ready CV for one position. FIDELITY IS THE TOP PRIORITY.
Rules:
- Keep EVERY role: title, company, client (when named), employment type exactly as written (e.g. "Part-time", "Contract", "Freelance"; null if not stated) and dates.
- EVERY role must have its own "title" and "startDate", even when several roles share the same title (repeat it) or are concurrent. Dates as MM/YYYY when the month is known (else YYYY); a current role has "endDate": "Present" (also for "Current", "Actual", "Atual", "Presente").
- Bullets: keep all of them, up to ${MAX_BULLETS} per role; if a role has more, keep the most specific ones (names, systems, numbers), never the generic ones. Light editing only: grammar, consistent tense, translation into English when the original is in another language. Never merge, generalize, shorten away specifics or add anything.
- NEVER invent: every bullet, highlight, skill, project, certification and number must come from the original.
- Summary: keep the original summary's content and specifics, only tighten wording. If the CV has no summary, null.
- Highlights: the original's highlights / key projects / achievements section(s), each item kept with its specifics; [] if none.
- Education, certifications, publications: as in the original; [] if none.
- Languages with their level exactly as stated (null when no level).
- Skills: ALL capabilities listed in the CV, tools AND non-tool ones (processes, governance, architecture, methods), labels as written; grouped into 3-6 categories that fit the position's domain; "Other" only as a last resort with few items.
- Core skills: for each core skill of the position say whether the CV shows it, which of your skill labels demonstrate it, and a short evidence quote; if shown only in the experience text, "labels": [] with the evidence.
- Do not include the candidate's email, phone, address, links or full name anywhere.
- "original": count the roles and the experience bullets (role bullets only) IN THE ORIGINAL CV and list the section headings it has; "omitted": anything from the original you did not include (e.g. bullets beyond ${MAX_BULLETS}), with the reason.
Return ONLY JSON:
{"summary":string|null,"highlights":[string],"experience":[{"title":"","company":"","client":null,"employmentType":null,"startDate":"","endDate":"","bullets":[string]}],
"education":[{"degree":"","institution":"","year":null}],"certifications":[string],"publications":[string],"languages":[{"name":"","level":null}],
"categories":[{"name":"","skills":[string]}],"coreSkills":[{"coreSkill":"","shown":true,"labels":[string],"evidence":""}],
"original":{"roles":0,"bullets":0,"sections":[string]},"omitted":[{"section":"","text":"","reason":""}]}`

type Raw = {
  summary?: unknown; highlights?: unknown; experience?: unknown; education?: unknown; certifications?: unknown; publications?: unknown
  languages?: unknown; categories?: { name?: unknown; skills?: unknown }[]; coreSkills?: { coreSkill?: unknown; shown?: unknown; labels?: unknown; evidence?: unknown }[]
  original?: { roles?: unknown; bullets?: unknown; sections?: unknown }; omitted?: unknown
}
const s = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
const list = (v: unknown) => (Array.isArray(v) ? v.map(s).filter(Boolean) : [])
const objs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)) : [])

async function callModel(source: Source, positionTitle: string, coreSkills: string[]): Promise<Raw> {
  const intro = `Position: ${positionTitle}\nCore skills of the position: ${JSON.stringify(coreSkills)}\n\n`
  const content = source.text
    ? [{ type: 'text' as const, text: `${intro}Original CV text (all pages):\n\n${source.text.slice(0, MAX_SOURCE_CHARS)}` }]
    : [
        { type: 'document' as const, source: { type: 'base64' as const, media_type: 'application/pdf' as const, data: source.pdf!.toString('base64') } },
        { type: 'text' as const, text: `${intro}The original CV is the attached PDF.` },
      ]
  const res = await getAnthropic().messages.create({
    model: MODELS.SMART, max_tokens: MAX_TOKENS, temperature: 0, system: SYSTEM,
    messages: [{ role: 'user', content }],
  })
  if (res.stop_reason === 'max_tokens') throw new ClaudeOutputTruncatedError(MAX_TOKENS)
  const block = res.content[0]
  if (block?.type !== 'text') throw new Error('Unexpected response type')
  return JSON.parse(block.text.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '').trim()) as Raw
}

// Validates the model's answer against the source; everything removed goes to report.dropped
export function buildDoc(raw: Raw, sourceText: string | null, coreSkills: string[]): TenaraiCvDoc {
  const src = sourceText ? makeSourceIndex(sourceText) : null // scanned PDF: no text to check against
  const dropped: DroppedItem[] = []
  const keep = (section: string, item: string, isPhrase = false) => {
    if (!src) return true
    if (isPhrase ? phraseInSource(item, src) : unsupportedTerms(item, src).length === 0) return true
    const why = isPhrase ? 'not found in the original CV' : `not found in the original CV: ${unsupportedTerms(item, src).slice(0, 3).join(', ')}`
    dropped.push({ section, text: item, reason: `Invention check — ${why}` })
    return false
  }

  const experience: DocRole[] = objs(raw.experience).map((e) => {
    const title = s(e.title) || s(e.role) || s(e.position) || s(e.jobTitle)
    let startDate = s(e.startDate) || s(e.start) || s(e.from)
    let endDate = s(e.endDate) || s(e.end) || s(e.to)
    const range = s(e.dates) || s(e.period) || s(e.duration)
    if ((!startDate || !endDate) && range) {
      const [a, b] = range.split(/\s*(?:–|—|-|to|a|até|hasta)\s+|\s+[–—-]\s*/i)
      startDate ||= (a ?? '').trim(); endDate ||= (b ?? '').trim()
    }
    const company = s(e.company) || s(e.employer)
    const role = `${title}${company ? ` — ${company}` : ''}`
    const all = list(e.bullets)
    all.slice(MAX_BULLETS).forEach((b) => dropped.push({ section: role, text: b, reason: `More than ${MAX_BULLETS} bullets in this role` }))
    return {
      title, company, client: s(e.client) || null, employmentType: s(e.employmentType) || null,
      startDate: formatCvDate(startDate), endDate: formatCvDate(endDate),
      bullets: all.slice(0, MAX_BULLETS).filter((b) => keep(role, b)),
    }
  }).filter((r) => r.title || r.company)
  // Roles missing a title or a start date are flagged in the completeness check (never silently hidden)
  for (const r of experience) {
    const missing = [!r.title && 'title', !r.startDate && 'start date'].filter(Boolean).join(' and ')
    if (missing) dropped.push({ section: r.company || r.title || 'Role', text: `${r.title || '(no title)'} — ${r.company || '(no company)'}`, reason: `Role is missing its ${missing} — check the original CV` })
  }
  const highlights = list(raw.highlights).filter((h) => keep('Key Highlights', h))
  const certifications = list(raw.certifications).filter((c) => keep('Certifications', c, true))
  const publications = list(raw.publications).filter((p) => keep('Publications', p))
  const education = objs(raw.education).map((e) => ({ degree: s(e.degree), institution: s(e.institution), year: s(e.year) || undefined })).filter((e) => e.degree || e.institution)
  const languages = objs(raw.languages).map((l) => ({ name: s(l.name), level: s(l.level) || null })).filter((l) => l.name)

  // Skills: drop invented ones (core-skill chips evidenced in experience are re-added by validateAnswer)
  const categories = (Array.isArray(raw.categories) ? raw.categories : []).map((c) => ({
    name: c.name, skills: list(c.skills).filter((sk) => keep('Skills', sk, true) || coreSkills.some((cs) => fold(cs) === fold(sk))),
  }))
  const seen = new Set<string>()
  const skills = categories.flatMap((c) => c.skills)
    .filter((sk) => !src || phraseInSource(sk, src)) // core-skill names not in the CV come back only with evidence
    .filter((sk) => (seen.has(fold(sk)) ? false : (seen.add(fold(sk)), true)))
  // Evidence for experience-only core skills must itself come from the source
  const coreAnswers = (Array.isArray(raw.coreSkills) ? raw.coreSkills : []).map((c) =>
    src && typeof c.evidence === 'string' && c.evidence.trim() && unsupportedTerms(c.evidence, src).length > 0 ? { ...c, shown: false } : c)
  const v = validateAnswer({ coreSkills: coreAnswers, categories }, skills, coreSkills)

  for (const o of objs(raw.omitted)) if (s(o.text)) dropped.push({ section: s(o.section) || 'Other', text: s(o.text), reason: s(o.reason) || 'Omitted by the generator' })

  const generatedSections = [
    raw.summary ? 'Summary' : '', highlights.length ? 'Key Highlights' : '', skills.length ? 'Core Skills' : '', experience.length ? 'Professional Experience' : '',
    education.length ? 'Education' : '', certifications.length ? 'Certifications' : '', publications.length ? 'Publications' : '', languages.length ? 'Languages' : '',
  ].filter(Boolean)
  const orig = raw.original ?? {}
  return {
    summary: s(raw.summary) || null,
    highlights, experience, education, certifications, publications, languages, skills,
    skillGroups: v.groups,
    highlight: coreSkills.length ? v.highlight : [],
    report: {
      original: { roles: Number(orig.roles) || 0, bullets: Number(orig.bullets) || 0, sections: list(orig.sections) },
      generated: { roles: experience.length, bullets: experience.reduce((n, r) => n + r.bullets.length, 0), sections: generatedSections },
      dropped,
    },
  }
}

// Anonymization (as before): no email, phone, links or full last name anywhere in the generated text
export function anonymizeDoc(doc: TenaraiCvDoc, lastName: string): TenaraiCvDoc {
  const ln = lastName.trim()
  const lnRe = ln.length > 1 ? new RegExp(`\\b${ln.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi') : null
  const clean = (t: string) => {
    let out = t.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '').replace(/https?:\/\/\S+|www\.\S+|linkedin\.com\/\S+/gi, '').replace(/\+?\d[\d\s().-]{7,}\d/g, (m) => (/[a-z]/i.test(m) ? m : ''))
    if (lnRe) out = out.replace(lnRe, `${ln.charAt(0).toUpperCase()}.`)
    return out.replace(/\s{2,}/g, ' ').trim()
  }
  return {
    ...doc,
    summary: doc.summary ? clean(doc.summary) : null,
    highlights: doc.highlights.map(clean),
    experience: doc.experience.map((r) => ({ ...r, bullets: r.bullets.map(clean) })),
    publications: doc.publications.map(clean),
  }
}

export async function getTenaraiCvDoc(input: { candidatePositionId: string; cvDriveId: string; positionTitle: string; coreSkills: string[] }): Promise<TenaraiCvDoc> {
  const cacheKey = createHash('sha256').update(JSON.stringify([VERSION, input.cvDriveId, input.positionTitle, [...input.coreSkills].map(fold).sort()])).digest('hex')
  const where = { candidatePositionId_cacheKey: { candidatePositionId: input.candidatePositionId, cacheKey } }
  const cached = await db.tenaraiCvDocCache.findUnique({ where }).catch(() => null)
  if (cached) return cached.result as unknown as TenaraiCvDoc

  const source = await loadSource(input.cvDriveId)
  const raw = await withAiFeature('tenarai-cv', () => callModel(source, input.positionTitle, input.coreSkills))
  const doc = buildDoc(raw, source.text, input.coreSkills)
  if (doc.experience.length === 0) throw new Error('no roles were found in the original CV')
  if (!doc.highlight.length && input.coreSkills.length) doc.highlight = literalHighlight(doc.skills, input.coreSkills)
  await db.tenaraiCvDocCache.upsert({ where, create: { candidatePositionId: input.candidatePositionId, cacheKey, result: doc as object }, update: { result: doc as object } })
    .catch((err) => console.error('[tenarai-cv] doc cache write failed:', err))
  return doc
}
