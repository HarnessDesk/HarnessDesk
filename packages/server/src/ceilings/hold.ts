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

/** Set every setting, then read each back; the first that does not take says why, or null when all did. */
export const setAndReadBack = async (
  session: Pick<AgentSession, 'options' | 'setOption'>,
  settings: readonly CeilingSetting[],
): Promise<string | null> => {
  for (const setting of settings) {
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
): Promise<SeatHold> => {
  if (!control) return { ceiling: { level, hold: 'asked' }, how: null, why: null }
  const failed = await setAndReadBack(session, control.settings)
  if (failed) return { ceiling: { level, hold: 'asked' }, how: null, why: failed }
  return { ceiling: { level, hold: 'held' }, how: control.how, why: null }
}

/** How each narrowed dimension of a grant was held: `null` where the grant narrows nothing there. */
export interface GrantHold {
  readonly level: SeatHold | null
  readonly write: GrantDimHold | null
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
 * Hold each narrowed dimension a runtime can hold, and call it held only after its readback. The folders a runtime reads back are
 * judged where they lead, not as they are spelled, against the grant's own, which the host stored as real paths: one that cannot be
 * followed on the disk is only asked, never held.
 */
export const holdGrant = async (
  session: Pick<AgentSession, 'options' | 'setOption' | 'writeRoots'>,
  grant: CapabilityGrant,
  controls: { readonly ceiling?: CeilingControl; readonly write?: GrantControl },
  cwd: string,
): Promise<GrantHold> => {
  const level = grant.level === 'any' ? null : await holdCeiling(session, grant.level, controls.ceiling)
  if (grant.write === 'any') return { level, write: null }
  // A read level the runtime holds bars every write: nothing more is set, and no write readback is asked for.
  if (level?.ceiling.hold === 'held' && level.ceiling.level === 'read') return { level, write: { hold: 'held', how: level.how, why: null } }
  const allowed = grant.write
  const asked = (why: string): GrantHold => ({ level, write: { hold: 'asked', how: null, why } })
  const control = controls.write
  if (!control) return asked('This agent is told its folders, and nothing reads them back.')
  if (control.includesCwd && !allowed.some((root) => within(cwd, root))) return asked('The folder this agent works in is not one it may change.')
  const failed = await setAndReadBack(session, control.settings)
  if (failed) return asked(failed)
  if (!session.writeRoots) return asked('This agent does not say which folders it may change.')
  let readback: WriteRootsReadback
  try {
    readback = await session.writeRoots()
  } catch (error) {
    return asked(`Its folders could not be read back: ${messageOf(error)}`)
  }
  if (readback.why !== null) return asked(readback.why)
  if (readback.helpers === 'unknown') return asked('Helpers this agent starts may not keep these folders.')
  // `within` is a test of spelling: a root written inside a folder by a `..`, or through a link, can lead out of it. So each root is
  // followed on the disk first, and what cannot be followed is one nothing can be said of.
  for (const root of readback.roots) {
    const real = await resolved(root)
    if (real === null) return asked(`It may change ${root}, which could not be checked.`)
    if (!allowed.some((entry) => within(real, entry))) return asked(`It may also change ${real}.`)
  }
  return { level, write: { hold: 'held', how: control.how, why: null, temporary: readback.temporary } }
}

/** The first dimension of a hold that is only asked of its agent, and why; null when every one is held. */
export const firstUnheld = (hold: GrantHold): { readonly dim: 'level' | 'write'; readonly why: string } | null => {
  if (hold.level && hold.level.ceiling.hold !== 'held') return { dim: 'level', why: hold.level.why ?? 'Its level is only asked of it.' }
  if (hold.write && hold.write.hold !== 'held') return { dim: 'write', why: hold.write.why ?? 'Its folders are only asked of it.' }
  return null
}
