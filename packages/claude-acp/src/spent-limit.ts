import { readLimitRefusal, type SpentLimit } from '@harnessdesk/protocol'

/** What Claude Code's `rate_limit_info` calls each window, in the desk's terms. Anything else it names is left to its words. */
const WINDOWS: Readonly<Record<string, SpentLimit>> = {
  five_hour: { window: 'session' },
  seven_day: { window: 'week' },
  // Claude Code itself says "Fable limit" for this one.
  seven_day_overage_included: { window: 'week', model: 'Fable' },
  seven_day_opus: { window: 'week', model: 'Opus' },
  seven_day_sonnet: { window: 'week', model: 'Sonnet' },
  overage: { budget: 'extra' },
}
/** Whose budget it was, when that is not the member's own; without it the refusal reads like their own cap. */
const SCOPES: Readonly<Record<string, SpentLimit>> = {
  group_pool: { budget: 'group' }, service: { budget: 'service' }, channel: { budget: 'channel' },
}

/**
 * What a refused request ran out of: the window or budget Claude Code names beside it, with what its words add. Null for
 * a throttle, and for a refusal neither says anything known of.
 */
export const spentLimit = (info: unknown, words: string): SpentLimit | null => {
  const { status, rateLimitType, limitScope, isUsingOverage, overageStatus } = (info ?? {}) as Record<string, unknown>
  // A spent window that paid extra usage carries on past did not refuse anything.
  const rejected = status === 'rejected' && (isUsingOverage !== true || overageStatus === 'rejected')
  const known = (names: Readonly<Record<string, SpentLimit>>, name: unknown) => typeof name === 'string' && Object.hasOwn(names, name) ? names[name] : undefined
  const named = rejected ? known(SCOPES, limitScope) ?? known(WINDOWS, rateLimitType) : undefined
  const read = readLimitRefusal(words)
  if (!named && (!read || read.throttle || status !== undefined && !rejected && /^API Error:/i.test(words))) return null
  return { ...(read && !read.throttle ? read.limit : {}), ...named }
}
