import type { SpentLimit } from '@harnessdesk/protocol'

import { spentLimit } from './spent-limit.js'
import { backgroundReport, reportSummary, userTexts } from './background-report.js'

/** The tokens a turn spent, in ACP's own names for them. */
export interface OwnTurnUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedReadTokens: number
  readonly cachedWriteTokens: number
  readonly totalTokens: number
}

/** How a turn Claude Code started itself ended. */
export interface OwnTurnEnd {
  readonly stopReason: 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled'
  readonly error?: { readonly message: string; readonly data?: { readonly errorKind: string; readonly rateLimit?: unknown; readonly limit?: SpentLimit } }
  readonly usage?: OwnTurnUsage
}

interface Result {
  readonly subtype?: unknown
  readonly is_error?: unknown
  readonly stop_reason?: unknown
  readonly result?: unknown
  readonly errors?: unknown
  readonly num_turns?: unknown
  readonly usage?: Record<string, unknown>
}

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

const usageIn = (result: Result): OwnTurnUsage | undefined => {
  if (!result.usage) return undefined
  const inputTokens = count(result.usage['input_tokens'])
  const outputTokens = count(result.usage['output_tokens'])
  const cachedReadTokens = count(result.usage['cache_read_input_tokens'])
  const cachedWriteTokens = count(result.usage['cache_creation_input_tokens'])
  return { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens, totalTokens: inputTokens + outputTokens + cachedReadTokens + cachedWriteTokens }
}

/**
 * What one conversation's message stream says about the turns Claude Code
 * starts itself: what it went back to work for, and how the turn ended. When
 * one starts and stops is the adapter's to know; this only reads.
 */
export class OwnTurns {
  /** Reports handed to the model as its next message, since the last turn ended. */
  #reports: string[] = []
  /** The last report the stream announced, which is usually what the next such turn answers. */
  #announced: string | null = null
  #result: Result | null = null
  #errorKind: string | null = null
  /** What was last said of the account's window in this turn. */
  #rateLimit: unknown

  observe(message: unknown): void {
    if (typeof message !== 'object' || message === null) return
    const at = message as Record<string, unknown>
    if (at['parent_tool_use_id'] != null) return
    switch (at['type']) {
      case 'user': {
        const reports = userTexts(at).flatMap((text) => backgroundReport(text) ?? [])
        if (reports.length > 0) this.#reports.push(...reports)
        return
      }
      case 'system':
        if (at['subtype'] === 'task_notification') this.#announced = reportSummary(typeof at['summary'] === 'string' ? at['summary'] : '')
        return
      case 'command_lifecycle':
        if (at['state'] === 'started' && at['wakeup_source'] === 'loop_wakeup') this.#announced = 'A scheduled wakeup fired'
        else if (at['state'] === 'started' && at['wakeup_source'] === 'schedule_wakeup') this.#announced = 'A scheduled task fired'
        return
      case 'assistant':
        this.#errorKind = typeof at['error'] === 'string' ? at['error'] : null
        return
      case 'rate_limit_event':
        this.#rateLimit = at['rate_limit_info']
        return
      case 'result':
        this.#result = at as Result
        // Several reports answered together each get a result, empty for all
        // but the last (`num_turns: 0`). Those end nothing.
        if (at['num_turns'] !== 0 || at['is_error'] === true) this.#reports = []
        return
    }
  }

  /** What a turn that starts now went back to work for. */
  started(): readonly string[] {
    const reports = this.#reports.length > 0 ? this.#reports : this.#announced !== null ? [this.#announced] : []
    this.#reports = []
    this.#announced = null
    this.#result = null
    this.#errorKind = null
    return reports
  }

