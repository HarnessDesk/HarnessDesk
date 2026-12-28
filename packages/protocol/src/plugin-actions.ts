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
import type { LeadDeviceRef } from './lead-presence.js'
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
  /** An action name a plugin uses without declaring it: longer is refused, never shown. */
  namedChars: 80,
  /**
   * The most a step's arguments may come to, as JSON in UTF-8, for the person to be shown all of them: the card cuts a
   * long value short and opens the rest on request, and a step larger than this is refused rather than shown in part.
   */
  shownBytes: 64 * 1024,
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

/**
 * Whether a mode may be chosen for an action. Act is a lasting yes, allowed only where `fromNowOn` is. Observe leaves
 * the step to the plugin's own dry run, which the host cannot check, so it is not offered for a step that cannot be
 * undone. Off and Ask are always allowed.
 */
export const consentModeAllowed = (action: Pick<PluginAction, 'fromNowOn' | 'undoable'>, mode: ConsentMode): boolean =>
  mode === 'act' ? action.fromNowOn : mode === 'observe' ? action.undoable : true

/** Why a mode is not offered for an action, said where it is refused; null where it is allowed. */
export const consentModeRefusal = (action: Pick<PluginAction, 'fromNowOn' | 'undoable'>, mode: ConsentMode): string | null =>
  consentModeAllowed(action, mode) ? null
    : mode === 'act' ? 'Its plugin allows no lasting yes for it, so it is asked about every time.'
      : 'It cannot be undone, and a dry run is left to the plugin, so it is not offered.'

const ACTION_ID = /^[a-z][a-z0-9]*(?:[-.][a-z0-9]+)*$/
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g
/**
 * Characters a sentence may not carry: controls and line breaks, and the invisible ones that change how text reads
 * without showing — zero-width marks and joiners, bidirectional embeddings, overrides and isolates, and the BOM.
 */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/
/**
 * One character that shows nothing where text is drawn: a control, a line break, what Unicode says a display may leave
 * out — the marks above, soft hyphens, fillers, tag characters and variation selectors — and the few others a font
 * leaves blank. The mark that asks for an emoji's own colours is left alone straight after a pictograph, and between a
 * digit and its keycap: there it changes a look. After anything else, a plain digit among them, it is only hidden.
 */
const UNSEEN = String.raw`[\p{Cc}\u2028\u2029\ufff9-\ufffc\u{13430}-\u{1343f}\u{16fe4}\u{1d159}]|(?<!\p{Extended_Pictographic}|[0-9#*](?=\ufe0f\u20e3))\ufe0f|(?!\ufe0f)\p{Default_Ignorable_Code_Point}`
const CONTROLS = new RegExp(`(?:${UNSEEN})+`, 'gu')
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
      // A default of Act is a lasting yes the person never gave: held to Ask where a lasting yes is not allowed. A
      // default of Observe leaves the step to the plugin's own dry run, which the host cannot check: held to Ask for a
      // step that cannot be undone.
      defaultMode: (declaredDefault === 'act' && !fromNowOn) || (declaredDefault === 'observe' && !undoable) ? 'ask' : declaredDefault as ConsentMode,
      fromNowOn,
    }))
  }
  return { actions: Object.freeze(actions) }
}

/**
 * A step of a package being reviewed, with how it will really start on this desk once it is installed. A choice the
 * person made for a step is kept by the plugin's id, also after an uninstall, so a step whose default is to ask can
 * start by itself, and one that would go ahead can be off. The host works it out (`ConsentPolicy.review`).
 */
export interface PluginReviewStep {
  readonly action: PluginAction
  /** How it starts in a project where the person chose nothing for it. */
  readonly mode: ConsentMode
  /** The projects where a choice the person made decides otherwise, or decides otherwise than it does for the installed copy. */
  readonly chosen: readonly PluginReviewStepChoice[]
}

export interface PluginReviewStepChoice {
  /** The project's folder. */
  readonly project: string
  /** The mode in force there with this package. */
  readonly mode: ConsentMode
  /** The mode in force there now, for a plugin that is installed. */
  readonly was?: ConsentMode
  /** The person's choice, where it does not hold for this package and the step is asked about: an Act given to another copy, or a mode no longer offered. */
  readonly lapsed?: ConsentMode
  /** An Act the host cannot be sure of before the plugin runs, such as one given to a plugin in a folder, whose code can change in place. If the step's tools did, it is asked about. */
  readonly unsure?: true
}

