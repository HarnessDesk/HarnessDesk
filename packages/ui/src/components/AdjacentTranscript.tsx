import { sessionBrowserProfile, sessionKey, type Session } from '@harnessdesk/protocol'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { ConversationShell, ConversationThread, ReadingMeasure, Separator, Text } from '../design'
import { loopbackUrl } from '../lib/loopback-url'
import { fileLink } from '../lib/file-link'
import { useSnapshot, useStore } from '../state/context'
import { activeLineage, ConversationHistory } from './ConversationHistory'
import { ItemView, ReadOnlyTranscript } from './Items'
import { FoldedNotes } from './StepGroup'
import { MissingFromCopy } from './MissingFromCopy'

/** The shared transcript items, without the conversation's composer or controls. */
export const AdjacentTranscript = ({ session }: { session: Session }) => {
  const store = useStore()
  const scroll = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null)
  const [pinned, setPinned] = useState(true)
  const identity = sessionKey(session.runtime, session.id)
  const lineage = activeLineage(useSnapshot().conversationLineages?.get(identity), session)
  const previousIdentity = useRef(identity)
  const onScroll = useCallback(() => {
    const element = scroll.current
    if (!element) return
    if (element.dataset.autoscrolling) { delete element.dataset.autoscrolling; return }
    setPinned(element.scrollHeight - element.scrollTop - element.clientHeight < 120)
  }, [])
  useEffect(() => {
    const releaseSelection = () => {
      const selection = document.getSelection()
      if (selection && !selection.isCollapsed && selection.anchorNode && scroll.current?.contains(selection.anchorNode)) setPinned(false)
    }
    document.addEventListener('selectionchange', releaseSelection)
    return () => document.removeEventListener('selectionchange', releaseSelection)
  }, [])
  useLayoutEffect(() => {
    const changed = previousIdentity.current !== identity
    previousIdentity.current = identity
    if (changed) setPinned(true)
    if (!pinned && !changed) return
    const element = scroll.current
    if (!element) return
    let frame = 0
    const follow = () => {
      element.dataset.autoscrolling = 'true'
      element.scrollTop = element.scrollHeight
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => delete element.dataset.autoscrolling)
    }
    follow()
    const observer = new ResizeObserver(follow)
    observer.observe(element)
    if (content.current) observer.observe(content.current)
    return () => { observer.disconnect(); cancelAnimationFrame(frame) }
  }, [identity, pinned, session.turns])
  const fileClick = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (!link || !event.currentTarget.contains(link)) return
    setPinned(false)
    const href = link.getAttribute('href') ?? ''
    const localUrl = loopbackUrl(href)
    if (localUrl && !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      event.preventDefault()
      store.openBrowser(localUrl, { profile: sessionBrowserProfile(session.runtime, session.id) })
      return
    }
    if (!fileLink(href)) return
    event.preventDefault()
    store.notice('warning', 'File links are unavailable in the adjacent conversation.')
  }
  return <ReadOnlyTranscript>
    <ConversationShell><ConversationThread ref={scroll} data-transcript="" aria-label="Read-only transcript" onScroll={onScroll} onClick={fileClick} onAuxClick={fileClick}>
      <div key={identity} ref={content}>
      {lineage && <ConversationHistory lineage={lineage} onRevealEarlier={() => setPinned(false)} />}
      {session.historyPending && <ReadingMeasure><Text as="div" role="prose" ink="secondary">Recent activity is still being saved.</Text></ReadingMeasure>}
      {session.turns.map((turn, index) => <div key={turn.id}>
        {index > 0 && <Separator />}
        <FoldedNotes items={turn.items} root={session.cwd}>
          {item => <ItemView key={item.id} item={item} root={session.cwd} sentAt={turn.startedAt ?? undefined} />}
        </FoldedNotes>
        <MissingFromCopy sessionKey={identity} turn={turn.id} />
      </div>)}
      </div>
    </ConversationThread></ConversationShell>
  </ReadOnlyTranscript>
}
