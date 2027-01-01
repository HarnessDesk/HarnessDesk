/**
 * What the person said of two agents whose models' makers the desk cannot both read: that they use different
 * companies' models, or that they do not. Kept for the pair, whichever of them reviews, so it is asked once on a desk.
 *
 * It fills in what the desk cannot know and nothing else: one maker read on both sides is one maker whatever is kept here.
 */
export const INDEPENDENT_AGENTS_PREFERENCE = 'independentAgents'

/**
 * One kept answer. `setup` is a digest of how both agents were set up when it was given (`AgentRuntime.setupAt`): an
 * agent pointed somewhere else since is not the one that was answered about, so the answer counts for that setup alone.
 */
export interface IndependentAnswer {
  readonly different: boolean
  readonly setup: string
}

/** The two agents, by runtime id, in an order that does not depend on which one was named first. */
export const agentPairKey = (a: string, b: string): string => JSON.stringify([a, b].sort())

/** The stored preference, read: an entry that does not say what it was given for was never an answer. */
export const independentAgentsOf = (preferences: Readonly<Record<string, unknown>>): Readonly<Record<string, IndependentAnswer>> => {
  const stored = preferences[INDEPENDENT_AGENTS_PREFERENCE]
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return {}
  return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, IndependentAnswer] =>
    typeof entry[1]?.different === 'boolean' && typeof entry[1]?.setup === 'string'))
}

/** An address without what it may carry a secret in: the sign-in before the host, the query and the fragment. */
export const plainAddress = (value: string): string => value.replace(/[?#].*$/s, '').replace(/\/\/[^/]*@/g, '//')

// A project's file arrives with a clone, so a name is bounded and begun only where a word begins: no line, however long, is gone over twice.
const TABLE = /^\[ {0,8}((?:profiles|model_providers) {0,8}\.[^\]]{1,200})\]/
const SETTING = /(?<![\w.-])([\w.-]{0,64}?(?:base_?url|provider|profile|selectedType|CLAUDE_CODE_USE_\w{1,64}))["']?\s{0,8}[:=]\s{0,8}("[^"]*"|'[^']*'|[^\s,}\]#]+)/gi

/**
 * The settings in an agent's own configuration that say whose models it reaches: its provider, its service address, and
 * the profile that picks them. Read as text from TOML, JSON, YAML or a `.env` alike, since it is only compared with an
 * earlier reading, and only these settings are taken, so neither a key nor a model is among them.
 */
export const providerSettings = (text: string): readonly string[] => text.split(/\r?\n/).flatMap((raw) => {
  const line = raw.trim()
  if (line.startsWith('#')) return []
  const table = TABLE.exec(line)
  if (table) return [`[${table[1]!.trim()}]`]
  return [...line.matchAll(SETTING)].map(([, name, value]) => `${name}=${plainAddress(value!.replace(/^["']|["']$/g, ''))}`)
})
