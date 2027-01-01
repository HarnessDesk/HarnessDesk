import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, type ComponentProps, type CSSProperties, type ReactNode } from 'react'
import { PaneColumn, ReadingMeasure } from './PaneColumn'
import { ComposerDock, ComposerShell } from '../ui/composer'
import { Message } from '../ui/message'
import { Bubble } from '../ui/bubble'
import { Separator } from '../ui/separator'
import { Text } from './Settings'
import styles from './ConversationShell.module.css'

/** The shared session window frame, independent of its transcript source. */
export const ConversationShell = forwardRef<HTMLDivElement, ComponentProps<'div'> & { readonly dockInFlow?: boolean }>(
  ({ className, dockInFlow, ...props }, ref) => <div ref={ref} data-slot="conversation-shell"
    data-dock-in-flow={dockInFlow ? '' : undefined} className={`${styles.shell} ${className ?? ''}`} {...props} />,
)
/** How close to its end a reader still counts as reading the end. */
const END_SLACK = 24

/**
 * A transcript keeps the session's reading gutter and measured dock clearance.
 *
 * The dock floats over the thread, and the thread reserves the dock's measured
 * height as its bottom padding. With `keepEnd` it also follows its end while
 * the reader is there: a notice joining the dock, a late layout or new content
 * moves the end, and without following, the last message is left under the
 * dock. A reader who scrolled up stays where they are. A screen that already
 * follows its own transcript leaves `keepEnd` off.
 */
/**
 * Whether each thread follows its end, the scrollTop it last put itself at, and the last scrollTop seen. A scroll event
 * arrives with the next frame, which a window in the background can wait a long time for; by then a reply may have
 * grown the thread, so a scroll the thread made itself would read as the reader leaving the end. The browser also
 * moves a thread on its own: when something above the view changes height, scroll anchoring shifts scrollTop down to
 * keep the view still, and that too is no reader leaving (#2149). When content above shrinks, anchoring moves it up
 * instead; a move up while the content's height changed, with no scroll gesture of the person's just before, is that
 * too. Only a scroll up by the reader, or one with the content unchanged (a jump the screen made), lets go of the end.
 */
const ends = new WeakMap<Element, { readonly atEnd: boolean; readonly written: number | null; readonly top: number; readonly height: number }>()
/** When the person last scrolled a thread themselves: a wheel, a touch, a key or a press on it. */
const gestures = new WeakMap<Element, number>()
/** A pointer stays a live gesture for the whole drag, including a slow scrollbar drag. */
const pressed = new WeakMap<Element, Set<number>>()
/** How long after a gesture a scroll still counts as the person's. */
const GESTURE_MS = 1000
const PERSON_SCROLLS = ['wheel', 'touchmove', 'keydown'] as const
/**
 * A card in the thread that waits for an answer, while the pointer is on it: one that names what it asks, not one whose
 * buttons only open something. Following the end would carry it on under the pointer with every line, and the answers
 * after it into its place; and an answer that moves takes no press.
 * A finger is on it only while it presses, so the card it touched is held until it touches something else.
 * `top` is where the card stands: a thread that has only just grown past its height is not kept still by the browser.
 */
