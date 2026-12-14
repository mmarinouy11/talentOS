import { extractPdfText, renderPdfToImages } from '@/lib/pdf-extract'
import { withAiFeature } from './ai-usage'
import { callClaudeJSON, getAnthropic, MODELS, ClaudeOutputTruncatedError } from '@/lib/anthropic'

// Long work histories need room: 4096 truncated the JSON on CVs with many roles
const CV_PARSE_MAX_TOKENS = 8192

export const CV_PARSE_SYSTEM_PROMPT = `You are a CV parser. Extract structured information from the CV text provided.
Return ONLY valid JSON with these exact fields:
{
  "firstName": string or null,
  "lastName": string or null,
  "email": string or null,
  "phone": string or null,
  "country": string or null,
  "linkedinUrl": string or null,
  "seniority": one of "JUNIOR"|"MID"|"SENIOR"|"STAFF"|"PRINCIPAL" or null,
  "yearsOfExperience": number or null,
  "skills": array of strings,
  "languages": array of objects { "name": string, "level": string or null } — spoken/written human languages only, level exactly as stated in the CV (e.g. "Native", "Fluent", "C1"), null when not stated,
  "summary": string or null,
  "strengths": array of strings,
  "risks": array of strings,
  "currentCompensation": number or null,
  "experience": array of objects with shape { "title": string, "company": string, "client": string or null, "employmentType": string or null, "startDate": string, "endDate": string, "bullets": string[] } — one entry per job; client = the end client when the CV names one; employmentType exactly as stated (e.g. "Part-time", "Contract", "Freelance"), null when not stated; bullets: up to 8 per role, close to the original wording (when a role has more than 8, keep the most specific ones); dates like "Jan 2021" or "2019",
  "education": array of objects with shape { "degree": string, "institution": string, "year": string or null } — one entry per qualification
}
Rules:
- Skills should be specific technologies, not soft skills
- Seniority: 0-2 years = JUNIOR, 2-5 = MID, 5-8 = SENIOR, 8-12 = STAFF, 12+ = PRINCIPAL
- Return null for fields you cannot determine, never guess email or phone
- languages must only contain human spoken languages, never programming languages
- strengths: 2-4 notable positives visible from the CV
- risks: 1-3 potential concerns visible from the CV (gaps, short tenures, etc.)
- currentCompensation: monthly USD amount if stated, else null
- "experience" and "education" must be arrays (empty array [] if not found)
- Never invent or generalize: every bullet, skill and fact must come from the source CV; do not merge bullets or add claims that are not there
- No markdown, no explanation, only the JSON object`

export interface ParsedCv {
  firstName: string | null
  lastName: string | null
  email: string | null
  phone: string | null
  country: string | null
  linkedinUrl: string | null
  seniority: 'JUNIOR' | 'MID' | 'SENIOR' | 'STAFF' | 'PRINCIPAL' | null
  yearsOfExperience: number | null
  skills: string[]
  // "English (Fluent)" strings (backward compatible); levels also in languageLevels
  languages: string[]
  languageLevels?: { name: string; level: string | null }[]
  summary: string | null
  strengths: string[]
  risks: string[]
  currentCompensation: number | null
  experience: { title: string; company: string; client?: string | null; employmentType?: string | null; startDate: string; endDate: string; bullets: string[] }[]
  education: { degree: string; institution: string; year?: string }[]
}

const MIN_TEXT_LENGTH = 100

// Max CV text sent to the parser (all pages are extracted; LinkedIn exports put the sidebar first, so long
// profiles used to lose later experience at the old 8,000 limit). Truncation is logged with the context given.
export const CV_PARSE_MAX_INPUT_CHARS = 30_000

export function cvTextForParser(text: string, context: string): string {
  if (text.length <= CV_PARSE_MAX_INPUT_CHARS) return text
  console.warn(`[cv-parser] CV text truncated for ${context}: ${text.length} → ${CV_PARSE_MAX_INPUT_CHARS} characters`)
  return text.slice(0, CV_PARSE_MAX_INPUT_CHARS)
}

function isGlyphGarbage(text: string): boolean {
  const tokens = text.trim().split(/\s+/)
  if (tokens.length < 20) return false
  return tokens.filter((t) => t.length <= 1).length / tokens.length > 0.6
}

