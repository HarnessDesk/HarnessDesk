/**
 * Declared actions and the person's say over them.
 *
 * A plugin names the steps it can take that a person should decide on — archive a build, upload it for testing,
 * submit it for review, release it, post in public — as `actions` in its manifest. A tool says which action it
 * performs, and a plugin can ask about one in the middle of its own work (`ctx.consent`). Either way the host decides,
 * with the project's policy for that action: Off refuses, Observe runs it as a dry run, Ask puts the question to the
 * person and Act goes ahead. The modes are the Lead's own (`lead-autonomy.ts`) with Ask between Observe and Act.
 *
 * Everything here is read by the host and the renderer alike; nothing in it can widen what the host admits. A
 * declaration the host cannot read in full gives the plugin no actions at all, never a looser reading of it.
 */
import type { LeadAutonomyMode } from './lead-autonomy.js'
import { isObject, isString, literalUnion, ValidationError, type Validator } from './validate.js'

/** Off refuses, Observe runs a dry run, Ask asks the person, Act goes ahead. Ordered from least to most. */
export const CONSENT_MODES = ['off', 'observe', 'ask', 'act'] as const satisfies readonly (LeadAutonomyMode | 'ask')[]
export type ConsentMode = typeof CONSENT_MODES[number]
export const CONSENT_MODE_TITLES: Readonly<Record<ConsentMode, string>> = Object.freeze({
  off: 'Off', observe: 'Observe', ask: 'Ask', act: 'Act',
})

/** Who sees the result of an action: only the people the project already works with, or anyone. */
export const ACTION_AUDIENCES = ['private', 'public'] as const
export type ActionAudience = typeof ACTION_AUDIENCES[number]

export const PLUGIN_ACTION_LIMITS = Object.freeze({
  /** Actions one plugin may declare. */
  actions: 32,
  idChars: 64,
  sentenceChars: 200,
  /** One filled placeholder, and one detail's label and value. */
  placeholderChars: 80,
  detailLabelChars: 40,
  detailValueChars: 200,
  details: 12,
  /** How long an unanswered ask waits when the step names no deadline. */
  defaultWaitMs: 24 * 60 * 60 * 1000,
  /** The latest deadline a step may name. Later ones are held to this. */
  longestWaitMs: 14 * 24 * 60 * 60 * 1000,
})

/**
 * One step a plugin can take, as the host read it from the manifest the person agreed to. `defaultMode` and
 * `fromNowOn` are what the host allows, which can be less than the manifest asked for (`standingYesAllowed`).
 */
export interface PluginAction {
  readonly id: string
  /** What the person reads, with `{placeholders}` filled from the call: "Upload {build} of {app} for testing". */
  readonly sentence: string
  readonly undoable: boolean
  readonly audience: ActionAudience
  /** The mode until the person sets one for the project. */
  readonly defaultMode: ConsentMode
  /** Whether a lasting yes — Act in the table, or From now on on the question — may be given. */
  readonly fromNowOn: boolean
}

/**
 * An action as a manifest spells it. `audience` defaults to public, `default` to ask, `fromNowOn` to false. The host
 * reads it with `readPluginActions`, for an installed plugin and a built-in alike.
 */
export interface PluginActionDeclaration {
  readonly id: string
  readonly sentence: string
  readonly undoable: boolean
  readonly audience?: ActionAudience
  readonly default?: ConsentMode
  readonly fromNowOn?: boolean
}

/**
 * The rule for a lasting yes: the plugin must offer it, and the step must be one that can be undone or that only the
 * project's own people see. A step that is final and public — a release to everyone, a public post — is asked every
 * time, whatever its manifest says. `audience` absent is read as public.
 */
export const standingYesAllowed = (declared: { readonly fromNowOn?: unknown; readonly undoable: boolean; readonly audience?: ActionAudience }): boolean =>
  declared.fromNowOn === true && (declared.undoable || declared.audience === 'private')

