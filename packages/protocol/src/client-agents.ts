import type { RuntimeId } from './ids.js'
import type { OptionCategory, OptionValue } from './options.js'
import type { RuntimeHealth } from './runtime.js'

/**
 * What a program at the client door is told about the desk's agents, projects
 * and work. Curated views: an account's address and label stay in the window,
 * and so does every key.
 */

/** Whether an agent can work without the person signing in first. `unknown` until the agent has been asked. */
export type ClientAgentSignedIn = 'yes' | 'no' | 'notNeeded' | 'unknown'

export interface ClientAgentUsage {
  readonly label: string
  /** 0–100. */
  readonly usedPercent: number
  /** Epoch milliseconds when the window refills, when the agent says. */
  readonly resetsAt: number | null
}

export interface ClientAgent {
  readonly id: RuntimeId
  readonly name: string
  readonly state: RuntimeHealth['state']
  /** Why it cannot be used, and what to do about it. Only when it is unavailable. */
  readonly problem?: string
  readonly signedIn: ClientAgentSignedIn
  readonly plan: string | null
  readonly usage: readonly ClientAgentUsage[]
  /** The model new work starts on, when it is known. */
  readonly model: string | null
}

export interface ClientAgentChoice {
  readonly value: string
  readonly label: string
  readonly description?: string
  /** Why an assistant cannot pick it. Absent when it can. */
  readonly refused?: string
}

export interface ClientAgentOption {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly category?: OptionCategory
  readonly type: 'select' | 'boolean'
  readonly value: OptionValue
  /** Why an assistant cannot change it. Absent when it can, to any choice that is not itself refused. */
  readonly refused?: string
  readonly choices?: readonly ClientAgentChoice[]
}

/** One agent with the options new work starts with. */
export interface ClientAgentDetail extends ClientAgent {
  readonly options: readonly ClientAgentOption[]
  /** The folder the options were read in, since an agent can have other ones in another project. Null when they were read in none. */
  readonly folder: string | null
  /** Why a task in that folder would not start on what the person saved. Absent when nothing stands in its way. */
  readonly startRefused?: string
}

export interface ClientProject {
  readonly path: string
  readonly name: string
  readonly lastOpenedAt: number
}

export interface ClientFileChange {
  readonly path: string
  readonly added: number
  readonly removed: number
  /** Hunks in the unified form. Empty where nothing of the file may be shown. */
  readonly diff: string
}

/** What changed in a task's folder since it began, committed or not. */
export interface ClientRunChanges {
  readonly run: string
  readonly files: readonly ClientFileChange[]
  /**
   * Paths of files that already had changes when the task began, or were there without being in Git, and are different
   * now. How much of that is the task's cannot be told, so they are named and not shown. Absent when there are none.
   */
  readonly earlier?: readonly string[]
  /** Some of it is not here: it was too long, or it may hold a secret. */
  readonly truncated?: true
}
