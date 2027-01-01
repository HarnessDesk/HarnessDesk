import { createHash, createHmac, randomBytes } from 'node:crypto'

import {
  brandKeyField, DEFAULT_FLOW_BUDGET, PHONE_FLOW_GOAL_CHARS, supportsWriteReviewCheck, wireCodeOf, withWriteReviewCheck, writeReviewCheckOf,
  type FlowEntry, type FlowExecution, type FlowPolicy, type FlowPreview, type FlowStartedBy,
  type PhoneAgentLabel, type PhoneFlowChoice, type PhoneFlowPreview, type PhoneFlowPreviewResult, type PhoneFlowSeat, type PhoneFlowsResult,
  type PhoneStartReceipt, type PhoneStartRefusal, type PhoneStartRefused,
} from '@harnessdesk/protocol'

import { leadDataContainsCredential } from '@harnessdesk/lead'
import { projectCheckCommand } from './authoring/project-check.js'
import { checksBeforeAnyWriter, writerRole } from './flow-handed.js'
import { serializeFlowPolicy } from './flow-policy.js'
import { CHANGED_CHECKOUT } from './flow-preview.js'
import { phoneStartStands, type DeviceDoor } from './flows.js'
import { scrub, scrubStrict, scrubTextStrict, tidyText } from './phone-redact.js'
import { PHONE_KEY_TTL_MS, PHONE_STARTS_OFF, type PhoneKeyRecord, type PhoneStartClaim, type PhoneStarts, type PhoneStartTicket } from './phone-starts.js'

/**
 * The phone's door to a saved Flow: list the Flows a phone can start in a
 * project, say what starting one would do, start it once, and answer what
 * became of a key.
 *
 * It is a door of its own. A start made here is stamped `via: 'phone'` with
 * the paired device the link proved, and counted on the phone door's own day;
 * it never passes through the MCP door or its counter. Like that door it
 * never raises a ceiling: attended work only, a new Team only, and only the
 * text a catalogue holds, read by the host. A phone names a Flow by its id
 * and sends a goal; source, seats, ceilings, commands and evidence are not
 * wire params at all.
 *
 * One request is one Run. The phone makes a key per draft; the desk holds the
 * preview's token under the device and that key, admits the key once
 * (`PhoneStarts.claim`), and answers every later call with the first answer.
 *
 * An assistant connected through the account starts a Flow by the same rules, through a door of its own (`via`): its
 * own stamp, its own permission and the assistants' one count (`AssistantStarts`). It is sent less of what the door
 * answers (`assistant-device.ts`), which is not decided here. What is: the word it knows a saved Flow by, since a
 * Flow's id is its file's name and that name is not one of the words an assistant is told.
 *
 * A paired browser starts one as a phone does, with a stamp of its own. What lets it is Start work on its own row, not
 * the phones' switch, and its starts are part of the phones' daily count (`browserStarts`).
 */

/** What a door starts by: whether this device may, how many starts are left, and what became of each request it sent. */
export interface FlowDoorStarts extends Pick<PhoneStarts, 'record' | 'claimStop' | 'stopped'> {
  enabled(device: string): Promise<boolean>
  view(): Promise<{ readonly remaining: number }>
  claim(device: string, key: string, flow: string): Promise<PhoneStartClaim>
  settle(device: string, key: string, outcome: { readonly id: string; readonly run: string } | { readonly problem: string; readonly code: PhoneStartRefusal }, refund?: PhoneStartTicket | 'claimed'): Promise<PhoneKeyRecord | null>
}

/** The paired device a call came from, as the link proved it: the device's own id and the name it is called. */
export interface PhoneCallerDevice { readonly id: string; readonly name: string }

export interface PhoneFlowDoorPorts {
  /** Whose door this is: what each start made here is stamped with. A phone's when it is not said. */
  readonly via?: DeviceDoor
  readonly starts: FlowDoorStarts
  readonly now: () => number
  readonly deskName: () => string
  /**
   * The project's catalogue from one read: for each id the entry that wins, with its own saved text (null where it
   * has none that can run). Entry and text come together, so the entry that is judged is the entry whose text starts.
   */
  readonly catalog: (root: string) => Promise<readonly { readonly entry: FlowEntry; readonly source: string | null }[]>
  /** `flow/preview`, for attended work with no seat choices: spends nothing. */
  readonly preview: (root: string, source: string, vars: Readonly<Record<string, string>>) => Promise<FlowPreview>
  /** `flow/start-goal` with the token the preview minted, stamped with the phone's origin by the host. */
  readonly start: (request: { readonly root: string; readonly source: string; readonly token: string; readonly sentence: string; readonly vars: Readonly<Record<string, string>> }, startedBy: FlowStartedBy, pairing: number | null) => Promise<FlowExecution>
  /**
   * The Run a device's key started, found by the stamp the host wrote on it; null when there is none. `goal` is empty
   * for a Run journaled before its Team was made, and `running` says whether the desk may still make it.
   */
  readonly runOfRequest: (device: string, key: string, since: number) => { readonly id: string; readonly goal: string; readonly running: boolean } | null
  /** Whether this device is still paired here and may still run things. Asked again right before a start begins. */
  readonly paired: (device: string) => boolean
  /** Whether the desk's connections to paired devices are up. They close first when it quits, or Mobile is turned off. */
  readonly connected: () => boolean
  /** Which pairing a start came under, taken as it comes in: a device removed and paired again is another one. */
  readonly pairing?: (device: string) => number | null
  /** The agent a runtime is, whatever the person called its account. */
  readonly agentName?: (runtime: string) => string
  /** The agent's mark, a brand key; null when it has none. */
  readonly brand?: (runtime: string) => string | null
}

