import { Component, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'

import { Button } from '../ui/button'
import { EmptyState } from '../ui/empty-state'
import { ActionError } from './ActionError'

/** How long new content waits for its try after a failed one. It doubles while the tries go on failing. */
const FIRST_WAIT_MS = 1_000
const LONGEST_WAIT_MS = 30_000
/** How long a part has to stand, once drawn again, before its fault counts as over. */
const STANDS_MS = 3_000

/** `item`: one message or card. `area`: a sidebar, a pane, a page, a dialog's content. `window`: all of it. */
export type FaultSize = 'item' | 'area' | 'window'

/** What a caller's own notice is given: the sentence, and the one button with what it does. */
export interface Fault {
  readonly sentence: string
  readonly label: 'Try again' | 'Reload'
  readonly again: () => void
}

/** A lazy part whose file is gone, as each browser engine says it. React keeps the refusal, so only a reload helps. */
const loadFailed = (error: unknown): boolean => error instanceof Error &&
  (error.name === 'ChunkLoadError' || /dynamically imported module|module script failed|preload CSS/i.test(error.message))

/** The class of an error, and never a word it carries: a name can be set to anything. */
const kindOf = (error: unknown): string => loadFailed(error) ? 'load'
  : error instanceof Error && /^[A-Z][A-Za-z]{0,30}$/.test(error.name) ? error.name : 'Error'

/**
 * The one line a fault leaves in the log: which part, and what kind of error.
 * The message of an error can quote what was being drawn, a path or a link, so
 * it goes nowhere. `packages/desktop/electron/renderer-log.mjs` reads this line.
 */
const logFault = (part: string, error: unknown): void => console.error(`[fault] ${part} ${kindOf(error)}`)

/**
 * For `createRoot`. React's own reports print an error's message and end in the
 * app's log, so a root that shows people's work says `logFault`'s line instead.
 */
export const faultRootOptions = {
  onCaughtError: () => {}, // The boundary that caught it has said so.
  onUncaughtError: (error: unknown) => logFault('window', error),
  onRecoverableError: (error: unknown) => logFault('redrawn', error),
}

/** React offers this as a class only. A new `key` is a new try. */
class Catcher extends Component<{ readonly onCatch: (error: unknown) => void; readonly children: ReactNode }, { readonly failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true } }
  override componentDidCatch(error: unknown): void { this.props.onCatch(error) }
  override render(): ReactNode { return this.state.failed ? null : this.props.children }
}

const Draw = ({ draw }: { readonly draw: () => ReactNode }) => <>{draw()}</>

const Notice = ({ size, fault, box }: { readonly size: FaultSize; readonly fault: Fault; readonly box: RefObject<HTMLDivElement | null> }) => {
  if (size === 'item') return <div ref={box} data-slot="fault" data-size={size} className="py-(--hd-space-1)">
    <ActionError tone="neutral" action={{ label: fault.label, onSelect: fault.again }}>{fault.sentence}</ActionError>
  </div>
  return <div ref={box} data-slot="fault" data-size={size} role={size === 'window' ? 'alert' : 'status'}
    className={size === 'window' ? 'hd-drag fixed inset-0 flex flex-col bg-(--hd-background) text-(--hd-foreground)' : 'flex min-h-0 w-full flex-1 flex-col'}>
    <EmptyState fill title={fault.sentence}><Button variant="outline" size="sm" onClick={fault.again}>{fault.label}</Button></EmptyState>
  </div>
}

/**
 * Holds a fault to the part it happened in: that part gives way to one sentence
 * and one button, and everything beside it stays as it was.
 *
 * The app has this one pattern, at three sizes, and the smallest around a fault
 * catches it. Place one where a person would see a whole thing missing — a
 * message, a pane, a page — and not around every small part of it.
 *
 * It tries again by itself when there is reason to. Another `subject` (another
 * conversation, another page) is drawn at once. New `content` for the same
 * subject gets a try too, but an answer that streams brings new content many
 * times a second, so those tries wait, longer each time one fails; the newest
 * content always gets its turn. With nothing new, nothing is tried. A part that
 * fails again just after it was drawn has not stood, so its wait goes on growing.
 *
 * `children` may be a function, so that what a caller works out while drawing
 * is held as well. `fallback` is for a part that must keep its own shape, such
 * as a request that stays a request; it is told the sentence and the button.
 * `frame` puts the notice itself among what must stay, such as Stop. `onFault`
 * tells the owner, so an answer nobody could read is not offered; the fault is
 * over for the owner when the part has stood for a while.
 */
