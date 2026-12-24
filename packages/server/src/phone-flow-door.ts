import { createHash, createHmac, randomBytes } from 'node:crypto'

import {
  brandKeyField, DEFAULT_FLOW_BUDGET, wireCodeOf,
  type FlowEntry, type FlowExecution, type FlowPolicy, type FlowPreview, type FlowStartedBy,
  type PhoneAgentLabel, type PhoneFlowChoice, type PhoneFlowPreview, type PhoneFlowPreviewResult, type PhoneFlowSeat, type PhoneFlowsResult,
  type PhoneStartReceipt, type PhoneStartRefusal, type PhoneStartRefused,
} from '@harnessdesk/protocol'

import { scrub, scrubText } from './phone-redact.js'
import { PHONE_STARTS_OFF, type PhoneKeyRecord, type PhoneStartClaim, type PhoneStarts, type PhoneStartTicket } from './phone-starts.js'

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
 */

/** What a door starts by: whether this device may, how many starts are left, and what became of each request it sent. */
export interface FlowDoorStarts extends Pick<PhoneStarts, 'record' | 'stopped'> {
  enabled(device: string): Promise<boolean>
  view(): Promise<{ readonly remaining: number }>
  claim(device: string, key: string, flow: string): Promise<PhoneStartClaim>
  settle(device: string, key: string, outcome: { readonly id: string; readonly run: string } | { readonly problem: string; readonly code: PhoneStartRefusal }, refund?: PhoneStartTicket): Promise<PhoneKeyRecord>
}

/** The paired device a call came from, as the link proved it: the device's own id and the name it is called. */
export interface PhoneCallerDevice { readonly id: string; readonly name: string }

export interface PhoneFlowDoorPorts {
  /** Whose door this is: what each start made here is stamped with. A phone's when it is not said. */
  readonly via?: 'phone' | 'assistant'
  readonly starts: FlowDoorStarts
  readonly now: () => number
  readonly deskName: () => string
  /** The project's catalogue, nearest layer first, as `flow/catalog` answers. */
  readonly catalog: (root: string) => Promise<readonly FlowEntry[]>
  /** One catalogue entry's saved text, as `flow/source` reads it. */
  readonly source: (root: string, id: string) => Promise<string>
  /** `flow/preview`, for attended work with no seat choices: spends nothing. */
  readonly preview: (root: string, source: string, vars: Readonly<Record<string, string>>) => Promise<FlowPreview>
  /** `flow/start-goal` with the token the preview minted, stamped with the phone's origin by the host. */
  readonly start: (request: { readonly root: string; readonly source: string; readonly token: string; readonly sentence: string; readonly vars: Readonly<Record<string, string>> }, startedBy: FlowStartedBy, pairing: number | null) => Promise<FlowExecution>
  /**
   * The Run a phone's key started, found by the stamp the host wrote on it; null when there is none. `goal` is empty
   * for a Run journaled before its Team was made, and `running` says whether the desk may still make it.
   */
  readonly runOfRequest: (device: string, key: string) => { readonly id: string; readonly goal: string; readonly running: boolean } | null
  /** Whether this device is still paired here and may still run things. Asked again right before a start begins. */
  readonly paired: (device: string) => boolean
  /** Which pairing a start came under, taken as it comes in: a device removed and paired again is another one. */
  readonly pairing?: (device: string) => number | null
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
const COMMAND_NOT_SHOWN = 'A check of this Flow has a command a phone is not shown in full, so it starts at the computer.'
const COMMAND_SHOWN = 1000
/** Whether a command reaches a phone exactly as it will run: nothing in it a phone is not sent (a home path, a key), and not too long. */
const shownWhole = (command: string): boolean =>
  scrubText(command, COMMAND_SHOWN) === command.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim()

const refused = (code: PhoneStartRefusal, problem: string): PhoneStartRefused => ({ problem: scrub(problem, 300) || 'The computer refused this.', code })

const OFF = refused('off', PHONE_STARTS_OFF)
const CHANGED = 'This Flow changed on the computer. Look at it again before you start.'
const PREVIEW_GONE = 'Look at this Flow again before you start: the computer holds no current look at it for this request.'
const RESTARTED = 'The computer stopped or restarted before this start finished. Nothing was started.'
const STILL_FINISHING = 'The computer is still finishing this start. Check what became of it in a moment.'

/**
 * The Flow as a phone can start it, or why not. A phone sends one piece of text, the goal, so a Flow is startable
 * when at most one input is left without a default (the goal fills the first input that is not the brief). A Flow
 * with a step a plugin runs is left to the desk, where its consent is read.
 */
const startable = (entry: FlowEntry): { readonly policy: FlowPolicy } | { readonly why: string } => {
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
    if (policy.roles.some(role => role.kind === 'check' && role.check.cwd)) return { why: 'A check of this Flow runs in a folder of the project itself, so it starts at the computer.' }
  }
  // The person agrees to each command as it will run, so a command a phone is not sent whole is not one to agree to there.
  if (policy.roles.some(role => role.kind === 'check' && !shownWhole(role.check.run))) return { why: COMMAND_NOT_SHOWN }
  return { policy }
}

