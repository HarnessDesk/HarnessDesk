import { HOST_APPROVALS_OPTION_ID, refuseOptionValue, type AgentSession, type ConfigOption, type OptionValue } from '@harnessdesk/protocol'
import { fallbackValue } from './option-fallback.js'

export const isSwitchPermission = (option: ConfigOption): boolean =>
  option.category === '_permissions' || option.category === 'mode' ||
  option.type === 'select' && option.choices.some(choice => choice.risk === 'high')

const permissions = (options: readonly ConfigOption[]) => options.filter(isSwitchPermission)

/** Whether `value` is one its control marks as widening what the agent may do: the value it holds now, unless another is asked about. */
const elevated = (option: ConfigOption, value: OptionValue = option.currentValue): boolean => option.type === 'boolean'
  ? option.category === '_permissions' && !!value
  : !!option.choices.find(choice => choice.value === value)?.risk

/** The host's own Approvals set to answer each request without asking, whether or not the runtime that lists it marks that choice. */
const allowsWithoutAsking = (option: ConfigOption, value: OptionValue): boolean =>
  option.id === HOST_APPROVALS_OPTION_ID && value === 'allow'

const widened = (option: ConfigOption, value: OptionValue): boolean => elevated(option, value) || allowsWithoutAsking(option, value)

/**
 * Whether a conversation is known to stand on permission settings that leave the approving to the person: none lets
 * its agent do more than it would by itself or answers in the person's place. One that shows no such setting, stands
 * on a value it does not list, or on one its agent left out when it ranked them by care, does not say how it stands,
 * and is not known to.
 */
export const leavesApproving = (options: readonly ConfigOption[]): boolean => {
  const held = permissions(options)
  return held.length > 0 && held.every(option => !widened(option, option.currentValue) && placed(option))
}

const placed = (option: ConfigOption): boolean => option.type === 'boolean' || option.choices.some(choice => choice.value === option.currentValue) &&
  (!option.carefulOrder || option.carefulOrder.includes(option.currentValue) || option.currentValue === option.collaboration?.planValue)

/** `leavesApproving` of an open conversation, as it stands at this moment. One that cannot say is not known to. */
export const asksThePerson = (live: AgentSession): boolean => {
  try { return leavesApproving(live.markedOptions?.() ?? live.options()) } catch { return false }
}

/**
 * The setting a switch to another agent counts as ordinary: the first that widens nothing of the value its agent
 * recommends, the one it opens on, and then its choices in order (`fallbackValue`). A person's agent config may start
 * every chat on Auto; without falling back past it no value could ever pass and the refusal had no way out. Undefined
 * when the control offers nothing that widens nothing.
 */
const ordinary = (option: ConfigOption): OptionValue | undefined => fallbackValue(option, value => !widened(option, value))

const choiceLabel = (option: ConfigOption, value: OptionValue | undefined): string =>
  option.type === 'boolean' ? (value ? 'on' : 'off') : option.choices.find(choice => choice.value === value)?.label ?? String(value)

const NO_ORDINARY_SETTING = 'The new account has no ordinary permission setting to start this chat on: every setting it offers either widens what the agent may do or is not available. The original chat remains active.'

/**
 * Option ids are portable only across slots of the same agent. A chat moving to a different agent must be on its own agent's
 * ordinary setting (`ordinary`, named in the refusal when it is not), and the new chat opens on the new agent's ordinary
 * setting, never on an elevated default.
 *
 * A conversation moved to another account of the same agent carries what it was set to, except a choice that widens what the agent
 * may do (Allow without asking, a bypass or yolo mode, an approval policy of never, a full-access sandbox, any choice a runtime marks
 * with a risk). That is not carried: the new account starts the control on the first setting that widens nothing and that it accepts,
 * and asks again. That is the setting its agent recommends, else the one it opens on, else its first choice that is neither elevated
 * nor switched off, the same order the Lead's own start uses. A control with none of them refuses the switch, before anything is
 * created, rather than keep the elevation. Whether a choice is elevated is read as the conversation lists it and as the new account
 * lists it, which can mark more, and the reset is never itself an elevated value.
 */
export function switchPermissions(source: readonly ConfigOption[], sourceDefaults: readonly ConfigOption[], target: readonly ConfigOption[], sameAgent: boolean): Record<string, OptionValue> {
  if ([...source, ...target].some(option => option.category === '_profile' && !!option.currentValue))
    throw new Error('This chat uses a custom agent profile. Select ordinary permission settings before switching.')
  const result: Record<string, OptionValue> = {}
  const from = permissions(source), to = permissions(target)
  if (sameAgent) {
    if (to.length !== from.length) throw new Error('These agents report different permission controls.')
    for (const option of from) {
      const match = to.find(one => one.id === option.id && one.type === option.type)
      if (!match) throw new Error('The new agent cannot preserve this permission setting.')
      if (widened(option, option.currentValue) || widened(match, option.currentValue)) {
        const value = fallbackValue(match, one => !widened(match, one) && !widened(option, one) && refuseOptionValue(match, one) === null)
        if (value === undefined) throw new Error(NO_ORDINARY_SETTING)
        result[option.id] = value
      } else {
        if (refuseOptionValue(match, option.currentValue)) throw new Error('The new agent cannot preserve this permission setting.')
        result[option.id] = option.currentValue
      }
    }
  } else {
    for (const option of from) {
      const defaults = sourceDefaults.find(one => one.id === option.id && one.type === option.type)
      const wanted = defaults ? ordinary(defaults) : undefined
      if (!defaults || wanted === undefined || option.currentValue !== wanted || widened(option, option.currentValue))
        throw new Error(defaults && wanted !== undefined && wanted !== option.currentValue
          ? `${option.label} is ${choiceLabel(option, option.currentValue)}. Set it to ${choiceLabel(option, wanted)} before switching agents.`
          : 'This chat has custom permissions. Restore its ordinary permission settings before switching agents.')
    }
    // The new chat opens on the new agent's ordinary setting. Its own default
    // may be elevated (a config that starts every chat on Auto, or the host's
    // Approvals on Allow without asking); a switch never carries that over, it
    // opens one step down, and the person can raise it in the new chat as in
    // any other.
    for (const option of to) {
      const wanted = fallbackValue(option, value => !widened(option, value) && refuseOptionValue(option, value) === null)
      if (wanted === undefined)
        throw new Error(`The new agent offers no ordinary choice for ${option.label}. Choose another agent.`)
      result[option.id] = wanted
    }
  }
  return result
}

export function verifySwitchPermissions(options: readonly ConfigOption[], expected: Readonly<Record<string, OptionValue>>, phase: 'allocation' | 'delivery' = 'allocation'): void {
  if (options.some(one => one.category === '_profile' && !!one.currentValue))
    throw new Error('The new agent opened a custom profile. Check its permission settings.')
  const actual = permissions(options)
  if (actual.length !== Object.keys(expected).length || actual.some(one => expected[one.id] !== one.currentValue)) {
    throw new Error(phase === 'allocation'
      ? 'The new agent did not confirm the requested permissions. The original chat remains active.'
      : 'The active agent’s permissions changed since switching. Restore the confirmed settings before sending the handoff.')
  }
}
