import type { ConfigOption, OptionChoice, SelectOption } from '@harnessdesk/protocol'

/**
 * Reading the capability surface for display. The renderer knows two option
 * types and a few categories, and these are the only questions it asks.
 */

export type Tone = 'calm' | 'warn' | 'alert'

/** The choice a select is currently on. Always present for a well-formed option. */
export const selectedChoice = (option: SelectOption): OptionChoice | undefined =>
  option.choices.find((choice) => choice.value === option.currentValue)

/**
 * How loudly to render a group of options, from the risk their current
 * choices carry. Codex's own client colours its permission control this way,
 * and it is right to: "full access" is the one setting nobody should drift
 * into without noticing. The risk itself comes from the runtime; this only
 * picks the colour.
 */
export const riskTone = (options: readonly ConfigOption[]): Tone => {
  let tone: Tone = 'calm'
  for (const option of options) {
    if (option.type !== 'select') continue
    const risk = selectedChoice(option)?.risk
    if (risk === 'high') return 'alert'
    if (risk === 'elevated') tone = 'warn'
  }
  return tone
}

/** A short label for the current state of a group, e.g. "Workspace write · Agent decides". */
export const summarise = (options: readonly ConfigOption[]): string =>
  options
    .map((option) =>
      option.type === 'select'
        ? (selectedChoice(option)?.label ?? option.currentValue)
        : option.currentValue
          ? option.label
          : null,
    )
    .filter((label): label is string => label !== null)
    .join(' · ')

/**
 * A model list with the provider every row repeats said once.
 *
 * Some agents name each model by its route — `provider/Model Name` — and
 * when every choice names the same provider the prefix tells no row from
 * another: it is docs/design.md's "same sentence N times", on every row and
 * on the trigger, and it is what pushed long names onto a second line. When
 * all of them share one, the rows keep the name and the provider is returned
 * once, for the list to carry as its heading. A list that mixes providers is
 * left as it is, because there the prefix is what tells two "Kimi"s apart.
 * Only labels change; values are the agent's identifiers and stay whole.
 */
export const withoutSharedProvider = (option: SelectOption): { option: SelectOption; provider: string | null } => {
  const routed = /^([^/\s]+)\/(\S.*)$/
  let provider: string | null = null
  for (const choice of option.choices) {
    const match = routed.exec(choice.label)
    if (!match || (provider !== null && match[1] !== provider)) return { option, provider: null }
    provider = match[1] ?? null
  }
  // One row under a heading says nothing the row did not.
  if (provider === null || option.choices.length < 2) return { option, provider: null }
  const prefix = `${provider}/`
  return {
    option: { ...option, choices: option.choices.map((choice) => ({ ...choice, label: choice.label.slice(prefix.length) })) },
    provider,
  }
}

/**
 * A list where two rows read the same, listed once. An agent can offer one
 * model under two values — an agent's default row and the concrete row it
 * runs both read "Sonnet 5.5" — and two identical rows tell a person nothing
 * apart. The row kept is the one the session is on, otherwise the first;
 * the others stay valid values for the runtime, they are only not listed.
 */
export const withoutRepeatedNames = (option: SelectOption): SelectOption => {
  const kept = new Map<string, OptionChoice>()
  for (const choice of option.choices) {
    const key = `${choice.group ?? ''}\u0000${choice.label}`
    if (!kept.has(key) || choice.value === option.currentValue) kept.set(key, choice)
  }
  return kept.size === option.choices.length ? option : { ...option, choices: [...kept.values()] }
}

/**
 * Whether a level's current label says anything on a trigger. "Default" is
 * the absence of a choice, so beside a model name it reads as a second
 * "default" rather than a qualifier — "Default (recommended) Default". The
 * menu still names it; the trigger says nothing until something is chosen.
 */
export const levelWorthNaming = (label: string | null): label is string =>
  label !== null && label.trim().toLowerCase() !== 'default'
