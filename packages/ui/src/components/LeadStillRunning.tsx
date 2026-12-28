import { sessionKey, type LeadWorkBoard, type LeadWorkChat } from '@harnessdesk/protocol'
import { Button, Banner, ListRow, ListRows, Spinner, ToolSection } from '../design'
import { sanitizeText } from '../lib/sanitize'
import { useStore } from '../state/context'
import { chatKey } from './LeadWork'

const NONE: readonly LeadWorkChat[] = []
/** The chats the Lead started that are in a turn now, as the desk reads them from the conversations themselves. */
export const leadRunningChats = (work: LeadWorkBoard | null | undefined): readonly LeadWorkChat[] => work?.running ?? NONE

/** What a stop ends and what it leaves: a chat the Lead started is never stopped with it, so the question says so. */
export const leadStopConsequence = (running: readonly LeadWorkChat[], label: string, goal: boolean): string => [
  !goal ? `Stops ${label}.` : running.length ? 'Stops this goal and its runs.' : 'Stops this goal and its running work.',
  running.length === 1 ? `\u201c${sanitizeText(running[0]!.title)}\u201d, a chat ${label} started, goes on working.` : running.length ? `${running.length} chats ${label} started go on working.` : '',
  `Files and worktrees are left as they are. You can send a new ${goal ? 'goal' : 'message'} afterward.`,
].filter(Boolean).join(' ')

const Actions = ({ chat, size = 'sm' }: { readonly chat: LeadWorkChat; readonly size?: 'sm' | 'xs' }) => {
  const store = useStore(), key = chatKey(chat.id), title = sanitizeText(chat.title)
  if (!key) return null
  return <>
    <Button variant="ghost" size={size} aria-label={`Open ${title}`} onClick={() => { void store.openSession(key.session, { runtime: key.runtime }) }}>Open</Button>
    <Button variant="outline" size={size} aria-label={`Stop ${title}`} title="Stop the chat's current turn" onClick={() => { void store.interrupt(sessionKey(key.runtime, key.session)) }}>Stop</Button>
  </>
}

/**
 * After a stop, the chats the Lead started that go on: over the composer, where the person who pressed Stop still
 * looks. One is a line of its own; several are counted, with a list that opens. It goes when the last one ends.
 */
export const LeadStillRunning = ({ chats }: { readonly chats: readonly LeadWorkChat[] }) => !chats.length ? null
  : <div data-slot="lead-still-running">{chats.length === 1
    ? <Banner role="status" mark={<Spinner size="sm" aria-hidden />} actions={<Actions chat={chats[0]!} />}>{`\u201c${sanitizeText(chats[0]!.title)}\u201d is still running.`}</Banner>
    : <ToolSection label={`${chats.length} chats are still running`} fold defaultOpen={false}>
      <ListRows surface="panel">{chats.map(chat => <ListRow key={chat.id} size="sm" data-still-running={chat.id} title={sanitizeText(chat.title)} wrapTitle trail={<Actions chat={chat} size="xs" />} />)}</ListRows>
    </ToolSection>}</div>
