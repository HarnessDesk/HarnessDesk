import { useEffect, type ReactNode } from 'react'
import { sessionBrowserProfile, shellCommandLineOf, splitSessionKey, type SessionKey } from '@harnessdesk/protocol'
import { Button, Row, Rows, SectionBody, ToolSection, Toolbar } from '../design'
import { commandLine } from '../lib/command-line'
import { conversationServers } from '../lib/conversation-servers'
import { sanitizeText } from '../lib/sanitize'
import { useSessionKey, useSnapshot, useStore } from '../state/context'

/** The conversation's running servers, refreshed while something shows them. */
export const useConversationServers = (explicit?: SessionKey | null) => {
  const store = useStore(), snapshot = useSnapshot(), active = useSessionKey()
  const key = explicit === undefined ? active : explicit
  const owner = key ? splitSessionKey(key) : null
  const capable = snapshot.runtimes.find(one => one.id === owner?.runtime)?.capabilities.backgroundTasks === true
  useEffect(() => {
    if (!key || !capable) return
    void store.refreshTasks(key)
  }, [store, key, capable])
  const servers = capable && key ? conversationServers(snapshot.tasks.get(key) ?? []) : []
  return { key, owner, servers }
}

/**
 * Controls stay bound to the task's conversation, including a retained browser.
 * `onOpen` is where an address goes when there is a better place than the
 * conversation's browser — the blank tab the person is looking at.
 * `otherwise` shows only while nothing runs: a way to start a server is not
 * offered beside the one already serving.
 */
export const ConversationServers = ({ sessionKey: explicit, compact = false, onOpen, otherwise = null }: {
  sessionKey?: SessionKey | null
  compact?: boolean
  onOpen?: (url: string) => void
  otherwise?: ReactNode
}) => {
  const store = useStore()
  const { key, owner, servers } = useConversationServers(explicit)
  if (!key || !owner || !servers.length) return <>{otherwise}</>
  const open = onOpen ?? ((url: string) => store.openBrowser(url, { profile: sessionBrowserProfile(owner.runtime, owner.id) }))
  // The command as the agent meant it, without the login shell it was run through (`/bin/zsh -lc '…'`), and
  // wrapped between its words rather than inside an option (UX round 12-15). The whole of it is on hover.
  const rows = <Rows aria-label="Conversation servers">{servers.map(({ task, urls }) => <Row key={task.id} tooltip={sanitizeText(task.command!)} title={commandLine(sanitizeText(shellCommandLineOf(task.command!)))} control={<Toolbar>
    {urls.map(url => <Button key={url} variant="link" size="inline-link" title={onOpen ? 'Open in this tab' : 'Open in Browser pane'} onClick={() => open(url)}>{url}</Button>)}
    {urls.map(url => <Button key={`copy:${url}`} variant="ghost" size="xs" aria-label={`Copy ${url}`} onClick={() => { void navigator.clipboard.writeText(url).catch(() => store.notice('warning', 'The URL could not be copied.')) }}>Copy URL</Button>)}
    {task.stoppable && <Button variant="destructive" size="xs" aria-label={`Stop ${sanitizeText(task.command!)}`} onClick={() => { void store.stopTask(task.id, key) }}>Stop</Button>}
  </Toolbar>} />)}</Rows>
  return compact ? rows : <ToolSection label="Servers" fold defaultOpen value={servers.length}><SectionBody spacing="inline">{rows}</SectionBody></ToolSection>
}
