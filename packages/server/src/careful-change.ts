import { findOption, HOST_APPROVALS_OPTION_ID, sessionKey, type AgentEvent, type AgentSession, type ConfigOption, type OptionValue, type RuntimeId, type SessionId } from '@harnessdesk/protocol'

import { called, freer } from './careful-start.js'
import { HOLD_WAIT_MS, setAndReadBack } from './ceilings/hold.js'
import { SETTABLE, within } from './client-agents.js'

/**
 * A model changed away from the desk never lets the agent do more without asking.
 *
 * Some agents move their permission mode, or offer another one, when the model changes; some say so a while after
 * they said yes, or with the first turn on the new model. So the conversation's controls are kept as they stood before
 * the change. What the agent loosened is put back, when it says so and again before a message leaves, and what will
 * not go back refuses the change, or the message once the change was answered.
 *
 * The person's own choice at the desk, and what an agent changes on the person's answer, are never taken back.
 */

type Address = { readonly runtime: RuntimeId; readonly sessionId: SessionId }

/** The desk stopped waiting for the agent's word on a setting it had already sent: it can still take effect. */
export class OptionUnconfirmed extends Error {}

/** One change of model or effort. Taken right before it. */
export interface CarefulHold {
  /** The conversation's controls as they stand now. */
  readonly options: () => readonly ConfigOption[]
  /** Runs one of the desk's own option changes. */
  readonly change: (set: () => Promise<void>) => Promise<void>
  /** Puts back what the agent loosened. Says what it could not, or null when the agent asks at least what it asked before. */
  readonly keep: () => Promise<string | null>
  /** False once the desk stopped waiting for one of the changes: another would only wait behind it. */
  readonly answered: () => boolean
}

interface Held {
  /** The controls as they stood before the change: nothing may let the agent do more. */
  before: readonly ConfigOption[]
  readonly model: OptionValue | undefined
  /** The agent said yes, or was seen on another model. Until then the change can still land, however late. */
  landed: boolean
  /** Some time into the first turn after it landed. What the agent changes from then on is not this change's doing. */
  until: number | null
  /** When the person last answered the agent, which can change what it may do. */
  answered: number | null
  putting: Promise<string | null> | null
  /** It would not go back. */
  stuck: boolean
  tries: number
}

const SETTLES_MS = 10_000, ANSWER_MS = 10_000
/** An agent that loosens its controls each time they are put back is not asked for ever. */
const TRIES = 5

const permits = (option: ConfigOption): boolean => option.category === '_permissions' || option.category === 'mode'
/** On the value that lets the agent do most, so nothing that comes after it asks less. */
const widest = (option: ConfigOption): boolean => option.type === 'boolean' ? option.currentValue : option.choices.find(choice => choice.value === option.currentValue)?.risk === 'high'
/** Known to ask as much as the control can. */
const asksMost = (option: ConfigOption): boolean => option.type === 'boolean' ? !option.currentValue
  : option.currentValue === option.carefulOrder?.[0] || option.currentValue === option.collaboration?.planValue
const planning = (option: ConfigOption): boolean => option.type === 'select' && option.collaboration?.planValue === option.currentValue

/**
 * The controls that let the agent do more than they did. One that went away, or came, with nothing to compare it with
 * counts unless it is known to ask as much: what an agent does without a control it had is not known. A model, an
 * effort and a speed say how well and how fast it works, never what it may do.
 */
export const loosened = (before: readonly ConfigOption[], now: readonly ConfigOption[]): readonly ConfigOption[] => {
  // The desk's own Approvals stand in for an agent that has not said it has permissions of its own. Once it says so
  // they show how it stood all along, so those are judged by what they are known to do, as a start judges them.
  const declared = !!findOption(before, HOST_APPROVALS_OPTION_ID) && !findOption(now, HOST_APPROVALS_OPTION_ID)
  return [...new Set([
    ...freer(before, now).filter(option => !SETTABLE.has(option.category ?? '') && !planning(option)),
    ...now.filter(option => permits(option) && !declared && !findOption(before, option.id) && !asksMost(option)),
    ...before.filter(option => permits(option) && option.id !== HOST_APPROVALS_OPTION_ID && !findOption(now, option.id) && !widest(option)),
  ])]
}

const standing = (live: AgentSession): readonly ConfigOption[] => live.markedOptions?.() ?? live.options()
const modelOf = (options: readonly ConfigOption[]): OptionValue | undefined => options.find(option => option.category === 'model')?.currentValue

const reason = (now: readonly ConfigOption[], option: ConfigOption): string => {
  const label = option.label.slice(0, 40)
  return findOption(now, option.id) ? `${label} is on “${called(option, option.currentValue)}”` : `it has no ${label} setting`
}

export class CarefulChanges {
  readonly #held = new Map<string, Held>()
  readonly #live: (at: Address) => AgentSession | null
  readonly #now: () => number

