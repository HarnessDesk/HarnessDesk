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
 * An agent's default row and the row it runs, listed once. An agent can offer
 * one model under two values — its default row and the concrete row both read
 * "Sonnet 5.5" — and two identical rows tell a person nothing apart. Only a
 * pair the agent marks (`aliasOf`) under the same name and group folds: two
 * rows that merely read the same are two models, and both stay pickable.
 * The row kept is the one the session is on; when it is on neither, the
 * alias, so a pick follows the agent's default. The other stays a valid
 * value for the runtime; it is only not listed.
 */
export const withoutRepeatedNames = (option: SelectOption): SelectOption => {
  // Each choice of a folded pair maps to what is listed in its place: the
  // kept row at the first of the two, nothing at the second.
  const listed = new Map<OptionChoice, OptionChoice | null>()
  for (const alias of option.choices) {
    if (alias.aliasOf === undefined) continue
    const target = option.choices.find((one) => one.value === alias.aliasOf)
    if (!target || listed.has(target) || target.label !== alias.label || (target.group ?? '') !== (alias.group ?? '')) continue
    const kept = target.value === option.currentValue ? target : alias
    const [earlier, later] = option.choices.indexOf(alias) < option.choices.indexOf(target) ? [alias, target] : [target, alias]
    listed.set(earlier, kept).set(later, null)
  }
  if (listed.size === 0) return option
  return { ...option, choices: option.choices.flatMap((choice) => { const shown = listed.has(choice) ? listed.get(choice) : choice; return shown ? [shown] : [] }) }
}

/** The values an agent marks as its default: each alias row and the row it stands for. */
export const defaultValues = (option: SelectOption): ReadonlySet<string> =>
  new Set(option.choices.flatMap((choice) => choice.aliasOf !== undefined ? [choice.value, choice.aliasOf] : []))

/**
 * Whether a level's current label says anything on a trigger. "Default" is
 * the absence of a choice, so beside a model name it reads as a second
 * "default" rather than a qualifier — "Default (recommended) Default". The
 * menu still names it; the trigger says nothing until something is chosen.
 */
export const levelWorthNaming = (label: string | null): label is string =>
  label !== null && label.trim().toLowerCase() !== 'default'
