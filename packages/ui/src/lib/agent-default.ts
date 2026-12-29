import type { ModelInfo, OptionChoice, Session } from '@harnessdesk/protocol'

import { isChatFolder } from './chats'
import { draftApprovalsProject, draftStartFolder, sessionProjectOf, type DraftApprovalsState } from './folder-approvals'
import { levelWorthNaming, recommendedValues } from './options'

/**
 * The one meaning of "Default" for a model and an effort: what the agent
 * starts with in this project when nobody chooses. The agent says it itself
 * (`runtime/sessionDefaults`, `fresh`; `AppStore.startModelFor`).
 *
 * What the agent's maker recommends is another fact, and is called
 * "Recommended" wherever it is shown. A catalogue's `isDefault` is the first
 * for some agents and the second for others, so it is read only for an agent
 * that cannot say what it starts with.
 */

/** What an agent answered when asked what it starts with. */
export interface StartModel {
  readonly model: string
  /** The agent's own sentence about that model. */
  readonly note: string | null
  readonly effort: string | null
  readonly effortLabel: string | null
}

/** Answers by agent and folder (`startKey`): null for an agent that cannot say, no entry while it is not known. */
export type StartModels = Readonly<Record<string, StartModel | null>>

export const startKey = (runtime: string, folder: string | undefined): string => JSON.stringify([runtime, folder ?? null])

export const withoutStartsOf = (starts: StartModels, runtime: string): StartModels => {
  const kept = Object.entries(starts).filter(([key]) => (JSON.parse(key) as [string])[0] !== runtime)
  return kept.length === Object.keys(starts).length ? starts : Object.fromEntries(kept)
}

export interface AgentDefault {
  readonly model: string | null
  /** Null when it is not known, and when the agent only calls it "Default": that row leaves the level to the agent and names none. */
  readonly effort: string | null
  readonly effortLabel: string | null
}

/** What the agent starts with, or null while that is not known (`start` undefined). */
export const agentDefault = (start: StartModel | null | undefined, models: readonly ModelInfo[]): AgentDefault | null => {
  if (start === undefined) return null
  if (start === null) return { model: models.find((one) => one.isDefault)?.id ?? null, effort: null, effortLabel: null }
  const named = levelWorthNaming(start.effortLabel ?? null)
  return { model: start.model, effort: named ? start.effort : null, effortLabel: named ? start.effortLabel : null }
}

export type ModelMark = 'Default' | 'Recommended'

/**
 * The word beside each listed model. `all` is every choice the agent offers
 * and `listed` the rows drawn, where a recommended row and the model it runs
 * can be one (`withoutRepeatedNames`): the default is then on the row that
 * is left. A row that is both is the default, which is what a person gets.
 */
export const modelMarks = (known: AgentDefault | null, all: readonly OptionChoice[], listed: readonly OptionChoice[]): ReadonlyMap<string, ModelMark> => {
  const recommended = recommendedValues(all)
  const marks = new Map<string, ModelMark>(listed.filter((one) => recommended.has(one.value)).map((one) => [one.value, 'Recommended']))
  const model = known?.model
  if (!model) return marks
  const target = all.find((one) => one.value === model)?.aliasOf
  const row = listed.find((one) => one.value === model) ?? listed.find((one) => one.aliasOf === model || one.value === target)
  return row ? marks.set(row.value, 'Default') : marks
}

/** Whether a model is the default one, under either of the values an agent may offer it as. */
export const isDefaultModel = (known: AgentDefault | null, model: string, all: readonly Pick<OptionChoice, 'value' | 'aliasOf'>[]): boolean => {
  const concrete = (value: string): string => all.find((one) => one.value === value)?.aliasOf ?? value
  return known?.model != null && concrete(known.model) === concrete(model)
}

/** The choice that picks nothing, saying what that gives where it is known. */
export const defaultNamed = (name: string | null | undefined): string => name ? `Default · ${name}` : 'Default'

/**
 * The same choice where a dry run holds a value from what a new conversation would start on (#2979). That value is not
 * what the agent starts with by itself, so it is never called "Default".
 */
export const asNewConversations = (name: string | null | undefined): string => name ? `As in new conversations · ${name}` : 'As in new conversations'

/**
 * Whether an effort is the agent's own "Default" row: it sends no level, so
 * the agent uses its own setting. That is choosing nothing, by another name.
 */
export const leavesEffortToAgent = (effort: string | null | undefined): boolean => Boolean(effort) && !levelWorthNaming(effort ?? null)

/**
 * The efforts as they are listed, given the default level where it is known
 * for the picked model. An agent's own "Default" row says which level it
 * gives, and no other row is marked; without such a row the level itself is.
 */
export const effortRows = (choices: readonly OptionChoice[], known: Pick<AgentDefault, 'effort' | 'effortLabel'> | null): {
  readonly choices: readonly OptionChoice[]
  readonly marks: ReadonlyMap<string, ModelMark>
} => choices.some((one) => leavesEffortToAgent(one.label))
  ? { choices: choices.map((one) => leavesEffortToAgent(one.label) ? { ...one, label: defaultNamed(known?.effortLabel) } : one), marks: new Map() }
  : { choices, marks: known?.effort ? new Map([[known.effort, 'Default']]) : new Map() }

/**
 * The folder the question is about: the project of the conversation, or of
 * the draft. Never a worktree or a chat's own folder: each read can leave a
 * conversation behind on the agent (#2524), and those are made by the dozen.
 */
export const defaultsFolder = (
  state: Parameters<typeof draftApprovalsProject>[0] & Pick<DraftApprovalsState, 'history'>,
  session: Pick<Session, 'runtime' | 'id' | 'cwd'> | null | undefined,
): string | undefined => {
  const folder = session ? session.cwd : draftStartFolder(state)
  if (!folder || isChatFolder(folder, state.chatsFolderRoots)) return undefined
  return (session ? sessionProjectOf(state, session) : draftApprovalsProject(state)) ?? folder
}