/** A preview the desk holds for a phone's draft. In memory only: its token does not outlive the desk either. */
interface HeldPreview {
  readonly root: string
  readonly project: string
  /** The Flow as the device named it, and as the catalogue does. */
  readonly flow: string
  readonly saved: string
  readonly goal: string
  readonly source: string
  readonly digest: string
  /** The catalogue layer the looked-at entry came from: a start is of that entry, not of another with the same text. */
  readonly origin: FlowEntry['origin']
  readonly vars: Readonly<Record<string, string>>
  readonly token: string
  readonly expiresAt: number
}

/** A preview's token lives ten minutes in `FlowPreviews`; the phone is told the same. */
const PREVIEW_TTL_MS = 10 * 60_000
const PREVIEWS_HELD = 64
const FLOWS_LISTED = 50

const digestOf = (source: string): string => createHash('sha256').update(source).digest('hex')
/** What the phone calls a saved text's revision: any edit changes it. */
export const phoneFlowRevision = (source: string): string => digestOf(source).slice(0, 12)

const WRITES_IN_PROJECT = 'This Flow writes in the project’s own checkout. A phone starts only a Flow whose writing roles work in a checkout of their own (isolate: true).'
const checkBeforeWriter = (check?: string): string => {
  const which = check === undefined ? 'A' : `The ${scrub(check, 60) || 'first'}`
  return `${which} check of this Flow can run before any step has written a change, so it would run in the project’s own folder. A phone starts only a Flow whose checks follow a step that writes in a checkout of its own.`
}
const GONE = 'That Flow is no longer saved in this project.'
const KEY_STOPS = 'That key is stopping a Run. Use a new one to start work.'
const NOT_THIS_TEAMS_RUN = 'That is not a Run of this Team on this computer. Open the Team again and stop the Run it shows.'
const TOO_MANY_STOPS = 'This phone has sent as many stops as this computer keeps in two days. Stop this Run on the desk.'
/** Whether a catalogue id, which is a file's name, reaches a phone exactly as it is: no address, nothing key-shaped. */
const sendable = (id: string): boolean => id.length <= 128 && scrubStrict(id, 200) === id && scrubTextStrict(id, 200) === id
const FILE_NOT_SHOWN = 'This Flow’s file name cannot be sent to a phone in full.'
const UNREADABLE = 'The computer could not read this Flow.'

