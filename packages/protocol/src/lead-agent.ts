/**
 * What runs the Lead: a signed-in agent on this desk, or a model key.
 *
 * Every fact here is the host's. The choice is the person's alone: the Lead has no tool that reads or changes it, and
 * a phone may only read it.
 */
import type { LeadAgentProblem } from './lead.js'
import { isBoolean, isObject, isString, ValidationError, type Validator } from './validate.js'

/** `auto`: the key when one is stored, a signed-in agent otherwise. `agent` is the runtime's own id. */
export type LeadBrainUse = { readonly kind: 'auto' } | { readonly kind: 'key' } | { readonly kind: 'agent'; readonly agent: string; readonly model?: string }
/**
 * What happens when that agent has no allowance left. `auto`: another vendor's agent that can take over does, else the
 * Lead waits. `wait`: it waits for the one the person chose. `agent`: only the named one takes over.
 */
export type LeadBrainNext = { readonly kind: 'auto' } | { readonly kind: 'wait' } | { readonly kind: 'agent'; readonly agent: string }
/**
 * Whether an agent may work for the Lead, and as the Lead, while nobody is there. `off` until the person switches it
 * on for that agent; `never` where the desk does not offer it.
 */
export type LeadAgentAway = 'on' | 'off' | 'never'
/** One agent on this desk. All accounts of one agent are one entry; one of the same brand that was added by itself is another. */
export interface LeadAgentChoice {
  readonly id: string
  readonly name: string
  /** Whether it can run the Lead: only an agent that can be held to managing may. Every other one works for it. Left
   * out while the agent has not started yet, so nobody knows. */
  readonly manages?: boolean
  readonly away: LeadAgentAway
  /** The person has answered whether it may work while nobody is there, either way: the question is not asked again. */
  readonly asked?: true
  /** Of the same maker as an entry that comes before it, so it is never the one that takes over. It can still be chosen. */
  readonly same?: true
  readonly problem?: LeadAgentProblem
  /** With `limit`: when it has room again, epoch ms, when known. */
  readonly retryAt?: number
}
export interface LeadAgentView {
  readonly version: 1
  readonly use: LeadBrainUse
  readonly next: LeadBrainNext
  /** What a request sent now would go to. */
  readonly runs: 'agent' | 'key'
  readonly keyStored: boolean
  /** The stored key cannot be read on this computer. Said whatever runs the Lead: on an agent its status says nothing of the key. */
  readonly keyUnreadable?: boolean
  /** The agent that answers now, or would; null when none can. */
  readonly current: string | null
  /** The model it answers with, as the agent names it to people; null while nobody knows. */
  readonly model: string | null
  readonly agents: readonly LeadAgentChoice[]
}
/** At least one of the two. */
export interface LeadAgentChoose { readonly use?: LeadBrainUse; readonly next?: LeadBrainNext }
export interface LeadAgentAwaySet { readonly agent: string; readonly on: boolean }

const at = (path: string, name: string): string => path ? `${path}.${name}` : name
const only = (value: unknown, path: string, names: readonly string[]): Record<string, unknown> => {
  const source = isObject(value, path), extra = Object.keys(source).find(name => !names.includes(name))
  if (extra !== undefined) throw new ValidationError(at(path, extra), 'unknown field')
  return source
}
const matching = (pattern: RegExp, expected: string): Validator<string> => (value, path = '') => {
  const text = isString(value, path)
  if (!pattern.test(text)) throw new ValidationError(path, `expected ${expected}`)
  return text
}
const agentId = matching(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, 'an agent id'), modelId = matching(/^[^\u0000-\u001f\u007f]{1,200}$/, 'a model id')
export const parseLeadBrainUse: Validator<LeadBrainUse> = (value, path = '') => {
  const kind = isObject(value, path)['kind']
  if (kind === 'auto' || kind === 'key') { only(value, path, ['kind']); return { kind } }
  if (kind !== 'agent') throw new ValidationError(at(path, 'kind'), 'expected auto, key or agent')
  const source = only(value, path, ['kind', 'agent', 'model'])
  return { kind, agent: agentId(source['agent'], at(path, 'agent')), ...(source['model'] === undefined ? {} : { model: modelId(source['model'], at(path, 'model')) }) }
}
export const parseLeadBrainNext: Validator<LeadBrainNext> = (value, path = '') => {
  const kind = isObject(value, path)['kind']
  if (kind === 'auto' || kind === 'wait') { only(value, path, ['kind']); return { kind } }
  if (kind !== 'agent') throw new ValidationError(at(path, 'kind'), 'expected auto, wait or agent')
  return { kind, agent: agentId(only(value, path, ['kind', 'agent'])['agent'], at(path, 'agent')) }
}
export const parseLeadAgentChoose: Validator<LeadAgentChoose> = (value, path = '') => {
  const { use, next } = only(value, path, ['use', 'next'])
  if (use === undefined && next === undefined) throw new ValidationError(path, 'expected use or next')
  return { ...(use === undefined ? {} : { use: parseLeadBrainUse(use, at(path, 'use')) }), ...(next === undefined ? {} : { next: parseLeadBrainNext(next, at(path, 'next')) }) }
}
export const parseLeadAgentAwaySet: Validator<LeadAgentAwaySet> = (value, path = '') => {
  const source = only(value, path, ['agent', 'on'])
  return { agent: agentId(source['agent'], at(path, 'agent')), on: isBoolean(source['on'], at(path, 'on')) }
}
/** What the desk stores: the person's choices, the agents they let work while they are away, and the ones they were asked about. */
export interface LeadAgentFile { readonly version: 1; readonly use: LeadBrainUse; readonly next: LeadBrainNext; readonly away: readonly string[]; readonly asked: readonly string[] }
const agentList = (value: unknown, path: string): readonly string[] => {
  if (!Array.isArray(value) || value.length > 64) throw new ValidationError(path, 'expected a list of agents')
  return [...new Set(value.map((one, index) => agentId(one, `${path}.${index}`)))]
}
export const parseLeadAgentFile: Validator<LeadAgentFile> = (value, path = '') => {
  const source = only(value, path, ['version', 'use', 'next', 'away', 'asked'])
  if (source['version'] !== 1) throw new ValidationError(at(path, 'version'), 'expected 1')
  return { version: 1, use: parseLeadBrainUse(source['use'], at(path, 'use')), next: source['next'] === undefined ? { kind: 'auto' } : parseLeadBrainNext(source['next'], at(path, 'next')),
    away: agentList(source['away'], at(path, 'away')), asked: source['asked'] === undefined ? [] : agentList(source['asked'], at(path, 'asked')) }
}
