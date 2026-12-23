import { useEffect, type ReactNode } from 'react'
import { sessionBrowserProfile, sessionKey, shellCommandLineOf, splitSessionKey, type SessionKey } from '@harnessdesk/protocol'
import { Button, CopyButton, InlineParts, Row, Rows, ToolSection, Toolbar } from '../design'
import { commandLine } from '../lib/command-line'
import { conversationServers } from '../lib/conversation-servers'
import { sanitizeText } from '../lib/sanitize'
import { withTranscriptOutput } from '../lib/tasks'
import { useSessionKey, useSnapshot, useStore } from '../state/context'
import { useNow } from './SubagentFlow'
import { TaskRow } from './TaskRow'

/** The conversation's running servers, refreshed while something shows them. */
const useConversationServers = (explicit?: SessionKey | null, cwd?: string) => {
  const store = useStore(), snapshot = useSnapshot(), active = useSessionKey()
  const key = explicit === undefined ? active : explicit
  const owner = key ? splitSessionKey(key) : null
  const capable = snapshot.runtimes.find(one => one.id === owner?.runtime)?.capabilities.backgroundTasks === true
  useEffect(() => {
    if (!key || !capable) return
    void store.refreshTasks(key)
  }, [store, key, capable])
  const servers = key ? conversationServers((snapshot.tasks.get(key) ?? []).filter(task => capable || task.server)).map(server => ({ ...server, key })) : []
  if (!cwd) return servers
  for (const [taskKey, tasks] of snapshot.tasks) {
    if (taskKey === key) continue
    const matches = (session: { runtime: string; id: string }) => sessionKey(session.runtime, session.id) === taskKey
    const folder = tasks.some(task => task.cwd === undefined)
      ? snapshot.sessions.get(taskKey)?.cwd ?? snapshot.historyIdentity.find(matches)?.cwd ?? snapshot.history.find(matches)?.cwd
      : undefined
    const matching = tasks.filter(task => (task.cwd ?? folder) === cwd)
    servers.push(...conversationServers(matching).map(server => ({ ...server, key: taskKey })))
  }
  return servers.sort((a, b) => Number(b.urls.length > 0) - Number(a.urls.length > 0))
}

export const ServerAddress = ({ url, owner, onOpen, short = false }: {
  url: string
  /** `127.0.0.1:5173`, where the column is a rail's: a local address needs no scheme to be known by. */
  short?: boolean
  owner: SessionKey
  onOpen?: ((url: string) => void) | undefined
}) => {
  const store = useStore()
  const open = () => {
    if (onOpen) { onOpen(url); return }
    const { runtime, id } = splitSessionKey(owner)
    store.openBrowser(url, { profile: sessionBrowserProfile(runtime, id) })
  }
  return <Button variant="link" size="content-min" title={onOpen ? 'Open in this tab' : 'Open in Browser pane'} {...(short ? { 'aria-label': url } : {})} onClick={open}>{short ? url.replace(/^http:\/\//, '').replace(/\/$/, '') : url}</Button>
}

/** Keep each address with its copy action. Stop belongs to the server, once,
 * even when several URLs point at it. */
export const ServerControls = ({ urls, owner, label, onOpen, onStop }: {
  urls: readonly string[]
  owner: SessionKey
  label: string
  onOpen?: ((url: string) => void) | undefined
  onStop?: (() => void) | undefined
}) => {
  const store = useStore()
  return <Toolbar>
    {urls.map(url => <Toolbar key={url}>
      <ServerAddress owner={owner} url={url} onOpen={onOpen} />
      <Button variant="ghost" size="xs" aria-label={`Copy ${url}`} onClick={() => {
        void navigator.clipboard.writeText(url).catch(() => store.notice('warning', 'The URL could not be copied.'))
      }}>Copy URL</Button>
    </Toolbar>)}
    {onStop && <Button variant="destructive" size="xs" aria-label={`Stop ${label}`} onClick={onStop}>Stop</Button>}
  </Toolbar>
}

/**
 * Controls stay bound to the task's conversation, including a retained browser.
 * `onOpen` is where an address goes when there is a better place than the
 * conversation's browser — the blank tab the person is looking at.
 * `otherwise` shows only while nothing runs: a way to start a server is not
 * offered beside the one already serving.
 */
export const ConversationServers = ({ sessionKey: explicit, cwd, compact = false, onOpen, otherwise = null }: {
  sessionKey?: SessionKey | null
  cwd?: string | undefined
  compact?: boolean
  onOpen?: (url: string) => void
  otherwise?: ReactNode
}) => {
  const store = useStore(), { sessions } = useSnapshot()
  const servers = useConversationServers(explicit, cwd)
  const now = useNow(!compact && servers.length > 0)
  if (!servers.length) return <>{otherwise}</>
  const copyFailed = () => store.notice('warning', 'The URL could not be copied.')
  if (!compact) return <ToolSection label="Servers" fold value={servers.length}>{servers.map(({ task, urls, key }) => <TaskRow key={JSON.stringify([key, task.id])}
    task={withTranscriptOutput(task, sessions.get(key))} now={now} name={sanitizeText(task.server?.name ?? shellCommandLineOf(task.command!))} onStop={() => { void store.stopTask(task.id, key) }}
    detail={urls.length > 0 ? urls.map(url => <InlineParts key={url} wrap={false}>
      <ServerAddress owner={key} url={url} onOpen={onOpen} short /><CopyButton text={url} label={`Copy ${url}`} onError={copyFailed} />
    </InlineParts>) : undefined} />)}</ToolSection>
  // The command as the agent meant it, without the login shell it was run through (`/bin/zsh -lc '…'`), and
  // wrapped between its words rather than inside an option (UX round 12-15). The whole of it is on hover.
  return <Rows aria-label="Conversation servers">{servers.map(({ task, urls, key }) => <Row key={JSON.stringify([key, task.id])} tooltip={sanitizeText(task.command!)} title={task.server ? sanitizeText(task.server.name) : commandLine(sanitizeText(shellCommandLineOf(task.command!)))}
    control={<ServerControls urls={urls} owner={key} label={sanitizeText(task.server?.name ?? task.command!)} onOpen={onOpen}
      onStop={task.stoppable ? () => { void store.stopTask(task.id, key) } : undefined} />} />)}</Rows>
}
