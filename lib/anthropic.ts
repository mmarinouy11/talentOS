import Anthropic from '@anthropic-ai/sdk'
import { NextResponse } from 'next/server'
import { logAiUsage } from './ai-usage'

let client: Anthropic | null = null

export function getAnthropic(): Anthropic {
  if (!client) {
    if (!process.env.ANTHROPIC_API_KEY) {
      throw new AnthropicConfigError()
    }
    client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
    // Every messages.create call (helpers and direct callers alike) is logged to AiUsageLog
    const messages = client.messages
    const original = messages.create.bind(messages) as (...args: unknown[]) => Promise<unknown>
    ;(messages as unknown as { create: (...args: unknown[]) => Promise<unknown> }).create = async (...args: unknown[]) => {
      const res = await original(...args)
      const r = res as { model?: string; usage?: Parameters<typeof logAiUsage>[1] }
      const requested = (args[0] as { model?: string } | undefined)?.model
      logAiUsage(requested ?? r.model ?? 'unknown', r.usage)
      return res
    }
  }
  return client
}

export class AnthropicConfigError extends Error {
  readonly userMessage = 'AI features are not configured correctly. Please contact your administrator.'
  constructor() { super('ANTHROPIC_API_KEY is not set'); this.name = 'AnthropicConfigError' }
}

export class AnthropicQuotaError extends Error {
  readonly userMessage = 'AI features are temporarily unavailable due to API limits. Please try again later or contact your administrator to check the Anthropic API credits.'
  constructor(cause?: string) { super(cause ?? 'Anthropic quota/rate limit exceeded'); this.name = 'AnthropicQuotaError' }
}

export function classifyAnthropicError(err: unknown): AnthropicConfigError | AnthropicQuotaError | null {
  if (err instanceof AnthropicConfigError || err instanceof AnthropicQuotaError) return err
  if (!err || typeof err !== 'object') return null
  const e = err as Record<string, unknown>
  const status = e.status as number | undefined
  const type = (e.error as Record<string, unknown> | undefined)?.type as string | undefined
  const msg = String(e.message ?? '')

  if (type === 'authentication_error' || status === 401 || msg.includes('ANTHROPIC_API_KEY')) {
    return new AnthropicConfigError()
  }
  if (
    type === 'overloaded_error' || type === 'rate_limit_error' ||
    status === 529 || status === 429 || status === 402 ||
    msg.includes('overloaded') || msg.includes('rate limit') || msg.includes('credit')
  ) {
    return new AnthropicQuotaError(msg)
  }
  return null
}

/**
 * Returns a ready-to-return NextResponse for known Anthropic API errors, or null if
 * the error is unrelated. Use this at the top of any catch block that calls Claude.
 */
export function anthropicErrorResponse(err: unknown): NextResponse | null {
  const classified = classifyAnthropicError(err)
  if (!classified) return null
  const status = classified instanceof AnthropicQuotaError ? 503 : 500
  return NextResponse.json({ error: classified.userMessage }, { status })
}

// Model constants — use these everywhere, never hardcode model strings
export const MODELS = {
  // Fast extractions: CV parsing, field extraction, classification
  FAST: 'claude-haiku-4-5',
  // Complex reasoning: fit scoring, transcript analysis, copilot
  SMART: 'claude-sonnet-4-6',
} as const

// Helper: call Claude and get text response
export interface ClaudeCallOptions {
  // Omitted = API default (1.0). Use 0 for deterministic outputs such as scoring.
  temperature?: number
  // Omitted = 4096
  maxTokens?: number
  // Throw ClaudeOutputTruncatedError instead of returning a cut-off answer (stop_reason "max_tokens")
  failOnTruncation?: boolean
}

export class ClaudeOutputTruncatedError extends Error {
  constructor(maxTokens: number) { super(`the AI answer was cut off at ${maxTokens} tokens (output too long)`); this.name = 'ClaudeOutputTruncatedError' }
}

export async function callClaude(
  prompt: string,
  model: keyof typeof MODELS = 'SMART',
  systemPrompt?: string,
  options: ClaudeCallOptions = {}
): Promise<string> {
  const anthropic = getAnthropic()
  const response = await anthropic.messages.create({
    model: MODELS[model],
    max_tokens: options.maxTokens ?? 4096,
    system: systemPrompt,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    messages: [{ role: 'user', content: prompt }],
  })
  if (options.failOnTruncation && response.stop_reason === 'max_tokens') throw new ClaudeOutputTruncatedError(options.maxTokens ?? 4096)
  const block = response.content[0]
  if (block.type !== 'text') throw new Error('Unexpected response type from Claude')
  return block.text
}

// Helper: call Claude and get parsed JSON response
export async function callClaudeJSON<T>(
  prompt: string,
  model: keyof typeof MODELS = 'SMART',
  systemPrompt?: string,
  options: ClaudeCallOptions = {}
): Promise<T> {
  const system =
    (systemPrompt ?? '') +
    '\nRespond ONLY with valid JSON. No markdown, no backticks, no explanation.'
  const text = await callClaude(prompt, model, system, options)
  try {
    const clean = text
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```\s*$/i, '')
      .trim()
    return JSON.parse(clean) as T
  } catch {
    throw new Error(`Claude returned invalid JSON: ${text.slice(0, 200)}`)
  }
}

// JSON call with explicit system and user content blocks, so callers can place cache_control breakpoints
export async function callClaudeJSONBlocks<T>(
  model: keyof typeof MODELS,
  system: Anthropic.TextBlockParam[],
  content: Anthropic.TextBlockParam[],
  options: ClaudeCallOptions = {},
): Promise<T> {
  const response = await getAnthropic().messages.create({
    model: MODELS[model],
    max_tokens: options.maxTokens ?? 4096,
    system,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    messages: [{ role: 'user', content }],
  })
  if (options.failOnTruncation && response.stop_reason === 'max_tokens') throw new ClaudeOutputTruncatedError(options.maxTokens ?? 4096)
  const block = response.content[0]
  if (!block || block.type !== 'text') throw new Error('Unexpected response type from Claude')
  const clean = block.text.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '').trim()
  try { return JSON.parse(clean) as T } catch { throw new Error(`Claude returned invalid JSON: ${block.text.slice(0, 200)}`) }
}