/** The catalogue falls back to the file name, and parser diagnostics can quote lines of the saved text. */
const computerOnly = (entry: FlowEntry, reason: string) => {
  const name = scrub(entry.name, 80)
  const file = entry.name === entry.id || entry.name === entry.path || entry.name.replace(/\.ya?ml$/i, '') === entry.id
  let why = scrub(reason, 241)
  // Parser problems begin with a location and colon. Keep those, paths and file names out of the list.
  if (reason === entry.problem && (reason.includes(':') || /[/\\"]/.test(why) || why.includes(entry.id))) why = UNREADABLE
  if (why.length > 240) why = why.match(/^.{1,239}[.!?](?= )/)?.[0] ?? UNREADABLE
  return { name: file || !name || name === '…' ? 'A Flow' : name, why: !why || why === '…' ? UNREADABLE : why }
}

const COMMAND_NOT_SHOWN = 'A check of this Flow has a command a phone is not shown in full, so it starts at the computer.'
const COMMAND_SHOWN = 1000
/**
 * Whether a command reaches a phone exactly as it will run: nothing in it a phone is not sent (a home path, a key, a
 * cookie), nothing the desk's own credential screen reads as a credential, and not too long.
 */
const shownWhole = (command: string): boolean =>
  !leadDataContainsCredential(command) &&
  scrubTextStrict(command, COMMAND_SHOWN) === tidyText(command)

const refused = (code: PhoneStartRefusal, problem: string): PhoneStartRefused => ({ problem: scrub(problem, 300) || 'The computer refused this.', code })

const OFF = refused('off', PHONE_STARTS_OFF)
export const BROWSER_STARTS_OFF = 'Starting work is off for this browser. Turn on Start work in Settings › Mobile on this computer.'
const CHANGED = 'This Flow changed on the computer. Look at it again before you start.'
const PREVIEW_GONE = 'Look at this Flow again before you start: the computer holds no current look at it for this request.'
const RESTARTED = 'The computer stopped or restarted before this start finished. Nothing was started.'
/**
 * Why a start was refused at its last look when the desk's own connections were gone by then. Nobody took a permission
 * back, so nothing may say so: the sentence is kept with the key, and is read once the desktop is open again.
 */
export const LINK_CLOSED = 'The computer closed its connections before this start finished. Nothing was started.'
const STILL_FINISHING = 'The computer is still finishing this start. Check what became of it in a moment.'

/**
 * The Flow as a phone can start it, or why not. A phone sends one piece of text, the goal, so a Flow is startable
 * when at most one input is left without a default (the goal fills the first input that is not the brief). A Flow
 * with a step a plugin runs is left to the desk, where its consent is read.
 */
const startable = (entry: FlowEntry, listing = false): { readonly policy: FlowPolicy } | { readonly why: string } => {
  if (entry.origin === 'plugin') return { why: 'A Flow a plugin provides starts at the computer.' }
  if (entry.problem) return { why: entry.problem }
  if (entry.format !== 'agents' || !entry.policy) return { why: 'This Flow uses the old format, which starts at the computer.' }
  const policy = entry.policy
  if (policy.roles.some(role => role.kind !== 'agent' && role.kind !== 'check' && role.kind !== 'person')) return { why: 'This Flow has a step a plugin runs, which starts at the computer.' }
  const open = policy.inputs.filter(input => input.id !== 'brief' && (input.default === undefined || input.default === null))
  if (open.length > 1) return { why: 'This Flow asks for more than a goal, which a phone cannot fill in.' }
  // Work started away from the desk never touches the project's own checkout, which the person may have open with
  // work of their own in it. The engine gives a role a checkout of its own only where the Flow says so (`isolate`, or
  // a `base`, which always isolates), and runs a check where the work it follows was written. So a Flow must say its
  // writers work apart, begin with a seat that does, and name no folder of the project for a check to run in. What
  // only the seating can tell (a reading seat some route would open in the project's folder) the preview refuses.
  if (!policy.base) {
    if (policy.roles.some(role => role.kind === 'agent' && role.grant !== 'read' && !role.isolate)) return { why: WRITES_IN_PROJECT }
    const seed = policy.roles.find(role => role.id === policy.seed.role)
    if (seed?.kind !== 'agent' || !seed.isolate) return { why: 'This Flow begins in the project’s own folder. A phone starts only a Flow whose first step works in a checkout of its own (isolate: true).' }
    // A check runs where the work it follows was written. One that some route reaches with no writer before it has
    // no checkout of its own, and would run in the project's folder. Here a writer is read from the Flow's grants;
    // the preview reads it again from the seating, which is what the engine goes by.
    const [bare] = checksBeforeAnyWriter(policy, id => { const role = policy.roles.find(one => one.id === id); return role?.kind === 'agent' && role.grant !== 'read' })
    if (bare !== undefined) return { why: checkBeforeWriter(listing ? undefined : bare) }
    if (policy.roles.some(role => role.kind === 'check' && role.check.cwd)) return { why: 'A check of this Flow runs in a folder of the project itself, so it starts at the computer.' }
  }
  // The person agrees to each command as it will run, so a command a phone is not sent whole is not one to agree to there.
  if (policy.roles.some(role => role.kind === 'check' && !shownWhole(role.check.run))) return { why: COMMAND_NOT_SHOWN }
  return { policy }
}

/** The one input a goal fills: the one the Flow leaves open, or else its first that is not the brief, as the window's start does. */
const primaryInput = (policy: FlowPolicy): FlowPolicy['inputs'][number] | undefined =>
  policy.inputs.find(input => input.id !== 'brief' && (input.default === undefined || input.default === null)) ?? policy.inputs.find(input => input.id !== 'brief')

/** The goal in that input. The rest keep their defaults. */
const varsFor = (policy: FlowPolicy, goal: string): Readonly<Record<string, string>> => {
  const primary = primaryInput(policy)
  const vars: Record<string, string> = {}
  for (const input of policy.inputs) if (typeof input.default === 'string') vars[input.id] = input.default
  if (primary) vars[primary.id] = goal
  return vars
}

const seatKind = (grant: string): PhoneFlowSeat['kind'] => grant === 'edit' ? 'writer' : grant === 'read' ? 'reviewer' : 'other'

/** Whether the Flow declares the role independent of a role that writes. */
const independentOfWriter = (policy: FlowPolicy, roleId: string): boolean => {
  const role = policy.roles.find(one => one.id === roleId)
  if (role?.kind !== 'agent') return false
  return role.independentOf.some(other => { const named = policy.roles.find(one => one.id === other); return named?.kind === 'agent' && named.grant !== 'read' })
}

const roleSeat = (policy: FlowPolicy, roleId: string): PhoneFlowSeat | null => {
  const role = policy.roles.find(one => one.id === roleId)
  if (role?.kind !== 'agent') return null
  return { role: scrub(role.id, 60) || 'role', kind: seatKind(role.grant), ...(independentOfWriter(policy, role.id) ? { independent: true as const } : {}), grant: role.grant }
}

const checksOf = (policy: FlowPolicy): { readonly name: string; readonly command: string }[] =>
  policy.roles.flatMap(role => role.kind === 'check' ? [{ name: scrub(role.id, 60) || 'check', command: role.check.run }] : [])
const personOf = (policy: FlowPolicy): string[] => policy.roles.flatMap(role => role.kind === 'person' ? [scrub(role.id, 60) || 'person'] : [])

/**
 * A browser's door: its row's own permission instead of the phones' switch, and the phones' one daily count. Why a
 * start failed is written down in a browser's `words` already: an account it names may be gone when it is read.
 */
export const browserStarts = (starts: PhoneStarts, mayRun: (device: string) => boolean, words: (text: string) => string): FlowDoorStarts => ({
  enabled: async device => mayRun(device),
  view: () => starts.view(),
  claim: (device, key, flow) => starts.claim(device, key, flow, undefined, true),
  record: (device, key) => starts.record(device, key),
  settle: (device, key, outcome, refund) => starts.settle(device, key, 'problem' in outcome && outcome.problem !== undefined ? { ...outcome, problem: words(outcome.problem) } : outcome, refund),
  claimStop: (device, key, team, run, late) => starts.claimStop(device, key, team, run, late),
  stopped: (device, key, result) => starts.stopped(device, key, result),
})

export class PhoneFlowDoor {
  readonly #ports: PhoneFlowDoorPorts
  readonly #via: DeviceDoor
  readonly #off: PhoneStartRefused
  readonly #previews = new Map<string, HeldPreview>()
  /** Starts under way in this process, by device and key: a second call with the key waits for the first one's answer. */
  readonly #starting = new Map<string, Promise<{ readonly id: string; readonly run?: string } & Partial<PhoneStartRefused>>>()
  /** Stops under way in this process, by device and key, with the Team each is for: a second call with the key waits for the first. */
  readonly #stopping = new Map<string, { readonly team: string; readonly run: string; readonly done: Promise<'stopped' | 'not-running'> }>()

  constructor(ports: PhoneFlowDoorPorts) { this.#ports = ports; this.#via = ports.via ?? 'phone'; this.#off = this.#via === 'browser' ? refused('off', BROWSER_STARTS_OFF) : OFF }

  /** Whether the person lets this device start work: the one switch of all phones, or an assistant's own permission. */
  enabled(device = ''): Promise<boolean> { return this.#ports.starts.enabled(device) }

  /** Whether this device is paired here and may run things now: what a stop asks, whatever the switch for starting says. */
  mayRun(device: string): boolean { return this.#ports.paired(device) }

  /** What an assistant's words for the saved Flows are made with. This desk's while it runs, and told to nobody. */
  readonly #words = randomBytes(32)

  /**
   * What a device is told a saved Flow is, and names it by: its id for a phone, and for an assistant a word made from
   * it, the same until the desk restarts. The word says nothing of the file and cannot be checked against a guess of
   * its name or its folder; the list holds the Flow's own name beside it.
   */
  #told(root: string, id: string): string {
    return this.#via === 'assistant' ? createHmac('sha256', this.#words).update(`${root}\u0000${id}`).digest('hex').slice(0, 24) : id
  }

  #slot(device: string, key: string): string { return `${device}\u0000${key}` }

  #heldPreview(device: string, key: string): HeldPreview | null {
    const slot = this.#slot(device, key), held = this.#previews.get(slot)
    if (held && held.expiresAt <= this.#ports.now()) { this.#previews.delete(slot); return null }
    return held ?? null
  }

  #startable(entry: FlowEntry, explain = false): ReturnType<typeof startable> {
    const policy = entry.policy
    // The desktop template writes in the open checkout. Its device start needs a separate checkout from the first card.
    if (this.#via === 'assistant' || entry.origin !== 'builtin' || entry.id !== 'fix-and-review' || !policy || policy.base || !supportsWriteReviewCheck(policy)) return startable(entry, explain)
    const roles = policy.roles.map(role => role.kind === 'agent' && role.id === policy.seed.role && role.grant === 'edit' && !role.isolate
      ? { ...role, isolate: true } : role)
    return startable({ ...entry, policy: { ...policy, roles } }, explain)
  }

  #usesProjectCheck(policy: FlowPolicy): boolean {
    return this.#via !== 'assistant' && supportsWriteReviewCheck(policy) && !writeReviewCheckOf(policy)
  }

  /** The saved Flows a device can start, and for a phone why the others stay at the computer. */
  async flows(root: string, device = ''): Promise<PhoneFlowsResult> {
    if (!await this.enabled(device)) return { flows: [], ...this.#off }
    let entries: Awaited<ReturnType<PhoneFlowDoorPorts['catalog']>>
    try { entries = await this.#ports.catalog(root) } catch (error) { return { flows: [], ...refused('failed', error instanceof Error ? error.message : '') } }
    const flows: PhoneFlowChoice[] = []
    let projectCommand: string | null | undefined
    const atComputer: { name: string; why: string }[] = []
    for (const { entry, source } of entries) {
      const explain = this.#via === 'phone' && atComputer.length < FLOWS_LISTED
      if (flows.length >= FLOWS_LISTED && !explain) break
      const can = sendable(entry.id) ? this.#startable(entry, true) : { why: FILE_NOT_SHOWN }
      if ('why' in can || source === null) {
        if (explain) atComputer.push(computerOnly(entry, 'why' in can ? can.why : UNREADABLE))
        continue
      }
      if (flows.length >= FLOWS_LISTED) continue
      let policy = can.policy
      if (this.#usesProjectCheck(policy)) {
        if (projectCommand === undefined) projectCommand = await projectCheckCommand(root)
        if (projectCommand) policy = withWriteReviewCheck(policy, projectCommand)
      }
      const summary = scrub(entry.summary ?? '', 160)
      flows.push({
        id: this.#told(root, entry.id), revision: phoneFlowRevision(source), name: scrub(entry.name, 80) || this.#told(root, entry.id),
        ...(summary ? { summary } : {}),
        seats: policy.roles.flatMap(role => { const seat = roleSeat(policy, role.id); return seat ? [seat] : [] }),
        checks: checksOf(policy).map(check => check.name),
        person: personOf(policy),
      })
    }
    return atComputer.length ? { flows, atComputer } : { flows }
  }

  /** The catalogue's entry a device named and its saved text, or the refusal that says why there is none to start. */
  async #saved(root: string, flow: string): Promise<{ readonly entry: FlowEntry; readonly policy: FlowPolicy; readonly source: string } | PhoneStartRefused> {
    // One read: the entry whose rules are checked is the entry whose text comes back.
    let entries: Awaited<ReturnType<PhoneFlowDoorPorts['catalog']>>
    try { entries = await this.#ports.catalog(root) } catch (error) { return refused('failed', error instanceof Error ? error.message : '') }
    // One that is not listed is not started by its name either.
    const found = entries.find(one => sendable(one.entry.id) && this.#told(root, one.entry.id) === flow)
    if (!found) return refused('flowGone', GONE)
    const can = this.#startable(found.entry)
    if (!('policy' in can)) return refused('notStartable', can.why)
    if (found.source === null) return refused('flowGone', GONE)
    return { entry: found.entry, policy: can.policy, source: found.source }
  }

  /** The saved Flow as this door starts it: with the project's check where the built-in one has none, else its own text. */
  async #proposed(root: string, saved: { readonly entry: FlowEntry; readonly policy: FlowPolicy; readonly source: string }): Promise<{ readonly proposed: FlowPolicy; readonly source: string; readonly suggested: string | null }> {
    const suggested = this.#usesProjectCheck(saved.policy) ? await projectCheckCommand(root) : null
    const proposed = suggested ? withWriteReviewCheck(saved.policy, suggested) : saved.policy
    return { proposed, suggested, source: proposed === saved.entry.policy ? saved.source : serializeFlowPolicy(proposed) }
  }

  /**
   * The saved Flow and the task that start a Run's work again, when this device may start just that now; else null: the
   * Flow was changed, taken away or is not one a device starts, or the Run was given more than one task, or a task
   * that does not reach a device whole.
   */
  async again(device: string, root: string, ran: { readonly source: string; readonly vars: Readonly<Record<string, string>> }): Promise<{ readonly flow: string; readonly task: string } | null> {
    if (!this.mayRun(device) || !await this.enabled(device) || (await this.#ports.starts.view()).remaining < 1) return null
    for (const { entry, source } of await this.#ports.catalog(root)) {
      const can = sendable(entry.id) ? this.#startable(entry) : null
      if (source === null || !can || !('policy' in can)) continue
      if (source !== ran.source && (await this.#proposed(root, { entry, policy: can.policy, source })).source !== ran.source) continue
      const input = primaryInput(can.policy)?.id, given = input === undefined ? undefined : ran.vars[input], task = tidyText(given ?? '')
      if (!task || scrubTextStrict(task, PHONE_FLOW_GOAL_CHARS) !== task) return null
      // Every other input as this door would fill it. One left empty says no more than one left out.
      const made = varsFor(can.policy, task)
      return [...new Set([...Object.keys(ran.vars), ...Object.keys(made)])].every(id => id === input || (ran.vars[id] ?? '') === (made[id] ?? '')) ? { flow: this.#told(root, entry.id), task } : null
    }
    return null
  }

  /**
   * What starting this saved Flow would do, and the token that redeems exactly that, held here under the device and
   * its key. A draft may be looked at again with the same key; a key that has started is refused.
   */
  async preview(device: PhoneCallerDevice, root: string, project: string, params: { readonly flow: string; readonly revision: string; readonly goal: string; readonly key: string }): Promise<PhoneFlowPreviewResult> {
    const { key } = params, goal = params.goal.trim()
    if (!await this.enabled(device.id)) return { key, ...this.#off }
    if (this.#starting.has(this.#slot(device.id, key)) || await this.#ports.starts.record(device.id, key) || this.#lost(device.id, key)) {
      return { key, ...refused('keyUsed', 'This request was already sent. Check what became of it before starting again.') }
    }
    const saved = await this.#saved(root, params.flow)
    if ('code' in saved) return { key, ...saved }
    if (phoneFlowRevision(saved.source) !== params.revision) return { key, ...refused('flowChanged', CHANGED) }
    const vars = varsFor(saved.policy, goal)
    // Keep the catalogue digest for the Start freshness check, and redeem the exact policy previewed here.
    const { proposed, source, suggested } = await this.#proposed(root, saved)
    let preview: FlowPreview
    try { preview = await this.#ports.preview(root, source, vars) }
    catch (error) { return { key, ...refused('failed', error instanceof Error ? error.message : '') } }
    const unseated = preview.seats.find(seat => seat.plan.winner === null)
    if (unseated) {
      const why = unseated.plan.blocked
      return { key, ...refused('agentUnavailable', `No agent on this computer can take the ${unseated.role} seat now. ${why ?? 'Check its agents at the computer.'}`) }
    }
    const error = preview.problems.find(problem => problem.level === 'error')
    // A question only its person can answer, and this page has no place for the answer. Without this it would run up to that step and stop there.
    if (error?.confirm) return { key, ...refused('notStartable', `This Flow asks you something before it starts, so start it at the computer. ${error.text}`) }
    if (error || preview.token === null) return { key, ...refused('notStartable', error?.text ?? 'This Flow cannot start as it is saved.') }
    if (preview.hostSteps?.length) return { key, ...refused('notStartable', 'This Flow has a step a plugin runs, which starts at the computer.') }
    const policy = preview.compiled.document.format === 'agents' ? preview.compiled.document.flow : proposed
    // As the engine itself would seat it: every seat in a checkout of its own, or one cut from the work it is handed.
    const shared = policy.base ? undefined : preview.seats.find(seat => !seat.isolate && seat.atPredecessor !== 'always')
    if (shared) return { key, ...refused('notStartable', `The ${shared.role} seat of this Flow would work in the project’s own folder, so it starts at the computer.`) }
    // As the engine itself counts a writer (`writes`, over the bindings this preview compiled): a seat that may write
    // and does not only review. A check that some route reaches with no such seat before it would run in the
    // project's folder, whatever the Flow's grants say.
    const [bare] = policy.base ? [] : checksBeforeAnyWriter(policy, writerRole(preview.compiled))
    if (bare !== undefined) return { key, ...refused('notStartable', checkBeforeWriter(bare)) }
    if (preview.commands.some(command => !shownWhole(command.run))) return { key, ...refused('notStartable', COMMAND_NOT_SHOWN) }
    const now = this.#ports.now(), expiresAt = now + PREVIEW_TTL_MS
    const slot = this.#slot(device.id, key)
    this.#previews.delete(slot)
    this.#previews.set(slot, { root, project, flow: params.flow, saved: saved.entry.id, goal, source, digest: digestOf(saved.source), origin: saved.entry.origin, vars, token: preview.token, expiresAt })
    for (const [held, one] of this.#previews) if (one.expiresAt <= now) this.#previews.delete(held)
    while (this.#previews.size > PREVIEWS_HELD) this.#previews.delete(this.#previews.keys().next().value!)
    const machine = scrub(this.#ports.deskName(), 60) || 'this computer'
    const seats: PhoneFlowSeat[] = preview.seats.flatMap(seat => {
      const base = roleSeat(policy, seat.role)
      if (!base) return []
      const winner = seat.plan.winner === null ? undefined : seat.plan.candidates[seat.plan.winner]
      return [{ ...base, ...(winner ? { agent: this.#agentLabel(winner) } : {}) }]
    })
    const person = personOf(policy)
    const view = await this.#ports.starts.view()
    const result: PhoneFlowPreview = {
      key, expiresAt, machine, project, goal,
      flow: { id: params.flow, revision: params.revision, name: scrub(policy.name, 80) || params.flow },
      seats,
      checks: preview.commands.map(command => ({ name: scrub(command.role, 60) || 'check', command: scrubTextStrict(command.run, COMMAND_SHOWN) })),
      person,
      budget: { rounds: (policy.budget ?? DEFAULT_FLOW_BUDGET).rounds, withoutProgress: (policy.budget ?? DEFAULT_FLOW_BUDGET).withoutProgress },
      startsLeft: view.remaining,
      notes: [
        `It starts a new Team on ${machine}. Every seat works in a checkout of its own of ${project}, and the checks run there.`,
        suggested
          ? 'It runs the project check shown here. If the saved Flow changes before you start, you are asked to look again.'
          : 'It runs the saved Flow as shown here. If the Flow changes before you start, you are asked to look again.',
        ...(seats.some(seat => seat.grant === 'publish' || seat.grant === 'merge') ? ['A seat in this Flow may publish or merge, as the Flow was saved.'] : []),
        ...(person.length ? ['A step that is yours to decide waits at the computer, not on this phone.'] : []),
      ],
    }
    return result
  }

  #agentLabel(candidate: { readonly seat: { readonly runtime: string }; readonly label: string; readonly runtimeName: string }): PhoneAgentLabel {
    // "Agent · Model · Effort", in the runtime's own labels: everything after the agent's name is what it runs.
    const model = scrub(candidate.label.split(' · ').slice(1).join(' · '), 60)
    // The same again where nothing of an account's name can be in it: only what follows that very name.
    const lead = `${candidate.runtimeName} · `
    const runs = candidate.label.startsWith(lead) ? scrub(candidate.label.slice(lead.length), 60) : ''
    return { name: scrub(candidate.runtimeName, 60) || 'Agent', ...(this.#ports.agentName ? { agent: this.#ports.agentName(candidate.seat.runtime) } : {}), ...(runs ? { runs } : {}), ...(model ? { model } : {}), ...brandKeyField(this.#ports.brand?.(candidate.seat.runtime)) }
  }

  /**
   * Starts the Flow this device looked at under this key, once. The same key again, during the start or after it,
   * across a restart too, gets the first answer and starts nothing.
   */
  async start(device: PhoneCallerDevice, root: string | null, project: string, params: { readonly flow: string; readonly goal: string; readonly key: string }): Promise<{ readonly id: string; readonly run?: string } & Partial<PhoneStartRefused>> {
    const slot = this.#slot(device.id, params.key), pairing = this.#ports.pairing?.(device.id) ?? null
    const under = this.#starting.get(slot)
    if (under) return under
    // One key does one thing. A key that is stopping a Run here starts nothing, whichever arrived first.
    if (this.#stopping.has(slot)) return { id: '', ...refused('keyUsed', KEY_STOPS) }
    const used = await this.#ports.starts.record(device.id, params.key)
    // A start with this key may have begun while the record was read: its answer is this call's too.
    const begun = this.#starting.get(slot)
    if (begun) return begun
    if (used) return this.#answerOf(await this.#resolved(device.id, used))
    // No record, and a Run that carries this key's stamp: the record was lost (a damaged file, replaced). The key made
    // that Run, and it never makes a second one.
    const lost = this.#lost(device.id, params.key)
    if (lost?.goal) return { id: lost.goal, run: lost.id }
    if (lost?.running) return { id: '', ...refused('keyUsed', STILL_FINISHING) }
    if (!await this.enabled(device.id)) return { id: '', ...this.#off }
    if (root === null) return { id: '', ...refused('projectGone', 'That project is not open on the computer now, or more than one has its name.') }
    const held = this.#heldPreview(device.id, params.key)
    if (!held || held.root !== root || held.project !== project || held.flow !== params.flow || held.goal !== params.goal.trim()) return { id: '', ...refused('previewGone', PREVIEW_GONE) }
    // The Flow is read again now, entry and text together: an edit since the preview refuses, and so does another
    // entry that has taken the id (a plugin's, say, once the project's copy is gone), and nothing is counted.
    const saved = await this.#saved(root, held.flow)
    if ('code' in saved) { this.#previews.delete(slot); return { id: '', ...(saved.code === 'flowGone' || saved.code === 'failed' ? saved : refused('flowChanged', CHANGED)) } }
    if (saved.entry.origin !== held.origin || digestOf(saved.source) !== held.digest) { this.#previews.delete(slot); return { id: '', ...refused('flowChanged', CHANGED) } }
    // Another call with this key may have arrived while the file was read.
    const racing = this.#starting.get(slot)
    if (racing) return racing
    if (this.#stopping.has(slot)) return { id: '', ...refused('keyUsed', KEY_STOPS) }
    const work = this.#admitted(device, slot, held, params.key, pairing)
    this.#starting.set(slot, work)
    try { return await work } finally { this.#starting.delete(slot) }
  }

  /**
   * A Run this device's key made that the desk holds no record of, found by the stamp on the Run itself. Null in the
   * ordinary case, where a key with no record has made nothing. A phone's is looked for within the time a key is
   * remembered: it makes a new key for each draft, and may use an old one again. An assistant's is looked for among
   * all of them, since what it sends again may be days old and there is nobody to see it start twice.
   */
  #lost(device: string, key: string): { readonly id: string; readonly goal: string; readonly running: boolean } | null {
    const made = this.#ports.runOfRequest(device, key, this.#via === 'assistant' ? 0 : this.#ports.now() - PHONE_KEY_TTL_MS)
    return made && phoneStartStands(made) ? made : null
  }

  async #admitted(device: PhoneCallerDevice, slot: string, held: HeldPreview, key: string, pairing: number | null): Promise<{ readonly id: string; readonly run?: string } & Partial<PhoneStartRefused>> {
    const claim = await this.#ports.starts.claim(device.id, key, held.saved)
    if (claim.state === 'used') return this.#answerOf(await this.#resolved(device.id, claim.record))
    if (claim.state === 'refused') return { id: '', ...refused(claim.code, claim.problem) }
    this.#previews.delete(slot)
    // The link proved the phone when the call arrived. It may have been removed, or lost Run, while the Flow was read
    // and the key admitted: nothing starts for it then, and its count goes back.
    if (!this.#ports.paired(device.id)) {
      const gone = refused('failed', this.#ports.connected() ? `This ${this.#via} is no longer allowed to start work on this computer.` : LINK_CLOSED)
      await this.#ports.starts.settle(device.id, key, gone, claim.ticket).catch(() => {})
      return { id: '', ...gone }
    }
    // The host asks once more at the last moment, right before the Flow becomes a Team, under the pairing the request
    // came in with. Refused there, no Team is made, and the failure below gives the count back.
    const name = scrub(device.name, 40)
    try {
      const execution = await this.#ports.start(
        { root: held.root, source: held.source, token: held.token, sentence: held.goal, vars: held.vars },
        { via: this.#via, client: device.id, ...(name ? { name } : {}), request: key }, pairing)
      const answer = { id: execution.goal, run: execution.id }
      // A record that cannot be written leaves the key as starting: the stamp on the Run answers for it after a restart.
      await this.#ports.starts.settle(device.id, key, answer).catch(() => {})
      return answer
    } catch (error) {
      // A start can fail after its Run was made. The Run stands, so the key's answer is that Run, and its count stays.
      // Only a Run of this admission counts: a key forgotten after its two days may be used again, and an older Run
      // can carry the same stamp.
      const made = this.#ports.runOfRequest(device.id, key, claim.at)
      if (made?.goal) {
        const answer = { id: made.goal, run: made.id }
        await this.#ports.starts.settle(device.id, key, answer).catch(() => {})
        return answer
      }
      // Journaled and still running with no Team yet: the desk may finish making it, now or after a restart. The key
      // stays as starting, so nothing can be started in its place, and a receipt says what it became. The answer is
      // `keyUsed`, never `failed`: a phone told it failed would start the same work again under a new key.
      if (made?.running) return { id: '', ...refused('keyUsed', STILL_FINISHING) }
      // An admitted key is used for good, so its failure is `failed` whatever caused it: the phone starts again as a
      // new request, never by previewing under this key.
      const answer = refused('failed', error instanceof Error && error.message === CHANGED_CHECKOUT
        ? 'The files in this project that are not committed changed while it was starting. Look at it again and start it as a new request.'
        : wireCodeOf(error) === 'refused'
          ? 'This Flow or its seating changed while it was starting. Look at it again and start it as a new request.'
          : error instanceof Error ? error.message : '')
      await this.#ports.starts.settle(device.id, key, answer, claim.ticket).catch(() => {})
      return { id: '', ...answer }
    }
  }

  /**
   * A key's record as it stands. One still `starting` with no start under way here was left by a desk that stopped
   * mid-start: the stamp the host wrote on a Run says whether one was made.
   */
  async #resolved(device: string, record: PhoneKeyRecord): Promise<PhoneKeyRecord> {
    if (record.kind !== 'start' || record.state !== 'starting') return record
    // Under way in this process: it is settled by the start itself, never from here.
    if (this.#starting.has(this.#slot(device, record.key))) return record
    const made = this.#ports.runOfRequest(device, record.key, record.at)
    // Journaled, its Team not yet made, and still running: the desk is finishing that start, so the key is not settled
    // yet. One that stopped with no Team was given up: nothing was started, and the key says so.
    if (made && !made.goal && made.running) return record
    // Nothing was started, so the start costs nothing: its place in the day's count goes back, as for a start that
    // failed while the desk was up. The ticket of that claim died with the desk; the key's own record says its day.
    // An admission that has just run out is no longer there to settle, and the key reads as it did.
    return await this.#ports.starts.settle(device, record.key, made?.goal ? { id: made.goal, run: made.id } : { problem: RESTARTED, code: 'failed' }, made?.goal ? undefined : 'claimed') ?? record
  }

  #answerOf(record: PhoneKeyRecord): { readonly id: string; readonly run?: string } & Partial<PhoneStartRefused> {
    if (record.kind !== 'start') return { id: '', ...refused('keyUsed', 'That key was used to stop a Run. Use a new one.') }
    if (record.state === 'started' && record.id && record.run) return { id: record.id, run: record.run }
    // Not settled yet, so not a failure: the phone keeps the request as sent and asks its receipt.
    if (record.state === 'starting') return { id: '', ...refused('keyUsed', STILL_FINISHING) }
    return { id: '', problem: record.problem ?? RESTARTED, code: record.code ?? 'failed' }
  }

  /**
   * Stops the Run the call names, for a key, once. The Run must be one of the Team's, and it is that Run and no other
   * that is stopped: a stop sent again, after the Team has gone on or the desk's record of the key was lost, can
   * reach nothing else. The key is written down with the Run before anything is stopped.
   *
   * `runs.of` reads one Run by its id: the Team it is of and how it stands, or null. `runs.stop` stops that one.
   */
  async stop(device: PhoneCallerDevice, team: string, run: string, key: string, runs: {
    readonly of: (run: string) => { readonly team: string; readonly state: 'running' | 'stopped' | 'ended' } | null
    readonly stop: (run: string) => Promise<void>
  }): Promise<{ readonly state: 'stopped' | 'not-running' }> {
    const slot = this.#slot(device.id, key)
    const elsewhere = new Error('That key was already used for something else. Use a new one to stop this Run.')
    // The key is taken before anything is awaited, so a call that arrives while the first is still reading or
    // stopping waits for that one's answer instead of stopping again, or stopping another Run under the same key.
    const under = this.#stopping.get(slot)
    if (under) {
      if (under.team !== team || under.run !== run) throw elsewhere
      return { state: await under.done }
    }
    if (this.#starting.has(slot)) throw elsewhere
    const done = (async (): Promise<'stopped' | 'not-running'> => {
      const starts = this.#ports.starts
      let held = await starts.record(device.id, key)
      // A key that started a Run is that Run's, with or without the desk's record of it.
      if (this.#starting.has(slot) || (!held && this.#lost(device.id, key))) throw elsewhere
      // A key is one Run's. A record from before Runs were kept with their keys names none, and has its answer.
      if (held && (held.kind !== 'stop' || held.team !== team || (held.run !== run && held.run !== ''))) throw elsewhere
      if (held?.kind === 'stop' && held.result) return held.result
      const named = runs.of(run)
      // Nothing is claimed for a Run the desk does not have, or one that is another Team's.
      if (!named || named.team !== team) throw new Error(NOT_THIS_TEAMS_RUN)
      // A key the desk already holds without an answer is an earlier try at this stop, cut short: `stopped` when done.
      const again = held?.kind === 'stop' && !held.late
      if (!held) {
        // Written before anything is stopped. A record that cannot be written stops nothing: the phone is told, and
        // the Run is the desk's to stop.
        const claim = await starts.claimStop(device.id, key, team, run, named.state !== 'running')
        if (claim.state === 'full') throw new Error(TOO_MANY_STOPS)
        if (claim.state === 'used' && (claim.record.kind !== 'stop' || claim.record.team !== team || claim.record.run !== run)) throw elsewhere
        if (claim.state === 'used' && claim.record.kind === 'stop' && claim.record.result) return claim.record.result
      }
      // The Run is looked at again, now that the key is written: it may have ended by itself meanwhile, and a Run that
      // did is not told to stop and is not said to have been stopped.
      const settle = async (result: 'stopped' | 'not-running'): Promise<'stopped' | 'not-running'> => { await starts.stopped(device.id, key, result).catch(() => {}); return result }
      const before = runs.of(run)?.state ?? 'ended'
      if (before === 'ended') return settle('not-running')
      // Running, or stopped already: it is asked to stop either way. Stopping is safe to ask twice, and what a stop
      // still owes after the Run has ended (the person's cards) is done only when it returns: a stop that fails there
      // fails again here, and the key is answered after it. That holds for a key the desk has lost, too.
      await runs.stop(run)
      // If the answer's write is lost the key stays claimed for that Run, and the next call asks the stop again.
      // A Run this key found stopped was not stopped by it, unless the key is an earlier try of its own; and one that
      // ended by itself while it was being asked was not stopped at all.
      const result = runs.of(run)?.state !== 'ended' && (before === 'running' || again) ? 'stopped' : 'not-running'
      // Somebody else stopped it while this key was being written, and the key does not say so. Its answer is written
      // down before it is given: a later call would read the bare key as this one's own stop and say otherwise.
      if (result === 'not-running' && runs.of(run)?.state !== 'ended' && !held && named.state === 'running') await starts.stopped(device.id, key, result)
      return settle(result)
    })()
    this.#stopping.set(slot, { team, run, done })
    try { return { state: await done } } finally { this.#stopping.delete(slot) }
  }

  /** What became of a key this device sent. Another device's key reads as unknown. */
  async receipt(device: PhoneCallerDevice, key: string): Promise<PhoneStartReceipt> {
    const slot = this.#slot(device.id, key)
    if (this.#starting.has(slot)) return { state: 'starting' }
    const record = await this.#ports.starts.record(device.id, key)
    if (this.#starting.has(slot)) return { state: 'starting' }
    if (record?.kind === 'start') {
      const settled = await this.#resolved(device.id, record)
      if (settled.kind === 'start' && settled.state === 'started' && settled.id && settled.run) return { state: 'started', id: settled.id, run: settled.run }
      if (settled.kind === 'start' && settled.state === 'failed') return { state: 'failed', problem: settled.problem ?? RESTARTED, code: settled.code ?? 'failed' }
      return { state: 'starting' }
    }
    if (record) return { state: 'unknown' }
    // A key the desk has no record of may still have made a Run, which says so itself.
    const lost = this.#lost(device.id, key)
    if (lost) return lost.goal ? { state: 'started', id: lost.goal, run: lost.id } : { state: 'starting' }
    return this.#heldPreview(device.id, key) ? { state: 'previewed' } : { state: 'unknown' }
  }
}