const pointedAt = new WeakMap<Element, { readonly card: Element; top: number }>()
const WAITING = ':is([data-slot="decision-card"], [data-slot="approval-card"]):has([data-asks] [data-part="decision-actions"])'
const standsForPointer = (thread: HTMLElement): boolean => {
  const card = pointedAt.get(thread)?.card
  return card !== undefined && thread.contains(card) && card.matches(WAITING)
}
/** Puts the card back where it stood when something above it grew. */
const keepUnderPointer = (thread: HTMLElement): void => {
  const held = pointedAt.get(thread)
  if (!held) return
  const moved = held.card.getBoundingClientRect().top - held.top
  if (moved > 0) thread.scrollTop += moved
}
/** Moves a thread to its end and keeps it following there, as when the person sends a message. */
export const scrollThreadToEnd = (element: HTMLElement): void => {
  element.scrollTop = element.scrollHeight
  ends.set(element, { atEnd: true, written: element.scrollTop, top: element.scrollTop, height: element.scrollHeight })
}
/** Reconcile a held-pointer move before a reply or resize follows, even if its scroll event is still pending. */
export const threadFollowsEnd = (element: HTMLElement): boolean => {
  const gesture = gestures.get(element)
  if (pressed.get(element)?.size || gesture !== undefined && performance.now() - gesture <= GESTURE_MS) readScroll(element)
  return (ends.get(element)?.atEnd ?? true) && !standsForPointer(element)
}
const readScroll = (element: HTMLElement): void => {
  const last = ends.get(element), top = element.scrollTop
  const own = last?.written !== null && last?.written !== undefined && Math.abs(top - last.written) < 1
  // Moved down or nowhere, and not by the thread: the browser's doing, so whether the thread follows is unchanged.
  const notUp = last !== undefined && top >= last.top - 1
  // Moved up while the content changed height, with no gesture of the person's: anchoring after a shrink above.
  const gesture = gestures.get(element)
  const anchored = last !== undefined && element.scrollHeight !== last.height && !pressed.get(element)?.size && (gesture === undefined || performance.now() - gesture > GESTURE_MS)
  const atEnd = element.scrollHeight - top - element.clientHeight <= END_SLACK || (own || notUp || anchored) && (last?.atEnd ?? true)
  ends.set(element, { atEnd, written: own ? last!.written : null, top, height: element.scrollHeight })
}

export const ConversationThread = forwardRef<HTMLDivElement, ComponentProps<'div'> & { readonly keepEnd?: boolean }>(({ className, keepEnd = false, onScroll, ...props }, ref) => {
  const node = useRef<HTMLDivElement>(null)
  useImperativeHandle(ref, () => node.current!, [])
  useLayoutEffect(() => {
    const element = node.current
    if (!keepEnd || !element) return
    const mark = (): void => { gestures.set(element, performance.now()) }
    const pointers = new Set<number>()
    pressed.set(element, pointers)
    const down = (event: PointerEvent): void => { pointers.add(event.pointerId); mark() }
    const up = (event: PointerEvent): void => { if (pointers.delete(event.pointerId)) { mark(); readScroll(element) } }
    const blur = (): void => { if (pointers.size) { pointers.clear(); mark(); readScroll(element) } }
    const document = element.ownerDocument
    const window = document.defaultView
    for (const kind of PERSON_SCROLLS) element.addEventListener(kind, mark, { passive: true })
    element.addEventListener('pointerdown', down, { passive: true })
    // A scrollbar drag can end outside the thread; capture also sees a stopped propagation.
    document.addEventListener('pointerup', up, true)
    document.addEventListener('pointercancel', up, true)
    window?.addEventListener('blur', blur)
    return () => {
      for (const kind of PERSON_SCROLLS) element.removeEventListener(kind, mark)
      element.removeEventListener('pointerdown', down)
      document.removeEventListener('pointerup', up, true)
      document.removeEventListener('pointercancel', up, true)
      window?.removeEventListener('blur', blur)
      pressed.delete(element)
      gestures.delete(element)
    }
  }, [keepEnd])
  useLayoutEffect(() => {
    const element = node.current
    if (!keepEnd || !element) return
    const follow = (): void => {
      if (threadFollowsEnd(element)) scrollThreadToEnd(element)
      else if (standsForPointer(element)) keepUnderPointer(element)
    }
    const resize = new ResizeObserver(follow)
    const watch = (): void => { resize.disconnect(); resize.observe(element); for (const child of element.children) resize.observe(child) }
    watch()
    const children = new MutationObserver(() => { watch(); follow() })
    children.observe(element, { childList: true })
    // Off the card again, the thread goes on to where its end is now.
    const point = (event: PointerEvent): void => {
      if (event.type === 'pointerleave' && event.pointerType === 'touch') return
      const card = event.type === 'pointerover' ? (event.target as Element).closest?.(WAITING) : null
      if (card && element.contains(card)) {
        // The same card again may have moved already: a line above it moves other words under the pointer first.
        if (pointedAt.get(element)?.card !== card) pointedAt.set(element, { card, top: card.getBoundingClientRect().top })
      } else if (pointedAt.delete(element)) follow()
    }
    const document = element.ownerDocument
    document.addEventListener('pointerover', point, { passive: true, capture: true })
    element.addEventListener('pointerleave', point, { passive: true })
    follow()
    return () => {
      resize.disconnect(); children.disconnect(); pointedAt.delete(element)
      document.removeEventListener('pointerover', point, true); element.removeEventListener('pointerleave', point)
    }
  }, [keepEnd])
  return <PaneColumn inset="reading" clearComposer ref={node} data-slot="conversation-thread" className={`${styles.thread} ${className ?? ''}`}
    onScroll={event => {
      readScroll(event.currentTarget)
      const held = pointedAt.get(event.currentTarget)
      if (held) held.top = held.card.getBoundingClientRect().top
      onScroll?.(event)
    }} {...props} />
})
/**
 * The shared composer and approval dock. `ConversationShell` can put it in
 * flow below the transcript. `lead` gives Jump to latest its own space at the
 * top of the dock, clear of the reply.
 */