export const FaultBoundary = ({ part, size = 'item', subject, content, onFault, fallback, frame, reload = () => window.location.reload(), children }: {
  /** Which part this is, for the log: a fixed word of ours, never something from the content. */
  readonly part: string
  readonly size?: FaultSize
  readonly subject?: unknown
  readonly content?: unknown
  readonly onFault?: (held: boolean) => void
  readonly fallback?: (fault: Fault) => ReactNode
  readonly frame?: (notice: ReactNode) => ReactNode
  readonly reload?: () => void
  readonly children: ReactNode | (() => ReactNode)
}) => {
  const [attempt, setAttempt] = useState(0)
  const [held, setHeld] = useState<{ readonly load: boolean } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  /** The last try that failed, and what it was given to draw; `null` while the part is drawn. */
  const failed = useRef<{ readonly attempt: number; readonly at: number; readonly subject: unknown; readonly content: unknown } | null>(null)
  const wait = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const logged = useRef<string | null>(null)
  /** Runs while a part drawn again has yet to stand, and `told` while the owner takes it for held. */
  const stands = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const told = useRef<{ readonly subject: unknown } | null>(null)

  const over = (): void => {
    clearTimeout(stands.current)
    stands.current = undefined
    wait.current = 0
    if (!told.current) return
    told.current = null
    onFault?.(false)
  }

  const again = (): void => {
    clearTimeout(timer.current)
    timer.current = undefined
    // Our own notice stays up until the part is drawn, so the keyboard is not thrown off its button by a try that
    // fails. A caller's own is a card or a dialog, which cannot stand beside the real one.
    if (fallback) setHeld(null)
    setAttempt(was => was + 1)
  }
  const caught = (error: unknown): void => {
    clearTimeout(stands.current)
    stands.current = undefined
    failed.current = { attempt, at: Date.now(), subject, content }
    wait.current = Math.min(LONGEST_WAIT_MS, wait.current * 2 || FIRST_WAIT_MS)
    const kind = kindOf(error)
    if (logged.current !== kind) logFault(part, error)
    logged.current = kind
    setHeld({ load: loadFailed(error) })
    if (told.current && Object.is(told.current.subject, subject)) return
    told.current = { subject }
    onFault?.(true)
  }
  // A catch is told before this runs, so a try that did not fail is one that was drawn.
  useLayoutEffect(() => {
    if (!failed.current || failed.current.attempt === attempt) return
    failed.current = null
    if (box.current?.contains(document.activeElement)) box.current.parentElement?.closest<HTMLElement>('[tabindex]')?.focus({ preventScroll: true })
    setHeld(null)
    // Another subject has no failed try behind it, and so nothing to wait for.
    if (wait.current === 0) over()
    else stands.current = setTimeout(over, STANDS_MS)
  }, [attempt]) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const last = failed.current
    if (!last) {
      if (told.current && !Object.is(told.current.subject, subject)) over()
      return
    }
    if (!Object.is(last.subject, subject)) {
      wait.current = 0
      logged.current = null
      again()
    } else if (!Object.is(last.content, content) && timer.current === undefined) {
      const left = last.at + wait.current - Date.now()
      if (left <= 0) again()
      else timer.current = setTimeout(again, left)
    }
  }, [subject, content]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { clearTimeout(timer.current); timer.current = undefined; clearTimeout(stands.current); stands.current = undefined }, [])

  const whole = size === 'window'
  const fault: Fault | null = held && {
    sentence: whole ? 'This window couldn’t be shown.' : 'This part couldn’t be shown.',
    ...(whole || held.load ? { label: 'Reload', again: reload } : { label: 'Try again', again }),
  }
  const notice = fault && !fallback && <Notice size={size} fault={fault} box={box} />
  return <>
    {fault && fallback ? fallback(fault) : notice && frame ? frame(notice) : notice}
    <Catcher key={attempt} onCatch={caught}>{typeof children === 'function' ? <Draw draw={children} /> : children}</Catcher>
  </>
}
