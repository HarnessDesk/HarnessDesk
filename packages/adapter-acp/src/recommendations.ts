import { refuseOptionValue, type ConfigOption, type OptionChoice, type OptionValue } from '@harnessdesk/protocol'

/**
 * The mode ids agents are known to send for a mode in which they act with no permission prompt at all: the widest grant a
 * chat can have. Accepting edits (`acceptEdits`, `autoEdit`) is not one of them, and neither is `dontAsk`, which refuses
 * what was not allowed beforehand. An agent lists its modes as a mode list or, as Claude does, as a permission list.
 */
const NO_PROMPT_MODE_IDS: ReadonlySet<string> = new Set(['bypassPermissions', 'yolo', 'full-access', 'full_access', 'autoApprove', 'auto_approve'])

/**
 * The mode ids agents send for a mode in which the agent decides for itself which actions need the person's approval (Claude's
 * Auto): a step below the modes above, which approve everything, and above the ones that ask. It is marked elevated, so a chat
 * moved to another account of the agent asks again, the Lead's own start never takes it, and the Permissions chip shows it in
 * the warn tone. This set is the whole of that mark: with an id taken out of it, the mode is left unmarked again.
 *
 * The id is matched by itself, for every agent this adapter drives: nothing here says which agent a list came from, so an agent that
 * sends `auto` for a mode of another kind has it marked too. That errs the safe way (the chat asks again after a move, a switch to
 * another agent that opens on it is refused, the Lead never starts on it) and is not scoped to one agent for want of a second
 * agent known to mean something else by it. A risk an agent declares for the choice itself is kept as it sent it.
 */
const ELEVATED_MODE_IDS: ReadonlySet<string> = new Set(['auto'])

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
    // A mode that skips every permission prompt is marked high risk, and one that leaves the approving to the agent elevated, so
    // a chat moved to another account of the agent asks again and work the Lead starts never inherits either. A risk the agent
    // declared itself is kept. A mode list and a permission list are read for it, and only they; the recommendation above is
    // still the mode list's alone.
    const mark = (choice: OptionChoice): OptionChoice => choice.risk !== undefined ? choice
      : NO_PROMPT_MODE_IDS.has(choice.value) ? { ...choice, risk: 'high' }
      : ELEVATED_MODE_IDS.has(choice.value) ? { ...choice, risk: 'elevated' } : choice
    const marked = option.type === 'select' && (option.category === 'mode' || option.category === '_permissions') && option.choices.some(choice => mark(choice) !== choice)
      ? { ...option, choices: option.choices.map(mark) }
      : option
    return value !== undefined && refuseOptionValue(marked, value) === null ? { ...marked, recommendedValue: value } : marked
  })

/** A live session's options with every risk known here marked: the modes above, and commands run outside the sandbox. */
export const markAcpOptions = (options: readonly ConfigOption[]): readonly ConfigOption[] => recommendAcpOptions(options, null).map(option =>
  option.id === 'sandbox' && option.type === 'select'
    ? { ...option, choices: option.choices.map(choice => choice.value === 'disabled' && choice.risk === undefined ? { ...choice, risk: 'high' as const } : choice) }
    : planningMode(option))

/**
 * A mode list with a planning mode the agent did not name as one, named here for the desk's own decisions: a conversation
 * left planning may come back planning, and leaving it lets the agent do more. Nothing is drawn from this.
 */
const planningMode = (option: ConfigOption): ConfigOption => {
  if (option.type !== 'select' || option.category !== 'mode' || option.collaboration || !option.choices.some(choice => choice.value === 'plan')) return option
  const act = option.currentValue !== 'plan' ? option.currentValue : option.choices.find(choice => choice.value !== 'plan')?.value
  return act === undefined ? option : { ...option, collaboration: { planValue: 'plan', actValue: act } }
}
