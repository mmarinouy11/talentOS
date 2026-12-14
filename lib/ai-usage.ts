import { AsyncLocalStorage } from 'async_hooks'
import { db } from './db'

// Which feature an Anthropic call belongs to (AI usage page). Set with withAiFeature() around an entry point; the
// innermost label wins (e.g. CV parsing inside a bulk upload is "cv-parse"). Unlabelled calls are "other".
export type AiFeature =
  | 'add-to-position' | 're-score' | 'find-candidates' | 'better-match' | 'redeployment-matching' | 'portal'
  | 'bulk-upload' | 'cv-parse' | 'cv-experience' | 'recruiter-tips' | 'tenarai-cv' | 'other'

export const AI_FEATURES: AiFeature[] = ['add-to-position', 're-score', 'find-candidates', 'better-match', 'redeployment-matching', 'portal', 'bulk-upload', 'cv-parse', 'cv-experience', 'recruiter-tips', 'tenarai-cv', 'other']

const store = new AsyncLocalStorage<{ feature: AiFeature }>()

export function withAiFeature<T>(feature: AiFeature, fn: () => T): T {
  return store.run({ feature }, fn)
}

export function currentAiFeature(): AiFeature {
  return store.getStore()?.feature ?? 'other'
}

// USD per million tokens (Anthropic list prices). Cache writes 1.25× input (5-minute TTL), cache reads 0.1× input.
const PRICES: Record<string, { input: number; output: number }> = {
  'claude-sonnet-4-6': { input: 3, output: 15 },
  'claude-haiku-4-5': { input: 1, output: 5 },
}

export interface UsageLike {
  input_tokens?: number | null
  output_tokens?: number | null
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
}

export function estimateCostUsd(model: string, u: UsageLike): number {
  const p = PRICES[model] ?? PRICES['claude-sonnet-4-6']
  const inp = u.input_tokens ?? 0, out = u.output_tokens ?? 0
  const read = u.cache_read_input_tokens ?? 0, write = u.cache_creation_input_tokens ?? 0
  return (inp * p.input + out * p.output + write * p.input * 1.25 + read * p.input * 0.1) / 1_000_000
}

// Fire-and-forget: a logging failure never affects the AI call
export function logAiUsage(model: string, usage: UsageLike | null | undefined) {
  if (!usage) return
  const feature = currentAiFeature()
  db.aiUsageLog.create({
    data: {
      feature, model,
      inputTokens: usage.input_tokens ?? 0,
      outputTokens: usage.output_tokens ?? 0,
      cacheReadTokens: usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
      costUsd: estimateCostUsd(model, usage),
    },
  }).catch((err) => console.warn('[ai-usage] Could not log usage:', err instanceof Error ? err.message : err))
}