/** A character that does not show, as its escape: `\u202e`, or `\u{e0041}` past the first plane. */
const escaped = (char: string): string => {
  const code = char.codePointAt(0)!.toString(16)
  return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, '0')}`
}

/**
 * A value exactly as it runs, with nothing in it hidden: each invisible character — a control, a zero-width mark, a
 * bidirectional override — written out as its escape (`\u202e`), and line breaks and tabs kept as they are.
 */
export const visibleText = (text: string): string =>
  text.replace(CONTROLS, run => [...run].map(char => char === '\n' || char === '\t' ? char : escaped(char)).join(''))

/** `CONTROLS`, and every kind of space. */
const BLANKS = new RegExp(String.raw`(?:[\s\u2800]|${UNSEEN})+`, 'gu')
/** As many characters that draw nothing as are written out one by one; a longer run is counted instead. */
const BLANKS_SHOWN = 8

/**
 * A value as `visibleText` shows it, but on one line and with no gap to hide behind: a line break is written `\n`, a tab
 * `\t`, and a long run of characters that draw nothing says how many they are. For text a page wrote, which would
 * otherwise push its own end out of the person's sight.
 */
export const visibleLine = (text: string): string =>
  text.replace(BLANKS, (run) => {
    const chars = [...run]
    if (chars.length > BLANKS_SHOWN) return ` ⟨${chars.length} blank characters⟩ `
    return chars.map(char => char === ' ' ? char : char === '\n' ? '\\n' : char === '\t' ? '\\t' : escaped(char)).join('')
  })

/** A step's sentence before it is agreed to: its placeholders named as `actionLabel` names them, whole, and every character of it shown. */
export const visibleStepLine = (sentence: string): string =>
  visibleLine(sentence.replace(PLACEHOLDER, (_, name: string) => name.replace(/_/g, ' ')))

/** Text on one line, with nothing invisible in it; cut to `limit`, saying how much was cut. */
const oneLine = (text: string, limit: number): string => {
  const flat = text.replace(CONTROLS, ' ').replace(/\s+/g, ' ').trim()
  if (flat.length <= limit) return flat
  const more = (count: number): string => ` (+${count} more characters)`
  const head = flat.slice(0, Math.max(1, limit - 1 - more(flat.length).length)).trimEnd()
  return `${head}…${more(flat.length - head.length)}`
}

const scalar = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : typeof value === 'boolean' ? String(value) : undefined

/** Any value as the person reads it: a scalar as itself, anything else as compact JSON. Undefined only for what JSON cannot say. */
const shown = (value: unknown): string | undefined => {
  const plain = scalar(value)
  if (plain !== undefined) return plain
  try {
    return JSON.stringify(value) ?? undefined
  } catch {
    return '[a value that cannot be shown]'
  }
}

/** The placeholders a sentence names, in the order it names them, each once. */
export const actionPlaceholders = (template: string): readonly string[] =>
  [...new Set([...template.matchAll(PLACEHOLDER)].map(match => match[1]!))]

/**
 * One piece of a step's sentence: the plugin's own words, or a value filled in from the call — the agent's arguments,
 * or what the plugin handed over — which a card shows as a value rather than as part of the sentence. A placeholder the
 * call did not fill is a value too, shown as ‹name›.
 */
export type ActionSentencePart =
  | { readonly text: string }
  | { readonly name: string; readonly value: string; readonly missing?: true }

/** The sentence as pieces: the template's words, and each `{name}` filled from the call's values. */
export const fillActionSentenceParts = (template: string, values: unknown): readonly ActionSentencePart[] => {
  const source = typeof values === 'object' && values !== null && !Array.isArray(values) ? values as Record<string, unknown> : {}
  const parts: ActionSentencePart[] = []
  let at = 0
  // The plugin's words keep their own spacing, flattened to one line; only the whole sentence is trimmed.
  const words = (text: string): string => text.replace(CONTROLS, ' ').replace(/\s+/g, ' ')
  for (const match of template.matchAll(PLACEHOLDER)) {
    if (match.index > at) parts.push({ text: words(template.slice(at, match.index)) })
    const name = match[1]!
    const value = Object.hasOwn(source, name) ? shown(source[name]) : undefined
    parts.push(value === undefined || !value.trim()
      ? { name, value: `‹${name}›`, missing: true }
      : { name, value: oneLine(value, PLUGIN_ACTION_LIMITS.placeholderChars) })
    at = match.index + match[0].length
  }
  if (at < template.length) parts.push({ text: words(template.slice(at)) })
  return parts.filter(part => !('text' in part) || part.text !== '')
}

/**
 * The sentence as one line of text, for every surface that has no other way to mark a value: each filled value in
 * quotation marks (any it carries itself are made plain), an unfilled one as ‹name›.
 */
export const actionSentenceText = (parts: readonly ActionSentencePart[]): string =>
  oneLine(parts.map(part => 'text' in part ? part.text : part.missing ? part.value : `“${part.value.replace(/[“”]/g, '"')}”`).join(''),
    PLUGIN_ACTION_LIMITS.sentenceChars + PLUGIN_ACTION_LIMITS.placeholderChars * 2)

/**
 * The sentence the person reads: each `{name}` filled from the call's values, on one line, values in quotation marks.
 * A value the call did not give stays visibly unfilled (‹name›) rather than reading as something it is not.
 */
export const fillActionSentence = (template: string, values: unknown): string =>
  actionSentenceText(fillActionSentenceParts(template, values))

/** The sentence with its placeholders named rather than filled, for a row that stands for every call: "Upload build of app for testing". */
export const actionLabel = (template: string): string =>
  oneLine(template.replace(PLACEHOLDER, (_, name: string) => name.replace(/_/g, ' ')), PLUGIN_ACTION_LIMITS.sentenceChars)

/**
 * One fact shown under the sentence. `key` is the argument's own name, unique within a step, so two names that read
 * alike (`build_id`, `build-id`) are still two facts; `label` is how it reads. `full` is there when `value` is not the
 * whole of it — cut short, or made to fit on one line — and is every character of it, nothing invisible left hidden.
 */
export interface ConsentDetail { readonly key: string; readonly label: string; readonly value: string; readonly full?: string }

/** A value as a fact: a scalar as itself, anything else as compact JSON, on one line and cut to length, with the whole of it beside. */
const factValue = (raw: unknown): { readonly value: string; readonly full?: string } => {
  const value = shown(raw)
  if (value === undefined) return { value: '(no value)' }
  if (!value.trim()) return { value: JSON.stringify(value) }
  const line = oneLine(value, PLUGIN_ACTION_LIMITS.detailValueChars)
  return line === value ? { value: line } : { value: line, full: visibleText(value) }
}

/**
 * The details a step shows, from what the plugin or the call handed over: every value, a scalar as itself and anything
 * nested as compact JSON, each on one line and cut to length. The names in `order` come first, in that order — the
 * sentence's placeholders, then the parameters the tool declares — and any others after them, sorted, so the agent's
 * own key order never decides what reads first. Past `details`, the last fact says how many more there are and shows
 * them, rather than any being left off.
 */
export const consentDetails = (values: unknown, order: readonly string[] = []): readonly ConsentDetail[] => {
  if (typeof values !== 'object' || values === null || Array.isArray(values)) {
    return values === undefined || values === null ? [] : [{ key: '', label: 'Value', ...factValue(values) }]
  }
  const source = values as Record<string, unknown>
  const present = Object.keys(source)
  const first = [...new Set(order)].filter(key => Object.hasOwn(source, key))
  const named = new Set(first)
  const keys = [...first, ...present.filter(key => !named.has(key)).sort()]
  const room = keys.length > PLUGIN_ACTION_LIMITS.details ? PLUGIN_ACTION_LIMITS.details - 1 : keys.length
  const labels = new Set<string>()
  const out: ConsentDetail[] = []
  for (const key of keys.slice(0, room)) {
    const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ')
      .replace(/\s[A-Z][a-z]+\b/g, word => word.toLowerCase())
    const plain = oneLine(words, PLUGIN_ACTION_LIMITS.detailLabelChars)
    let label = plain ? plain[0]!.toUpperCase() + plain.slice(1) : oneLine(JSON.stringify(key), PLUGIN_ACTION_LIMITS.detailLabelChars)
    // Two names that read the same are told apart by their own spelling, and failing that by their place.
    if (labels.has(label)) label = oneLine(JSON.stringify(key), PLUGIN_ACTION_LIMITS.detailLabelChars)
    if (labels.has(label)) label = `${label} (${out.length + 1})`
    labels.add(label)
    out.push({ key, label, ...factValue(source[key]) })
  }
  const rest = keys.slice(room)
  if (rest.length > 0) {
    out.push({
      key: '',
      label: `+${rest.length} more`,
      ...factValue(Object.fromEntries(rest.map(key => [key, source[key]]))),
    })
  }
  return out
}

/**
 * How many bytes a step's arguments come to as JSON, the measure `shownBytes` is held to. Anything JSON cannot say
 * counts as more than any limit.
 */
export const consentShownBytes = (values: unknown): number => {
  try {
    const json = JSON.stringify(values ?? null)
    return json === undefined ? 0 : new TextEncoder().encode(json).length
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

/** The refusal for a step whose arguments are too large to show the person in full, or null when they fit. */
export const consentTooLarge = (values: unknown): string | null => {
  const bytes = consentShownBytes(values)
  return bytes <= PLUGIN_ACTION_LIMITS.shownBytes ? null
    : `Refused: this step’s values are too large to show the person in full (${Number.isFinite(bytes) ? `${Math.ceil(bytes / 1024)} KB` : 'not readable'}; at most ${PLUGIN_ACTION_LIMITS.shownBytes / 1024} KB), so it was not asked and not done.`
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
  /** When the person chose the current Act, when the saved row has a date. */
  readonly standingAt?: number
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
  /** `unreadable`: the project's table could not be read, and only the person's own choice of a row starts a new one. */
  readonly reason?: 'unknown' | 'not-allowed' | 'unreadable'
  /** The one sentence the Lead relays. */
  readonly note: string
}

// ------------------------------------------------------------------- the record

/** Who settled a step: the person, the project's policy, or nobody before the deadline. */
export type ConsentAnsweredBy = 'person' | 'policy' | 'deadline' | 'host'

/** One answer, kept by the host: what was asked, in which mode, and what came of it. */
export interface ConsentRecordEntry {
  readonly device?: LeadDeviceRef
  readonly flow?: { readonly run: string; readonly operation: string; readonly consentId: string; readonly targetOperation: string; readonly binding: string }
  readonly at: number
  readonly project: string | null
  readonly plugin: string
  /** The plugin providing the tool when a hook asked for this decision. */
  readonly toolPlugin?: string
  /** The plugin that called this one's tool, when another plugin did (`plugin-calls.ts`). */
  readonly callingPlugin?: string
  /** Null for a tool that asks before every call without naming an action. */
  readonly action: string | null
  readonly sentence: string
  readonly details: readonly ConsentDetail[]
  readonly mode: ConsentMode
  /**
   * What came of the ask: a yes, a no, a dry run — or `withdrawn` when the call that asked was gone (cancelled,
   * interrupted, timed out, its turn over) before an answer it could act on. `spent` is not an answer but the line
   * that says where a plugin used the yes it was given (`ctx.consent.use`).
   */
  readonly answer: 'yes' | 'no' | 'observe' | 'withdrawn' | 'spent'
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

/** One host-owned card. The target input is the complete value the job would receive. */
export interface PendingConsentView {
  /** Owning Team, only while the host can match this request to a live Flow step. */
  readonly team?: string
  readonly id: string
  readonly revision: number
  readonly run: string
  readonly card: number
  readonly role: string
  readonly target: string
  readonly job: string
  readonly input: import('./flow-steps.js').FlowJson
  readonly plugin: string
  readonly pluginName: string
  readonly action: string
  readonly sentence: string
  readonly parts: readonly ActionSentencePart[]
  readonly details: readonly ConsentDetail[]
  readonly undoable: boolean
  readonly fromNowOn: boolean
  readonly createdAt: number
  readonly deadlineAt: number
}
export interface PendingConsentAnswer {
  /** Attached only by the paired link after validating the choice. */
  readonly device?: LeadDeviceRef
  readonly id: string
  readonly expectedRevision: number
  readonly answer: 'allow' | 'refuse'
  readonly fromNowOn?: boolean
}

export const parsePendingConsentRead: Validator<{ readonly run?: string }> = (value, path = '') => {
  const source = only(['run'])(value, path)
  if (source['run'] === undefined) return {}
  const run = isString(source['run'], path)
  return run.trim() && run.length <= 256 ? { run } : fail(path, 'expected a run id')
}
export const parsePendingConsentAnswer: Validator<PendingConsentAnswer> = (value, path = '') => {
  const source = only(['id', 'expectedRevision', 'answer', 'fromNowOn'])(value, path)
  const id = isString(source['id'], path)
  const expectedRevision = source['expectedRevision']
  const answer = literalUnion('allow', 'refuse')(source['answer'], path)
  const standing = source['fromNowOn']
  if (!/^[a-f0-9]{64}$/.test(id) || typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
    return fail(path, 'expected a request id and revision')
  }
  if (standing !== undefined && (typeof standing !== 'boolean' || (standing && answer !== 'allow'))) return fail(path, 'invalid standing choice')
  return { id, expectedRevision, answer, ...(standing ? { fromNowOn: true } : {}) }
}
