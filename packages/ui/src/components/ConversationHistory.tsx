import { Fragment, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { sessionKey, type ConversationLineage, type ConversationSegment, type Session } from '@harnessdesk/protocol'
import { Banner, Button, ReadingMeasure, Separator, Text } from '../design'
import { fileLink } from '../lib/file-link'
import { loopbackUrl } from '../lib/loopback-url'
import { sanitizeText } from '../lib/sanitize'
import { PaneProvider, usePane, useSnapshot, useStore } from '../state/context'
import { ItemView, ReadOnlyTranscript, TranscriptMarker } from './Items'

/** Only the current native session gets a live turn, approvals or a rewind target. */
export const activeLineage = (lineage: ConversationLineage | undefined, session: Session | null) => {
  const last = lineage?.segments.at(-1)
  return session && lineage && lineage.segments.length > 1 && last?.runtime === session.runtime && last.sessionId === session.id
    ? lineage : undefined
}

type SegmentRead = { session: Session } | { error: string } | null

const EarlierMessages = ({ runtime, sessionId }: ConversationSegment) => {
  const store = useStore()
  const pane = usePane()
  const [read, setRead] = useState<SegmentRead>(null)
  const [attempt, retry] = useState(0)
  const key = sessionKey(runtime, sessionId)

  useEffect(() => {
    const controller = new AbortController()
    void store.readConversationSegment(runtime, sessionId, controller.signal).then(session => {
      if (controller.signal.aborted) return
      if (session.runtime !== runtime || session.id !== sessionId || !session.itemsLoaded) {
        throw new Error('The earlier transcript is unavailable.')
      }
      setRead({ session })
    }).catch(cause => {
      if (!controller.signal.aborted) {
        setRead({ error: sanitizeText(cause instanceof Error ? cause.message : String(cause)) })
      }
    })
    return () => controller.abort()
  }, [store, runtime, sessionId, attempt])

  if (read === null) return <ReadingMeasure role="status"><Text role="meta">Loading earlier messages…</Text></ReadingMeasure>
  if ('error' in read) return <Banner tone="warning" title="Couldn’t load earlier messages"
    actions={<Button variant="secondary" onClick={() => { setRead(null); retry(n => n + 1) }}>Retry</Button>}>{read.error}</Banner>
  const { session } = read
  // Local links in these items belong to their original workspace and browser profile.
  const guardLink = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null
    if (!link || !event.currentTarget.contains(link)) return
    const href = link.getAttribute('href') ?? ''
    if (!fileLink(href) && !loopbackUrl(href)) return
    event.preventDefault()
    event.stopPropagation()
    store.notice('warning', 'Local links are unavailable in earlier messages.')
  }
  return <PaneProvider scope={{ paneId: pane?.paneId ?? 'history', view: { kind: 'conversation', session: key }, sessionKey: key }}>
    <ReadOnlyTranscript><div onClickCapture={guardLink} onAuxClickCapture={guardLink}>
      {session.historyPending && <ReadingMeasure><Text role="meta">Recent activity is still being saved.</Text></ReadingMeasure>}
      {session.turns.map((turn, index) => <div key={turn.id}>
        {index > 0 && <Separator />}
        {turn.items.map(item => <ItemView key={item.id} item={item} root={session.cwd} sentAt={turn.startedAt ?? undefined} />)}
      </div>)}
    </div></ReadOnlyTranscript>
  </PaneProvider>
}

/** Read the preceding segment on open. Each request to go farther back mounts one more reader. */
export const ConversationHistory = ({ lineage, onRevealEarlier }: {
  lineage: ConversationLineage
  onRevealEarlier: () => void
}) => {
  const { runtimes } = useSnapshot()
  const [count, setCount] = useState(1)
  const firstHeading = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (count > 1) firstHeading.current?.focus()
  }, [count])
  const first = Math.max(0, lineage.segments.length - 1 - count)
  const agent = (segment: ConversationSegment) => sanitizeText(runtimes.find(one => one.id === segment.runtime)?.presentation.name ?? 'an unavailable agent')
  return <>
    {first > 0 && <ReadingMeasure><Button variant="quiet" onClick={() => { onRevealEarlier(); setCount(n => n + 1) }}>Show earlier messages</Button></ReadingMeasure>}
    {lineage.segments.slice(first).map((segment, offset) => {
      const index = first + offset
      const previous = lineage.segments[index - 1]
      const label = previous ? `Switched from ${agent(previous)} to ${agent(segment)}` : `Started with ${agent(segment)}`
      return <Fragment key={sessionKey(segment.runtime, segment.sessionId)}>
        <ReadingMeasure role="heading" aria-level={3} tabIndex={-1} ref={offset === 0 ? firstHeading : undefined}><TranscriptMarker strong>{label}</TranscriptMarker></ReadingMeasure>
        {index < lineage.segments.length - 1 && <EarlierMessages {...segment} />}
      </Fragment>
    })}
  </>
}
