import { createHash, randomUUID } from 'node:crypto'

import { isPluginFlowId, isPluginFlowSource, PLUGIN_FLOW_LIMIT } from '@harnessdesk/cordis-host'
import type { FlowContribution, FlowPluginProvider, JobContribution, PluginInstance } from '@harnessdesk/protocol'

import { parseFlowPolicy } from './flow-policy.js'

interface Display {
  readonly name?: string
  readonly description?: string
  readonly summary?: string
}

interface Definition extends FlowContribution {
  readonly display?: Display
}

/** Drop executable text when a provider leaves. Only the row's display copy survives. */
const stopped = (flow: Definition): Definition => {
  if (!flow.source) return flow
  let display: Display = {}
  try {
    const { document } = parseFlowPolicy(flow.source)
    if (document) {
      const { name, description } = document.flow
      const summary = document.format === 'agents' ? document.flow.summary : undefined
      display = { ...(name ? { name } : {}), ...(description ? { description } : {}), ...(summary ? { summary } : {}) }
    }
  } catch { /* A broken document keeps its catalogue id. */ }
  return { ...flow, source: '', display }
}

interface Provider {
  readonly plugin: PluginInstance
  readonly jobs: readonly JobContribution[]
  readonly revision: number
  readonly fingerprint: string
  readonly definitions: readonly Definition[]
}

interface PluginFlow {
  readonly id: string
  readonly source: string
  readonly provider: FlowPluginProvider
  readonly problem?: string
  readonly display?: Display
}

const active = (plugin: PluginInstance) => plugin.enabled && plugin.state.type === 'active'
const byName = (a: { name: string }, b: { name: string }) => String(a.name).localeCompare(String(b.name))

/** Host-owned generations. A panel refresh must not invalidate a person's preview. */
export class PluginFlows {
  // Revision numbers restart at one. A previous process cannot authorize this one.
  readonly #incarnation = randomUUID()
  #providers = new Map<string, Provider>()
  #revision = 0
  #overflow = false

  get revision(): number { return this.#revision }
  get overflow(): boolean { return this.#overflow }

  /** An overfull layer cannot offer its rows, but still shadows built-ins by id. */
  shadows(id: string): boolean {
    for (const provider of this.#providers.values()) {
      if (provider.definitions.some(flow => flow.name === id)) return true
    }
    return false
  }

  provider(id: string): Provider | undefined {
    const found = this.#providers.get(id)
    return found && active(found.plugin) ? found : undefined
  }

  /** Only currently installed providers survive a refresh. Nothing is saved across launches. */
  refresh(plugins: readonly PluginInstance[], flows: readonly FlowContribution[], jobs: readonly JobContribution[], lost?: (id: string) => void): boolean {
    const next = new Map<string, Provider>()
    let count = 0
    let changed = false
    for (const plugin of plugins) {
      const id = plugin.identity.id
      const previous = this.#providers.get(id)
      const own = flows.filter(row => row.owner === plugin.instanceId && isPluginFlowId(row.name) && isPluginFlowSource(row.source)).sort(byName)
      const definitions = active(plugin) ? own : (previous?.definitions ?? own).map(stopped)
      const kinds = active(plugin) ? jobs.filter(job => job.owner === plugin.instanceId).sort(byName) : []
      if (!definitions.length && !kinds.length && !plugin.actions?.length) continue
      count += definitions.length
      const fingerprint = createHash('sha256').update(JSON.stringify([
        this.#incarnation, plugin.instanceId, plugin.identity, plugin.enabled, plugin.state, plugin.actions, kinds, definitions,
      ])).digest('hex')
      const same = previous?.fingerprint === fingerprint
      if (!same) changed = true
      next.set(id, { plugin, jobs: kinds, definitions, fingerprint, revision: same ? previous.revision : this.#revision + 1 })
    }
    this.#overflow = count > 256 || [...next.values()].some(row => row.definitions.length > PLUGIN_FLOW_LIMIT)
    if (changed || next.size !== this.#providers.size) this.#revision++
    else return false
    const previous = this.#providers
    this.#providers = next
    for (const [id, provider] of previous) {
      if (active(provider.plugin) && next.get(id)?.fingerprint !== provider.fingerprint) lost?.(id)
    }
    return true
  }

  rows(): readonly PluginFlow[] {
    if (this.#overflow) return []
    const rows: PluginFlow[] = []
    for (const { plugin, revision, definitions } of this.#providers.values()) {
      const { id, name, version } = plugin.identity
      const reason = plugin.state.type === 'failed' || plugin.state.type === 'loading' ? plugin.state.message : undefined
      const problem = active(plugin) ? undefined : reason ? `${name} is unavailable. ${reason}` : `${name} is not running.`
      for (const flow of definitions) {
        rows.push({
          id: flow.name, source: flow.source, ...(flow.display ? { display: flow.display } : {}), ...(problem ? { problem } : {}),
          provider: { id, name, version: version ?? null, contributionId: flow.id, revision },
        })
      }
    }
    return rows.sort((a, b) => a.provider.id.localeCompare(b.provider.id))
  }
}
