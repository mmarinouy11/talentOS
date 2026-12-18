import { db } from './db'
import { HIRED_CANDIDATE_POSITION_WHERE, ACTIVE_OFFER_WHERE, isPositionVirtuallyClosed } from './position-fulfillment'

// IDs of the given positions that are virtually closed (hired + active offers ≥ headcount). Two grouped counts.
export async function getVirtuallyClosedPositionIds(positionIds: string[]): Promise<Set<string>> {
  if (positionIds.length === 0) return new Set()
  const [positions, hired, offers] = await Promise.all([
    db.position.findMany({ where: { id: { in: positionIds } }, select: { id: true, headcount: true } }),
    db.candidatePosition.groupBy({ by: ['positionId'], where: { positionId: { in: positionIds }, ...HIRED_CANDIDATE_POSITION_WHERE }, _count: { _all: true } }),
    db.candidatePosition.groupBy({ by: ['positionId'], where: { positionId: { in: positionIds }, ...ACTIVE_OFFER_WHERE }, _count: { _all: true } }),
  ])
  const h = new Map(hired.map((r) => [r.positionId, r._count._all]))
  const o = new Map(offers.map((r) => [r.positionId, r._count._all]))
  return new Set(positions.filter((p) => isPositionVirtuallyClosed({ headcount: p.headcount, hiredCount: h.get(p.id) ?? 0, activeOfferCount: o.get(p.id) ?? 0 })).map((p) => p.id))
}
