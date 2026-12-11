import { refuseOptionValue, type ConfigOption, type OptionChoice, type OptionValue } from '@harnessdesk/protocol'

/**
 * The mode ids agents are known to send for a mode in which they act with no permission prompt at all: the widest grant a
 * chat can have. Accepting edits (`acceptEdits`, `autoEdit`) is not one of them, and neither is `dontAsk`, which refuses
 * what was not allowed beforehand. An agent lists its modes as a mode list or, as Claude does, as a permission list.
 */
const NO_PROMPT_MODE_IDS: ReadonlySet<string> = new Set(['bypassPermissions', 'yolo', 'full-access', 'full_access', 'autoApprove', 'auto_approve'])

/** ACP vocabulary stays here. Peers can override these fallbacks with metadata. */
export const recommendAcpOptions = (options: readonly ConfigOption[], defaultModel: string | null): readonly ConfigOption[] =>
  options.map(option => {
    let value: OptionValue | undefined = option.recommendedValue
    const offers = (candidate: string): boolean => option.type === 'select' && option.choices.some(choice => choice.value === candidate)
    if (value === undefined) {
      if (option.category === 'model') value = offers('default') ? 'default' : defaultModel ?? undefined
      else if (option.category === 'thought_level') value = offers('default') ? 'default' : offers('medium') ? 'medium' : option.currentValue
      else if (option.id === 'auto_approve') value = false
      else if (option.id === 'sandbox' && offers('enabled')) value = 'enabled'
      else if (option.category === 'mode' && offers('acceptEdits')) value = 'acceptEdits'
    }
    // A mode that skips every permission prompt is marked high risk, so a chat moved to another account of the agent asks
    // again and work the Lead starts never inherits it. A risk the agent declared itself is kept. A mode list and a
    // permission list are read for it, and only they; the recommendation above is still the mode list's alone.
    const needsMark = (choice: OptionChoice): boolean => NO_PROMPT_MODE_IDS.has(choice.value) && choice.risk === undefined
    const marked = option.type === 'select' && (option.category === 'mode' || option.category === '_permissions') && option.choices.some(needsMark)
      ? { ...option, choices: option.choices.map(choice => needsMark(choice) ? { ...choice, risk: 'high' as const } : choice) }
      : option
    return value !== undefined && refuseOptionValue(marked, value) === null ? { ...marked, recommendedValue: value } : marked
  })
