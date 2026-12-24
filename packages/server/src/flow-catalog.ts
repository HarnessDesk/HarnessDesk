import type { FlowEntry, FlowOrigin, FlowProblem, FlowUpdateResult, PluginFlowSource } from '@harnessdesk/protocol'

import { readShapeLayout } from './authoring/model.js'
import { ConfinedTree } from './confined-tree.js'
import { errnoOf, NOTHING_HERE } from './errno.js'
import type { PluginFlows } from './plugin-flows.js'
import { parseFlowPolicy } from './flow-policy.js'

export type { FlowEntry, FlowOrigin } from '@harnessdesk/protocol'

export const FLOW_FILE_LIMIT = 256 * 1024
const LAYER_LIMIT = 256
const FLOW_NAME = /^[^/\\\0]+\.ya?ml$/i
export const FLOW_DIR = '.harnessdesk/flows'

export interface FlowCatalogOptions {
  readonly plugins?: PluginFlows
  readonly userRoot?: string
  readonly builtinRoot?: string
  readonly confine: (root: string) => Promise<void>
  /** Legacy callers historically raise a project-folder refusal; new catalogue rows retain it. */
  readonly legacyStrict?: boolean
  /** The update surface owns confirmation tokens; catalogue selection itself never writes. */
  readonly customize?: (root: string, id: string, token: string) => Promise<FlowUpdateResult>
  /** Tests only: the platform every tree this catalogue opens behaves as. */
  readonly platform?: NodeJS.Platform
}

interface FoundFlow {
  readonly display?: { readonly name?: string; readonly description?: string; readonly summary?: string }
  readonly source?: string
  readonly provider?: NonNullable<FlowEntry['provider']>
  readonly origin: FlowOrigin
  readonly name: string
  readonly id: string
  /** What the person is shown: project-relative for a project flow, the bare name otherwise. */
  readonly path: string
  /** The tree the file is read through, and its path inside that tree. */
  readonly tree: ConfinedTree | null
  readonly rel: string
  readonly problem?: string
}

const directName = (name: string): string => {
  if (!FLOW_NAME.test(name) || name === '.' || name === '..') throw new Error('Choose a flow file directly inside .harnessdesk/flows.')
  return name
}

const idOf = (name: string): string => name.replace(/\.ya?ml$/i, '')

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** A flow read through its layer's tree: the bytes, or the reason there are none. */
const readFlow = async (tree: ConfinedTree, rel: string): Promise<string> => {
  const source = await tree.read(rel, FLOW_FILE_LIMIT)
  if (source === null) throw new Error('There is no flow at that path.')
  return source
}

const problemText = (problems: readonly FlowProblem[]): string | null => {
  const problem = problems.find((one) => one.level === 'error')
  return problem ? `${problem.at}: ${problem.text}` : null
}

/**
 * Lists one layer through its tree without treating a broken or linked layer
 * as empty. `folder` is the layer's place inside `tree`: `.harnessdesk/flows`
 * in a project, the tree's own root for the user and built-in layers.
 */
const layer = async (origin: FlowOrigin, tree: () => Promise<ConfinedTree | null>, folder: string, strict = false): Promise<FoundFlow[]> => {
  const shown = (name: string) => (folder ? `${folder}/${name}` : name)
  let opened: ConfinedTree | null = null
  let listed
  try {
    opened = await tree()
    if (!opened) return []
    listed = await opened.list(folder, LAYER_LIMIT)
    if (!listed) return []
  } catch (error) {
    if (NOTHING_HERE.has(errnoOf(error))) return []
    if (strict) throw error
    return [{ origin, name: 'Unreadable flows', id: '__unreadable__', path: folder, tree: null, rel: folder, problem: messageOf(error) }]
  }
  if (listed.exceeded) return [{ origin, id: '__limit__', name: 'Too many flows', path: folder, tree: null, rel: folder, problem: 'A flow layer may contain at most 256 entries.' }]
  const candidates = listed.entries.filter((entry) => /\.ya?ml$/i.test(entry.name)).sort((a, b) => a.name.localeCompare(b.name))
  const byId = new Map<string, typeof candidates>()
  for (const entry of candidates) {
    const id = idOf(entry.name)
    byId.set(id, [...(byId.get(id) ?? []), entry])
  }
  const found: FoundFlow[] = []
  for (const [id, entries] of byId) {
    for (const entry of entries) {
      const problem = entries.length > 1 ? 'A flow id may be spelled by only one .yml or .yaml file.'
        : entry.kind === 'link' ? 'A flow must be a regular file with no links.'
          : !FLOW_NAME.test(entry.name) ? 'Choose a flow file directly inside .harnessdesk/flows.' : null
      found.push({ origin, id, name: entry.name, path: shown(entry.name), tree: opened, rel: shown(entry.name), ...(problem ? { problem } : {}) })
    }
  }
  return found
}

