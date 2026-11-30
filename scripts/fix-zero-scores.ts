// Repairs stored fit scores whose overall is 0 (or missing) while some dimension is > 0, by recomputing the
// overall from the stored dimensions with the rubric weights (technical 40 / seniority 25 / domain 20 /
// communication 15). No AI calls. Rows missing any of the four dimensions are listed but left untouched.
//
//   npx tsx scripts/fix-zero-scores.ts            dry run (default): print the table, change nothing
//   npx tsx scripts/fix-zero-scores.ts --apply    write the recomputed overall
//
// Covers CandidatePosition (fitScore + dimension columns) and FitScoreCache (the result JSON).
import type { Prisma } from '@prisma/client'
import { db } from '../lib/db'
import { overallFromDimensions, parseScore } from '../lib/fit-scorer'

const apply = process.argv.includes('--apply')
const fmt = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 16).replace('T', ' ') : '—')
const dimStr = (d: (number | null)[]) => d.map((x) => (x == null ? '—' : Math.round(x))).join('/')
type Dims = { technical: number; seniority: number; domain: number; communication: number }
const complete = (d: (number | null)[]): Dims | null =>
  d.every((x) => x != null) ? { technical: d[0]!, seniority: d[1]!, domain: d[2]!, communication: d[3]! } : null

async function candidatePositions() {
  const rows = await db.candidatePosition.findMany({
    where: {
      OR: [{ fitScore: 0 }, { fitScore: null }],
      AND: [{ OR: [{ technicalFitScore: { gt: 0 } }, { seniorityFitScore: { gt: 0 } }, { domainFitScore: { gt: 0 } }, { communicationFitScore: { gt: 0 } }] }],
    },
    select: {
      id: true, fitScore: true, technicalFitScore: true, seniorityFitScore: true, domainFitScore: true, communicationFitScore: true,
      fitScoredAt: true, fitPromptVersion: true,
      candidate: { select: { firstName: true, lastName: true } }, position: { select: { title: true, client: true } },
    },
    orderBy: { fitScoredAt: 'asc' },
  })
  const table: Record<string, string | number>[] = []
  let fixed = 0, skipped = 0
  for (const r of rows) {
    const d = [r.technicalFitScore, r.seniorityFitScore, r.domainFitScore, r.communicationFitScore]
    const dims = complete(d)
    const next = dims ? overallFromDimensions(dims) : null
    table.push({
      candidate: `${r.candidate.firstName} ${r.candidate.lastName}`.slice(0, 28),
      position: `${r.position.title} (${r.position.client})`.slice(0, 40),
      'tech/sen/dom/comm': dimStr(d),
      overall: `${r.fitScore ?? 'null'} → ${next ?? 'unchanged (dimension missing)'}`,
      scored: fmt(r.fitScoredAt),
      version: r.fitPromptVersion ?? 'not stored',
    })
    if (next == null) { skipped++; continue }
    fixed++
    if (apply) await db.candidatePosition.update({ where: { id: r.id }, data: { fitScore: next } })
  }
  console.log(`\nCandidatePosition: ${rows.length} row(s) with overall 0/null and a dimension > 0`)
  if (table.length) console.table(table)
  console.log(`  ${apply ? 'updated' : 'would update'} ${fixed} · left untouched (dimension missing) ${skipped}`)
}

async function cacheRows() {
  let cursor: string | undefined
  const table: Record<string, string | number>[] = []
  let total = 0, fixed = 0, skipped = 0
  for (;;) {
    const batch = await db.fitScoreCache.findMany({
      take: 1000, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}), orderBy: { id: 'asc' },
      select: {
        id: true, result: true, createdAt: true, promptVersion: true,
        candidate: { select: { firstName: true, lastName: true } }, position: { select: { title: true, client: true } },
      },
    })
    if (batch.length === 0) break
    cursor = batch[batch.length - 1].id
    for (const r of batch) {
      const res = (r.result ?? {}) as Record<string, unknown>
      const d = [parseScore(res.technicalFitScore), parseScore(res.seniorityFitScore), parseScore(res.domainFitScore), parseScore(res.communicationFitScore)]
      const overall = parseScore(res.fitScore)
      if (!((overall == null || overall === 0) && d.some((x) => x != null && x > 0))) continue
      total++
      const dims = complete(d)
      const next = dims ? overallFromDimensions(dims) : null
      table.push({
        candidate: `${r.candidate.firstName} ${r.candidate.lastName}`.slice(0, 28),
        position: `${r.position.title} (${r.position.client})`.slice(0, 40),
        'tech/sen/dom/comm': dimStr(d),
        overall: `${String(res.fitScore ?? 'missing')} → ${next ?? 'unchanged (dimension missing)'}`,
        scored: fmt(r.createdAt),
        version: r.promptVersion ?? 'not stored',
      })
      if (next == null) { skipped++; continue }
      fixed++
      if (apply) {
        await db.fitScoreCache.update({ where: { id: r.id }, data: { result: { ...res, fitScore: next } as Prisma.InputJsonValue } })
      }
    }
  }
  console.log(`\nFitScoreCache: ${total} row(s) with overall 0/missing and a dimension > 0`)
  if (table.length) console.table(table)
  console.log(`  ${apply ? 'updated' : 'would update'} ${fixed} · left untouched (dimension missing) ${skipped}`)
}

async function main() {
  console.log(apply ? 'APPLY — writing recomputed overall scores' : 'DRY RUN — nothing is changed (use --apply to write)')
  await candidatePositions()
  await cacheRows()
}

main().then(() => process.exit(0)).catch((err) => { console.error(err); process.exit(1) })
