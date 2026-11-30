// Structured close reasons stored in StageHistory.reason (client-safe). Offered first when a candidate is
// rejected / put on hold / dropped from Contacted; the outreach metrics count by these values.
export const STAGE_CLOSE_REASONS = [
  { value: 'NO_RESPONSE', label: 'No response' },
  { value: 'NOT_INTERESTED', label: 'Not interested' },
] as const

export type StageCloseReason = (typeof STAGE_CLOSE_REASONS)[number]['value']
export const STAGE_CLOSE_REASON_VALUES = STAGE_CLOSE_REASONS.map((r) => r.value) as [StageCloseReason, ...StageCloseReason[]]
export const stageCloseReasonLabel = (v: string | null | undefined) => STAGE_CLOSE_REASONS.find((r) => r.value === v)?.label ?? null
