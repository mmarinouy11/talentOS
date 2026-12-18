import { db } from './db'
import { HIRED_CANDIDATE_POSITION_WHERE, isPositionFulfilled } from './position-fulfillment'
import { getVirtuallyClosedPositionIds } from './virtually-closed'

export type AssignablePosition = {
  id: string; title: string; client: string; type: 'REQUISITION' | 'PROACTIVE'
  location?: string[]; openings?: number | null // openings = headcount − hires (null for proactive)
}

// Positions that can take a new candidate: not deleted, OPEN (no ON_HOLD / FILLED / CLOSED / CANCELLED),
// REQUISITION or PROACTIVE, not fulfilled. Sorted by title.
async function getOpenUnfulfilledPositions(): Promise<AssignablePosition[]> {
  const rows = await db.position.findMany({
    where: { deletedAt: null, status: 'OPEN', type: { in: ['REQUISITION', 'PROACTIVE'] } },
    select: {
      id: true, title: true, client: true, type: true, headcount: true, location: true,
      _count: { select: { candidatePositions: { where: HIRED_CANDIDATE_POSITION_WHERE } } },
    },
  })
  return rows
    .filter((p) => !isPositionFulfilled(p.headcount, p._count.candidatePositions))
    .map((p) => ({
      id: p.id, title: p.title, client: p.client, type: p.type, location: p.location,
      openings: p.type === 'PROACTIVE' ? null : Math.max(0, (p.headcount ?? 1) - p._count.candidatePositions),
    }))
    .sort((a, b) => a.title.localeCompare(b.title) || a.client.localeCompare(b.client))
}

// Per candidate: the assignable positions minus those where the candidate already has a CandidatePosition
// (any status). One query for positions and one for existing links, whatever the number of candidates.
// opts.excludeVirtuallyClosed: automatic suggestions only (Redeployment matching and its visibility); the manual
// add-to-position picker and route keep every assignable position
export async function getAssignablePositionsForCandidates(candidateIds: string[], opts: { excludeVirtuallyClosed?: boolean } = {}): Promise<Map<string, AssignablePosition[]>> {
  const [allPositions, links] = await Promise.all([
    getOpenUnfulfilledPositions(),
    candidateIds.length > 0
      ? db.candidatePosition.findMany({ where: { candidateId: { in: candidateIds } }, select: { candidateId: true, positionId: true } })
      : Promise.resolve([]),
  ])
  const covered = opts.excludeVirtuallyClosed ? await getVirtuallyClosedPositionIds(allPositions.map((p) => p.id)) : new Set<string>()
  const positions = allPositions.filter((p) => !covered.has(p.id))
  const taken = new Map<string, Set<string>>()
  for (const l of links) {
    if (!taken.has(l.candidateId)) taken.set(l.candidateId, new Set())
    taken.get(l.candidateId)!.add(l.positionId)
  }
  return new Map(candidateIds.map((id) => [id, positions.filter((p) => !taken.get(id)?.has(p.id))]))
}

export async function getAssignablePositions(candidateId: string): Promise<AssignablePosition[]> {
  return (await getAssignablePositionsForCandidates([candidateId])).get(candidateId) ?? []
}
