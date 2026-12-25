import { findOption, type AgentSession, type ConfigOption, type OptionValue } from '@harnessdesk/protocol'

import { HOLD_WAIT_MS, setAndReadBack } from './ceilings/hold.js'
import { grew, within } from './client-agents.js'
import type { DispatchAdmission } from './dispatch-admission.js'
import { StartRefused } from './phone-work.js'

/**
 * A start made away from the desk (from a phone, by the Lead, by an assistant)
 * works out what the agent may do before there is a conversation. These read it
 * back from the conversation itself, before its first message leaves.
 *
 * `settled` is what the agent answered for the values the start sends.
 */

/** The controls that let the agent do more in this conversation than the start worked out. */
const freer = (settled: readonly ConfigOption[], now: readonly ConfigOption[]): readonly ConfigOption[] =>
  now.filter(option => grew(option, findOption(settled, option.id)?.currentValue))

const called = (option: ConfigOption, value: unknown): string => {
  const label = option.type === 'select' ? option.choices.find(choice => choice.value === value)?.label ?? String(value) : value ? 'on' : 'off'
  return label.slice(0, 40)
}

const refusal = (settled: readonly ConfigOption[], option: ConfigOption): StartRefused => {
  const was = findOption(settled, option.id)
  return new StartRefused(`This agent would not start as carefully as asked: ${option.label.slice(0, 40)} stays on “${called(option, option.currentValue)}”${
    was ? `, not “${called(was, was.currentValue)}”` : ''}. Nothing was sent, and no chat was kept. It can be started in HarnessDesk on the computer.`)
}

const assertKept = (settled: readonly ConfigOption[], live: AgentSession): void => {
  const loose = freer(settled, live.options())
  if (loose[0]) throw refusal(settled, loose[0])
}

/** What the start worked out, with what was asked for by name on top. */
export const settledWith = (settled: readonly ConfigOption[], picks: readonly { readonly option: string; readonly value: OptionValue }[]): readonly ConfigOption[] => settled.map(option => {
  const pick = picks.find(one => one.option === option.id)
  return pick ? { ...option, currentValue: pick.value } as ConfigOption : option
})

/** As a conversation opens: a control that lets the agent do more is set back once, and refused when it does not stay. */
export const keepAsSettled = async (live: AgentSession, settled: readonly ConfigOption[]): Promise<void> => {
  const settings = freer(settled, live.options()).flatMap(option => {
    const was = findOption(settled, option.id)
    return was ? [{ option: option.id, value: was.currentValue }] : []
  })
  // Whatever became of it, the conversation is read again below and judged by that alone.
  if (settings.length > 0) await within(() => setAndReadBack(live, settings), null, HOLD_WAIT_MS)
  assertKept(settled, live)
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
