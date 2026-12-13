import { realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'

import {
  findOption,
  within,
  type AgentSession,
  type CapabilityGrant,
  type CeilingControl,
  type CeilingLevel,
  type CeilingSetting,
  type ConfigOption,
  type GrantControl,
  type GrantDimHold,
  type OptionValue,
  type SeatCeiling,
  type WriteRootsReadback,
} from '@harnessdesk/protocol'

export interface SeatHold {
  readonly ceiling: SeatCeiling
  readonly how: string | null
  readonly why: string | null
}

const said = (option: ConfigOption | undefined, value: OptionValue): string => {
  if (option?.type === 'select') return option.choices.find((choice) => choice.value === value)?.label ?? String(value)
  if (option?.type === 'boolean') return value === true ? 'on' : 'off'
  return String(value)
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Whether a hold has been given up on: it waited on its agent as long as it would, and what it goes on to do is no longer wanted. An
 * attempt that finds it so sets nothing more on its agent.
 */
export interface Patience {
  spent: boolean
}

/** What a hold says of an agent that did not answer it in time. */
export const UNANSWERED = 'This agent did not answer in time.'

/**
 * Told, once, when an attempt that was given up on has ended at last, however it ended. A control it had already asked its agent for
 * is taken, or turned away, whenever the agent answers, and that can be after a later hold has read the handle back: what that hold
 * proved is then not known to be true of it. An attempt that ended in time is never told of, nor one that never ends.
 */
export type LateEnd = () => void

/**
 * Told, once, as an attempt gives up on its agent: before the attempt's own answer is given, and with the call it gave up on not over.
 * That call may go on to change what the agent has, and an agent can apply a write before it replies, so from here until the
 * attempt's `LateEnd` nothing a later hold reads back of that agent is known to be where it stays. An attempt that ended in time never
 * says it. A caller that counts what it says pairs it with `LateEnd`, which is told when the call ends, if it ever does.
 */
export type GaveUp = () => void

/** What a hold says of limits it read back while a call it, or an earlier one, gave up on may still change what its agent has. */
export const UNSETTLED = 'This agent was slow to answer an earlier request, so what it reads back cannot be relied on.'

/** What a hold says of a list that its agent says waits for its next turn, and says nothing more of. */
const FOLDERS_WAIT = 'The folders it was told wait for its next turn, and are not read back until then.'

/** What a handle's agent has not answered yet, as the host counts it: `calls` still outstanding, and `epoch` the number that have ended. */
export interface Outstanding {
  readonly calls: number
  readonly epoch: number
}

/**
 * Why what a Seat read back of its handle can no longer be relied on, asked again some time after it was read: a call a hold gave up on
 * is outstanding now, or one has ended since (an agent can apply a write before it replies). Null while nothing moved.
 */
export const unsettledSince = (read: Outstanding, now: Outstanding): string | null => read.calls === now.calls && read.epoch === now.epoch ? null : UNSETTLED

/**
 * What a hold proved, kept only as far as it can be relied on: every dimension it called held is only asked, with no way it was held
 * and `why` in place of one. A dimension that was only asked already keeps the reason it was, and one the grant does not narrow stays none.
 */
export const askedHold = (hold: GrantHold, why: string): GrantHold => ({
  level: hold.level && hold.level.ceiling.hold === 'held' ? { ceiling: { level: hold.level.ceiling.level, hold: 'asked' }, how: null, why } : hold.level,
  write: hold.write && hold.write.hold === 'held' ? { hold: 'asked', how: null, why } : hold.write,
  // That a list waits for its turn proves nothing, so it is not taken back: a turn that ends still reads the list again.
  ...(hold.queued ? { queued: true } : {}),
})

/** Set every setting, then read each back; the first that does not take says why, or null when all did. */
export const setAndReadBack = async (
  session: Pick<AgentSession, 'options' | 'setOption'>,
  settings: readonly CeilingSetting[],
  patience?: Patience,
): Promise<string | null> => {
  for (const setting of settings) {
    if (patience?.spent) return UNANSWERED
    const option = findOption(session.options(), setting.option)
    try {
      await session.setOption(setting.option, setting.value)
    } catch (error) {
      return `${option?.label ?? setting.option} could not be set to ${said(option, setting.value)}: ${messageOf(error)}`
    }
  }
  const reported = session.options()
  for (const setting of settings) {
    const option = findOption(reported, setting.option)
    if (option?.currentValue !== setting.value) {
      return option
        ? `${option.label} reads back as ${said(option, option.currentValue)}, not ${said(option, setting.value)}`
        : `${setting.option} is not a control this conversation reports any more`
    }
  }
  return null
}

/** Set every runtime control and call the ceiling held only after reading each value back. */
export const holdCeiling = async (
  session: Pick<AgentSession, 'options' | 'setOption'>,
  level: CeilingLevel,
  control: CeilingControl | undefined,
  patience?: Patience,
): Promise<SeatHold> => {
  if (!control) return { ceiling: { level, hold: 'asked' }, how: null, why: null }
  const failed = await setAndReadBack(session, control.settings, patience)
  if (failed) return { ceiling: { level, hold: 'asked' }, how: null, why: failed }
  return { ceiling: { level, hold: 'held' }, how: control.how, why: null }
}

/** How each narrowed dimension of a grant was held: `null` where the grant narrows nothing there. */
export interface GrantHold {
  readonly level: SeatHold | null
  readonly write: GrantDimHold | null
  /**
   * The write list waits for its agent's next turn, which the agent said outright (`WriteRootsReadback.queued`): it is only asked
   * until a turn that ends has carried it, and the host reads it back again then. Set only while it waits; never on the wire.
   */
  readonly queued?: boolean
}

/** How long a hold waits on its agent: as long as the plan lets a helper that is not yet placed be waited for. */
export const HOLD_WAIT_MS = 10_000

/** A hold in which nothing was proved: every dimension the grant narrows is only asked, and says why. */
export const askedGrant = (grant: CapabilityGrant, why: string): GrantHold => ({
  level: grant.level === 'any' ? null : { ceiling: { level: grant.level, hold: 'asked' }, how: null, why },
  write: grant.write === 'any' ? null : { hold: 'asked', how: null, why },
})

/**
 * Runs `work` for no longer than `waitMs`. Past it the answer is `late`, and `work` has been told it was given up on, so that what it
 * would go on to set on its agent is not set: an attempt that waits for ever would hold up every one queued behind it on a handle.
 * `gaveUp` is told as it gives up, before `late` is the answer, and `lateEnd` when `work` then ends, if it does, by which time the answer
 * it gave up on may be one the caller no longer trusts: what the call that was given up on changes is not over until then.
 */
const bounded = async <T>(waitMs: number, work: (patience: Patience) => Promise<T>, late: T, lateEnd?: LateEnd, gaveUp?: GaveUp): Promise<T> => {
  const patience: Patience = { spent: false }
  let timer: ReturnType<typeof setTimeout> | undefined
  const given = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      patience.spent = true
      try { gaveUp?.() } catch { /* a notice that fails is not a failure of the attempt it tells of */ }
      resolve(late)
    }, waitMs)
  })
  try {
    const running = work(patience)
    if (lateEnd) {
      const ended = (): void => {
        if (!patience.spent) return
        try { lateEnd() } catch { /* a notice that fails is not a failure of the attempt it tells of */ }
      }
      void running.then(ended, ended)
    }
    return await Promise.race([running, given])
  } finally { clearTimeout(timer) }
}

