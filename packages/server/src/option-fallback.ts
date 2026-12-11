import type { ConfigOption, OptionValue } from '@harnessdesk/protocol'

/**
 * Where a control is put when the value it would hold is not one to start from. A chat moved to another account of the same agent
 * and a chat the Lead starts both ask this, and they ask it the same way: of the setting its agent recommends, the one it opens
 * on, and then each of its choices that is not switched off, in the order it lists them, the first that `accept` takes. An on or
 * off control has the same two to try, and then the value it does not hold. Each value is asked about once.
 *
 * `accept` is the caller's own rule, and it alone judges the recommendation and the setting it opens on: nothing is returned
 * that it did not take. `undefined` says there is nowhere to put the control, and the caller says so.
 */
export function fallbackValue(option: ConfigOption, accept: (value: OptionValue) => boolean): OptionValue | undefined {
  const offered: readonly OptionValue[] = option.type === 'select'
    ? option.choices.filter(choice => !choice.disabled).map(choice => choice.value)
    : [false, true]
  const candidates = new Set<OptionValue>([option.recommendedValue, option.currentValue, ...offered].filter((value): value is OptionValue => value !== undefined))
  for (const value of candidates) if (accept(value)) return value
  return undefined
}
