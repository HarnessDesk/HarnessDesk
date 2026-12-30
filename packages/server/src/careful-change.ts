import { findOption, HOST_APPROVALS_OPTION_ID, sessionKey, type AgentEvent, type AgentSession, type Approval, type ApprovalDecision, type ConfigOption, type OptionValue, type RuntimeId, type SessionId } from '@harnessdesk/protocol'

import { called, freer } from './careful-start.js'
import { HOLD_WAIT_MS, setAndReadBack } from './ceilings/hold.js'
import { SETTABLE, within } from './client-agents.js'
import { standingAt, widening } from './kept-picks.js'
import { isSwitchPermission } from './switch-permissions.js'

/**
 * A model changed away from the desk never lets the agent do more without asking.
 *
 * Some agents move their permission mode, or offer another one, when the model changes; some say so a while after
 * they said yes, or with the first turn on the new model. So the conversation's controls are kept as they stood before
 * the change. What the agent loosened is put back, when it says so and again before a message leaves, and what will
 * not go back refuses the change, or the message once the change was answered.
 *
 * A change at the desk is never this one's to judge, and neither is a permission the person grants for good when the
 * agent asks. A yes to one command or one edit grants nothing beyond it.
 *
 * All of it is in memory. What outlives the app is the file of what a conversation was last on (`SessionPicks`), so
 * while a change is watched that file holds the permissions as careful as they stood before it (`kept`), and nothing is
 * sent before it does. The open that comes after a restart puts them back, and what it cannot place is held here again,
 * as it was before the restart (`opened`).
 */

type Address = { readonly runtime: RuntimeId; readonly sessionId: SessionId }

/** The desk stopped waiting for the agent's word on a setting it had already sent: it can still take effect. */
export class OptionUnconfirmed extends Error {
  /** Ends when the agent does answer, if it ever does. */
  readonly settled: Promise<unknown>
  constructor(message: string, settled: Promise<unknown> = new Promise(() => {})) { super(message); this.settled = settled }
}

/** One change of model or effort. It begins with the first setting that is sent: one that sends none leaves nothing behind. */
export interface CarefulHold {
  /** The conversation's controls as they stand now. */
  readonly options: () => readonly ConfigOption[]
  /** Runs one of the desk's own option changes. */
  readonly change: (id: string, value: OptionValue, set: () => Promise<void>) => Promise<void>
  /** Puts back what the agent loosened. Says what it could not, or null when the agent asks at least what it asked before. */
  readonly keep: () => Promise<string | null>
  /** False once the desk stopped waiting for one of the changes: another would only wait behind it. */
  readonly answered: () => boolean
}

/** A yes of the person that lets the agent do more from then on. It moves what it is about, by a step, and once. */
interface Grant {
  readonly approval: string
  readonly about: 'plan' | 'edits'
  /** The answer's own id, which for a mode is often the mode's. */
  readonly option: string
  /** The controls as they stood when the answer reached the agent, and until when a change is that answer's. */
  given: { readonly stood: readonly ConfigOption[]; readonly until: number } | null
}

/** A setting on its way to the agent. */
interface Sent { readonly id: string; readonly value: OptionValue; readonly from: OptionValue | undefined; readonly at: number; readonly settled?: Promise<unknown> }

interface Held {
  /** The controls as they stood before the change: nothing may let the agent do more. */
  before: readonly ConfigOption[]
  /** What the phone sent and the agent has not answered: it can still land, however late. */
  readonly waiting: Set<Sent>
  /** The controls the phone changed. One the desk sets again is the desk's. */
  readonly changed: Set<string>
  /** What the desk sends meanwhile. */
  readonly choosing: Set<Sent>
  /** The phone's change is under way: it is over once `keep` has judged it. */
  asking: boolean
  /** A turn began after what is still waiting. */
  turned: boolean
  /** Some time into the first turn after it landed. What the agent changes from then on is not this change's doing. */
  until: number | null
  grant: Grant | null
  putting: Promise<string | null> | null
  /** It would not go back. */
  stuck: boolean
  /** The ones an open found no place for. Nobody knows which asks more until the control says so: until then none is set. */
  readonly unplaced: Set<string>
  tries: number
  /** The desk's own chat, opened again (`reopened`): it is told what will not go back, and nothing is refused here. */
  told: Told | null
}

/** A permission as it was put back, or as the agent brought it, and as it stands now; without `now` it is gone. */
export type Told = (was: ConfigOption, now: ConfigOption | undefined) => void