// Scanned PDF that could not be rendered to images: send the PDF itself to Claude as a document
async function parsePdfAsDocument(buffer: Buffer): Promise<ParsedCv> {
  const response = await getAnthropic().messages.create({
    model: MODELS.SMART,
    max_tokens: CV_PARSE_MAX_TOKENS,
    temperature: 0,
    system: CV_PARSE_SYSTEM_PROMPT,
    messages: [{
      role: 'user',
      content: [
        { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buffer.toString('base64') } },
        { type: 'text', text: 'Parse this CV and return the structured JSON.' },
      ],
    }],
  })
  if (response.stop_reason === 'max_tokens') throw new ClaudeOutputTruncatedError(CV_PARSE_MAX_TOKENS)
  const block = response.content[0]
  if (block.type !== 'text') throw new Error('Unexpected document response type')
  const clean = block.text.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '').trim()
  return JSON.parse(clean) as ParsedCv
}

// Languages may come back as { name, level } objects (new prompt) or plain strings (old answers): callers always get
// strings ("English (Fluent)") in languages, and the structured form in languageLevels
export function normalizeParsedCv(raw: ParsedCv): ParsedCv {
  const levels: { name: string; level: string | null }[] = []
  for (const l of (Array.isArray(raw.languages) ? raw.languages : []) as unknown[]) {
    if (typeof l === 'string' && l.trim()) levels.push({ name: l.trim(), level: null })
    else if (l && typeof l === 'object') {
      const o = l as { name?: unknown; level?: unknown }
      const name = typeof o.name === 'string' ? o.name.trim() : ''
      if (name) levels.push({ name, level: typeof o.level === 'string' && o.level.trim() ? o.level.trim() : null })
    }
  }
  return { ...raw, languages: levels.map((l) => (l.level ? `${l.name} (${l.level})` : l.name)), languageLevels: levels }
}

export function parseCvFromBuffer(buffer: Buffer, kind: 'pdf' | 'docx' = 'pdf', context = 'unknown CV'): Promise<ParsedCv> {
  return withAiFeature('cv-parse', () => parseCvFromBufferInner(buffer, kind, context)).then(normalizeParsedCv)
}

async function parseCvFromBufferInner(buffer: Buffer, kind: 'pdf' | 'docx', context: string): Promise<ParsedCv> {
  if (kind === 'docx') {
    const mammoth = await import('mammoth')
    const text = (await mammoth.extractRawText({ buffer })).value
    if (text.trim().length < 20) throw new Error('Could not extract text from this DOCX file.')
    return callClaudeJSON<ParsedCv>(
      `Parse this CV and return the structured JSON:\n\n${cvTextForParser(text, context)}`,
      'FAST',
      CV_PARSE_SYSTEM_PROMPT,
      { maxTokens: CV_PARSE_MAX_TOKENS, failOnTruncation: true, temperature: 0 },
    )
  }

  let text = ''
  try {
    text = await extractPdfText(buffer)
  } catch {
    // fall through to vision
  }

  const useVision = text.trim().length < MIN_TEXT_LENGTH || isGlyphGarbage(text)

  if (useVision) {
    const pageImages = await renderPdfToImages(buffer, 6).catch(() => [] as Buffer[])
    if (pageImages.length === 0) return parsePdfAsDocument(buffer)

    const anthropic = getAnthropic()
    const imageBlocks = pageImages.map((buf) => ({
      type: 'image' as const,
      source: { type: 'base64' as const, media_type: 'image/png' as const, data: buf.toString('base64') },
    }))

    const response = await anthropic.messages.create({
      model: MODELS.SMART,
      max_tokens: CV_PARSE_MAX_TOKENS,
      temperature: 0,
      system: CV_PARSE_SYSTEM_PROMPT,
      messages: [{
        role: 'user',
        content: [...imageBlocks, { type: 'text', text: 'Parse this CV from the images and return the structured JSON.' }],
      }],
    })
    if (response.stop_reason === 'max_tokens') throw new ClaudeOutputTruncatedError(CV_PARSE_MAX_TOKENS)
  const block = response.content[0]
    if (block.type !== 'text') throw new Error('Unexpected vision response type')
    const clean = block.text.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '').trim()
    return JSON.parse(clean) as ParsedCv
  }

  return callClaudeJSON<ParsedCv>(
    `Parse this CV and return the structured JSON:\n\n${cvTextForParser(text, context)}`,
    'FAST',
    CV_PARSE_SYSTEM_PROMPT,
    { maxTokens: CV_PARSE_MAX_TOKENS, failOnTruncation: true, temperature: 0 },
  )
}