/** Whether a mode may be chosen for an action. Act is a lasting yes; the others are always allowed. */
export const consentModeAllowed = (action: Pick<PluginAction, 'fromNowOn'>, mode: ConsentMode): boolean =>
  mode !== 'act' || action.fromNowOn

const ACTION_ID = /^[a-z][a-z0-9]*(?:[-.][a-z0-9]+)*$/
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/
const ACTION_KEYS = ['id', 'sentence', 'undoable', 'audience', 'default', 'fromNowOn'] as const

/**
 * The `actions` of a manifest, or the reason there are none. Anything the host cannot read in full — an unknown key,
 * a missing `undoable`, a duplicate id, one action too many — refuses the whole list: a plugin whose declaration was
 * misread gets no actions, so its tools that name one are asked about as unknown steps, every time.
 */
export const readPluginActions = (value: unknown): { readonly actions: readonly PluginAction[]; readonly problem?: string } => {
  if (value === undefined) return { actions: [] }
  const refuse = (problem: string) => ({ actions: [] as const, problem })
  if (!Array.isArray(value)) return refuse('actions must be a list')
  if (value.length > PLUGIN_ACTION_LIMITS.actions) return refuse(`a plugin may declare at most ${PLUGIN_ACTION_LIMITS.actions} actions`)
  const seen = new Set<string>()
  const actions: PluginAction[] = []
  for (const [index, raw] of value.entries()) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return refuse(`actions[${index}] must be an object`)
    const source = raw as Record<string, unknown>
    const unknown = Object.keys(source).find(key => !(ACTION_KEYS as readonly string[]).includes(key))
    if (unknown !== undefined) return refuse(`actions[${index}] has an unknown key ${JSON.stringify(unknown)}`)
    const id = source['id']
    if (typeof id !== 'string' || id.length > PLUGIN_ACTION_LIMITS.idChars || !ACTION_ID.test(id)) {
      return refuse(`actions[${index}].id must be lowercase words joined by - or .`)
    }
    if (seen.has(id)) return refuse(`actions[${index}].id ${JSON.stringify(id)} is declared twice`)
    seen.add(id)
    const sentence = source['sentence']
    if (typeof sentence !== 'string' || !sentence.trim() || sentence.length > PLUGIN_ACTION_LIMITS.sentenceChars || CONTROL.test(sentence)) {
      return refuse(`actions[${index}].sentence must be one line of at most ${PLUGIN_ACTION_LIMITS.sentenceChars} characters`)
    }
    if (typeof source['undoable'] !== 'boolean') return refuse(`actions[${index}].undoable must be true or false`)
    const audience = source['audience'] ?? 'public'
    if (!(ACTION_AUDIENCES as readonly unknown[]).includes(audience)) return refuse(`actions[${index}].audience must be private or public`)
    const declaredDefault = source['default'] ?? 'ask'
    if (!(CONSENT_MODES as readonly unknown[]).includes(declaredDefault)) return refuse(`actions[${index}].default must be off, observe, ask or act`)
    if (source['fromNowOn'] !== undefined && typeof source['fromNowOn'] !== 'boolean') return refuse(`actions[${index}].fromNowOn must be true or false`)
    const undoable = source['undoable']
    const fromNowOn = standingYesAllowed({ fromNowOn: source['fromNowOn'], undoable, audience: audience as ActionAudience })
    actions.push(Object.freeze({
      id,
      sentence: sentence.trim(),
      undoable,
      audience: audience as ActionAudience,
      // A default of Act is a lasting yes the person never gave: held to Ask where a lasting yes is not allowed.
      defaultMode: declaredDefault === 'act' && !fromNowOn ? 'ask' : declaredDefault as ConsentMode,
      fromNowOn,
    }))
  }
  return { actions: Object.freeze(actions) }
}

const oneLine = (text: string, limit: number): string => {
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()
  return flat.length > limit ? `${flat.slice(0, limit - 1).trimEnd()}…` : flat
}

const scalar = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : typeof value === 'boolean' ? String(value) : undefined