  /** How the turn that ends now went. */
  ended(cancelled: boolean): OwnTurnEnd {
    const result = this.#result
    const errorKind = this.#errorKind, rateLimit = this.#rateLimit
    this.#result = null
    this.#errorKind = null
    this.#rateLimit = undefined
    const usage = result ? usageIn(result) : undefined
    const spent = usage ? { usage } : {}
    if (cancelled) return { stopReason: 'cancelled', ...spent }
    if (!result) return { stopReason: 'end_turn', error: { message: 'The turn ended without a result. What it had said may be incomplete.' } }
    if (result.stop_reason === 'refusal') return { stopReason: 'refusal', ...spent }
    if (result.stop_reason === 'max_tokens') return { stopReason: 'max_tokens', ...spent }
    if (result.is_error === true) {
      const said = typeof result.result === 'string' && result.result.trim() !== '' ? result.result
        : Array.isArray(result.errors) ? result.errors.filter((one): one is string => typeof one === 'string').join('\n') : ''
      const limit = errorKind === 'rate_limit' ? spentLimit(rateLimit, said) : null
      return {
        stopReason: 'end_turn',
        error: { message: said || `The turn failed (${String(result.subtype ?? 'unknown')}).`,
          // The same facts, in the same shape, as a prompt's turn is refused with.
          ...(errorKind ? { data: { errorKind, ...(errorKind === 'rate_limit' && rateLimit ? { rateLimit } : {}), ...(limit ? { limit } : {}) } } : {}) },
        ...spent,
      }
    }
    return { stopReason: typeof result.subtype === 'string' && result.subtype.startsWith('error_max') ? 'max_turn_requests' : 'end_turn', ...spent }
  }
}

/** One stored entry, as much of it as says where a turn began. */
type Entry = Record<string, unknown>

/** The ids an update replayed from this stored assistant entry can carry. */
const idsOf = (entry: Entry): readonly string[] => {
  const message = entry['message'] as { id?: unknown; content?: unknown } | undefined
  const tools = Array.isArray(message?.content)
    ? message.content.flatMap((block) => {
        const { type, id } = (block ?? {}) as { type?: unknown; id?: unknown }
        return typeof type === 'string' && type.endsWith('tool_use') && typeof id === 'string' ? [id] : []
      })
    : []
  return [...(typeof message?.id === 'string' && message.id ? [message.id] : typeof entry['uuid'] === 'string' ? [entry['uuid']] : []), ...tools]
}

const callsTool = (entry: Entry): boolean => {
  const content = (entry['message'] as { content?: unknown } | undefined)?.content
  return Array.isArray(content) && content.some((block) => String((block as { type?: unknown } | null)?.type ?? '').endsWith('tool_use'))
}

/** Which stored reports Claude Code went back to work for, and what it answered them with. */
export interface StoredOwnTurn {
  readonly entries: ReadonlySet<Entry>
  readonly notices: readonly string[]
  /** The ids of the answer's first message: the reports belong right before it. */
  readonly before: ReadonlySet<string>
}

/**
 * The turns in a stored conversation that Claude Code started itself: one or
 * more reports of background work that came once it had finished answering,
 * with its answer right after them. A report that reached it in the middle of
 * a turn is part of that turn, and one it never answered started nothing.
 */
export const storedOwnTurns = (entries: readonly Entry[], interrupted: (text: string) => boolean): readonly StoredOwnTurn[] => {
  const turns: StoredOwnTurn[] = []
  let atRest = false
  let reports: { entries: Set<Entry>; notices: string[] } | null = null
  for (const entry of entries) {
    if (entry['isSidechain'] === true || (entry['type'] !== 'user' && entry['type'] !== 'assistant')) continue
    if (entry['type'] === 'assistant') {
      if (reports) turns.push({ ...reports, before: new Set(idsOf(entry)) })
      reports = null
      atRest = !callsTool(entry)
      continue
    }
    const texts = userTexts(entry)
    const said = texts.flatMap((text) => backgroundReport(text) ?? [])
    if (said.length > 0) {
      if (!atRest) continue
      reports ??= { entries: new Set(), notices: [] }
      reports.entries.add(entry)
      reports.notices.push(...said)
      continue
    }
    reports = null
    atRest = texts.length > 0 && texts.every(interrupted)
  }
  return turns
}
