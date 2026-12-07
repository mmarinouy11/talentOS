import { downloadFileFromDrive } from './google'
import { extractPdfText, extractPdfPageLines, readPdfMeta } from './pdf-extract'
import { detectCvKind } from './cv-experience'

// Full CV text (all pages) for fit scoring. Deterministic per Drive file, so it is memoized by file ID and the
// file ID (not the text) goes into the score's inputs hash: cache hits never download the CV.
export const FIT_CV_TEXT_MAX_CHARS = 24_000

export type CvTextForScoring = { text: string | null; truncated: boolean; note: string | null }

const memo = new Map<string, { text: string | null; note: string | null }>()
const MEMO_MAX = 300

async function extract(fileId: string): Promise<{ text: string | null; note: string | null }> {
  const buffer = await downloadFileFromDrive(fileId)
  const kind = detectCvKind(buffer)
  if (kind === 'docx') {
    const mammoth = await import('mammoth')
    const text = cleanCvText([(await mammoth.extractRawText({ buffer })).value.split(/\r?\n/)])
    return text ? { text, note: null } : { text: null, note: 'CV text could not be extracted' }
  }
  if (kind === 'pdf') {
    const pages = await extractPdfPageLines(buffer).catch(() => null)
    const text = pages ? cleanCvText(pages) : (await extractPdfText(buffer).catch(() => '')).replace(/\s+/g, ' ').trim()
    return text.length >= 100 ? { text, note: null } : { text: null, note: 'CV is a scanned PDF (no text layer); scored from the parsed profile' }
  }
  return { text: null, note: 'CV file type not supported for text extraction' }
}

export async function loadCvTextForScoring(cvDriveId: string | null): Promise<CvTextForScoring> {
  if (!cvDriveId) return { text: null, truncated: false, note: null }
  let entry = memo.get(cvDriveId)
  if (!entry) {
    try {
      entry = await extract(cvDriveId)
    } catch (err) {
      console.warn(`[fit-scorer] Could not read CV ${cvDriveId}:`, err instanceof Error ? err.message : err)
      return { text: null, truncated: false, note: 'CV file could not be read; scored from the parsed profile' }
    }
    if (memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value as string)
    memo.set(cvDriveId, entry)
  }
  if (!entry.text) return { text: null, truncated: false, note: entry.note }
  const truncated = entry.text.length > FIT_CV_TEXT_MAX_CHARS
  return { text: truncated ? entry.text.slice(0, FIT_CV_TEXT_MAX_CHARS) : entry.text, truncated, note: truncated ? 'CV text truncated' : null }
}

// LinkedIn "Save to PDF" profile exports: usually missing detail. Detected from the PDF metadata (Author /
// Creator LinkedIn) or the export's own wording. Informational only: never affects scores.
const linkedInMemo = new Map<string, boolean>()

export async function isLinkedInProfileExport(cvDriveId: string | null): Promise<boolean> {
  if (!cvDriveId) return false
  const hit = linkedInMemo.get(cvDriveId)
  if (hit !== undefined) return hit
  let result = false
  try {
    const buffer = await downloadFileFromDrive(cvDriveId)
    if (detectCvKind(buffer) === 'pdf') {
      const meta = await readPdfMeta(buffer)
      const fields = [meta.Author, meta.Creator, meta.Producer, meta.Title].filter((x): x is string => typeof x === 'string')
      result = fields.some((f) => /linkedin/i.test(f)) || /resume generated from profile|curr[ií]culum generado a partir del perfil/i.test(meta.text)
    }
  } catch (err) {
    console.warn(`[cv-text] LinkedIn export check failed for ${cvDriveId}:`, err instanceof Error ? err.message : err)
    return false
  }
  if (linkedInMemo.size >= MEMO_MAX) linkedInMemo.delete(linkedInMemo.keys().next().value as string)
  linkedInMemo.set(cvDriveId, result)
  return result
}

// Before scoring: drop page numbers and lines repeated on most pages (running headers/footers such as the name +
// contact line, "Page 2 of 3", "Curriculum Vitae"), and collapse whitespace. Content lines are kept in order.
const PAGE_NUMBER = /^(page|página|pagina|pág\.?|pag\.?)?\s*\d{1,3}(\s*(of|de|\/)\s*\d{1,3})?$/i
export function cleanCvText(pages: string[][]): string {
  const norm = (l: string) => l.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim()
  const counts = new Map<string, number>()
  for (const lines of pages) for (const key of new Set(lines.map(norm))) counts.set(key, (counts.get(key) ?? 0) + 1)
  const repeated = (l: string) => pages.length >= 2 && (counts.get(norm(l)) ?? 0) >= Math.max(2, Math.ceil(pages.length / 2)) && l.length < 160
  const out: string[] = []
  for (const lines of pages) {
    for (const raw of lines) {
      const l = raw.replace(/\s+/g, ' ').trim()
      if (!l || PAGE_NUMBER.test(l) || repeated(l)) continue
      out.push(l)
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}
