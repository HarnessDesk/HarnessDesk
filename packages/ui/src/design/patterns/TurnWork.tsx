import type * as React from 'react'

import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { MiddleTruncate } from '../ui/key-value'
import { revealMotion } from '../ui/motion'
import { Text } from './Settings'

/**
 * The anatomy of a turn's work in the transcript.
 *
 * A turn's work is a fold — "Worked for 1m 14s · read 6 files ›" — over the
 * steps it took, and while it runs, one faint line saying what is happening
 * this second. The parts only a turn's work has are here: the fold's control
 * and label, the rhythm every transcript item keeps in each register (the
 * transcript's items and a step group's both compose it), and the live line.
 * What the fold shares with every other disclosure — its chevron, the words
 * of its receipt — comes from the system's `DisclosureChevron` and `Text`.
 */

/** The fold control and label for one turn's work receipt. */
const TurnWorkHeader = ({
  trouble = false,
  className,
  ...props
}: React.ComponentProps<typeof Button> & { trouble?: boolean }) => (
  <Button
    data-slot="turn-work-header"
    {...(trouble ? { 'data-trouble': '' } : {})}
    quietHover
    bordered={false}
    textEdge="start"
    className={className}
    {...props}
  />
)

/**
 * Where the turn stands, as the header's ink. A finished turn keeps the
 * row's own ink; a running one steps back to the neutral tone's secondary
 * tier, because the clock is ticking and is not yet the record; trouble is
 * the warning tone, and it survives the header's hover (`quietHover`). Both
 * are `Text`'s own `tone`, the same inks `inkTone` draws everywhere else.
 */
type TurnWorkState = 'done' | 'running' | 'trouble'

/** "Worked for 1m 14s": figures in tabular digits, so a ticking clock does not jitter. */
const TurnWorkHeaderLabel = ({
  state = 'done',
  className,
  middleTruncate = false,
  children,
  ...props
}: React.ComponentProps<typeof Text> & { state?: TurnWorkState; middleTruncate?: boolean }) => (
  <Text
    as="span"
    role="muted"
    numeric
    data-state={state}
    tone={state === 'trouble' ? 'warning' : state === 'running' ? 'neutral' : undefined}
    // Done keeps the row's own ink rather than `muted`'s secondary tier —
    // the row is the record once the clock stops.
    ink={state === 'done' ? 'primary' : undefined}
    className={cn(middleTruncate ? 'min-w-0' : 'shrink-0', className)}
    {...props}
  >
    {middleTruncate && typeof children === 'string' ? <MiddleTruncate title={props.title}>{children}</MiddleTruncate> : children}
  </Text>
)

/**
 * One transcript item's vertical rhythm. The ordinary register gives each
 * item 4px above and below; the light register — steps inside a turn's work
 * fold, where every step is a line rather than a card — gives it one. The
 * spacious register separates speakers in a shared channel.
 */
const TurnItem = ({
  register,
  className,
  ...props
}: React.ComponentProps<'div'> & { register?: 'light' | 'spacious' }) => (
  <div
    data-slot="turn-item"
    className={cn(register === 'spacious' ? 'py-(--hd-space-2-5)' : register === 'light' ? 'py-(--hd-space-px)' : 'py-(--hd-space-1)', className)}
    {...props}
  />
)

/**
 * The fold's open body: the steps themselves. When the reader opens the fold,
 * the steps rise a step as they fade in (`revealMotion`), so they see where the
 * list came from. Only then: a fold that is open by default — a running turn —
 * mounts again whenever the transcript does, and replaying the arrival every
 * time a tab comes back is motion that says nothing. Closing is instant.
 */
const TurnWorkBody = ({ reveal = false, className, ...props }: React.ComponentProps<'div'> & { reveal?: boolean }) => (
  <div data-slot="turn-work-body" className={cn(reveal && revealMotion, className)} {...props} />
)

/**
 * The live line: what is happening this second, in the register of a status
 * rather than a record — faint, and moving. It stands as tall as the step
 * rows it will become, and its words shimmer unless the reader asked for less
 * motion, when they are simply muted.
 *
 * It is a polite live region, and only its words are in it. Two options keep
 * that contract clean for a line that says more than an activity:
 *
 *   trail     a reading that ticks — a turn's clock — set after the words and
 *             outside the region, so a screen reader hears what is happening
 *             when it changes rather than once a second.
 *   settled   a line that is not motion but a state the thread is in — a wait,
 *             a stop — in the same box and ink, without the shimmer. It may
 *             lead with the glyph that says so (a `Dot`).
 */
const TurnWorkLive = ({
  className,
  children,
  trail,
  settled = false,
  ...props
}: React.ComponentProps<'div'> & { trail?: React.ReactNode; settled?: boolean }) => {
  const line = cn(
    'flex min-h-(--hd-control-h) items-center gap-(--hd-space-1-5) pt-0.5 pb-1 text-base text-(--hd-muted-foreground)',
    className,
  )
  const words = settled ? (
    <span data-slot="turn-work-live-words" className="inline-flex min-w-0 items-center gap-(--hd-space-1-5) text-(--hd-secondary-foreground)">
      {children}
    </span>
  ) : (
    <span
      data-slot="turn-work-live-words"
      className={cn(
        'bg-[linear-gradient(90deg,var(--hd-muted-foreground)_0%,var(--hd-muted-foreground)_35%,var(--hd-foreground)_50%,var(--hd-muted-foreground)_65%,var(--hd-muted-foreground)_100%)]',
        '[background-size:220%_100%] bg-clip-text text-transparent',
        'animate-[shimmer_var(--hd-duration-sweep)_linear_infinite] [--tw-enter-translate-x:0]',
        'motion-reduce:animate-none motion-reduce:bg-none motion-reduce:text-(--hd-muted-foreground)',
      )}
    >
      {children}
    </span>
  )
  const state = settled ? { 'data-settled': '' } : {}
  if (trail == null) {
    return (
      <div data-slot="turn-work-live" role="status" aria-live="polite" {...state} className={line} {...props}>
        {words}
      </div>
    )
  }
  return (
    <div {...state} className={line} {...props}>
      <span data-slot="turn-work-live" role="status" aria-live="polite" className="inline-flex min-w-0">
        {words}
      </span>
      {/* Composes `Text`, so its slot reads `text` like every other one;
          `data-mark` is this trail's own hook for a test or a screen. A
          trail is a reading or an action's name, never a sentence: it keeps
          its width and its one line, and the words beside it are what wrap. */}
      <Text as="span" role="prose" ink="muted" numeric className="shrink-0 whitespace-nowrap" data-mark="turn-work-live-trail">
        {trail}
      </Text>
    </div>
  )
}

export {
  TurnItem,
  TurnWorkBody,
  TurnWorkHeader,
  TurnWorkHeaderLabel,
  TurnWorkLive,
  type TurnWorkState,
}
