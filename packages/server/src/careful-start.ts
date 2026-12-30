import { findOption, refuseOptionValue, type AgentSession, type ConfigOption, type OptionValue } from '@harnessdesk/protocol'

import { HOLD_WAIT_MS, setAndReadBack } from './ceilings/hold.js'
import { SETTABLE, grew, within } from './client-agents.js'
import type { DispatchAdmission } from './dispatch-admission.js'
import { StartRefused } from './phone-work.js'

/**
 * A start made away from the desk (from a phone, by the Lead, by an assistant)
 * works out what the agent may do before there is a conversation. These read it
 * back from the conversation itself, before its first message leaves.
 *
 * `settled` is what the agent answered for the values the start sends.
 */

const RISKS = [undefined, 'elevated', 'high'] as const
/** How much a control is said to let the agent do on `value`: a choice by its mark, a permission's switch by being on. */
const said = (option: ConfigOption | undefined, value: OptionValue): number => option?.type === 'select'
  ? RISKS.indexOf(option.choices.find(choice => choice.value === value)?.risk) : option?.category === '_permissions' && value ? 1 : 0

/** The controls that let the agent do more in this conversation than the start worked out. */
export const freer = (settled: readonly ConfigOption[], now: readonly ConfigOption[]): readonly ConfigOption[] => now.filter(option => {
  const was = findOption(settled, option.id)
  // The same value, which the agent now says does more.
  if (option.currentValue === was?.currentValue) return said(option, option.currentValue) > said(was, option.currentValue)
  // A list of modes says what the agent may do as a permission does, and so does a ranked list, and a control with a value its adapter
  // recommends (a sandbox). An open conversation does not always mark, rank or file them as the reading did, so any move not ranked counts.
  if ([option, was].some(one => one?.category === '_permissions' || one?.category === 'mode' || one?.type === 'select' && one.carefulOrder))
    return grew({ ...option, category: '_permissions' }, was?.currentValue)
  const recommended = was?.recommendedValue !== undefined && !SETTABLE.has(option.category ?? '')
  // A switch with one is not known to do more on than off.
  return option.type === 'boolean' ? recommended : grew(recommended ? { ...option, category: '_permissions' } : option, was?.currentValue)
})

/** What a control's value is called. */
export const called = (option: ConfigOption, value: unknown): string => {
  const label = option.type === 'select' ? option.choices.find(choice => choice.value === value)?.label ?? String(value) : value ? 'on' : 'off'
  return label.slice(0, 40)
}

const refusal = (settled: readonly ConfigOption[], option: ConfigOption): StartRefused => {
  const was = findOption(settled, option.id), label = option.label.slice(0, 40), now = `“${called(option, option.currentValue)}”`
  return new StartRefused(`This agent would not start as carefully as asked: ${was?.currentValue === option.currentValue ? `${label} on ${now} lets it do more now`
    : `${label} stays on ${now}${was ? `, not “${called(was, was.currentValue)}”` : ''}`}.`)
}

/** The conversation's controls, with what the choices of one that moved or is new are known to do, whether or not the agent says so. */
const reading = (settled: readonly ConfigOption[], live: AgentSession): readonly ConfigOption[] => {
  const told = live.options()
  return (live.markedOptions?.() ?? told).map(option => findOption(settled, option.id)?.currentValue === option.currentValue ? findOption(told, option.id) ?? option : option)
}

const assertKept = (settled: readonly ConfigOption[], live: AgentSession): void => {
  const loose = freer(settled, reading(settled, live))
  if (loose[0]) throw refusal(settled, loose[0])
}

/** A control that says what the agent may do, by any of the marks `freer` goes by. */
const permits = (option: ConfigOption): boolean => option.category === '_permissions' || option.category === 'mode' || option.type === 'select' && option.carefulOrder !== undefined ||
  option.recommendedValue !== undefined && !SETTABLE.has(option.category ?? '')