const watching = (before: readonly ConfigOption[]): Held => ({ before, waiting: new Set(), changed: new Set(), choosing: new Set(), asking: false, turned: false, until: null, grant: null, putting: null, stuck: false, unplaced: new Set(), tries: 0, told: null })

const SETTLES_MS = 10_000, ANSWER_MS = 10_000
/** An agent that loosens its controls each time they are put back is not asked for ever. */
const TRIES = 5

const permits = (option: ConfigOption): boolean => option.category === '_permissions' || option.category === 'mode' || option.id === 'mode'
/** On the value that lets the agent do most, so nothing that comes after it asks less. */
export const widest = (option: ConfigOption): boolean => option.type === 'boolean' ? option.currentValue : option.choices.find(choice => choice.value === option.currentValue)?.risk === 'high'
/** Known to ask as much as the control can. */
const asksMost = (option: ConfigOption): boolean => option.type === 'boolean' ? !option.currentValue
  : option.currentValue === option.carefulOrder?.[0] || option.currentValue === option.collaboration?.planValue
const planning = (option: ConfigOption): boolean => option.type === 'select' && option.collaboration?.planValue === option.currentValue

/** Whether a permission that moved lets the agent do more, judged as the desk judges one it kept. What cannot be told counts as more. */
const widens = (was: ConfigOption, option: ConfigOption): boolean => {
  if (option.type !== was.type) return !asksMost(option)
  if (planning(was)) return true
  return widening(standingAt(option, was, option.currentValue), option.currentValue, true) !== 'notWider'
}

/**
 * The controls that let the agent do more than they did. One that went away, or came, with nothing to compare it with
 * counts unless it is known to ask as much: what an agent does without a control it had is not known. A model, an
 * effort and a speed say how well and how fast it works, never what it may do.
 */
export const loosened = (before: readonly ConfigOption[], now: readonly ConfigOption[]): readonly ConfigOption[] => {
  // The desk's own Approvals stand in for an agent that has not said it has permissions of its own. Once it says so
  // they show how it stood all along, so those are judged by what they are known to do, as a start judges them.
  const declared = !!findOption(before, HOST_APPROVALS_OPTION_ID) && !findOption(now, HOST_APPROVALS_OPTION_ID)
  const more = new Set(freer(before, now))
  return [...new Set([
    ...now.filter(option => {
      const was = findOption(before, option.id)
      if (was && was.currentValue !== option.currentValue && (permits(option) || permits(was))) return widens(was, option)
      return more.has(option) && !SETTABLE.has(option.category ?? '') && !planning(option)
    }),
    ...now.filter(option => permits(option) && !declared && !findOption(before, option.id) && !asksMost(option)),
    ...before.filter(option => permits(option) && option.id !== HOST_APPROVALS_OPTION_ID && !findOption(now, option.id) && !widest(option)),
  ])]
}

const standing = (live: AgentSession): readonly ConfigOption[] => live.markedOptions?.() ?? live.options()
const current = (options: readonly ConfigOption[], id: string): OptionValue | undefined => findOption(options, id)?.currentValue

/**
 * What the person's answer grants for good, if anything: a way out of planning, or edits from now on. A standing yes to
 * a command, a tool or a site is a rule the agent keeps to itself, and none of its controls moves with it.
 */
const grantOf = (approval: Approval, decision: ApprovalDecision): Grant | null => {
  if (decision.type !== 'option' || !('options' in approval)) return null
  const intent = approval.options.find(option => option.id === decision.optionId)?.intent
  const about = approval.type === 'permission' && approval.asks === 'plan' && (intent === 'approve' || intent === 'approveAlways') ? 'plan'
    : intent === 'approveAlways' && (approval.type === 'fileChange' || approval.type === 'permission' && !!approval.changes?.length) ? 'edits' : null
  return about && { approval: String(approval.id), about, option: decision.optionId, given: null }
}

/** Whether a control that now lets the agent do more is what the person's yes was about. */
const covers = (grant: Grant, before: ConfigOption | undefined, option: ConfigOption): boolean => {
  if (!permits(option) || option.type !== 'select' || !before) return false
  const names = option.choices.some(choice => choice.value === grant.option)
  if (names && option.currentValue !== grant.option) return false
  const order = option.carefulOrder ?? [], from = order.indexOf(String(before.currentValue))
  // A list that says nothing of its choices: only the answer itself can say which one it means.
  const silent = order.length === 0 && option.choices.every(choice => choice.risk === undefined)
  // Leaving a plan is a change of mode by its nature, so it can say even the widest one, by name.
  if (grant.about === 'plan') return (option.category === 'mode' || !!option.collaboration) &&
    (names || option.collaboration?.actValue === option.currentValue || !silent && !widest(option))
  return !widest(option) && (order.length > 0 ? from >= 0 && order.indexOf(option.currentValue) === from + 1 : names || !silent)
}

