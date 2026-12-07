import PDFParser from 'pdf2json'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { writeFile, readFile, mkdtemp, readdir, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

const execFileAsync = promisify(execFile)

// Render PDF pages to PNG buffers via pdftoppm (poppler-utils).
// maxPages caps how many pages are rendered to avoid huge payloads.
export async function renderPdfToImages(buffer: Buffer, maxPages = 6): Promise<Buffer[]> {
  const workDir = await mkdtemp(join(tmpdir(), 'pdf-render-'))
  const inputPath = join(workDir, 'input.pdf')
  const outputPrefix = join(workDir, 'page')
  try {
    await writeFile(inputPath, buffer)
    await execFileAsync('pdftoppm', [
      '-png', '-r', '150', '-f', '1', '-l', String(maxPages),
      inputPath, outputPrefix,
    ])
    const files = (await readdir(workDir))
      .filter((f) => f.startsWith('page') && f.endsWith('.png'))
      .sort()
    return await Promise.all(files.slice(0, maxPages).map((f) => readFile(join(workDir, f))))
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}

export async function extractPdfText(buffer: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const pdfParser = new PDFParser()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    pdfParser.on('pdfParser_dataReady', (pdfData: any) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const text = (pdfData as any).Pages
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .flatMap((page: any) => page.Texts)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .map((t: any) => {
          try {
            return decodeURIComponent(t.R.map((r: any) => r.T).join(''))
          } catch {
            return t.R.map((r: any) => r.T).join('')
          }
        })
        .join(' ')
        .replace(/\0/g, '')
      resolve(text)
    })
    pdfParser.on('pdfParser_dataError', reject)
    pdfParser.parseBuffer(buffer)
  })
}

// PDF document info (Author, Creator, Producer, Title…) plus the first page's text
export async function readPdfMeta(buffer: Buffer): Promise<Record<string, unknown> & { text: string }> {
  return new Promise((resolve, reject) => {
    const pdfParser = new PDFParser()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    pdfParser.on('pdfParser_dataReady', (pdfData: any) => {
      const info = (pdfData?.Meta ?? {}) as Record<string, unknown>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const first = (pdfData?.Pages?.[0]?.Texts ?? []).map((t: any) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const raw = t.R.map((r: any) => r.T).join('')
        try { return decodeURIComponent(raw) } catch { return raw }
      }).join(' ')
      resolve({ ...info, text: String(first) })
    })
    pdfParser.on('pdfParser_dataError', reject)
    pdfParser.parseBuffer(buffer)
  })
}

// Text per page as lines (Texts grouped by their y position), for header/footer cleanup before fit scoring
export async function extractPdfPageLines(buffer: Buffer): Promise<string[][]> {
  return new Promise((resolve, reject) => {
    const pdfParser = new PDFParser()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    pdfParser.on('pdfParser_dataReady', (pdfData: any) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const pages = (pdfData?.Pages ?? []).map((page: any) => {
        const rows = new Map<number, { x: number; t: string }[]>()
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        for (const t of page.Texts ?? []) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const raw = (t.R ?? []).map((r: any) => r.T).join('')
          let text: string
          try { text = decodeURIComponent(raw) } catch { text = raw }
          const y = Math.round((t.y ?? 0) * 2) / 2
          rows.set(y, [...(rows.get(y) ?? []), { x: t.x ?? 0, t: text }])
        }
        return [...rows.entries()].sort((a, b) => a[0] - b[0])
          .map(([, parts]) => parts.sort((a, b) => a.x - b.x).map((p) => p.t).join(' ').replace(/\0/g, '').replace(/\s+/g, ' ').trim())
          .filter(Boolean)
      })
      resolve(pages)
    })
    pdfParser.on('pdfParser_dataError', reject)
    pdfParser.parseBuffer(buffer)
  })
}