/**
 * The goal fills the one input the Flow leaves open; a Flow that leaves none open takes it in its first input that is
 * not the brief, as the window's start does. The rest keep their defaults.
 */
const varsFor = (policy: FlowPolicy, goal: string): Readonly<Record<string, string>> => {
  const open = policy.inputs.find(input => input.id !== 'brief' && (input.default === undefined || input.default === null))
  const primary = open ?? policy.inputs.find(input => input.id !== 'brief')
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

export class PhoneFlowDoor {
  readonly #ports: PhoneFlowDoorPorts
  readonly #previews = new Map<string, HeldPreview>()
  /** Starts under way in this process, by device and key: a second call with the key waits for the first one's answer. */
  readonly #starting = new Map<string, Promise<{ readonly id: string; readonly run?: string } & Partial<PhoneStartRefused>>>()
  /** Stops under way in this process, by device and key, with the Team each is for: a second call with the key waits for the first. */
  readonly #stopping = new Map<string, { readonly team: string; readonly done: Promise<'stopped' | 'not-running'> }>()

  constructor(ports: PhoneFlowDoorPorts) { this.#ports = ports }

  /** Whether the person lets this device start work: the one switch of all phones, or an assistant's own permission. */
  enabled(device = ''): Promise<boolean> { return this.#ports.starts.enabled(device) }

  /** What an assistant's words for the saved Flows are made with. This desk's while it runs, and told to nobody. */
  readonly #words = randomBytes(32)

  /**
   * What a device is told a saved Flow is, and names it by: its id for a phone, and for an assistant a word made from
   * it, the same until the desk restarts. The word says nothing of the file and cannot be checked against a guess of
   * its name or its folder; the list holds the Flow's own name beside it.
   */
  #told(root: string, id: string): string {
    return this.#ports.via === 'assistant' ? createHmac('sha256', this.#words).update(`${root}\u0000${id}`).digest('hex').slice(0, 24) : id
  }

  #slot(device: string, key: string): string { return `${device}\u0000${key}` }

  #heldPreview(device: string, key: string): HeldPreview | null {
    const slot = this.#slot(device, key), held = this.#previews.get(slot)
    if (held && held.expiresAt <= this.#ports.now()) { this.#previews.delete(slot); return null }
    return held ?? null
  }

  /** The saved Flows a phone can start in this project. Weighs no seat and spends nothing. */
  async flows(root: string, device = ''): Promise<PhoneFlowsResult> {
    if (!await this.enabled(device)) return { flows: [], ...OFF }
    let entries: readonly FlowEntry[]
    try { entries = await this.#ports.catalog(root) } catch (error) { return { flows: [], ...refused('failed', error instanceof Error ? error.message : '') } }
    const flows: PhoneFlowChoice[] = []
    for (const entry of entries) {
      if (flows.length >= FLOWS_LISTED) break
      const can = startable(entry)
      if (!('policy' in can)) continue
      let source: string
      try { source = await this.#ports.source(root, entry.id) } catch { continue }
      const summary = scrub(entry.summary ?? '', 160)
      flows.push({
        id: this.#told(root, entry.id), revision: phoneFlowRevision(source), name: scrub(entry.name, 80) || this.#told(root, entry.id),
        ...(summary ? { summary } : {}),
        seats: can.policy.roles.flatMap(role => { const seat = roleSeat(can.policy, role.id); return seat ? [seat] : [] }),
        checks: checksOf(can.policy).map(check => check.name),
        person: personOf(can.policy),
      })
    }
    return { flows }
  }

  /** The catalogue's entry a device named and its saved text, or the refusal that says why there is none to start. */
  async #saved(root: string, flow: string): Promise<{ readonly entry: FlowEntry; readonly policy: FlowPolicy; readonly source: string } | PhoneStartRefused> {
    let entries: readonly FlowEntry[]
    try { entries = await this.#ports.catalog(root) } catch (error) { return refused('failed', error instanceof Error ? error.message : '') }
    const entry = entries.find(one => this.#told(root, one.id) === flow)
    if (!entry) return refused('flowGone', 'That Flow is no longer saved in this project.')
    const can = startable(entry)
    if (!('policy' in can)) return refused('notStartable', can.why)
    try { return { entry, policy: can.policy, source: await this.#ports.source(root, entry.id) } }
    catch { return refused('flowGone', 'That Flow is no longer saved in this project.') }
  }

  /**
   * What starting this saved Flow would do, and the token that redeems exactly that, held here under the device and
   * its key. A draft may be looked at again with the same key; a key that has started is refused.
   */
  async preview(device: PhoneCallerDevice, root: string, project: string, params: { readonly flow: string; readonly revision: string; readonly goal: string; readonly key: string }): Promise<PhoneFlowPreviewResult> {
    const { key } = params, goal = params.goal.trim()
    if (!await this.enabled(device.id)) return { key, ...OFF }
    if (this.#starting.has(this.#slot(device.id, key)) || await this.#recordOf(device.id, key)) {
      return { key, ...refused('keyUsed', 'This request was already sent. Check what became of it before starting again.') }
    }
    const saved = await this.#saved(root, params.flow)
    if ('code' in saved) return { key, ...saved }
    if (phoneFlowRevision(saved.source) !== params.revision) return { key, ...refused('flowChanged', CHANGED) }
    const vars = varsFor(saved.policy, goal)
    let preview: FlowPreview
    try { preview = await this.#ports.preview(root, saved.source, vars) }
    catch (error) { return { key, ...refused('failed', error instanceof Error ? error.message : '') } }
    const unseated = preview.seats.find(seat => seat.plan.winner === null)
    if (unseated) {
      const why = unseated.plan.blocked
      return { key, ...refused('agentUnavailable', `No agent on this computer can take the ${unseated.role} seat now. ${why ?? 'Check its agents at the computer.'}`) }
    }
    const error = preview.problems.find(problem => problem.level === 'error')
    if (error || preview.token === null) return { key, ...refused('notStartable', error?.text ?? 'This Flow cannot start as it is saved.') }
    if (preview.hostSteps?.length) return { key, ...refused('notStartable', 'This Flow has a step a plugin runs, which starts at the computer.') }
    const policy = preview.compiled.document.format === 'agents' ? preview.compiled.document.flow : saved.policy
    // As the engine itself would seat it: every seat in a checkout of its own, or one cut from the work it is handed.
    const shared = policy.base ? undefined : preview.seats.find(seat => !seat.isolate && seat.atPredecessor !== 'always')
    if (shared) return { key, ...refused('notStartable', `The ${shared.role} seat of this Flow would work in the project’s own folder, so it starts at the computer.`) }
    if (preview.commands.some(command => !shownWhole(command.run))) return { key, ...refused('notStartable', COMMAND_NOT_SHOWN) }
    const now = this.#ports.now(), expiresAt = now + PREVIEW_TTL_MS
    const slot = this.#slot(device.id, key)
    this.#previews.delete(slot)
    this.#previews.set(slot, { root, project, flow: params.flow, saved: saved.entry.id, goal, source: saved.source, digest: digestOf(saved.source), vars, token: preview.token, expiresAt })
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
      checks: preview.commands.map(command => ({ name: scrub(command.role, 60) || 'check', command: scrubText(command.run, COMMAND_SHOWN) })),
      person,
      budget: { rounds: (policy.budget ?? DEFAULT_FLOW_BUDGET).rounds, withoutProgress: (policy.budget ?? DEFAULT_FLOW_BUDGET).withoutProgress },
      startsLeft: view.remaining,
      notes: [
        `It starts a new Team on ${machine}. Every seat works in a checkout of its own of ${project}, and the checks run there.`,
        'It runs the saved Flow as it is now. If the Flow changes before you start, you are asked to look again.',
        ...(seats.some(seat => seat.grant === 'publish' || seat.grant === 'merge') ? ['A seat in this Flow may publish or merge, as the Flow was saved.'] : []),
        ...(person.length ? ['A step that is yours to decide waits at the computer, not on this phone.'] : []),
      ],
    }
    return result
  }

  #agentLabel(candidate: { readonly seat: { readonly runtime: string }; readonly label: string; readonly runtimeName: string }): PhoneAgentLabel {
    // "Agent · Model · Effort", in the runtime's own labels: everything after the agent's name is what it runs.
    const model = scrub(candidate.label.split(' · ').slice(1).join(' · '), 60)
    return { name: scrub(candidate.runtimeName, 60) || 'Agent', ...(model ? { model } : {}), ...brandKeyField(this.#ports.brand?.(candidate.seat.runtime)) }
  }

  /**
   * Starts the Flow this device looked at under this key, once. The same key again, during the start or after it,
   * across a restart too, gets the first answer and starts nothing.
   */
  async start(device: PhoneCallerDevice, root: string | null, project: string, params: { readonly flow: string; readonly goal: string; readonly key: string }): Promise<{ readonly id: string; readonly run?: string } & Partial<PhoneStartRefused>> {
    const slot = this.#slot(device.id, params.key), pairing = this.#ports.pairing?.(device.id) ?? null
    const under = this.#starting.get(slot)
    if (under) return under
    const used = await this.#recordOf(device.id, params.key)
    // A start with this key may have begun while the record was read: its answer is this call's too.
    const begun = this.#starting.get(slot)
    if (begun) return begun
    if (used) return this.#answerOf(await this.#resolved(device.id, used))
    if (!await this.enabled(device.id)) return { id: '', ...OFF }
    if (root === null) return { id: '', ...refused('projectGone', 'That project is not open on the computer now, or more than one has its name.') }
    const held = this.#heldPreview(device.id, params.key)
    if (!held || held.root !== root || held.project !== project || held.flow !== params.flow || held.goal !== params.goal.trim()) return { id: '', ...refused('previewGone', PREVIEW_GONE) }
    // The saved text is read again now: an edit since the preview refuses, and nothing is counted.
    let saved: string
    try { saved = await this.#ports.source(root, held.saved) } catch { this.#previews.delete(slot); return { id: '', ...refused('flowGone', 'That Flow is no longer saved in this project.') } }
    if (digestOf(saved) !== held.digest) { this.#previews.delete(slot); return { id: '', ...refused('flowChanged', CHANGED) } }
    // Another call with this key may have arrived while the file was read.
    const racing = this.#starting.get(slot)
    if (racing) return racing
    const work = this.#admitted(device, slot, held, params.key, pairing)
    this.#starting.set(slot, work)
    try { return await work } finally { this.#starting.delete(slot) }
  }

  async #admitted(device: PhoneCallerDevice, slot: string, held: HeldPreview, key: string, pairing: number | null): Promise<{ readonly id: string; readonly run?: string } & Partial<PhoneStartRefused>> {
    const claim = await this.#ports.starts.claim(device.id, key, held.saved)
    if (claim.state === 'used') return this.#answerOf(await this.#resolved(device.id, claim.record))
    if (claim.state === 'refused') return { id: '', ...refused(claim.code, claim.problem) }
    this.#previews.delete(slot)
    // The link proved the phone when the call arrived. It may have been removed, or lost Run, while the Flow was read
    // and the key admitted: nothing starts for it then, and its count goes back.
    if (!this.#ports.paired(device.id)) {
      const gone = refused('failed', `This ${this.#ports.via ?? 'phone'} is no longer allowed to start work on this computer.`)
      await this.#ports.starts.settle(device.id, key, gone, claim.ticket).catch(() => {})
      return { id: '', ...gone }
    }
    const name = scrub(device.name, 40)
    try {
      const execution = await this.#ports.start(
        { root: held.root, source: held.source, token: held.token, sentence: held.goal, vars: held.vars },
        { via: this.#ports.via ?? 'phone', client: device.id, ...(name ? { name } : {}), request: key }, pairing)
      const answer = { id: execution.goal, run: execution.id }
      // A record that cannot be written leaves the key as starting: the stamp on the Run answers for it after a restart.
      await this.#ports.starts.settle(device.id, key, answer).catch(() => {})
      return answer
    } catch (error) {
      // A start can fail after its Run was made. The Run stands, so the key's answer is that Run, and its count stays.
      const made = this.#ports.runOfRequest(device.id, key)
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
      const answer = refused('failed', wireCodeOf(error) === 'refused'
        ? 'This Flow or its seating changed while it was starting. Look at it again and start it as a new request.'
        : error instanceof Error ? error.message : '')
      await this.#ports.starts.settle(device.id, key, answer, claim.ticket).catch(() => {})
      return { id: '', ...answer }
    }
  }

  /**
   * What became of a key, or null for one never used. Keys are kept for a while and in a file that may not be readable
   * later, so one with no record is looked for on the Runs themselves: the stamp the host wrote there outlives both,
   * and a request that made a Run never makes another.
   */
  async #recordOf(device: string, key: string): Promise<PhoneKeyRecord | null> {
    const record = await this.#ports.starts.record(device, key)
    if (record) return record
    const made = this.#ports.runOfRequest(device, key)
    if (!made) return null
    const base = { kind: 'start' as const, device, key, at: this.#ports.now(), flow: '' }
    return made.goal ? { ...base, state: 'started', id: made.goal, run: made.id }
      : made.running ? { ...base, state: 'starting' } : { ...base, state: 'failed', problem: RESTARTED, code: 'failed' }
  }

  /**
   * A key's record as it stands. One still `starting` with no start under way here was left by a desk that stopped
   * mid-start: the stamp the host wrote on a Run says whether one was made.
   */
  async #resolved(device: string, record: PhoneKeyRecord): Promise<PhoneKeyRecord> {
    if (record.kind !== 'start' || record.state !== 'starting') return record
    // Under way in this process: it is settled by the start itself, never from here.
    if (this.#starting.has(this.#slot(device, record.key))) return record
    const made = this.#ports.runOfRequest(device, record.key)
    // Journaled, its Team not yet made, and still running: the desk is finishing that start, so the key is not settled
    // yet. One that stopped with no Team was given up: nothing was started, and the key says so.
    if (made && !made.goal && made.running) return record
    return this.#ports.starts.settle(device, record.key, made?.goal ? { id: made.goal, run: made.id } : { problem: RESTARTED, code: 'failed' })
  }

  #answerOf(record: PhoneKeyRecord): { readonly id: string; readonly run?: string } & Partial<PhoneStartRefused> {
    if (record.kind !== 'start') return { id: '', ...refused('keyUsed', 'That key was used to stop a Run. Use a new one.') }
    if (record.state === 'started' && record.id && record.run) return { id: record.id, run: record.run }
    // Not settled yet, so not a failure: the phone keeps the request as sent and asks its receipt.
    if (record.state === 'starting') return { id: '', ...refused('keyUsed', STILL_FINISHING) }
    return { id: '', problem: record.problem ?? RESTARTED, code: record.code ?? 'failed' }
  }

  /**
   * Stops a Team's Run once for a key: the first answer is kept under the device and the key, and the same key again
   * answers it without stopping anything more. A key that started a Run is not a stop's key.
   */
  async stop(device: PhoneCallerDevice, team: string, key: string, stop: () => Promise<'stopped' | 'not-running'>): Promise<{ readonly state: 'stopped' | 'not-running' }> {
    const slot = this.#slot(device.id, key)
    const elsewhere = new Error('That key was already used for something else. Use a new one to stop this Run.')
    // The key is taken before anything is awaited, so a call that arrives while the first is still reading or
    // stopping waits for that one's answer instead of stopping again, or stopping another Team under the same key.
    const under = this.#stopping.get(slot)
    if (under) {
      if (under.team !== team) throw elsewhere
      return { state: await under.done }
    }
    if (this.#starting.has(slot)) throw elsewhere
    const done = (async () => {
      const used = await this.#recordOf(device.id, key)
      if (used?.kind === 'stop' && used.team === team) return used.result
      if (used || this.#starting.has(slot)) throw elsewhere
      const result = await stop()
      const kept = await this.#ports.starts.stopped(device.id, key, team, result).catch(() => null)
      return kept?.kind === 'stop' ? kept.result : result
    })()
    this.#stopping.set(slot, { team, done })
    try { return { state: await done } } finally { this.#stopping.delete(slot) }
  }

  /** What became of a key this device sent. Another device's key reads as unknown. */
  async receipt(device: PhoneCallerDevice, key: string): Promise<PhoneStartReceipt> {
    const slot = this.#slot(device.id, key)
    if (this.#starting.has(slot)) return { state: 'starting' }
    const record = await this.#recordOf(device.id, key)
    if (this.#starting.has(slot)) return { state: 'starting' }
    if (record?.kind === 'start') {
      const settled = await this.#resolved(device.id, record)
      if (settled.kind === 'start' && settled.state === 'started' && settled.id && settled.run) return { state: 'started', id: settled.id, run: settled.run }
      if (settled.kind === 'start' && settled.state === 'failed') return { state: 'failed', problem: settled.problem ?? RESTARTED, code: settled.code ?? 'failed' }
      return { state: 'starting' }
    }
    if (record) return { state: 'unknown' }
    return this.#heldPreview(device.id, key) ? { state: 'previewed' } : { state: 'unknown' }
  }
}