export const ConversationDock = forwardRef<HTMLDivElement, ComponentProps<'div'> & { readonly lead?: ReactNode }>(({ className, lead, children, ...props }, ref) => <ComposerDock floating ref={ref} data-slot="conversation-dock" className={`${styles.dock} ${className ?? ''}`} {...props}>
  {lead && <div className={styles.dockLead}>{lead}</div>}{children}
</ComposerDock>)
/** The rule between two turns, on the reading column. */
export const TurnDivider = () => <Separator className={styles.turnDivider} />

/** Turns that are one box: the first of them, how many, and the sum of their heights. The box adds the stack's gaps between them. */
export interface TurnRun { readonly from: string; readonly count: number; readonly height: number }
const runOf = (run: TurnRun) => ({
  'data-turns-from': run.from,
  'data-turns-count': run.count,
  style: { '--turns-height': `${run.height}px`, '--turns-between': run.count - 1 } as CSSProperties,
})

/**
 * One turn in a transcript's stack. `resting` is its height while it is far out
 * of sight: it keeps its place and is not laid out. `spoken` is what a screen
 * reader hears of it meanwhile. See
 * `lib/use-conversation-history.ts` for when a turn rests.
 */
export const TurnFrame = ({ turn, segment, resting, spoken, children }: {
  readonly turn: string; readonly segment: string | null; readonly resting?: number; readonly spoken?: string; readonly children: ReactNode
}) => <div data-turn={turn} data-conversation-segment={segment}
  {...(resting === undefined ? {} : { 'data-turn-resting': '', className: styles.turnResting, style: { '--turn-height': `${resting}px` } as CSSProperties })}
  {...(spoken === undefined ? {} : { role: 'article', 'aria-label': spoken })}>{children}</div>

/** Turns that stand together: no box of its own while one of them is in sight, and a single one once `resting`. */
export const TurnBlock = ({ block, resting, children }: { readonly block: number; readonly resting: TurnRun | null; readonly children: ReactNode }) =>
  <div data-turns-block={block} className={resting ? styles.turnBlockResting : styles.turnBlock} {...(resting ? runOf(resting) : {})}>{children}</div>

/** The room of turns that are not drawn yet. */
export const TurnsWaiting = ({ run }: { readonly run: TurnRun }) =>
  <div data-turns-waiting="" aria-hidden="true" className={styles.turnsWaiting} {...runOf(run)} />

/** Assistant prose has one rendering frame, shared with Items. */
export const TranscriptAssistantMessage = ({ children, muted = false }: { readonly children: ReactNode; readonly muted?: boolean }) => <Message align="start" rhythm="transcript"><Bubble variant="ghost"><Text as="div" role="prose" {...(muted ? { ink: 'secondary' as const } : {})}>{children}</Text></Bubble></Message>

/** A read-only conversation puts its recovery action on the same rails as its editable composer. */
export const ConversationComposerFrame = (props: {
  readonly replacement: ReactNode
} | {
  readonly children: ReactNode; readonly before?: ReactNode; readonly after?: ReactNode
  readonly form?: ComponentProps<'form'>; readonly shell?: ComponentProps<typeof ComposerShell>
}) => {
  if ('replacement' in props) return <ComposerDock><ReadingMeasure>{props.replacement}</ReadingMeasure></ComposerDock>
  const { children, before, after, form, shell } = props
  const content = <ComposerShell reading {...shell}>{children}</ComposerShell>
  return <ComposerDock>{before}{form ? <form {...form}>{content}</form> : content}{after}</ComposerDock>
}