/**
 * A folder as the disk has it, every `..` and link followed, or null when that cannot be said: a path that is not a full one (the
 * disk would read it against this host's own working folder, which nobody chose), one that is not there, and a link that leads nowhere.
 */
const resolved = async (folder: string): Promise<string | null> => {
  if (!isAbsolute(folder)) return null
  try { return await realpath(folder) } catch { return null }
}

/**
 * Hold each narrowed dimension a runtime can hold, and call it held only after its readback. The folders a runtime reads back, and
 * the folder the agent works in, are judged where they lead, not as they are spelled, against the grant's own, which the host stored
 * as real paths: one that cannot be followed on the disk is only asked, never held. An agent that does not answer within `waitMs` is
 * only asked too, and is set nothing more; `gaveUp` is told as it gives up, and `lateEnd` when the attempt that was given up on ends at last.
 */
export const holdGrant = (
  session: Pick<AgentSession, 'options' | 'setOption' | 'writeRoots'>,
  grant: CapabilityGrant,
  controls: { readonly ceiling?: CeilingControl; readonly write?: GrantControl },
  cwd: string,
  waitMs: number = HOLD_WAIT_MS,
  lateEnd?: LateEnd,
  gaveUp?: GaveUp,
): Promise<GrantHold> => bounded(waitMs, (patience) => holdWithin(session, grant, controls, cwd, patience), askedGrant(grant, UNANSWERED), lateEnd, gaveUp)

