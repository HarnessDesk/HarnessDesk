import { realpath } from 'node:fs/promises'

import {
  actionLabel,
  CONSENT_MODE_TITLES,
  consentModeAllowed,
  type ConsentMode,
  type ConsentPolicyDecline,
  type ConsentPolicyPropose,
  type ConsentPolicyRow,
  type ConsentPolicySet,
  type ConsentPolicyView,
  type ConsentProposeResult,
  type PluginAction,
  type PluginInstance,
} from '@harnessdesk/protocol'

import { repositoryRoot } from '../worktree.js'
import type { ConsentPolicyStore } from './store.js'

/**
 * Settings › Lead's table of plugin actions for one project: a row for every
 * action an installed plugin declares — there is no built-in list — with the
 * mode in force there. The person sets each row; until they do, the plugin's
 * declared default applies. A Lead may propose a mode for a row, which waits
 * beside it until the person applies or declines it.
 */

/** The key a project is kept under: the main checkout of a repository, so every worktree of it shares one table. */
export const consentProject = async (folder: string): Promise<string> => {
  const root = await repositoryRoot(folder).catch(() => null)
  if (root) return root
  return realpath(folder).catch(() => folder)
}

export class ConsentPolicy {
  readonly #store: ConsentPolicyStore
  readonly #plugins: () => readonly PluginInstance[]

  constructor(store: ConsentPolicyStore, plugins: () => readonly PluginInstance[]) {
    this.#store = store
    this.#plugins = plugins
  }

  async view(folder: string): Promise<ConsentPolicyView> {
    const project = await consentProject(folder)
    const { chosen, proposals, askUnchosen } = await this.#store.project(project)
    const rows: ConsentPolicyRow[] = []
    for (const plugin of this.#plugins()) {
      for (const action of plugin.actions ?? []) {
        const picked = chosen[plugin.identity.id]?.[action.id]
        // After a table that could not be read, a row the person has not chosen since is asked about.
        const mode: ConsentMode = picked === undefined ? (askUnchosen ? 'ask' : action.defaultMode) : consentModeAllowed(action, picked) ? picked : 'ask'
        const proposed = proposals[plugin.identity.id]?.[action.id]
        rows.push({
          plugin: plugin.identity.id,
          pluginName: plugin.identity.name,
          action,
          mode,
          chosen: picked !== undefined,
          ...(proposed !== undefined && proposed !== mode ? { proposed } : {}),
        })
      }
    }
    rows.sort((a, b) => a.pluginName.localeCompare(b.pluginName) || actionLabel(a.action.sentence).localeCompare(actionLabel(b.action.sentence)))
    return { project, rows }
  }

  async set(input: ConsentPolicySet): Promise<ConsentPolicyView> {
    const project = await consentProject(input.project)
    const action = this.#action(input.plugin, input.action)
    if (!action) throw new Error('No installed plugin declares that action.')
    if (input.mode !== null && !consentModeAllowed(action, input.mode)) {
      throw new Error(`“${actionLabel(action.sentence)}” is asked about every time: its plugin does not allow a lasting yes for it.`)
    }
    await this.#store.set(project, input.plugin, input.action, input.mode)
    return this.view(project)
  }

  /** A Lead's suggestion. It changes no mode: the row shows it until the person applies or declines it. */
  async propose(input: ConsentPolicyPropose): Promise<ConsentProposeResult> {
    const project = await consentProject(input.project)
    const action = this.#action(input.plugin, input.action)
    if (!action) return { outcome: 'refused', reason: 'unknown', note: 'No installed plugin declares that action.' }
    if (!consentModeAllowed(action, input.mode)) {
      return { outcome: 'refused', reason: 'not-allowed', note: `“${actionLabel(action.sentence)}” is asked about every time; Act cannot be proposed for it.` }
    }
    const view = await this.view(project)
    const row = view.rows.find((candidate) => candidate.plugin === input.plugin && candidate.action.id === input.action)
    if (row?.mode === input.mode) return { outcome: 'same', note: `“${actionLabel(action.sentence)}” is already ${modeWord(input.mode)} in this project.` }
    await this.#store.propose(project, input.plugin, input.action, input.mode)
    return { outcome: 'created', note: `Proposed ${modeWord(input.mode)} for “${actionLabel(action.sentence)}”. The person decides in Settings › Lead.` }
  }

  async decline(input: ConsentPolicyDecline): Promise<ConsentPolicyView> {
    const project = await consentProject(input.project)
    await this.#store.decline(project, input.plugin, input.action)
    return this.view(project)
  }

  #action(plugin: string, action: string): PluginAction | undefined {
    return this.#plugins().find((candidate) => candidate.identity.id === plugin)?.actions?.find((candidate) => candidate.id === action)
  }
}

const modeWord = (mode: ConsentMode): string => CONSENT_MODE_TITLES[mode]
