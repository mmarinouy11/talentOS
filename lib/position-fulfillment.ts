import type { Prisma } from '@prisma/client'

// A candidate counts as hired when either their status or their stage is HIRED
export function isHiredCandidatePosition(cp: { status: string; stage: string }): boolean {
  return cp.status === 'HIRED' || cp.stage === 'HIRED'
}

// Same rule for Prisma count/where queries
export const HIRED_CANDIDATE_POSITION_WHERE: Prisma.CandidatePositionWhereInput = {
  OR: [{ status: 'HIRED' }, { stage: 'HIRED' }],
}

// A position is fulfilled when its hired candidates cover its headcount (null headcount = 1)
export function isPositionFulfilled(headcount: number | null, hiredCount: number): boolean {
  return hiredCount >= (headcount ?? 1)
}

// Active candidate-positions holding an offer
export const ACTIVE_OFFER_WHERE: Prisma.CandidatePositionWhereInput = { status: 'ACTIVE', stage: 'OFFER' }

export function isActiveOffer(cp: { status: string; stage: string }): boolean {
  return cp.status === 'ACTIVE' && cp.stage === 'OFFER'
}

// "Virtually closed": hired + active offers already cover the headcount (null = 1). Used only to keep automatic
// suggestions, tips and follow-up lists quiet; never changes the position status or scored metrics, and the position
// comes back everywhere as soon as an offer falls through.
export function isPositionVirtuallyClosed(position: { headcount: number | null; hiredCount: number; activeOfferCount: number }): boolean {
  return position.hiredCount + position.activeOfferCount >= (position.headcount ?? 1)
}
