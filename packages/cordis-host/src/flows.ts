import { GLOBAL_SCOPE } from '@harnessdesk/protocol'

import { defineProposal } from './proposals.js'

export const FLOWS_PROPOSAL = 'flows'
export const PLUGIN_FLOW_LIMIT = 64

/** A bare catalogue id, following the same rules as Flow authoring. */
export const isPluginFlowId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)

/** The catalogue parses the YAML and reports unavailable flows alongside valid ones. */
export const isPluginFlowSource = (value: unknown): value is string =>
  typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= 256 * 1024

export interface FlowsApi {
  /** Contribute a YAML flow until the returned function is called or the plugin stops. */
  define(id: string, spec: { readonly source: string }): () => void
}

declare module './proposals.js' {
  interface ProposedApis {
    readonly flows: FlowsApi
  }
}

defineProposal(FLOWS_PROPOSAL, 'Contribute flows to the catalogue from YAML source.', scope => {
  const definitions = new Map<string, () => void>()
  let stopped = false
  scope.onDispose(() => {
    stopped = true
    for (const remove of definitions.values()) remove()
    definitions.clear()
  })
  return {
    define(id, spec) {
      const source = spec?.source
      if (stopped) throw new Error('This plugin has stopped.')
      if (!isPluginFlowId(id)) throw new Error('Choose a flow id of 1 to 64 lowercase letters, digits, - or _, starting with a letter or digit.')
      if (!isPluginFlowSource(source)) throw new Error('Flow source must be a string of at most 256 KiB.')
      if (definitions.has(id)) throw new Error(`A flow named "${id}" is already defined.`)
      if (definitions.size >= PLUGIN_FLOW_LIMIT) throw new Error(`A plugin may define at most ${PLUGIN_FLOW_LIMIT} flows.`)
      const { dispose } = scope.runtime.store.add({
        kind: 'flow', owner: scope.registered.instanceId, scope: GLOBAL_SCOPE, name: id, source,
      })
      definitions.set(id, dispose)
      return () => {
        if (definitions.get(id) !== dispose) return
        definitions.delete(id)
        dispose()
      }
    },
  } satisfies FlowsApi
})
