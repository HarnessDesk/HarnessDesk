import { sessionKey, type PluginInstance, type Session } from '@harnessdesk/protocol'

import { Button, ToolSection } from '../design'
import { conversationPlugins, type ConversationPlugin } from '../lib/plugin-panels'
import { sanitizeText } from '../lib/sanitize'
import { PanelOwnerProvider, usePanelBlocks } from '../slots/PanelBlocks'
import { useSnapshot, useStore } from '../state/context'

/**
 * What a plugin with a screen of its own shows of itself beside a
 * conversation that used it: the render it just made, the board it is
 * filling. Everything else it has is on its screen, one press away. A
 * conversation that never used it does not mention it.
 */
export const ConversationPlugins = ({ session }: { readonly session: Session }) => {
  const { contributions, plugins, pluginJobs } = useSnapshot()
  return <>{conversationPlugins(contributions, plugins, session, sessionKey(session.runtime, session.id), pluginJobs)
    .map(({ plugin, panels }) => <PluginBesideConversation key={plugin.instanceId} plugin={plugin} panels={panels} />)}</>
}

const PluginBesideConversation = ({ plugin, panels }: { readonly plugin: PluginInstance; readonly panels: ConversationPlugin['panels'] }) => {
  const store = useStore()
  const { body } = usePanelBlocks(panels)
  const name = sanitizeText(plugin.identity.name)
  return <PanelOwnerProvider owner={String(plugin.instanceId)}>
    <ToolSection label={name} fold action={
      <Button variant="quiet" size="sm" aria-label={`Open ${name}`} onClick={() => store.openDestination({ kind: 'app', id: plugin.identity.id })}>Open</Button>
    }>{body}</ToolSection>
  </PanelOwnerProvider>
}