  constructor(live: (at: Address) => AgentSession | null, now: () => number = Date.now) { this.#live = live; this.#now = now }

  /** Undefined for a conversation that is not open. */
  hold(at: Address): CarefulHold | undefined {
    const live = this.#live(at)
    if (!live) return undefined
    const key = String(sessionKey(at.runtime, at.sessionId)), now = standing(live), earlier = this.#held.get(key)
    // One an earlier change left loosened is still measured against what it asked before that one.
    const before = earlier && (earlier.stuck || earlier.putting || loosened(earlier.before, now).length > 0) ? earlier.before : now
    const held: Held = { before, model: modelOf(now), landed: false, until: null, answered: null, putting: null, stuck: false, tries: 0 }
    this.#held.set(key, held)
    let answered = true
    return {
      answered: () => answered,
      options: () => (this.#live(at) ?? live).options(),
      change: async set => {
        try { await set(); held.landed = true } catch (error) {
          // A plain no is over. One the desk stopped waiting for is not.
          answered = !(error instanceof OptionUnconfirmed)
          if (answered) held.landed = true
          throw error
        }
      },
      keep: async () => {
        // One under way began before what is asked about now.
        await held.putting
        return this.#putBack(at, held)
      },
    }
  }

  /** Told of every event of an agent. */
  heard(runtime: RuntimeId, event: AgentEvent): void {
    if (this.#held.size === 0 || event.type !== 'session/options' && event.type !== 'turn/started' && event.type !== 'approval/resolved') return
    const at = { runtime, sessionId: event.sessionId }, key = String(sessionKey(at.runtime, at.sessionId)), held = this.#held.get(key)
    if (!held) return
    if (event.type === 'turn/started') { if (held.landed) held.until ??= this.#now() + SETTLES_MS; return }
    if (event.type === 'approval/resolved') {
      if (event.resolution?.outcome === 'decided' && event.resolution.decision.type !== 'cancel') held.answered = this.#now()
      return
    }
    const live = this.#live(at)
    if (!live) return
    if (!held.landed && modelOf(live.options()) !== held.model) held.landed = true
    if (this.#over(held)) { this.#held.delete(key); return }
    if (held.putting || loosened(held.before, standing(live)).length === 0) return
    if (held.answered !== null && this.#now() - held.answered < ANSWER_MS) { held.before = standing(live); return }
    void this.#putBack(at, held)
  }

  /** The person sets a permission at the desk, or a phone makes one more careful: that is what the agent may do from now on. */
  chosen(at: Address, id: string, value: OptionValue): void {
    const held = this.#held.get(String(sessionKey(at.runtime, at.sessionId))), live = held && this.#live(at)
    const now = live ? standing(live) : [], option = findOption(now, id)
    if (!held || !option || SETTABLE.has(option.category ?? '')) return
    // Chosen among the controls the agent has now: one it no longer has is not waited for.
    held.before = [...held.before.filter(one => one.id !== id && findOption(now, one.id)), { ...option, currentValue: value } as ConfigOption]
    held.stuck = false
    held.tries = 0
  }

  /** Before words go to the agent. Nothing to wait for unless a change of model has left it freer; rejects where that stays so. */
  ready(at: Address): Promise<void> | undefined {
    const key = String(sessionKey(at.runtime, at.sessionId)), held = this.#held.get(key), live = held && this.#live(at)
    if (!held || !live) return undefined
    if (this.#over(held)) { this.#held.delete(key); return undefined }
    if (!held.putting && loosened(held.before, standing(live)).length === 0) { held.stuck = false; return undefined }
    return this.#putBack(at, held).then(why => {
      if (why) throw new Error(`This agent may do more without asking since its model changed: ${why}. Choose another model, or set its permissions at the computer.`)
    })
  }

  #over(held: Held): boolean { return held.until !== null && this.#now() >= held.until && !held.stuck && !held.putting }

  #putBack(at: Address, held: Held): Promise<string | null> {
    return held.putting ??= this.#tryBack(at, held).finally(() => { held.putting = null })
  }

  async #tryBack(at: Address, held: Held): Promise<string | null> {
    const live = this.#live(at)
    // Asleep it does nothing, and it is looked at again before the next message.
    if (!live) return null
    const settings = loosened(held.before, standing(live)).flatMap(option => {
      const was = findOption(held.before, option.id)
      return was && was.currentValue !== option.currentValue ? [{ option: option.id, value: was.currentValue }] : []
    })
    // Whatever became of it, the conversation is read again below and judged by that alone.
    if (settings.length > 0 && held.tries++ < TRIES) await within(() => setAndReadBack(live, settings), null, HOLD_WAIT_MS)
    const now = standing(this.#live(at) ?? live), left = loosened(held.before, now)[0]
    held.stuck = left !== undefined
    return left ? reason(now, left) : null
  }
}
