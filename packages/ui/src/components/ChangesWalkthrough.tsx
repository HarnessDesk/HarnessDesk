import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { WalkthroughAddress, WalkthroughFile, WalkthroughUncovered, WalkthroughView } from '@harnessdesk/protocol'

import { ActionError, Button, Chip, CodeText, InlineParts, Note, PageColumns, PageStack, RowButton, Rows, SectionHead, Text } from '../design'
import { sanitizeText } from '../lib/sanitize'
import { useStore } from '../state/context'

/** Plain review shortcuts belong to the visible page and never take a typing key. */
export const reviewStep = (event: KeyboardEvent, entry: Element | undefined | null): number => {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return 0
  const delta = event.key === 'j' ? 1 : event.key === 'k' ? -1 : 0
  const target = event.target instanceof Element ? event.target : null
  if (!delta || target?.closest('input, textarea, select, [contenteditable], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return 0
  const page = entry?.closest('[data-page-destination]') ?? entry
  return target && target !== document.body && target !== document.documentElement && !page?.contains(target) ? 0 : delta
}

const sameFile = (a: WalkthroughUncovered, b: WalkthroughUncovered) => a.path === b.path && a.part === b.part
const locationKey = (place: WalkthroughUncovered) => JSON.stringify([place.part, place.path, place.side, place.start, place.end])
const partName = { committed: 'Committed', working: 'Working tree', staged: 'Staged' } as const

/** The comparison is named only when the change has several, and the side only when it is the old one. */
const Location = ({ place, named }: { place: WalkthroughUncovered; named: boolean }) => (
  <span>
    <CodeText wrap>{sanitizeText(place.path)}{place.start !== undefined ? `:${place.start}${place.end === place.start ? '' : `–${place.end}`}` : ''}</CodeText>
    {named && ` · ${partName[place.part]}`}{place.side === 'before' && ' · Before'}
  </span>
)

type RenderFile = (file: WalkthroughFile, location: WalkthroughUncovered, reveal: number) => ReactNode
interface PanelProps {
  readonly view: WalkthroughView | null
  readonly active: boolean
  readonly busy?: boolean
  readonly error?: string
  readonly write: () => void
  readonly cancel: (id: string) => void
  readonly retryRead?: () => void
  readonly renderFile: RenderFile
  readonly notes?: ReactNode
}

type ReviewView = 'files' | 'walkthrough'
export const ReviewViews = ({ value, change }: { value: ReviewView; change: (value: ReviewView) => void }) => (
  <InlineParts aria-label="Review view" role="group">
    <Button variant={value === 'files' ? 'secondary' : 'ghost'} size="control" aria-pressed={value === 'files'} onClick={() => change('files')}>Files</Button>
    <Button variant={value === 'walkthrough' ? 'secondary' : 'ghost'} size="control" aria-pressed={value === 'walkthrough'}
      onClick={() => change('walkthrough')}>Walkthrough</Button>
  </InlineParts>
)

export const WalkthroughPanel = ({ view, active, busy, error, write, cancel, retryRead, renderFile, notes }: PanelProps) => {
  const [chosen, setChosen] = useState(0)
  const [selection, setSelection] = useState<{ readonly location: WalkthroughUncovered; readonly uncovered: boolean } | null>(null)
  const [reveal, setReveal] = useState(0)
  const anchors = useRef<HTMLDivElement>(null)
  const diffArea = useRef<HTMLDivElement>(null)
  const result = view?.result
  const named = new Set(view?.files.map(file => file.part)).size > 1
  const last = (result?.stops.length ?? 0) - 1
  const index = Math.max(0, Math.min(chosen, last))
  const stop = result?.stops[index]
  const available = stop?.places.filter(place => place.available) ?? []
  const picked = selection && (selection.uncovered ? view?.uncovered : available)
    ?.find(place => locationKey(place) === locationKey(selection.location))
  const location = picked || available[0]
  const file = location && view?.files.find(entry => sameFile(entry, location))
  const revealFile = file && location?.side === undefined ? locationKey(file) : null
  useEffect(() => {
    if (reveal && revealFile) diffArea.current?.scrollIntoView?.({ block: 'start' })
  }, [reveal, revealFile])
  const choose = (next: number) => { setChosen(next); setSelection(null); setReveal(value => value + 1) }
  const select = (place: WalkthroughUncovered, uncovered = false) => {
    setSelection({ location: place, uncovered })
    setReveal(value => value + 1)
  }
  useEffect(() => {
    if (!active || last < 0) return
    const step = (event: KeyboardEvent) => {
      const delta = reviewStep(event, anchors.current)
      if (!delta) return
      event.preventDefault()
      const next = Math.max(0, Math.min(index + delta, last))
      if (next !== index) choose(next)
    }
    document.addEventListener('keydown', step)
    return () => document.removeEventListener('keydown', step)
  }, [active, index, last])

  const waiting = view?.state === 'queued' || view?.state === 'paused'
  const writing = view?.state === 'writing'
  const failed = view?.state === 'failed'
  const offerWrite = Boolean(view?.change) && !waiting && !writing && (failed || !result || result.outOfDate)
  const writeLabel = failed ? 'Try again' : result ? 'Write it again' : 'Write a walkthrough'

  return <div ref={anchors}>
    <PageStack>
      <PageStack spacing="caption">
        <SectionHead name={<InlineParts>Walkthrough{result?.outOfDate && <Chip size="sm" tone="warning">Out of date</Chip>}</InlineParts>}
          action={offerWrite ? <Button variant="outline" size="sm" disabled={busy || Boolean(view?.blocked)}
            title={view?.blocked} onClick={write}>{writeLabel}</Button> : null} />
        <Text role="prose" ink="secondary" as="p">Written by the agent that made the change. It explains, it does not review.</Text>
        {offerWrite && <Text role="meta">{view?.blocked ?? 'Adds a message to this conversation.'}</Text>}
      </PageStack>
      {error && <ActionError action={!view && retryRead ? { label: 'Try again', onSelect: retryRead } : undefined}>{error}</ActionError>}
      {!view && !error && <Note role="status">Reading the change…</Note>}
      {waiting && <Note role="status" action={view.queuedId && <Button variant="outline" size="sm" disabled={busy} onClick={() => cancel(view.queuedId!)}>Cancel</Button>}>
        {view.state === 'paused' ? 'The queue is paused. Resume it in the conversation.' : 'Waits until the agent is done'}
      </Note>}
      {writing && <Note role="status">Writing the walkthrough…</Note>}
      {failed && <ActionError>Could not write the walkthrough.</ActionError>}
      {view && !view.change && !result && !waiting && !writing && <Note>No changes to explain yet.</Note>}
      {result && view && <>
        {result.omitted > 0 && <Text role="meta">{result.omitted} {result.omitted === 1 ? 'location' : 'locations'} could not be matched to the change.</Text>}
        <PageColumns stuck aside={last >= 0 && <>
          <InlineParts>
            <Button variant="outline" size="sm" disabled={index === 0} onClick={() => choose(index - 1)}>Previous</Button>
            <Button variant="outline" size="sm" disabled={index === last} onClick={() => choose(index + 1)}>Next</Button>
          </InlineParts>
          {/* Beside the steps, not over the diff: choosing one scrolls to its lines, and its words have to stay in view. */}
          {stop && !(selection?.uncovered && picked) && <>
            <SectionHead name={sanitizeText(stop.title)} />
            <Text role="prose" as="p">{sanitizeText(stop.text)}</Text>
            <InlineParts>
              {stop.places.map((place, at) => place.available
                ? <Button key={at} variant="outline" size="wrap" aria-pressed={location === place} onClick={() => select(place)}><Location place={place} named={named} /></Button>
                : <Text key={at} role="meta"><Location place={place} named={named} /> · No longer available</Text>)}
            </InlineParts>
          </>}
          <Rows aria-label="Walkthrough stops">
            {result.stops.map((entry, at) => <RowButton key={at} chevron={false} title={<Text role="row" tone={at === index ? 'brand' : undefined}>{sanitizeText(entry.title)}</Text>}
              aria-current={at === index ? 'step' : undefined} onClick={() => choose(at)} />)}
          </Rows>
        </>}>
          <PageStack spacing="compact">
            {notes}
            {stop && !location && <Note>The lines this step explains have changed since it was written.</Note>}
            {file && location && <div ref={diffArea}>{renderFile(file, location, reveal)}</div>}
          </PageStack>
        </PageColumns>
        {view.uncovered.length > 0 && <PageStack spacing="compact">
          <SectionHead level="label" name="Not in the walkthrough" />
          <Rows aria-label="Changes not in the walkthrough">
            {view.uncovered.map(place => <RowButton key={locationKey(place)} title={<Location place={place} named={named} />} chevron={false}
              onClick={() => select(place, true)} />)}
          </Rows>
        </PageStack>}
      </>}
    </PageStack>
  </div>
}

export const ChangesWalkthrough = ({ address, active, refresh, renderFile, notes }: {
  readonly address: WalkthroughAddress
  readonly active: boolean
  readonly refresh: string
  readonly renderFile: RenderFile
  readonly notes?: ReactNode
}) => {
  const store = useStore()
  const [view, setView] = useState<WalkthroughView | null>(null)
  const [readError, setReadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  const version = useRef(0)
  const writing = view?.state === 'writing'
  useEffect(() => {
    if (!active || busy) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      const current = ++version.current
      try {
        const next = await store.transport.request('walkthrough/read', address)
        if (disposed || version.current !== current) return
        setView(next)
        setReadError('')
        if (next.state === 'writing') timer = setTimeout(read, 3_000)
      } catch {
        if (disposed || version.current !== current) return
        setReadError('Could not read the change.')
        if (writing) timer = setTimeout(read, 3_000)
      }
    }
    void read()
    return () => { disposed = true; clearTimeout(timer) }
  }, [active, address, busy, refresh, retry, store, writing])

  const act = async (id?: string) => {
    if (busy || (!id && !view?.change)) return
    ++version.current
    setBusy(true)
    setActionError('')
    try {
      const next = id
        ? await store.transport.request('walkthrough/cancel', { ...address, id })
        : await store.transport.request('walkthrough/write', { ...address, change: view!.change! })
      setView(next)
      setReadError('')
    } catch {
      setActionError(id ? 'Could not cancel the request.' : 'Could not request a walkthrough. Check the change and try again.')
      setRetry(value => value + 1)
    } finally { setBusy(false) }
  }
  return <WalkthroughPanel view={view} active={active} busy={busy} error={actionError || readError}
    write={() => { void act() }} cancel={id => { void act(id) }} retryRead={() => setRetry(value => value + 1)}
    renderFile={renderFile} notes={notes} />
}