/**
 * The sentence the person reads: each `{name}` filled from the call's values, on one line. A value the call did not
 * give stays visibly unfilled (‹name›) rather than reading as something it is not.
 */
export const fillActionSentence = (template: string, values: unknown): string => {
  const source = typeof values === 'object' && values !== null && !Array.isArray(values) ? values as Record<string, unknown> : {}
  const filled = template.replace(PLACEHOLDER, (_, name: string) => {
    const value = Object.hasOwn(source, name) ? scalar(source[name]) : undefined
    return value === undefined || !value.trim() ? `‹${name}›` : oneLine(value, PLUGIN_ACTION_LIMITS.placeholderChars)
  })
  return oneLine(filled, PLUGIN_ACTION_LIMITS.sentenceChars + PLUGIN_ACTION_LIMITS.placeholderChars)
}

/** The sentence with its placeholders named rather than filled, for a row that stands for every call: "Upload build of app for testing". */
export const actionLabel = (template: string): string =>
  oneLine(template.replace(PLACEHOLDER, (_, name: string) => name.replace(/_/g, ' ')), PLUGIN_ACTION_LIMITS.sentenceChars)

/** One fact shown under the sentence. */
export interface ConsentDetail { readonly label: string; readonly value: string }

/**
 * The details a step shows, from what the plugin or the call handed over: scalar values only, each on one line and
 * cut to length, at most `details` of them, in the order given.
 */
export const consentDetails = (values: unknown): readonly ConsentDetail[] => {
  if (typeof values !== 'object' || values === null || Array.isArray(values)) return []
  const out: ConsentDetail[] = []
  for (const [key, raw] of Object.entries(values as Record<string, unknown>)) {
    if (out.length >= PLUGIN_ACTION_LIMITS.details) break
    const value = scalar(raw)
    if (value === undefined || !value.trim()) continue
    const label = oneLine(key.replace(/[_-]+/g, ' '), PLUGIN_ACTION_LIMITS.detailLabelChars)
    if (!label) continue
    out.push({ label: label[0]!.toUpperCase() + label.slice(1), value: oneLine(value, PLUGIN_ACTION_LIMITS.detailValueChars) })
  }
  return out
}

/**
 * When an ask stops waiting: the step's own deadline, held to `longestWaitMs`, or `defaultWaitMs` when it names none.
 * A deadline that is not a time (an epoch in milliseconds or an ISO string) or has already passed answers null: the
 * caller reads that as no, because the step's own time is up.
 */
export const consentDeadline = (deadline: unknown, now: number): number | null => {
  if (deadline === undefined || deadline === null) return now + PLUGIN_ACTION_LIMITS.defaultWaitMs
  const at = typeof deadline === 'number' ? deadline : typeof deadline === 'string' ? Date.parse(deadline) : Number.NaN
  if (!Number.isFinite(at) || at <= now) return null
  return Math.min(at, now + PLUGIN_ACTION_LIMITS.longestWaitMs)
}

// ------------------------------------------------------------------- policy on the wire

/** One row of a project's table: an action an installed plugin declares, and the mode in force for it there. */
export interface ConsentPolicyRow {
  readonly plugin: string
  readonly pluginName: string
  readonly action: PluginAction
  readonly mode: ConsentMode
  /** True when the person chose the mode for this project; false while the plugin's default applies. */
  readonly chosen: boolean
  /** A mode the Lead proposed and the person has not answered. It changes nothing until they apply it. */
  readonly proposed?: ConsentMode
}

export interface ConsentPolicyView {
  readonly project: string
  readonly rows: readonly ConsentPolicyRow[]
}