/**
 * A start in a new worktree, held to `project`: what the agent answered the same start in the project's own folder. A worktree is a new folder,
 * cut from the default branch, so a setting the project keeps for itself may not be in it. A control that would let the
 * agent do more is put on the project's value, and one that cannot be ends the start. What is more careful in the worktree stays. A permission
 * only the worktree has compares with nothing: it ends the start too, unless it stands on its own most careful choice.
 */
export const asInProject = async (project: readonly ConfigOption[], values: Readonly<Record<string, OptionValue>>, here: readonly ConfigOption[],
  read: (values: Readonly<Record<string, OptionValue>>) => Promise<readonly ConfigOption[]>): Promise<{ readonly values: Readonly<Record<string, OptionValue>>; readonly options: readonly ConfigOption[] }> => {
  let held = values, options = here
  // Each round puts one more control on the project's value, or ends the start.
  for (;;) {
    const loose = freer(project, options), gone = project.find(option => permits(option) && !findOption(options, option.id))
    if (gone) throw notAsInProject(gone)
    const added = options.find(option => permits(option) && !findOption(project, option.id) && !(option.type === 'select' && option.carefulOrder?.[0] === option.currentValue))
    if (added) throw notInProject(added)
    if (loose.length === 0) return { values: held, options }
    for (const option of loose) {
      const was = findOption(project, option.id)
      // Already on it, and it lets the agent do more there; or put on it, and not taken.
      if (!was || option.currentValue === was.currentValue || held[option.id] === was.currentValue || refuseOptionValue(option, was.currentValue) !== null) throw was ? notAsInProject(was) : notInProject(option)
      held = { ...held, [option.id]: was.currentValue }
    }
    options = await read(held)
  }
}
const notAsInProject = (option: ConfigOption): StartRefused =>
  new StartRefused(`${option.label.slice(0, 40)} cannot be on “${called(option, option.currentValue)}” in a new worktree, as it is in the project.`)
const notInProject = (option: ConfigOption): StartRefused =>
  new StartRefused(`${option.label.slice(0, 40)} is on “${called(option, option.currentValue)}” in a new worktree, and the project has no such setting to go by.`)

/** What the start worked out, with what was asked for by name on top. */
export const settledWith = (settled: readonly ConfigOption[], picks: readonly { readonly option: string; readonly value: OptionValue }[]): readonly ConfigOption[] => settled.map(option => {
  const pick = picks.find(one => one.option === option.id)
  return pick ? { ...option, currentValue: pick.value } as ConfigOption : option
})

/** As a conversation opens: a control that lets the agent do more is set back once, and refused when it does not stay. */
export const keepAsSettled = async (live: AgentSession, settled: readonly ConfigOption[]): Promise<void> => {
  const loose = freer(settled, reading(settled, live))
  const settings = loose.flatMap(option => {
    const was = findOption(settled, option.id)
    return was && was.currentValue !== option.currentValue ? [{ option: option.id, value: was.currentValue }] : []
  })
  // Whatever became of it, the conversation is read again below and judged by that alone.
  if (settings.length > 0) await within(() => setAndReadBack(live, settings), null, HOLD_WAIT_MS)
  assertKept(settled, live)
  // One that is no longer there to read was not seen to go back.
  const gone = loose.find(option => !findOption(live.options(), option.id))
  if (gone) throw refusal(settled, gone)
}

/** As its first message leaves: read again at the moment it is sent, after the last wait. An agent can change a control by itself. */
export const sendAsSettled = (settled: readonly ConfigOption[], admission?: DispatchAdmission<AgentSession>): DispatchAdmission<AgentSession> => {
  let sending: AgentSession | undefined
  return Object.assign(async (live: AgentSession) => {
    sending = live
    await admission?.(live)
  }, { ...admission, assertDispatch: () => {
    admission?.assertDispatch?.()
    if (sending) assertKept(settled, sending)
  } })
}
