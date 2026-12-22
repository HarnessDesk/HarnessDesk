import { sessionKey, type PluginInstance, type Session, type SessionKey } from '@harnessdesk/protocol'

import { Button, ToolSection } from '../design'
import { offeredHere } from '../lib/contributions'
import { conversationPlugins, type ConversationPlugin } from '../lib/plugin-panels'
import { sanitizeText } from '../lib/sanitize'
import { PanelCard } from '../slots/PanelBlocks'
import { useSnapshot, useStore } from '../state/context'

/**
 * What a plugin with a screen of its own shows of itself beside a
 * conversation that used it: the render it just made, the board it is
 * filling. Everything else it has is on its screen, one press away. A
 * conversation that never used it does not mention it.
 */
export const ConversationPlugins = ({ session }: { readonly session: Session }) => {
  const snapshot = useSnapshot()
  const key = sessionKey(session.runtime, session.id)
  return <>{conversationPlugins(offeredHere(snapshot, key), snapshot.plugins, session, key, snapshot.pluginJobs)
    .map(({ plugin, panels }) => <PluginBesideConversation key={`${key}:${plugin.instanceId}`} conversation={key} plugin={plugin} panels={panels} />)}</>
}

const PluginBesideConversation = ({ conversation, plugin, panels }: { readonly conversation: SessionKey; readonly plugin: PluginInstance; readonly panels: ConversationPlugin['panels'] }) => {
  const store = useStore()
  const name = sanitizeText(plugin.identity.name)
  return <ToolSection label={name} fold action={
    <Button variant="quiet" size="sm" aria-label={`Open ${name}`} onClick={() => store.openDestination({ kind: 'app', id: plugin.identity.id })}>Open</Button>
  }><PanelCard owner={String(plugin.instanceId)} panels={panels} conversation={conversation} /></ToolSection>
}
