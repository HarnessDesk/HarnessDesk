import { refuseOptionValue, type ConfigOption, type OptionValue } from '@harnessdesk/protocol'

export const isSwitchPermission = (option: ConfigOption): boolean =>
  option.category === '_permissions' || option.category === 'mode' ||
  option.type === 'select' && option.choices.some(choice => choice.risk === 'high')

const permissions = (options: readonly ConfigOption[]) => options.filter(isSwitchPermission)

const elevated = (option: ConfigOption): boolean => option.type === 'boolean'
  ? option.category === '_permissions' && option.currentValue
  : !!option.choices.find(choice => choice.value === option.currentValue)?.risk

/**
 * The setting a switch counts as ordinary: the agent's own default, unless
 * that default is itself elevated — a person's agent config may start every
 * chat on Auto — in which case the first choice that carries no risk. Without
 * that, no value could ever pass and the refusal had no way out.
 */
const ordinary = (option: ConfigOption): OptionValue | undefined => {
  const value = option.recommendedValue ?? option.currentValue
  if (option.type === 'boolean') return option.category === '_permissions' && value ? false : value
  return option.choices.find(choice => choice.value === value)?.risk ? option.choices.find(choice => !choice.risk)?.value : value
}

const choiceLabel = (option: ConfigOption, value: OptionValue | undefined): string =>
  option.type === 'boolean' ? (value ? 'on' : 'off') : option.choices.find(choice => choice.value === value)?.label ?? String(value)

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
      result[option.id] = option.currentValue
    }
  } else {
    for (const option of from) {
      const defaults = sourceDefaults.find(one => one.id === option.id && one.type === option.type)
      const wanted = defaults ? ordinary(defaults) : undefined
      if (!defaults || wanted === undefined || option.currentValue !== wanted || elevated(option))
        throw new Error(defaults && wanted !== undefined
          ? `This chat has custom permissions. Set ${option.label} to ${choiceLabel(option, wanted)} before switching agents.`
          : 'This chat has custom permissions. Restore its ordinary permission settings before switching agents.')
    }
    // The new chat opens on the new agent's ordinary setting. Its own default
    // may be elevated (a config that starts every chat on Auto); a switch
    // never carries that over, it opens one step down, and the person can
    // raise it in the new chat as in any other.
    for (const option of to) {
      const wanted = ordinary(option)
      if (wanted === undefined || refuseOptionValue(option, wanted))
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
