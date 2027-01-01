/**
 * What an agent refused for a usage limit actually ran out of, and how the desk says it.
 *
 * The provider's own sentence is not shown: it sells more of itself, names addresses and commands of a program the
 * person is not in, and the desk has better buttons. But it can hold a fact that decides what to do next: that only one
 * model's window is spent, or that the budget is a group's. Such a fact is read here and said in the desk's words, and a
 * sentence that holds anything this does not know is left alone, to be shown as it came.
 */

/** Whose budget ran out: beside a spent window, or on its own. */
export const LIMIT_BUDGETS = ['group', 'organization', 'spend', 'service', 'channel', 'extra'] as const
export type LimitBudget = (typeof LIMIT_BUDGETS)[number]

/** What ran out, as far as the refusal says; empty for a usage limit with nothing more known of it. */
export interface SpentLimit {
  readonly window?: 'session' | 'week'
  /** Only this model's window is spent: the account may still have room for another. */
  readonly model?: string
  readonly budget?: LimitBudget
  /** The refusal says an admin can give more. */
  readonly askAdmin?: true
  /** It can be raised by this person, in the account's own settings. */
  readonly inSettings?: true
}

const MODEL_CHARS = 60

/** A `SpentLimit` read from outside this process or from disk; anything malformed is nothing. */
export const spentLimitOf = (value: unknown): SpentLimit | undefined => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const { window, model, budget, askAdmin, inSettings } = value as Record<string, unknown>
  if (window !== undefined && window !== 'session' && window !== 'week' ||
      model !== undefined && (typeof model !== 'string' || !model.trim() || model.length > MODEL_CHARS) ||
      budget !== undefined && !(LIMIT_BUDGETS as readonly unknown[]).includes(budget) || askAdmin !== undefined && askAdmin !== true ||
      inSettings !== undefined && inSettings !== true) return undefined
  return {
    ...(window ? { window } : {}), ...(model ? { model: (model as string).trim() } : {}),
    ...(budget ? { budget: budget as LimitBudget } : {}), ...(askAdmin ? { askAdmin } : {}), ...(inSettings ? { inSettings } : {}),
  }
}

const BUDGET: Readonly<Record<LimitBudget, string>> = {
  group: 'used up the budget its group shares',
  organization: 'used up its organization’s budget',
  spend: 'reached its spend limit',
  service: 'reached the spend limit set for this service',
  channel: 'reached the spend limit set for this channel',
  extra: 'used up its extra credits',
}

/** What happened, naming who, without a full stop: the card, the inbox, the marker and the turn all say it so. */
export const limitReachedText = (who: string, limit?: SpentLimit): string => {
  const budget = limit?.budget && BUDGET[limit.budget]
  if (budget && !limit.window && !limit.model) return `${who} ${budget}`
  const window = limit?.window === 'session' ? 'session' : limit?.window === 'week' ? 'weekly' : 'usage'
  return `${who} reached its ${window} limit${limit?.model ? ` for ${limit.model}` : ''}${budget ? ` and ${budget.replace(/^reached /, '')}` : ''}`
}

const hints = (limit?: SpentLimit): string[] => [
  ...(limit?.model ? ['Another model may still have room'] : []),
  ...(limit?.inSettings ? ['It can be raised in the account’s settings'] : []),
  ...(limit?.askAdmin ? ['An admin can allow more'] : []),
]

/** What the person can do about it that waiting or another agent does not cover, or nothing. */
export const limitHint = (limit?: SpentLimit): string | undefined => hints(limit).join(' · ') || undefined

/** The whole line under a turn. */
export const limitSentence = (who: string, limit?: SpentLimit): string =>
  [limitReachedText(who, limit), ...hints(limit)].map(part => `${part}.`).join(' ')

/** The longest wait that still belongs to too many requests at once; a usage window takes longer to come back. */
const THROTTLE_MS = 10 * 60_000

/** Whether a refusal that names this reset ran into a window, rather than into too many requests at once. */
export const isWindowReset = (resetsAt: number | undefined, endedAt: number): boolean =>
  resetsAt !== undefined && resetsAt > endedAt + THROTTLE_MS

/** `throttle` is too many requests at once; `limit` is what ran out otherwise. */
export type LimitRefusal = { readonly throttle: true } | { readonly throttle?: undefined; readonly limit: SpentLimit }

