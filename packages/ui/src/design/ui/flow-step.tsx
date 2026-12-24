import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { FlowStepState } from '../../lib/flow-overlay'
import { Card } from './card'
import { Text } from '../patterns/Settings'
import { softTone } from './tone'
import styles from './flow-step.module.css'

/** The card a Flow's canvas gives a step that holds controls of its own. */
export const FlowControlCard = ({ selected, children }: { selected?: boolean; children: ReactNode }) => (
  <Card variant="raised" spacing="compact"
    className={`absolute inset-0 flex flex-col gap-3 p-4 ${selected ? 'outline-2 outline-offset-2 outline-(--hd-border-strong)' : ''}`}>
    <div data-slot="flow-step-content" className="min-h-0 min-w-0 flex-1">{children}</div>
  </Card>
)

/**
 * A step in a drawing of a Flow: who or what it is, and what it is doing. The
 * step at work is the one thing on the page to find first, so it alone has a
 * strong frame with a band around it, in the accent, or in orange when it
 * waits on a person. Every other step keeps the card's own hairline.
 */
export const FlowStepSurface = ({ state, selected, label, about, marks, name, line, tabIndex, onSelect }: {
  state?: FlowStepState
  selected?: boolean
  /** What the step says to a screen reader when it can be pressed. */
  label: string
  /** What the step is, on hover, where its name does not say. */
  about?: string
  marks?: ReactNode
  name: string
  line: ReactNode
  tabIndex?: number
  onSelect?: () => void
}) => {
  const body = <>
    <span className="flex min-w-0 items-center gap-2">
      {marks && <span data-slot="flow-node-mark" className="inline-flex shrink-0 items-center gap-1 text-(--hd-muted-foreground)">{marks}</span>}
      <Text role={state === 'future' ? 'navigation' : 'row'} ink={state === 'future' ? 'muted' : undefined} truncate title={about ?? name}>{name}</Text>
    </span>
    <span data-slot="flow-step-line" className="flex min-w-0">{line}</span>
  </>
  const look = {
    'data-slot': 'flow-step-surface', 'data-state': state, 'data-selected': selected || undefined,
    className: `${styles.step} rounded-(--hd-plate-radius)`,
  }
  return onSelect
    ? <button type="button" {...look} aria-label={label} aria-pressed={selected ?? false} tabIndex={tabIndex} onClick={onSelect}>{body}</button>
    : <div {...look}>{body}</div>
}

/** A single baton keeps its phase across snapshots. A new curve waits for the old curve's faded end. */
export const FlowBaton = ({ path }: { path: string }) => {
  const [drawn, setDrawn] = useState(path)
  const pending = useRef(path)
  pending.current = path
  const reduced = useRef(false)
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => { reduced.current = media.matches; if (media.matches) setDrawn(pending.current) }
    change()
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [])
  useEffect(() => { if (reduced.current) setDrawn(path) }, [path])
  return <span data-slot="flow-baton" data-path={drawn} aria-hidden="true" className={styles.baton}
    style={{ offsetPath: `path("${drawn}")` } as CSSProperties}
    onAnimationIteration={() => setDrawn(pending.current)}>
    <span className="absolute right-0 top-0 size-2 rounded-full bg-(--hd-accent) ring-4 ring-(--hd-accent)/20" />
  </span>
}

/**
 * A route's condition, on its line. Not a chip: a condition is often a
 * phrase ("request-changes / approve + findings left open"), and a chip's
 * one bounded line cut it mid-word. It takes the room it needs up to a
 * reading width, wraps to a second line, and only past two lines gives up
 * its end to an ellipsis, saying itself whole on hover.
 */
export const FlowRouteLabel = ({ icon, label }: { icon?: ReactNode; label: string }) =>
  <span data-slot="flow-route-label" className={`${styles.routeLabel} ${softTone({ tone: 'neutral' })}`} title={label}>
    {icon && <span className={styles.routeIcon} aria-hidden="true">{icon}</span>}
    <span className={styles.routeWords}>{label}</span>
  </span>