const pluginLayer = (plugins?: PluginFlows): FoundFlow[] => {
  if (!plugins) return []
  if (plugins.overflow) return [{ origin: 'plugin', id: '__limit__', name: 'Too many flows', path: '', tree: null, rel: '',
    problem: 'Plugins may contribute at most 256 flows in total and 64 per plugin.' }]
  const rows = plugins.rows()
  return rows.map(row => {
    const names = rows.filter(other => other.id === row.id).map(other => other.provider.name)
    const problem = names.length > 1 ? `Multiple plugins provide this flow: ${names.join(', ')}.` : row.problem
    const name = `${row.id}.yml`
    return { ...row, origin: 'plugin', name, path: name, tree: null, rel: name, ...(problem ? { problem } : {}) }
  })
}

/** Four layers, where the nearest entry wins even when it is broken. */
export class FlowCatalog {
  readonly #options: FlowCatalogOptions

  constructor(options: FlowCatalogOptions) { this.#options = options }

  /**
   * The project, confined and resolved once for one operation. Everything the
   * operation then reads or writes in the project goes through this tree.
   */
  async project(root: string): Promise<ConfinedTree> {
    await this.#options.confine(root)
    return ConfinedTree.open(root, this.#options.platform ? { platform: this.#options.platform } : {})
  }

  #host(root: string | undefined): () => Promise<ConfinedTree | null> {
    return async () => (root ? ConfinedTree.open(root, this.#options.platform ? { platform: this.#options.platform } : {}) : null)
  }

  async #all(project: ConfinedTree): Promise<FoundFlow[]> {
    const [local, user, builtin] = await Promise.all([
      layer('project', async () => project, FLOW_DIR, this.#options.legacyStrict === true),
      layer('user', this.#host(this.#options.userRoot), ''),
      layer('builtin', this.#host(this.#options.builtinRoot), ''),
    ])
    const plugins = this.#options.plugins
    const visible = plugins?.overflow ? builtin.filter(row => !plugins.shadows(row.id)) : builtin
    return [...local, ...user, ...pluginLayer(plugins), ...visible]
  }

  /** Every entry, each winner read once, with the source the winner was judged by. */
  async #entries(project: ConfinedTree): Promise<{ readonly entry: FlowEntry; readonly source: string | null }[]> {
    const grouped = new Map<string, FoundFlow[]>()
    for (const item of await this.#all(project)) grouped.set(item.id, [...(grouped.get(item.id) ?? []), item])
    const result: { entry: FlowEntry; source: string | null }[] = []
    for (const group of [...grouped.values()].sort((a, b) => a[0]!.id.localeCompare(b[0]!.id))) {
      const [winner, ...shadows] = group
      let problem: string | null = winner!.problem ?? null
      let format: FlowEntry['format'] = null
      let name = winner!.display?.name ?? idOf(winner!.name)
      let description: string | null = winner!.display?.description ?? null
      let summary: string | null = winner!.display?.summary ?? null
      let source: string | null = null
      let frontDoor: FlowEntry['frontDoor'] = null
      let policy: FlowEntry['policy'] = null
      let inputs: FlowEntry['inputs'] = [], roles: FlowEntry['roles'] = []
      let copyable = false
      if (!problem && (winner!.tree || winner!.source !== undefined)) {
        try {
          source = winner!.source ?? await readFlow(winner!.tree!, winner!.rel)
          const parsed = parseFlowPolicy(source)
          problem = problemText(parsed.problems)
          format = parsed.document?.format ?? null
          inputs = parsed.document?.flow.inputs ?? []
          roles = parsed.document?.flow.roles.map(({ id, kind }) => ({ id, kind })) ?? []
          name = parsed.document?.flow.name ?? name
          description = parsed.document?.flow.description ?? null
          summary = parsed.document?.format === 'agents' ? parsed.document.flow.summary ?? null : null
          // Read once, here, rather than by a second bulk call: this parse
          // already exists to learn the entry's own name and description.
          if (parsed.document?.format === 'agents') {
            policy = parsed.document.flow
            const provider = winner!.provider
            if (provider) {
              for (const role of policy.roles) {
                const ref = role.kind === 'job' ? role.job : role.kind === 'consent' ? role.consent : null
                if (ref && ref.plugin !== provider.id) {
                  problem = `Role “${role.id}” names “${ref.plugin}”. A flow from ${provider.name} can use only its own jobs and actions.`
                  break
                }
              }
            }
            const front = readShapeLayout(parsed.document.flow).layout.frontDoor
            if (front) frontDoor = { order: front.order ?? null, contexts: front.contexts ?? null }
          }
          if (!problem && winner!.provider && roles.some(role => role.kind === 'check')) {
            problem = 'A plugin Flow cannot run commands. Customize a project copy to add a check.'
            copyable = true
          }
        } catch (error) {
          problem = messageOf(error)
          source = null
        }
      }
      result.push({
        entry: { id: winner!.id, origin: winner!.origin, path: winner!.path, name, description, summary, format, problem, frontDoor, policy, inputs, roles,
          ...(copyable ? { copyable: true as const } : {}),
          ...(winner!.provider ? { provider: winner!.provider } : {}),
          shadows: shadows.map(({ origin, path, provider }) => ({ origin, path, ...(provider ? { provider } : {}) })) },
        source,
      })
    }
    return result
  }

  async list(root: string): Promise<readonly FlowEntry[]> {
    return (await this.#entries(await this.project(root))).map((one) => one.entry)
  }

  /**
   * The catalogue with each entry's own text, from one read: what a caller uses when the entry it judges must be the
   * entry whose text it then runs. `source` is null where the entry has no text that can run.
   */
  async listWithSource(root: string): Promise<readonly { readonly entry: FlowEntry; readonly source: string | null }[]> {
    return (await this.#entries(await this.project(root))).map(({ entry, source }) => ({ entry, source: entry.problem ? null : source }))
  }

  /** Internal trusted resolution for updates; renderer input selects only an id and optional known layer. */
  async locate(project: ConfinedTree, id: string, origin?: FlowOrigin, purpose: 'run' | 'copy' = 'run'): Promise<{ readonly entry: FlowEntry; readonly source: string }> {
    const found = (await this.#entries(project)).find((one) => one.entry.id === id && (origin === undefined || one.entry.origin === origin))
    if (!found) throw new Error(`There is no flow called "${id}".`)
    if (found.source === null || (found.entry.problem && !(purpose === 'copy' && found.entry.copyable))) {
      throw new Error(found.entry.problem ?? `There is no flow called "${id}".`)
    }
    return { entry: found.entry, source: found.source }
  }

  async read(root: string, id: string, origin?: FlowOrigin): Promise<string> {
    // Compatibility callers historically pass a path. Only a direct child remains accepted.
    const candidate = id.startsWith(`${FLOW_DIR}/`) ? id.slice(FLOW_DIR.length + 1) : id
    directName(candidate)
    const found = await this.locate(await this.project(root), idOf(candidate), origin)
    if (found.entry.path.split('/').at(-1) !== candidate) throw new Error(`A flow is read from ${FLOW_DIR}; "${id}" is somewhere else.`)
    return found.source
  }

  /** The v2 catalogue's own read: a bare id, as `list`'s entries name it — never a path. */
  async readById(root: string, id: string, origin?: FlowOrigin): Promise<string> {
    const found = await this.locate(await this.project(root), id, origin)
    return found.source
  }

  /**
   * A trigger's `opens: { flow }`, resolved by the same id and layer rules as
   * every other catalogue read — project, user, plugin, then built-in, the
   * nearest winning even when broken — with where the winner came from, so an
   * arm can bind which file it consented to.
   */
  async resolve(root: string, id: string): Promise<{ readonly source: string; readonly origin: FlowOrigin; readonly path: string; readonly pluginSource?: PluginFlowSource }> {
    const found = await this.locate(await this.project(root), id)
    const { provider, origin, path } = found.entry
    return { source: found.source, origin, path, ...(provider ? { pluginSource: {
      root, id, plugin: provider.id, contributionId: provider.contributionId, revision: provider.revision,
    } } : {}) }
  }

  async customize(root: string, id: string, token: string): Promise<FlowUpdateResult> {
    if (!this.#options.customize) return { state: 'refused', written: [], message: 'Preview this customization before applying it.' }
    return this.#options.customize(root, id, token)
  }
}
