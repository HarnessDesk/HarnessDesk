import { HOST_APPROVALS_OPTION_ID, refuseOptionValue, type ConfigOption, type OptionValue } from '@harnessdesk/protocol'

export const isSwitchPermission = (option: ConfigOption): boolean =>
  option.category === '_permissions' || option.category === 'mode' ||
  option.type === 'select' && option.choices.some(choice => choice.risk === 'high')

const permissions = (options: readonly ConfigOption[]) => options.filter(isSwitchPermission)

const elevated = (option: ConfigOption): boolean => option.type === 'boolean'
  ? option.category === '_permissions' && option.currentValue
  : !!option.choices.find(choice => choice.value === option.currentValue)?.risk

/** Option ids are portable only across slots of the same agent. Different agents must both be on ordinary defaults. */
export function switchPermissions(source: readonly ConfigOption[], sourceDefaults: readonly ConfigOption[], target: readonly ConfigOption[], sameAgent: boolean): Record<string, OptionValue> {
  if ([...source, ...target].some(option => option.category === '_profile' && !!option.currentValue))
    throw new Error('This chat uses a custom agent profile. Select ordinary permission settings before switching.')
  const result: Record<string, OptionValue> = {}
  const from = permissions(source), to = permissions(target)
  if (sameAgent) {
    if (to.length !== from.length) throw new Error('These agents report different permission controls.')
    for (const option of from) {
      const match = to.find(one => one.id === option.id && one.type === option.type)
      if (!match || refuseOptionValue(match, option.currentValue)) throw new Error('The new agent cannot preserve this permission setting.')
      // Allow was turned on in the conversation it was turned on in: the new one asks, and the person may turn it on there.
      result[option.id] = option.id === HOST_APPROVALS_OPTION_ID ? 'ask' : option.currentValue
    }
  } else {
    for (const option of from) {
      const defaults = sourceDefaults.find(one => one.id === option.id && one.type === option.type)
      if (!defaults || option.currentValue !== (defaults.recommendedValue ?? defaults.currentValue) || elevated(option))
        throw new Error('This chat has custom permissions. Restore its ordinary permission settings before switching agents.')
    }
    for (const option of to) {
      if (elevated(option) || option.currentValue !== (option.recommendedValue ?? option.currentValue))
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
