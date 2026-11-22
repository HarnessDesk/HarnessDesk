import { useEffect } from 'react'
import { sessionBrowserProfile, splitSessionKey, type SessionKey } from '@harnessdesk/protocol'
import { Button, Row, Rows, SectionBody, ToolSection } from '../design'
import { conversationServers } from '../lib/conversation-servers'
import { sanitizeText } from '../lib/sanitize'
import { useSessionKey, useSnapshot, useStore } from '../state/context'

/** Controls stay bound to the task's conversation, including a retained browser. */
export const ConversationServers = ({ sessionKey: explicit, compact = false }: { sessionKey?: SessionKey | null; compact?: boolean }) => {
  const store = useStore(), snapshot = useSnapshot(), active = useSessionKey()
  const key = explicit === undefined ? active : explicit
  const owner = key ? splitSessionKey(key) : null
  const capable = snapshot.runtimes.find(one => one.id === owner?.runtime)?.capabilities.backgroundTasks === true
  useEffect(() => {
    if (!key || !capable) return
    void store.refreshTasks(key)
  }, [store, key, capable])
  const servers = capable && key ? conversationServers(snapshot.tasks.get(key) ?? []) : []
  if (!key || !owner || !servers.length) return null
  const rows = <Rows aria-label="Conversation servers">{servers.map(({ task, urls }) => <Row key={task.id} title={sanitizeText(task.command!)} control={<div className="flex flex-wrap items-center gap-2">
    {urls.map(url => <Button key={url} variant="link" size="inline-link" title="Open in Browser pane" onClick={() => store.openBrowser(url, { profile: sessionBrowserProfile(owner.runtime, owner.id) })}>{url}</Button>)}
    {urls.map(url => <Button key={`copy:${url}`} variant="ghost" size="xs" aria-label={`Copy ${url}`} onClick={() => { void navigator.clipboard.writeText(url).catch(() => store.notice('warning', 'The URL could not be copied.')) }}>Copy URL</Button>)}
    {task.stoppable && <Button variant="destructive" size="xs" aria-label={`Stop ${sanitizeText(task.command!)}`} onClick={() => { void store.stopTask(task.id, key) }}>Stop</Button>}
  </div>} />)}</Rows>
  return compact ? rows : <ToolSection label="Servers" fold defaultOpen value={servers.length}><SectionBody spacing="inline">{rows}</SectionBody></ToolSection>
}
