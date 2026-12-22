import type { FlowEntry, PluginFlowSource } from '@harnessdesk/protocol'
import type { AppStore } from '../state/store'

export const providerChanged = 'The plugin changed. Choose the Flow again to review its current steps.'

export const readPluginFlow = async (store: AppStore, root: string, entry: Pick<FlowEntry, 'id' | 'provider'>, expected?: PluginFlowSource) => {
  const document = await store.readAuthoring({ kind: 'flow', root, id: entry.id, origin: 'plugin' })
  const pin = document.pluginSource
  const provider = entry.provider
  if (!pin || pin.root !== root || pin.id !== entry.id || (!provider && !expected)
    || (provider && (pin.plugin !== provider.id || pin.contributionId !== provider.contributionId || pin.revision !== provider.revision))
    || (expected && (pin.plugin !== expected.plugin || pin.contributionId !== expected.contributionId || pin.revision !== expected.revision || pin.root !== expected.root || pin.id !== expected.id))) throw new Error(providerChanged)
  return { source: document.source, pluginSource: pin }
}
