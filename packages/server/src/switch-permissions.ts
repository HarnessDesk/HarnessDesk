import { HOST_APPROVALS_OPTION_ID, refuseOptionValue, type ConfigOption, type OptionValue } from '@harnessdesk/protocol'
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

/** What a control holds when nobody has chosen: the value its agent recommends, or else the one it opens on. */
const ordinary = (option: ConfigOption): OptionValue => option.recommendedValue ?? option.currentValue

const NO_ORDINARY_SETTING = 'The new account has no ordinary permission setting to start this chat on: every setting it offers either widens what the agent may do or is not available. The original chat remains active.'

/**
 * Option ids are portable only across slots of the same agent. Different agents must both be on ordinary defaults.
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
      if (!defaults || option.currentValue !== ordinary(defaults) || elevated(option))
        throw new Error('This chat has custom permissions. Restore its ordinary permission settings before switching agents.')
    }
    for (const option of to) {
      if (elevated(option) || option.currentValue !== ordinary(option))
        throw new Error('The new agent has custom or elevated permissions. Check its defaults before switching.')
      result[option.id] = option.currentValue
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