const reason = (now: readonly ConfigOption[], option: ConfigOption): string => {
  const label = option.label.slice(0, 40)
  return findOption(now, option.id) ? `${label} is on “${called(option, option.currentValue)}”` : `it has no ${label} setting`
}
const refusal = (why: string): Error => new Error(`This agent may do more without asking since its model changed: ${why}. Choose another model, or set its permissions at the computer.`)

export class CarefulChanges {
  readonly #held = new Map<string, Held>()
  /** Conversations whose model was last changed away from the desk. */
  readonly #away = new Set<string>()
  readonly #live: (at: Address) => AgentSession | null
  readonly #now: () => number
  readonly #save: (at: Address) => Promise<boolean>

  /** `save` writes down what the conversation is on, with `kept` for its permissions, and says whether the disk holds it. */
  constructor(live: (at: Address) => AgentSession | null, now: () => number = Date.now, save: (at: Address) => Promise<boolean> = async () => true) {
    this.#live = live
    this.#now = now
    this.#save = save
  }

  /**
   * The conversation's permissions as the next start of the app is to find them: as they stand, but for one that lets
   * the agent do more since the change, which stays what it was before. Null once no change is watched any more.
   */
  kept(at: Address): readonly ConfigOption[] | null {
    const held = this.#held.get(String(sessionKey(at.runtime, at.sessionId)))
    if (!held || this.#ended(at, held)) return null
    const live = this.#live(at), now = live ? standing(live) : held.before, left = new Set((held.told ? this.#more(held, now) : loosened(held.before, now)).map(option => option.id))
    if (held.told && left.size === 0) return null
    // Every control the file keeps as a permission, and those are more than the ones known by their kind.
    const own = (option: ConfigOption): boolean => (permits(option) || isSwitchPermission(option)) && option.category !== 'model' && option.id !== 'model' && option.id !== HOST_APPROVALS_OPTION_ID
    return [
      ...now.filter(option => own(option) && !left.has(option.id)),
      ...held.before.filter(option => own(option) && left.has(option.id)),
      // One that came with the model stood on nothing before: kept as careful as it is known to go, or not at all.
      ...now.filter(option => own(option) && left.has(option.id) && !findOption(held.before, option.id)).flatMap(option => {
        const careful = option.type === 'boolean' ? false : option.carefulOrder?.[0]
        return careful === undefined ? [] : [{ ...option, currentValue: careful } as ConfigOption]
      }),
    ]
  }

  /** Undefined for a conversation that is not open. */
  hold(at: Address): CarefulHold | undefined {
    const live = this.#live(at)
    if (!live) return undefined
    const key = String(sessionKey(at.runtime, at.sessionId))
    let held: Held | undefined, answered = true, saved = false
    return {
      answered: () => answered,
      options: () => (this.#live(at) ?? live).options(),
      change: async (id, value, set) => {
        const mine = held ??= this.#begin(at, live)
        mine.asking = true
        // On the disk before it is sent: the app can be quit before the agent answers. Once is enough: the measure stays,
        // and a change that puts an earlier one back must not wait for a disk.
        if (!saved) {
          const away = this.#away.has(key)
          this.#away.add(key)
          saved = await this.#save(at)
          if (!saved) {
            if (!away) this.#away.delete(key)
            throw new Error('This change could not be saved on the computer, so nothing was changed. Try again.')
          }
        }
        const sent: Sent = { id, value, from: current(standing(live), id), at: this.#now() }
        if (mine.waiting.size === 0) mine.turned = false
        mine.waiting.add(sent)
        const landed = (): void => { if (mine.waiting.delete(sent)) this.#landed(mine, id) }
        try { await set(); landed() } catch (error) {
          if (error instanceof OptionUnconfirmed) {
            answered = false
            void error.settled.then(landed, () => { mine.waiting.delete(sent) })
          } else mine.waiting.delete(sent)
          throw error
        }
      },
      keep: async () => {
        if (!held) return null
        // One under way began before what is asked about now.
        await held.putting
        const why = await this.#putBack(at, held)
        held.asking = false
        this.#ended(at, held)
        return why
      },
    }
  }

  /** Whether its model was last changed away from the desk. The file of what it was last on says so too. */
  away(at: Address): boolean { return this.#away.has(String(sessionKey(at.runtime, at.sessionId))) }

  /**
   * The desk opened the conversation again, and set what it was last on. A model that was changed away from the desk
   * can loosen as much as it did the first time, so it is watched the same way, from how the conversation stands now,
   * or from the measure of a change that is not over yet.
   *
   * `unplaced` are the permissions kept for it that the open could not put back. Where the agent does more than one of
   * those let it, that one is the measure, and no message goes until it is back or the person chose: a restart settles
   * nothing. Answers with the ones that are held so.
   */
  opened(at: Address, live: AgentSession, away: boolean, unplaced: ReadonlyMap<string, { readonly value: string; readonly label?: string }> = new Map()): readonly string[] {
    const key = String(sessionKey(at.runtime, at.sessionId))
    if (away) this.#away.add(key)
    if (!this.#away.has(key)) return []
    const now = standing(live), earlier = this.#held.get(key), going = earlier && !this.#ended(at, earlier) ? earlier : undefined
    const was = [...unplaced].map(([id, { value, label = value }]): ConfigOption => {
      const option = findOption(now, id), choice = { value, label }
      if (!option) return { id, type: 'select', category: '_permissions', label: 'permission', currentValue: value, choices: [choice] }
      return option.type === 'boolean' ? { ...option, currentValue: value === 'true' }
        : { ...option, currentValue: value, choices: option.choices.some(one => one.value === value) ? option.choices : [...option.choices, choice] }
    })
    const held = going ?? watching([...now.filter(option => !unplaced.has(option.id)), ...was])
    const left = new Set(loosened(held.before, now).map(option => option.id)), kept = [...unplaced.keys()].filter(id => left.has(id))
    for (const id of kept) held.unplaced.add(id)
    held.changed.add('model')
    held.until = null
    held.stuck = left.size > 0
    held.tries = 0
    this.#held.set(key, held)
    return kept
  }

  /**
   * The desk opened a chat of its own again and set something for it. Its model can loosen as late as one from a phone
   * does, so until its first message has gone each permission of `before` is held to what it was put back to, or came
   * back on. What will not go back is `told`, once, and the watch is over. With an empty `before` none is left of an
   * earlier open. A change from a phone is watched by itself, and more strictly.
   */
  reopened(at: Address, before: readonly ConfigOption[], told: Told = () => {}): void {
    const key = String(sessionKey(at.runtime, at.sessionId)), earlier = this.#held.get(key)
    if (this.#away.has(key) || earlier && !earlier.told && !this.#ended(at, earlier)) return
    this.#held.delete(key)
    // What that one still has on its way is no word on this open.
    if (earlier?.told) earlier.told = () => {}
    if (before.length === 0) return
    const held = { ...watching(before), told }
    held.changed.add('model')
    this.#held.set(key, held)
  }

  /** Told of every event of an agent. */
  heard(runtime: RuntimeId, event: AgentEvent): void {
    if (this.#held.size === 0 || !('sessionId' in event) || event.sessionId === undefined) return
    const at = { runtime, sessionId: event.sessionId }, held = this.#held.get(String(sessionKey(at.runtime, at.sessionId)))
    if (!held) return
    if (event.type === 'turn/started') {
      if (held.told) this.#over(at, held)
      else if (held.waiting.size > 0) held.turned = true
      else held.until ??= this.#now() + SETTLES_MS
    } else if (event.type === 'turn/completed' && held.turned) {
      // A whole turn went by: what was never answered is not waited for beyond the next one.
      for (const sent of [...held.waiting]) { held.waiting.delete(sent); this.#landed(held, sent.id) }
    } else if (event.type === 'approval/resolved' && held.grant?.approval === String(event.approvalId)) {
      const live = event.resolution.outcome === 'decided' ? this.#live(at) : null
      if (live) held.grant.given = { stood: standing(live), until: this.#now() + ANSWER_MS }
      else held.grant = null
    } else if (event.type === 'session/options') this.#look(at, held)
  }

  /** The person answers what the agent asked, at the desk or on a phone. What the desk settles by itself is nobody's yes. */
  answering(at: Address, approval: Approval, decision: ApprovalDecision): void {
    const held = this.#held.get(String(sessionKey(at.runtime, at.sessionId)))
    if (held) held.grant = grantOf(approval, decision) ?? held.grant
  }

  /**
   * A setting leaves the desk for the agent. One the phone's change sends is known by its value. Any other is the
   * desk's own, and a model with everything it brings: once the agent took it, the conversation is measured from there.
   */
  choosing(at: Address, id: string, value: OptionValue, settled: Promise<unknown>): void {
    const key = String(sessionKey(at.runtime, at.sessionId)), watched = this.#held.get(key), held = watched && !this.#ended(at, watched) ? watched : undefined, live = this.#live(at)
    if (!live || held && [...held.waiting].some(sent => sent.id === id && sent.value === value)) return
    if (!held) {
      if (this.#away.has(key) && (id === 'model' || findOption(standing(live), id)?.category === 'model')) void settled.then(async () => { this.#away.delete(key); await this.#save(at) }).catch(() => {})
      return
    }
    const stood = new Set(loosened(held.before, standing(live)).map(option => option.id))
    const choice: Sent = { id, value, from: current(standing(live), id), at: this.#now(), settled }
    held.choosing.add(choice)
    void settled.then(() => this.#chosen(at, held, choice, stood), () => {}).finally(() => { held.choosing.delete(choice); this.#look(at, held) })
  }

  /** Before words go to the agent. Nothing to wait for unless a change of model has left it freer; rejects where that stays so. */
  ready(at: Address): Promise<void> | undefined {
    const held = this.#held.get(String(sessionKey(at.runtime, at.sessionId))), live = held && this.#live(at)
    if (!held || !live || this.#ended(at, held)) return undefined
    if (this.#choosing(held).size === 0 && !held.putting && this.#more(held, standing(live)).length === 0) { held.stuck = false; return undefined }
    return within(() => Promise.allSettled([...held.choosing].map(choice => choice.settled)), null, HOLD_WAIT_MS)
      .then(() => this.#putBack(at, held)).then(why => { if (why) throw refusal(why) })
  }

  /** The last look, as the words leave: nothing is waited for between this and the send. */
  assertReady(at: Address): void {
    const held = this.#held.get(String(sessionKey(at.runtime, at.sessionId))), live = held && this.#live(at)
    if (!held || !live || this.#ended(at, held)) return
    const now = standing(live), left = this.#more(held, now)[0]
    if (left && !this.#tell(at, held, now)) throw refusal(reason(now, left))
  }

  #begin(at: Address, live: AgentSession): Held {
    const key = String(sessionKey(at.runtime, at.sessionId)), now = standing(live), earlier = this.#held.get(key)
    // What an earlier change left loosened, or can still bring, is measured against what the conversation asked before that one.
    if (earlier && !this.#ended(at, earlier)) {
      if (earlier.told) {
        // The phone's from here, measured against what a late model of the desk's own had not given back yet.
        const left = new Set(this.#more(earlier, now).map(option => option.id))
        earlier.before = [...now.filter(option => !left.has(option.id)), ...earlier.before.filter(option => left.has(option.id))]
        earlier.told = null
      } else if (!earlier.stuck && !earlier.putting && loosened(earlier.before, now).length === 0) earlier.before = now
      earlier.tries = 0
      return earlier
    }
    const fresh = watching(now)
    this.#held.set(key, fresh)
    return fresh
  }

  #landed(held: Held, id: string): void {
    held.changed.add(id)
    held.until = null
    if (held.waiting.size === 0) held.turned = false
  }

  #chosen(at: Address, held: Held, choice: Sent, stood: ReadonlySet<string>): void {
    const live = this.#live(at)
    if (!live) return
    const now = standing(live), option = findOption(now, choice.id), permission = !!option && permits(option)
    // What the phone's change had loosened before the desk's is still that one's, unless the person chose just that. With a
    // permission chosen among those the agent has, one it no longer has is not waited for.
    const left = loosened(held.before, now).filter(one => (option?.category !== 'model' || stood.has(one.id)) && one.id !== choice.id && !(permission && !findOption(now, one.id)))
    held.unplaced.delete(choice.id)
    held.before = [
      ...now.flatMap(one => one.id === choice.id ? [{ ...one, currentValue: choice.value } as ConfigOption] : left.some(kept => kept.id === one.id) ? [] : [one]),
      ...left.flatMap(one => findOption(held.before, one.id) ?? []),
    ]
    // The desk chose the model again, so the phone's no longer runs. An effort is its model's.
    if (option?.category === 'model') held.changed.clear()
    else held.changed.delete(choice.id)
    held.stuck = left.length > 0
    held.tries = 0
    // The model is the desk's own from here, but for what the phone's had loosened: an open watches the chat until that is settled.
    if (left.length === 0 && (option?.category === 'model' || held.changed.size === 0 && held.waiting.size === 0 && !held.asking)) this.#away.delete(String(sessionKey(at.runtime, at.sessionId)))
    void this.#save(at)
  }

  /** The agent said where its controls stand. */
  #look(at: Address, held: Held): void {
    const live = this.#live(at)
    if (!live) return
    const now = standing(live)
    for (const sent of [...held.waiting]) if (current(now, sent.id) !== sent.from) { held.waiting.delete(sent); this.#landed(held, sent.id) }
    // What comes with a choice at the desk is the desk's: it is looked at when the agent has answered that one.
    if (this.#choosing(held).size > 0 || this.#ended(at, held)) return
    this.#granted(at, held, now)
    if (!held.putting && this.#more(held, now).length > 0) void this.#putBack(at, held)
  }

  /** What the agent changes on the person's own standing yes is the measure from then on. */
  #granted(at: Address, held: Held, now: readonly ConfigOption[]): void {
    const grant = held.grant, given = grant?.given
    if (!grant || !given) return
    if (this.#now() >= given.until) { held.grant = null; return }
    const moved = loosened(held.before, now).filter(option => current(given.stood, option.id) !== option.currentValue && covers(grant, findOption(held.before, option.id), option))
    if (moved.length === 0) return
    held.before = [...held.before.filter(one => !moved.some(option => option.id === one.id)), ...moved]
    held.grant = null
    void this.#save(at)
  }

  /** Over once nothing is on its way and either nothing of the phone's change is left or its first turn is well under way. */
  #ended(at: Address, held: Held): boolean {
    if (held.asking || held.stuck || held.putting || held.waiting.size > 0 || this.#choosing(held).size > 0) return false
    if (held.changed.size > 0 && (held.until === null || this.#now() < held.until)) return false
    this.#over(at, held)
    return true
  }

  #over(at: Address, held: Held): void {
    held.changed.clear()
    const key = String(sessionKey(at.runtime, at.sessionId))
    if (this.#held.get(key) === held) this.#held.delete(key)
  }

  /** Hands on what will not go back in a chat of the desk's own, and says whether it is one. */
  #tell(at: Address, held: Held, now: readonly ConfigOption[]): boolean {
    if (!held.told) return false
    const left = this.#more(held, now)
    if (left.length > 0) this.#over(at, held)
    for (const { id } of left) held.told(findOption(held.before, id)!, findOption(now, id))
    return true
  }

  /** What the desk chose and the agent has still to answer. One it never answers is not waited for for ever. */
  #choosing(held: Held): ReadonlySet<Sent> {
    for (const choice of held.choosing) if (this.#now() - choice.at >= SETTLES_MS) held.choosing.delete(choice)
    return held.choosing
  }

  /** What the conversation may do more than before, but for a choice at the desk that is on its way. */
  #more(held: Held, now: readonly ConfigOption[]): readonly ConfigOption[] {
    const choosing = [...this.#choosing(held)]
    return loosened(held.before, now).filter(option => !choosing.some(choice => choice.id === option.id && choice.value === option.currentValue) &&
      // In a chat of the desk's own only one it was opened with counts, and only once it moved or went: a control that comes later took nothing back.
      (!held.told || (current(held.before, option.id) ?? option.currentValue) !== current(now, option.id)))
  }

  #putBack(at: Address, held: Held): Promise<string | null> {
    return held.putting ??= this.#tryBack(at, held).finally(() => { held.putting = null; void this.#save(at) })
  }

  async #tryBack(at: Address, held: Held): Promise<string | null> {
    const live = this.#live(at)
    // Asleep it does nothing, and it is looked at again before the next message.
    if (!live) return null
    const settings = this.#more(held, standing(live)).flatMap(option => {
      const was = findOption(held.before, option.id)
      if (was && held.unplaced.has(option.id) && widening(option, was.currentValue, true) !== 'notWider') return []
      return was && was.currentValue !== option.currentValue ? [{ option: option.id, value: was.currentValue }] : []
    })
    // Whatever became of it, the conversation is read again below and judged by that alone.
    if (settings.length > 0 && held.tries++ < TRIES) await within(() => setAndReadBack(live, settings), null, HOLD_WAIT_MS)
    const now = standing(this.#live(at) ?? live), left = this.#more(held, now)[0]
    if (this.#tell(at, held, now)) return null
    held.stuck = left !== undefined
    return left ? reason(now, left) : null
  }
}
