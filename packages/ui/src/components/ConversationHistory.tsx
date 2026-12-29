import { Fragment, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { sessionKey, type ConversationHandoff, type ConversationLineage, type ConversationSegment, type Session } from '@harnessdesk/protocol'
import { Banner, Button, Dialog, PreservedText, ReadingMeasure, Separator, Text } from '../design'
import { fileLink } from '../lib/file-link'
import { loopbackUrl } from '../lib/loopback-url'
import { sanitizeText } from '../lib/sanitize'
import { PaneProvider, usePane, useSnapshot, useStore } from '../state/context'
import { ItemView, ReadOnlyTranscript, TranscriptMarker } from './Items'
import { FoldedNotes } from './StepGroup'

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
    <ReadOnlyTranscript><div data-conversation-segment={key} onClickCapture={guardLink} onAuxClickCapture={guardLink}>
      {session.historyPending && <ReadingMeasure><Text role="meta">Recent activity is still being saved.</Text></ReadingMeasure>}
      {session.turns.map((turn, index) => <div key={turn.id}>
        {index > 0 && <Separator />}
        <FoldedNotes items={turn.items} root={session.cwd}>
          {item => <ItemView key={item.id} item={item} root={session.cwd} sentAt={turn.startedAt ?? undefined} turnInProgress={turn.status === 'inProgress'} />}
        </FoldedNotes>
      </div>)}
    </div></ReadOnlyTranscript>
  </PaneProvider>
}

const deliveryText: Record<ConversationHandoff['state'], string> = {
  ready: 'With your next message',
  unconfirmed: 'Delivery unconfirmed',
  sent: 'Sent with your message',
  skipped: 'Switched again before sending',
  dismissed: 'Continued without resending the unconfirmed handoff',
}

const HandoffPreview = ({ segment, agent, description, canDismiss, close }: {
  segment: ConversationSegment; agent: string; description: string; canDismiss: boolean; close: () => void
}) => {
  const store = useStore()
  const { runtime, sessionId } = segment
  const [body, setBody] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let current = true
    void store.readHandoffText(runtime, sessionId).then(text => {
      if (!current) return
      if (typeof text === 'string') setBody(sanitizeText(text))
      else setFailed(true)
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [store, runtime, sessionId, attempt])

  return <Dialog title={`Handoff context for ${agent}`} description={description} size="md" onClose={close}
    footer={canDismiss && <Button variant="default" onClick={() => { void store.recoverAgentSwitch({
      runtime, sessionId, action: 'skipHandoff',
    }); close() }}>Continue without resending</Button>}>
    {failed ? <Banner title="Couldn’t load the handoff context" tone="warning"
      actions={<Button variant="secondary" onClick={() => { setFailed(false); retry(n => n + 1) }}>Retry</Button>} />
      : body === null ? <Text role="meta">Loading context…</Text> : <PreservedText value={body} />}
  </Dialog>
}

const HandoffDetail = ({ segment, handoff, agent, active }: {
  segment: ConversationSegment; handoff: ConversationHandoff; agent: string; active: boolean
}) => {
  const [open, setOpen] = useState(false)
  const count = handoff.recentTurns
  const detail = [
    deliveryText[handoff.state],
    ...(count === undefined ? [] : [`${count} recent ${count === 1 ? 'turn' : 'turns'}`]),
    `${handoff.characters.toLocaleString()} ${handoff.characters === 1 ? 'character' : 'characters'}`,
  ].join(' · ')
  return <>
    <ReadingMeasure><Text as="div" align="center" role="meta" aria-live="polite" aria-atomic="true">{detail}{' · '}
      <Button variant="link" size="inline-link" aria-haspopup="dialog" aria-label={`View context for ${agent}`} onClick={() => setOpen(true)}>View context</Button>
    </Text></ReadingMeasure>
    {open && <HandoffPreview segment={segment} agent={agent} description={detail} canDismiss={active && handoff.state === 'unconfirmed'} close={() => setOpen(false)} />}
  </>
}

/** Read the preceding segment on open. Each request to go farther back mounts one more reader. */
export const ConversationHistory = ({ lineage, onRevealEarlier, destination }: {
  lineage: ConversationLineage
  onRevealEarlier: () => void
  destination?: string | null
}) => {
  const { runtimes } = useSnapshot()
  const [count, setCount] = useState(1)
  const firstHeading = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (count > 1) firstHeading.current?.focus()
  }, [count])
  const requested = lineage.segments.findIndex(segment => sessionKey(segment.runtime, segment.sessionId) === destination)
  const first = Math.min(requested < 0 ? Infinity : requested, Math.max(0, lineage.segments.length - 1 - count))
  const agent = (segment: ConversationSegment) => sanitizeText(runtimes.find(one => one.id === segment.runtime)?.presentation.name ?? 'an unavailable agent')
  return <>
    {first > 0 && <ReadingMeasure><Button variant="quiet" onClick={() => { onRevealEarlier(); setCount(n => n + 1) }}>Show earlier messages</Button></ReadingMeasure>}
    {lineage.segments.slice(first).map((segment, offset) => {
      const index = first + offset
      const previous = lineage.segments[index - 1]
      const label = previous ? `Switched from ${agent(previous)} to ${agent(segment)}` : `Started with ${agent(segment)}`
      return <Fragment key={sessionKey(segment.runtime, segment.sessionId)}>
        <ReadingMeasure role="heading" aria-level={3} tabIndex={-1} ref={offset === 0 ? firstHeading : undefined}><TranscriptMarker strong>{label}</TranscriptMarker></ReadingMeasure>
        {previous && segment.handoff && <HandoffDetail segment={segment} handoff={segment.handoff} agent={agent(segment)} active={index === lineage.segments.length - 1} />}
        {index < lineage.segments.length - 1 && <EarlierMessages {...segment} />}
      </Fragment>
    })}
  </>
}
