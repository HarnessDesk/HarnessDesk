import type { ConfigOption, OptionValue } from '@harnessdesk/protocol'

import { draftApprovalsProject, type DraftApprovalsState } from './folder-approvals'
import { selectedChoice, withoutRepeatedNames, withoutSharedProvider } from './options'

/**
 * The model an agent last said a new conversation in a project starts on.
 *
 * Reading a folder's options opens a conversation on the agent, which can take
 * seconds, and the composer must not name a guess meanwhile: the catalogue's
 * default was read in another folder and may be another model. What this agent
 * itself answered for this project is no guess, so the chip says that until
 * the new answer replaces it. Kept per agent and per project, as the
 * permission level is (`carried-levels`). It is only a name to show: nothing
 * starts on it, and a pick the person saved since is named instead.
 */
export interface LastModel {
  /** The option that chose it, so a saved pick for that option outranks it. */
  readonly option: string
  readonly id: string
  readonly label: string
}

export type LastModels = Readonly<Record<string, Readonly<Record<string, LastModel>>>>

/** Projects kept for each agent; past it, the one answered for longest ago goes. */
const KEPT_PROJECTS = 50

/** The model these options start on, named as the loaded control names it. */
export const startingModel = (options: readonly ConfigOption[]): LastModel | null => {
  const option = options.find((one) => one.category === 'model')
  if (!option || option.type !== 'select') return null
  const choice = selectedChoice(withoutRepeatedNames(withoutSharedProvider(option).option))
  return choice ? { option: option.id, id: choice.value, label: choice.label } : null
}

const same = (a: LastModel | undefined, b: LastModel): boolean => a?.option === b.option && a.id === b.id && a.label === b.label

export const withLastModel = (models: LastModels, runtime: string, project: string, model: LastModel): LastModels => {
  if (same(models[runtime]?.[project], model)) return models
  const { [project]: _previous, ...others } = models[runtime] ?? {}
  return { ...models, [runtime]: Object.fromEntries([...Object.entries(others), [project, model]].slice(-KEPT_PROJECTS)) }
}

/** Only the well-formed part of a saved value. */
export const readLastModels = (saved: unknown): LastModels => {
  const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
  if (!record(saved)) return {}
  return Object.fromEntries(Object.entries(saved).flatMap(([runtime, projects]) => {
    if (!record(projects)) return []
    const kept = Object.entries(projects).flatMap(([project, value]): [string, LastModel][] =>
      record(value) && typeof value['option'] === 'string' && typeof value['id'] === 'string' && typeof value['label'] === 'string' && value['label'] !== ''
        ? [[project, { option: value['option'], id: value['id'], label: value['label'] }]] : [])
    return kept.length > 0 ? [[runtime, Object.fromEntries(kept)]] : []
  }))
}

export interface DraftModelState extends DraftApprovalsState {
  readonly activeRuntime: string | null
  readonly lastModels: LastModels
  readonly draftValues: Readonly<Record<string, OptionValue>>
}

/** The model to name while the draft's own options are still being read, or null. */
export const draftLastModel = (state: DraftModelState): LastModel | null => {
  if (!state.activeRuntime || !state.lastModels[state.activeRuntime]) return null
  const project = draftApprovalsProject(state)
  const last = project ? state.lastModels[state.activeRuntime]![project] : undefined
  if (!last) return null
  const saved = state.draftValues[last.option]
  return saved === undefined || saved === last.id ? last : null
}