export interface ConsentPolicyRead { readonly project: string }
/** The person's choice for one row. `mode: null` hands the row back to the plugin's default. */
export interface ConsentPolicySet { readonly project: string; readonly plugin: string; readonly action: string; readonly mode: ConsentMode | null }
/** The Lead's proposal for one row. It changes nothing: the row shows it, and only the person's Apply sets it. */
export interface ConsentPolicyPropose { readonly project: string; readonly plugin: string; readonly action: string; readonly mode: ConsentMode }
/** The person's No to a proposed mode. */
export interface ConsentPolicyDecline { readonly project: string; readonly plugin: string; readonly action: string }
export interface ConsentProposeResult {
  readonly outcome: 'created' | 'same' | 'refused'
  readonly reason?: 'unknown' | 'not-allowed'
  /** The one sentence the Lead relays. */
  readonly note: string
}

// ------------------------------------------------------------------- the record

/** Who settled a step: the person, the project's policy, or nobody before the deadline. */
export type ConsentAnsweredBy = 'person' | 'policy' | 'deadline' | 'host'

/** One answer, kept by the host: what was asked, in which mode, and what came of it. */
export interface ConsentRecordEntry {
  readonly at: number
  readonly project: string | null
  readonly plugin: string
  /** Null for a tool that asks before every call without naming an action. */
  readonly action: string | null
  readonly sentence: string
  readonly details: readonly ConsentDetail[]
  readonly mode: ConsentMode
  readonly answer: 'yes' | 'no' | 'observe'
  readonly by: ConsentAnsweredBy
  /** The person's yes set the row to Act for this project. */
  readonly fromNowOn?: true
  readonly reason?: string
  readonly deadlineAt?: number
  readonly runtime?: string
  readonly sessionId?: string
}

// ------------------------------------------------------------------- validators

const fail = (path: string, message: string): never => { throw new ValidationError(path, message) }
const at = (path: string, key: string) => path ? `${path}.${key}` : key
const only = (allowed: readonly string[]): Validator<Record<string, unknown>> => (value, path = '') => {
  const source = isObject(value, path)
  for (const key of Object.keys(source)) if (!allowed.includes(key)) fail(path, `unexpected field ${key}`)
  return source
}
const project: Validator<string> = (value, path = '') => {
  const out = isString(value, path)
  return out.length > 0 && out.length <= 4096 ? out : fail(path, 'expected a project folder')
}
const pluginId: Validator<string> = (value, path = '') => {
  const out = isString(value, path)
  return /^[a-z0-9][a-z0-9-]{0,62}$/.test(out) ? out : fail(path, 'expected a plugin id')
}
const actionId: Validator<string> = (value, path = '') => {
  const out = isString(value, path)
  return out.length <= PLUGIN_ACTION_LIMITS.idChars && ACTION_ID.test(out) ? out : fail(path, 'expected an action id')
}
const mode = literalUnion(...CONSENT_MODES)

export const parseConsentPolicyRead: Validator<ConsentPolicyRead> = (value, path = '') => {
  const source = only(['project'])(value, path)
  return { project: project(source['project'], at(path, 'project')) }
}
export const parseConsentPolicySet: Validator<ConsentPolicySet> = (value, path = '') => {
  const source = only(['project', 'plugin', 'action', 'mode'])(value, path)
  return {
    project: project(source['project'], at(path, 'project')),
    plugin: pluginId(source['plugin'], at(path, 'plugin')),
    action: actionId(source['action'], at(path, 'action')),
    mode: source['mode'] === null ? null : mode(source['mode'], at(path, 'mode')),
  }
}
export const parseConsentPolicyPropose: Validator<ConsentPolicyPropose> = (value, path = '') => {
  const source = only(['project', 'plugin', 'action', 'mode'])(value, path)
  return {
    project: project(source['project'], at(path, 'project')),
    plugin: pluginId(source['plugin'], at(path, 'plugin')),
    action: actionId(source['action'], at(path, 'action')),
    mode: mode(source['mode'], at(path, 'mode')),
  }
}
export const parseConsentPolicyDecline: Validator<ConsentPolicyDecline> = (value, path = '') => {
  const source = only(['project', 'plugin', 'action'])(value, path)
  return {
    project: project(source['project'], at(path, 'project')),
    plugin: pluginId(source['plugin'], at(path, 'plugin')),
    action: actionId(source['action'], at(path, 'action')),
  }
}