const HEAD = /^you['’]ve (?:hit|reached) your (?:([^.·(]{1,60}?)\s+)?limit\b(?:\s+for\s+([^,·()]{1,60}?)(?=\s*(?:[,·]|\.\s|\.?$)))?/i
/** What Claude Code writes when the API answered 429 and it has no window to name. */
const ANSWERED_429 = /^API Error: (?:Request rejected \(429\)|429\b)\s*[·:-]?\s*/i
/** The provider's words for an account out of its window. With a figure after them ("… of 50,000 input tokens per minute") they are a throttle. */
const ACCOUNT_SPENT = /^this request would exceed your account['’]s rate limit\b(?!\s+of\b)/i
/** With where to look if it lasts, which is an address or a gateway's name. */
const CAPACITY = /^this may be a temporary capacity issue\b\.?(?: if it persists, check [^·]*)?$/i
const THROTTLED = /^(?:this request would exceed your (?:account|organization)['’]s rate limit(?: of [^.]*)?|too many requests|rate limited?)/i

/** Sentences that name what ran out without calling it a limit. */
const OUT_OF: readonly (readonly [RegExp, SpentLimit])[] = [
  [/^your org(?:anization)? is out of usage\b/i, { budget: 'organization' }],
  [/^you['’]re out of (?:usage credits|extra usage)\b/i, { budget: 'extra' }],
  [/^you['’]ve (?:hit|reached) your team['’]s pooled group budget\b/i, { budget: 'group' }],
]

/** The facts such a sentence adds to what ran out. An admin's comes first: "ask your admin to raise it at …" is theirs to do. */
const ADDS: readonly (readonly [RegExp, SpentLimit])[] = [
  [/(?:to get more access now, )?(?:\brun \/[a-z-]+ to )?\b(?:send a request to|contact|ask) (?:your|an) (?:workspace )?admin\b(?: (?:to (?:raise|increase) it(?: at\b)?|for (?:a higher limit|more)\b))?/gi, { askAdmin: true }],
  [/\ban org owner or channel manager can raise it in the channel['’]s Claude settings\b/gi, { askAdmin: true }],
  [/\braise it at (?=https?:)|\bto raise it\b(?: and keep using [^·.]*)?|\bmanage it in admin settings on the web\b/gi, { inSettings: true }],
  [/\bout of usage credits\b/gi, { budget: 'extra' }],
]
/** Beside a spent budget, the window that is spent as well. */
const WINDOW_TOO = /\byour ([^·.]{1,40}?) limit (?=resets\b)/i

/** Everything else it is known to hold: offers, addresses, commands with what they do, and the reset, which is read apart (`statedResetOf`). */
const SAID_BETTER: readonly RegExp[] = [
  /\(?\bhttps?:\/\/[^\s),]+\)?/gi,
  /\b(?:upgrade to|explore) [a-z]+(?: to continue using [a-z ]+?)?(?=\s*(?:[(,.·]|or\b|$))/gi,
  /\bvisit\b/gi, /\bto purchase more credits\b/gi, /\badd funds(?: to continue)?\b/gi, /\bswitch to another model(?: now)?\b/gi, /\bprogress saved\b/gi,
  /\b(?:run )?\/(?:usage-credits|extra-usage|upgrade|model)\b(?: to [^·.]*)?/gi, /\brun(?=\s*(?:[,·.]|$))/gi,
  /\b(?:or )?(?:please )?try again (?:later|shortly|in a moment)\b/gi,
  // To the end of its part, but not into a sentence after it.
  /\b(?:(?:[Oo]r )?[Tt]ry again|[Ii]t resets|[Rr]esets) (?:at |in |on )?[A-Za-z0-9](?:(?!\.\s+\p{Lu})[^·])*/gu,
]

/** Whether nothing is left of a sentence once what the desk says better is taken out. */
const nothingLeft = (rest: string): boolean => !/[\p{L}\p{N}]/u.test(SAID_BETTER.reduce((text, said) => text.replace(said, ' '), rest).replace(/\b(?:or|and)\b/gi, ' '))

const limitNamed = (what: string): SpentLimit | null => {
  const words = what.trim().toLowerCase()
  if (words === 'usage') return {}
  if (words === 'session' || words === '5-hour') return { window: 'session' }
  if (words === 'weekly') return { window: 'week' }
  if (words === 'daily') return {}
  if (/^(?:monthly )?(?:spend|spending)$/.test(words)) return { budget: 'spend' }
  if (/^usage credits?$/.test(words)) return { budget: 'extra' }
  if (/^channel['’]s (?:monthly )?(?:usage|spend)$/.test(words)) return { budget: 'channel' }
  if (/^group['’]s (?:(?:monthly|shared) )?(?:usage|spend)$/.test(words)) return { budget: 'group' }
  if (/^org(?:anization)?['’]s (?:monthly )?(?:usage|spend)$/.test(words)) return { budget: 'organization' }
  // A model's own window: "Opus", "Sonnet 5", "weekly Opus". A name is capitalised, or this is a limit nobody here knows.
  const model = what.trim().replace(/^weekly\s+|\s+weekly$/i, '')
  return /^\p{Lu}[\p{L}\p{N}.-]*(?: [\p{L}\p{N}.-]+){0,3}$/u.test(model) ? { window: 'week', model } : null
}

/**
 * A provider's refusal over a limit, read whole, or null when it is not one or says something the desk has no words for.
 * The text is untrusted: the only part of it that is ever shown is a model's name, short and escaped like any other.
 */
export const readLimitRefusal = (text: string): LimitRefusal | null => {
  const said = text.trim().replace(/^internal error:\s*/i, '')
  if (said.length > 1_000) return null
  const answered = ANSWERED_429.exec(said)
  if (answered) {
    const reason = said.slice(answered[0].length)
    if (ACCOUNT_SPENT.test(reason)) return nothingLeft(reason.replace(ACCOUNT_SPENT, ' ')) ? { limit: {} } : null
    return CAPACITY.test(reason) || nothingLeft(reason.replace(THROTTLED, ' ')) ? { throttle: true } : null
  }
  const out = OUT_OF.find(([words]) => words.test(said))
  const head = out ? out[0].exec(said) : HEAD.exec(said)
  const named = out ? out[1] : head && limitNamed(head[1] ?? 'usage')
  if (!head || !named) return null
  let rest = said.slice(head[0].length), limit: SpentLimit = { ...named, ...(head[2] ? { model: head[2].trim() } : {}) }
  for (const [words, adds] of ADDS) {
    const without = rest.replace(words, ' ')
    if (without !== rest) limit = { ...adds, ...limit }
    rest = without
  }
  const window = limit.budget ? WINDOW_TOO.exec(rest) : null, too = window && limitNamed(window[1]!)
  if (window && too) {
    limit = { ...too, ...limit }
    rest = rest.replace(window[0], ' ')
  }
  return nothingLeft(rest) ? { limit } : null
}
