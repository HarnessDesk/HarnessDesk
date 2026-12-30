import type { ConfigOption, OptionValue } from '@harnessdesk/protocol'
import { currentLabel, selectedChoice } from './options'
import { matchPreset, presetsFor, type AgentPreset } from '../state/presets'

/**
 * The composer and Settings need to make the same decision about where an
 * agent-declared option belongs. Unknown categories stay reachable in More.
 */

/** The four places an option can appear in the composer. */
export type ComposerOptionSlot = 'permissions' | 'mode' | 'model' | 'more'

/** Every composer slot with its options in the order the agent declared them. */
export type ComposerOptionsBySlot = Record<ComposerOptionSlot, ConfigOption[]>

/** Puts unknown and missing categories in More so new options remain reachable. */
export const slotForCategory = (category?: string): ComposerOptionSlot => {
  switch (category) {
    case '_permissions':
      return 'permissions'
    case 'mode':
      return 'mode'
    case 'model':
    case 'thought_level':
    // A faster lane belongs to the model it speeds up.
    case '_speed':
      return 'model'
    default:
      return 'more'
  }
}

/**
 * What a speed control says when it is not on the plain lane — "Fast",
 * "Priority", "Max mode" — or null at rest, so the model's trigger names a
 * dearer lane only while it is in use. A select's first choice is its plain
 * lane; a select that only says On and Off reads like a switch.
 */
export const speedInUse = (option: ConfigOption): string | null => {
  if (option.category !== '_speed') return null
  if (option.type === 'boolean') return option.currentValue ? option.label : null
  const current = option.choices.find((choice) => choice.value === option.currentValue)
  if (!current) return null
  const plain = option.choices.map((choice) => choice.label.toLowerCase())
  if (plain.length === 2 && plain.includes('on') && plain.includes('off')) {
    return current.label.toLowerCase() === 'on' ? option.label : null
  }
  return current === option.choices[0] ? null : current.label
}

/** What Act and Plan mean, on hover: one says how the work goes, the other chip what it may do. */
export const ACT_MEANS = 'Works on the task directly; Permissions sets what it may do without asking.'
export const PLAN_MEANS = 'Reads and plans; changes nothing until you approve the plan.'

/** Groups one option list for the composer and the matching Settings view. */
export const optionsBySlot = (options: readonly ConfigOption[] | undefined): ComposerOptionsBySlot => {
  const slots: ComposerOptionsBySlot = {
    permissions: [],
    mode: [],
    model: [],
    more: [],
  }
  for (const option of options ?? []) {
    if (option.type === 'select' && option.category === '_permissions' && option.collaboration) {
      const { planValue, actValue } = option.collaboration
      const plan = option.choices.find(choice => choice.value === planValue)
      const act = option.choices.find(choice => choice.value === actValue)
      if (plan && act) {
        slots.permissions.push({ ...option,
          // The agent calls the whole setting "Mode", but once Plan and Act
          // leave it for the Collaboration mode chip beside it, what is left
          // is permissions — and two menus both headed Mode sent a person to
          // the wrong one first (blind test round 16, G5).
          label: 'Permissions',
          // While planning, show the permission level Act will return to.
          currentValue: option.currentValue === planValue ? actValue : option.currentValue,
          choices: option.choices.filter(choice => choice.value !== planValue),
        })
        // The notes are about permission levels ("Manual asks before…"), so
        // they stay with Permissions: printed under Act and Plan they sent a
        // person looking for Manual into this menu (blind test round 20, G5).
        const { notes: _permissionNotes, ...modeOption } = option
        slots.mode.push({ ...modeOption, category: 'mode', label: 'Collaboration mode',
          currentValue: option.currentValue === planValue ? planValue : actValue,
          // Act's description belonged to the permission level it came from,
          // so each row says on hover what it means here instead.
          choices: [
            { ...act, label: 'Act', description: ACT_MEANS },
            { ...plan, label: 'Plan', description: PLAN_MEANS },
          ],
        })
        continue
      }
    }
    slots[slotForCategory(option.category)].push(option)
  }
  // A faster lane with no model to sit beside — the list not loaded yet, or
  // a runtime with no model setting — stays reachable in More.
  if (!slots.model.some((option) => option.category === 'model')) {
    const lanes = slots.model.filter((option) => option.category === '_speed')
    slots.model = slots.model.filter((option) => option.category !== '_speed')
    slots.more.push(...lanes)
  }
  return slots
}

/** The saved pick survives separately from the values allowed to start a session. */
export type StaleDefault = {
  readonly id: string
  readonly label: string
  readonly category?: string
  readonly value: OptionValue
  readonly valueLabel: string
  readonly reason: string
}

/** Explains saved picks the agent's answer no longer honours, in saved order. */
export const staleDefaults = (
  saved: Readonly<Record<string, OptionValue>>,
  options: readonly ConfigOption[],
  previous: readonly ConfigOption[] = [],
): StaleDefault[] => {
  // Some agents declare controls only after opening a conversation.
  if (options.length === 0 && previous.length === 0) return []
  return Object.entries(saved).flatMap(([id, value]) => {
    const option = options.find((one) => one.id === id)
    const earlier = previous.find((one) => one.id === id)
    const choice = option?.type === 'select' ? option.choices.find((one) => one.value === value) : undefined
    const oldChoice = earlier?.type === 'select' ? earlier.choices.find((one) => one.value === value) : undefined
    const reason = !option ? 'This setting is no longer offered.'
      : option.disabled || choice?.disabled
        || (option.type === 'select' && !choice ? 'This value is no longer offered.'
          : option.currentValue !== value ? 'The runtime returned a different value.' : null)
    if (!reason) return []
    const metadata = earlier ?? option
    return [{ id, label: metadata?.label ?? id, ...(metadata?.category ? { category: metadata.category } : {}),
      value, valueLabel: oldChoice?.label ?? choice?.label ?? String(value), reason }]
  })
}

/**
 * The permission setting the message box names, and its word for it: a saved
 * preset's name, or else the agent's own label. Read here by every surface
 * that says what a chat may do, so they cannot say it in two words.
 */
export const namedPermission = (
  all: readonly ConfigOption[] | undefined,
  runtime: string | undefined,
  custom: readonly AgentPreset[],
) => {
  const options = optionsBySlot(all).permissions
  const presets = presetsFor(runtime ?? null, custom)
  const preset = matchPreset(runtime ?? '', all, presets)
  // The setting the person moved: a runtime with several permission options
  // (sandbox, approvals, reviewer) is named by the first one that is off its
  // recommendation, so "Ask for everything" is what reads after choosing it
  // rather than the sandbox that did not change.
  const moved = options.find((option) => option.type === 'select' && option.recommendedValue !== undefined && option.currentValue !== option.recommendedValue)
  const first = moved ?? options[0]
  const word = preset?.name ?? (first?.type === 'select'
    ? (selectedChoice(first)?.label ?? (first.currentValue === first.collaboration?.planValue ? 'Permissions' : currentLabel(first)))
    : first?.label)
  return { presets, preset, first, word }
}
