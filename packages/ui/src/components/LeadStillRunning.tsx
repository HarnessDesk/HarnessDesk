import { useEffect, useRef, useState } from 'react'
import { sessionKey, type LeadWorkBoard, type LeadWorkChat } from '@harnessdesk/protocol'
import { Button, Banner, ListRow, ListRows, Spinner, ToolSection } from '../design'
import { sanitizeText } from '../lib/sanitize'
import { useStore } from '../state/context'
import { chatKey } from './LeadWork'

const NONE: readonly LeadWorkChat[] = []
/** The chats the Lead directs that work now, as the desk reads them from the conversations themselves. */
export const leadRunningChats = (work: LeadWorkBoard | null | undefined): readonly LeadWorkChat[] => work?.running ?? NONE

/** Those a stop left at work, which the desk marks: one the Lead directs again since is not among them. */
export const leadLeftChats = (work: LeadWorkBoard | null | undefined): readonly LeadWorkChat[] => leadRunningChats(work).filter(chat => chat.left)

/** What a stop ends and what it leaves: a chat the Lead directs is never stopped with it, so the question says so. */
export const leadStopConsequence = (running: readonly LeadWorkChat[], label: string, goal: boolean): string => [
  !goal ? `Stops ${label}.` : running.length ? 'Stops this goal and its runs.' : 'Stops this goal and its running work.',
  running.length === 1 ? `\u201c${sanitizeText(running[0]!.title)}\u201d, a chat ${label} directs, goes on working.` : running.length ? `${running.length} chats ${label} directs go on working.` : '',
  `Files and worktrees are left as they are. You can send a new ${goal ? 'goal' : 'message'} afterward.`,
].filter(Boolean).join(' ')

interface Stops { readonly under: ReadonlySet<string>; readonly press: (chat: string, key: NonNullable<ReturnType<typeof chatKey>>) => void }
const Actions = ({ chat, stops, size = 'sm' }: { readonly chat: LeadWorkChat; readonly stops: Stops; readonly size?: 'sm' | 'xs' }) => {
  const store = useStore(), key = chatKey(chat.id), title = sanitizeText(chat.title)
  if (!key) return null
  return <>
    <Button variant="ghost" size={size} aria-label={`Open ${title}`} onClick={() => { void store.openSession(key.session, { runtime: key.runtime }) }}>Open</Button>
    <Button variant="outline" size={size} aria-label={`Stop ${title}`} title="Stop the chat's current turn" disabled={stops.under.has(chat.id)} aria-busy={stops.under.has(chat.id)} onClick={() => stops.press(chat.id, key)}>Stop</Button>
  </>
}

/** How long a chat that took its Stop may still be listed before it can be pressed again. */
const STOP_AGAIN_MS = 8_000

/**
 * After a stop, the chats of the Lead's that go on: over the composer, where the person who pressed Stop still looks. One
 * is a line of its own; several are counted, with a list that opens. It stays when the person writes again (`moved`) and
 * goes when the last one ends.
 */
export const LeadStillRunning = ({ chats, moved = false }: { readonly chats: readonly LeadWorkChat[]; readonly moved?: boolean }) => {
  const store = useStore(), sent = useRef(new Map<string, { again?: ReturnType<typeof setTimeout> }>()), [under, setUnder] = useState<ReadonlySet<string>>(new Set())
  const free = (chat: string, one = sent.current.get(chat)) => {
    if (!one || sent.current.get(chat) !== one) return
    clearTimeout(one.again); sent.current.delete(chat); setUnder(new Set(sent.current.keys()))
  }
  // Kept here, not on the button: a second chat turns the line into a list while a Stop is still on its way. A Stop that
  // was taken has not stopped the chat yet, so it stays busy until the chat has left the list.
  const press: Stops['press'] = (chat, key) => {
    if (sent.current.has(chat)) return
    const one: { again?: ReturnType<typeof setTimeout> } = {}
    sent.current.set(chat, one); setUnder(new Set(sent.current.keys()))
    void store.interrupt(sessionKey(key.runtime, key.session)).then(taken => {
      if (!taken) free(chat, one)
      else if (sent.current.get(chat) === one) one.again = setTimeout(() => free(chat, one), STOP_AGAIN_MS)
    }, () => free(chat, one))
  }
  useEffect(() => { for (const chat of [...sent.current.keys()]) if (!chats.some(one => one.id === chat)) free(chat) }, [chats])
  useEffect(() => { const waits = sent.current; return () => { for (const one of waits.values()) clearTimeout(one.again); waits.clear() } }, [])
  const stops = { under, press }, running = moved ? 'still running from before the stop' : 'still running'
  return !chats.length ? null : <div data-slot="lead-still-running">{chats.length === 1
    ? <Banner role="status" mark={<Spinner size="sm" aria-hidden />} actions={<Actions chat={chats[0]!} stops={stops} />}>{`\u201c${sanitizeText(chats[0]!.title)}\u201d is ${running}.`}</Banner>
    : <ToolSection label={`${chats.length} chats are ${running}`} fold defaultOpen={false}>
      <ListRows surface="panel">{chats.map(chat => <ListRow key={chat.id} size="sm" data-still-running={chat.id} title={sanitizeText(chat.title)} wrapTitle trail={<Actions chat={chat} stops={stops} size="xs" />} />)}</ListRows>
    </ToolSection>}</div>
}