const holdWithin = async (
  session: Pick<AgentSession, 'options' | 'setOption' | 'writeRoots'>,
  grant: CapabilityGrant,
  controls: { readonly ceiling?: CeilingControl; readonly write?: GrantControl },
  cwd: string,
  patience: Patience,
): Promise<GrantHold> => {
  const level = grant.level === 'any' ? null : await holdCeiling(session, grant.level, controls.ceiling, patience)
  if (grant.write === 'any') return { level, write: null }
  // A read level the runtime holds bars every write: nothing more is set, and no write readback is asked for.
  if (level?.ceiling.hold === 'held' && level.ceiling.level === 'read') return { level, write: { hold: 'held', how: level.how, why: null } }
  const allowed = grant.write
  const asked = (why: string): GrantHold => ({ level, write: { hold: 'asked', how: null, why } })
  const control = controls.write
  if (!control) return asked('This agent is told its folders, and nothing reads them back.')
  if (control.includesCwd) {
    const here = await resolved(cwd)
    if (here === null) return asked('The folder this agent works in could not be checked.')
    if (!allowed.some((root) => within(here, root))) return asked('The folder this agent works in is not one it may change.')
  }
  const failed = await setAndReadBack(session, control.settings, patience)
  if (failed) return asked(failed)
  if (!session.writeRoots) return asked('This agent does not say which folders it may change.')
  let readback: WriteRootsReadback
  try {
    readback = await session.writeRoots()
  } catch (error) {
    return asked(`Its folders could not be read back: ${messageOf(error)}`)
  }
  // Folders that wait for the agent's next turn are not a reading of them, whatever else is said: the list is asked, and the host
  // reads it again once a turn has ended.
  if (readback.queued === true) return { ...asked(readback.why ?? FOLDERS_WAIT), queued: true }
  if (readback.why !== null) return asked(readback.why)
  if (readback.helpers === 'unknown') return asked('Helpers this agent starts may not keep these folders.')
  // `within` is a test of spelling: a root written inside a folder by a `..`, or through a link, can lead out of it. So each root is
  // followed on the disk first, and what cannot be followed is one nothing can be said of.
  for (const root of readback.roots) {
    // What a runtime answers is what it says, not what the type says: a root that is not text is not a path, and is not printed.
    if (typeof root !== 'string') return asked('It may change a folder that was not given as a path, so it could not be checked.')
    const real = await resolved(root)
    if (real === null) return asked(`It may change ${root}, which could not be checked.`)
    if (!allowed.some((entry) => within(real, entry))) return asked(`It may also change ${real}.`)
  }
  return { level, write: { hold: 'held', how: control.how, why: null, temporary: readback.temporary } }
}

/** What the options a hold would set are at now, to be set again if the hold is not kept: only those the agent reports. */
export const currentSettings = (
  session: Pick<AgentSession, 'options'>,
  controls: { readonly ceiling?: CeilingControl; readonly write?: GrantControl },
): readonly CeilingSetting[] => {
  const named = new Set([...(controls.ceiling?.settings ?? []), ...(controls.write?.settings ?? [])].map((setting) => setting.option))
  const reported = session.options()
  return [...named].flatMap((option) => {
    const value = findOption(reported, option)?.currentValue
    return value === undefined ? [] : [{ option, value }]
  })
}

/**
 * Sets each option of `settings` that is not at its value back to it, one by one: one that cannot be set does not stop the rest, and
 * the agent that does not answer is waited on no longer than a hold waits, `gaveUp` is told as it gives up, and `lateEnd` when it then
 * answers, or refuses, at last. Nothing is claimed of an option put back; it is only not left where a hold that was not kept set it.
 */
export const restoreSettings = (
  session: Pick<AgentSession, 'options' | 'setOption'>,
  settings: readonly CeilingSetting[],
  waitMs: number = HOLD_WAIT_MS,
  lateEnd?: LateEnd,
  gaveUp?: GaveUp,
): Promise<void> => bounded(waitMs, async (patience) => {
  for (const setting of settings) {
    if (patience.spent) return
    if (findOption(session.options(), setting.option)?.currentValue === setting.value) continue
    try { await session.setOption(setting.option, setting.value) } catch { /* the agent keeps what it has */ }
  }
}, undefined, lateEnd, gaveUp)

/** The first dimension of a hold that is only asked of its agent, and why; null when every one is held. */
export const firstUnheld = (hold: GrantHold): { readonly dim: 'level' | 'write'; readonly why: string } | null => {
  if (hold.level && hold.level.ceiling.hold !== 'held') return { dim: 'level', why: hold.level.why ?? 'Its level is only asked of it.' }
  if (hold.write && hold.write.hold !== 'held') return { dim: 'write', why: hold.write.why ?? 'Its folders are only asked of it.' }
  return null
}
