import { HOST_APPROVALS_OPTION_ID, refuseOptionValue, type ConfigOption, type OptionValue } from '@harnessdesk/protocol'

import { draftApprovalsProject, type DraftApprovalsState } from './folder-approvals'

/**
 * Permission levels carried from a conversation to the next one in the same
 * project (blind test round 23: Manual set in one conversation was back to the
 * default in the next).
 *
 * Deny by default. A level carries only when its adapter vouches that it is
 * no wider than where the agent starts on its own: the control ranks its
 * values (`carefulOrder`, most careful first), the level is ranked no later
 * than the agent's recommended value, and it carries no `risk`. A control with
 * no ranking, or a level it leaves unranked, carries nothing; with no
 * recommended value only the most careful level carries. Plan is a
 * collaboration choice, not a level, and the host's own Approvals is kept per
 * project already (`folder-approvals`).
 *
 * A level is kept per agent and per project, as Approvals is: a worktree
 * counts as the project it was cut from, and a chat with no project keeps
 * nothing. A default saved for the agent in Settings › New conversations
 * names the control outright and wins.
 */
export type CarriedLevels = Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, string>>>>>>

/** Whether a level picked on this control carries to the project's next conversation. */
export const levelCarries = (option: ConfigOption | undefined, value: OptionValue): value is string => {
  if (!option || option.id === HOST_APPROVALS_OPTION_ID || option.category !== '_permissions' || option.type !== 'select') return false
  if (typeof value !== 'string' || !option.carefulOrder || value === option.collaboration?.planValue) return false
  const choice = option.choices.find((one) => one.value === value)
  if (!choice || choice.risk || choice.disabled) return false
  const rank = option.carefulOrder.indexOf(value)
  if (rank < 0) return false
  const recommended = typeof option.recommendedValue === 'string' ? option.carefulOrder.indexOf(option.recommendedValue) : -1
  return rank <= Math.max(recommended, 0)
}

/** The kept levels with one control's entry set, or cleared when the level does not carry. */
export const withCarriedLevel = (levels: CarriedLevels, runtime: string, project: string, option: ConfigOption | undefined, id: string, value: OptionValue): CarriedLevels => {
  const kept = levels[runtime]?.[project] ?? {}
  if (levelCarries(option, value)) {
    if (kept[id] === value) return levels
    return { ...levels, [runtime]: { ...levels[runtime], [project]: { ...kept, [id]: value } } }
  }
  if (!(id in kept)) return levels
  const { [id]: _dropped, ...rest } = kept
  const projects = { ...levels[runtime] }
  if (Object.keys(rest).length > 0) projects[project] = rest
  else delete projects[project]
  const next = { ...levels }
  if (Object.keys(projects).length > 0) next[runtime] = projects
  else delete next[runtime]
  return next
}

/** Only the well-formed part of a saved value. */
export const readCarriedLevels = (saved: unknown): CarriedLevels => {
  const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
  if (!record(saved)) return {}
  return Object.fromEntries(Object.entries(saved).flatMap(([runtime, projects]) => {
    if (!record(projects)) return []
    const kept = Object.fromEntries(Object.entries(projects).flatMap(([project, values]) => {
      if (!record(values)) return []
      const levels = Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value === 'string')) as Record<string, string>
      return Object.keys(levels).length > 0 ? [[project, levels]] : []
    }))
    return Object.keys(kept).length > 0 ? [[runtime, kept]] : []
  }))
}

/**
 * The kept levels that apply to one start: only those the options still
 * vouch for and accept, that nothing saved for the agent names, and that
 * change something.
 */
export const applicableLevels = (
  kept: Readonly<Record<string, string>> | undefined,
  options: readonly ConfigOption[] | null | undefined,
  saved: Readonly<Record<string, unknown>>,
): Readonly<Record<string, string>> | null => {
  if (!kept || !options) return null
  const applies = Object.entries(kept).filter(([id, value]) => {
    if (id in saved) return false
    const option = options.find((one) => one.id === id)
    return levelCarries(option, value) && option!.currentValue !== value && refuseOptionValue(option!, value) === null
  })
  return applies.length > 0 ? Object.fromEntries(applies) : null
}

/** What the draft composer's carried levels read, from the window's state. */
export interface DraftCarriedState extends DraftApprovalsState {
  readonly activeRuntime: string | null
  readonly carriedLevels: CarriedLevels
}

/** The levels the composer's next conversation starts on from the project's last one, or null. */
export const draftCarriedOf = (state: DraftCarriedState): Readonly<Record<string, string>> | null => {
  if (!state.activeRuntime) return null
  const project = draftApprovalsProject(state)
  return project ? applicableLevels(state.carriedLevels[state.activeRuntime]?.[project], state.draftOptions, state.draftValues) : null
}

/** The draft's options as the composer shows them: each carried level in place. */
export const withCarriedLevels = (options: readonly ConfigOption[], carried: Readonly<Record<string, string>> | null): readonly ConfigOption[] =>
  carried ? options.map((option) => option.id in carried ? { ...option, currentValue: carried[option.id] } as ConfigOption : option) : options
