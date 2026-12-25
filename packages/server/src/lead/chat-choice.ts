/**
 * Which agent and model a chat starts on when the person named one in their own words: "use Opus", "do it with Codex on
 * Sol". The Lead passes the words on; the desk matches them against the agents it can start now, so a name is obeyed or
 * refused with what there is, and never quietly replaced.
 */
export interface LeadChatChoiceAgent {
  readonly agent: string
  readonly name: string
  readonly models: () => Promise<readonly { readonly id: string; readonly name: string }[]>
}
export type LeadChatChoice =
  | { readonly agent: string; readonly agentName: string; readonly model?: string; readonly modelName?: string }
  | { readonly problem: string; /** Which name fits nothing; absent when no agent can start at all. */ readonly unmatched?: 'agent' | 'model' }

/** Words, with a version kept as one: "Opus 5.6" and "opus-5-6" are both "opus" and "5.6". */
const parts = (text: string): readonly string[] =>
  text.toLowerCase().normalize('NFKC').replace(/(?<=\d)[\s._-]+(?=\d)/gu, '.').split(/[^\p{L}\p{N}.]+/u).map(word => word.replace(/^\.+|\.+$/g, '')).filter(Boolean)
const numbered = (word: string): boolean => /^\d+(\.\d+)*$/.test(word)
/** A name as it is compared whole: case, spaces and dashes are not part of it, the dots of a version are ("5.5" is not "55"). */
const joined = (text: string): string => parts(text).join('')
/** Where in a name each word asked for is, or null when one is not there. A version is met by itself or by a newer step of it: "5" by "5.6", never by "4.5". */
const found = (have: readonly string[], want: readonly string[]): readonly number[] | null => {
  const at = want.map(word => have.findIndex(one => one === word || numbered(word) && numbered(one) && one.startsWith(`${word}.`)))
  return want.length && !at.includes(-1) ? at : null
}
/** An agent, by any word of its name: "Claude" is Claude Code. */
const calls = (name: string, wanted: string): boolean => found(parts(name), parts(wanted)) !== null
/** Words that say how a model is offered, not which one it is. */
const OFFERED: ReadonlySet<string> = new Set(['latest', 'preview', 'default', 'recommended'])
/** An aside in brackets about how it is offered: "(recommended)", "(1M context)". Any other, "(Mini)", says which one it is. */
const ASIDE = /\((?:[\d.]+\s*[km]?\s+(?:token\s+)?context|[^)\w]*(?:latest|preview|default|recommended|new|beta)[^)\w]*)\)/giu
/**
 * A model, by the end of its name: "opus" and "opus 5.6" both name "Claude Opus 5.6". Its maker may be left out before the
 * words asked for, and its version after them. Any other word left out makes it another model: "GPT-5.1" is not
 * "GPT-5.1 Mini", nor is "o3" "o3-mini" or "Sun 5.1" "Sun Mini 5.1".
 */
const says = (name: string, wanted: string): boolean => {
  const have = parts(name.replace(ASIDE, ' ')), at = found(have, parts(wanted))
  if (!at) return false
  const first = Math.min(...at), last = Math.max(...at)
  return have.every((word, index) => index < first || at.includes(index) || index > last && (numbered(word) || OFFERED.has(word)))
}
const list = (names: readonly string[], cap: number): string => names.slice(0, cap).join(', ') + (names.length > cap ? ` and ${names.length - cap} more` : '')

/** `agents` in the desk's own order, the one it would start on first. */
export const chooseLeadChatAgent = async (want: { readonly agent?: string; readonly model?: string }, agents: readonly LeadChatChoiceAgent[]): Promise<LeadChatChoice> => {
  if (!agents.length) return { problem: 'No agent on this desk can start a chat now. Nothing was started.' }
  let named: readonly LeadChatChoiceAgent[] = agents
  if (want.agent !== undefined) {
    const exact = agents.filter(one => joined(one.name) === joined(want.agent!) || one.agent === want.agent)
    named = exact.length ? exact : agents.filter(one => calls(one.name, want.agent!))
    if (!named.length) return { unmatched: 'agent', problem: `Nothing was started: no agent that can start now is called that. Tell the person, and offer what there is: ${list(agents.map(one => one.name), 8)}.` }
  }
  const model = want.model
  if (model === undefined) return { agent: named[0]!.agent, agentName: named[0]!.name }
  const offered = await Promise.all(named.map(async one => ({ one, models: await one.models().catch(() => []) })))
  for (const exact of [true, false]) for (const { one, models } of offered) {
    // An agent lists its newest first, so the first that fits is the one a person means by a family's name.
    const fits = models.find(entry => exact ? [entry.name, entry.id].some(name => joined(name) === joined(model)) : says(entry.name, model) || says(entry.id, model))
    if (fits) return { agent: one.agent, agentName: one.name, model: fits.id, modelName: fits.name }
  }
  // "Use Codex" may arrive as a model: the person named an agent all the same.
  const agent = want.agent === undefined ? agents.find(one => calls(one.name, model)) : undefined
  if (agent) return { agent: agent.agent, agentName: agent.name }
  const known = offered.filter(({ models }) => models.length).map(({ one, models }) => `${one.name} (${list(models.map(entry => entry.name), 6)})`)
  return { unmatched: 'model', problem: `Nothing was started: no model that fits is offered here. Tell the person, and offer what there is: ${known.length ? list(known, 4) : 'the desk could not read any agent\'s models'}.` }
}
