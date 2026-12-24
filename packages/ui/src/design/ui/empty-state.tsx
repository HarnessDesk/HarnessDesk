import type * as React from 'react'

import { cn } from '@/lib/utils'
import { ChevronIcon } from '@/components/Icons'
import { Row, Text } from '../patterns/Settings'

/**
 * The screen with nothing on it yet, doing something useful anyway.
 *
 * Most empty states are an apology — an icon, "No data", and a dead end. The
 * good ones are a menu: they take the space the missing content would have
 * occupied and spend it telling the reader what the screen is for and what
 * they could press to fill it.
 *
 * Which is why `children` here is usually a short list of `ChoiceRow`s rather
 * than a single button. A screen with one obvious next step should say so with
 * one action; a screen with three legitimate starting points should offer the
 * three, because guessing which one the reader wanted and hiding the others is
 * how a first run becomes a support question.
 *
 * **Three shapes, one per place** — the fourth and fifth layouts the app grew
 * were each one of these, drawn by hand:
 *
 * - `panel` (the default): centred icon, title, sentence and choices. It owns
 *   a page, a pane or a dialog body. `tight` is the same words with less air,
 *   for a panel inside a card, so a column that happens to be empty does not
 *   push the columns beside it off the screen.
 * - `inline`: one muted line, no icon, no heading — for inside a list, a
 *   column or a pane that already says what it is. `description` joins the
 *   same line. `align="start"` keeps a quiet pane sentence on its existing
 *   content edge, with no second inset and only a small vertical step.
 * - `row`: a row inside a `Rows` card, with a Row's own padding and hairline,
 *   its title in secondary ink so it never reads as one more item.
 *   `children` is its trailing control.
 *
 * **Rules.** A navigation tree never renders an empty-state sentence under a
 * node: an empty node has no children and at most a count, and only a whole
 * list with nothing in it at all may carry one `inline` line. And when the
 * header above already carries the primary action, the empty state's own
 * action is secondary — two ink buttons on one screen is two primaries, which
 * is none.
 */

type EmptyStateBase = Omit<React.ComponentProps<'div'>, 'title'> & {
  title: React.ReactNode
  description?: React.ReactNode
}

/**
 * The props follow the variant, so a caller cannot hand one shape the other's
 * furniture: `footer` and `tight` are the panel's alone, and `inline` has no
 * icon to draw.
 */
type EmptyStateProps = EmptyStateBase &
  (
    | {
        /** A page, a pane or a dialog body that exists to hold the missing content. */
        variant?: 'panel'
        /** Drawn in a disc above the title. */
        icon?: React.ReactNode
        /** Who is here, in their own marks, side by side above the title: a mark is a face already and takes no disc. */
        marks?: React.ReactNode
        /** A footnote under everything — the way out for the reader none of the choices fit. */
        footer?: React.ReactNode
        /** The same words with less air, for a panel inside a card. */
        tight?: boolean
        /** Take the remaining height of a filled Page and centre the panel within it. */
        fill?: boolean
        /** Stretch choice content to the panel width instead of centring it at its intrinsic width. */
        stretchChildren?: boolean
        /** Set two answers side by side, as a dialog's footer does, rather than one above the other. */
        childrenInRow?: boolean
      }
    | {
        /** One muted line inside a list, a column or a pane. */
        variant: 'inline'
        /** A pane already has a content column; keep its quiet line on that edge. */
        align?: 'center' | 'start'
        icon?: never
        footer?: never
        tight?: never
        fill?: never
      }
    | {
        /** One row of a `Rows` card. `children` is its trailing control. */
        variant: 'row'
        /** Drawn as the row's mark. */
        icon?: React.ReactNode
        footer?: never
        tight?: never
        fill?: never
      }
  )

const EmptyState = (allProps: EmptyStateProps) => {
  const align = 'align' in allProps ? allProps.align : undefined
  const { align: _align, ...restProps } = allProps as EmptyStateProps & { align?: 'center' | 'start' }
  const { className, variant = 'panel', icon, marks, title, description, footer, tight, fill, stretchChildren, childrenInRow, children, ...props } = restProps as EmptyStateProps & {
    align?: 'center' | 'start'
    marks?: React.ReactNode
    stretchChildren?: boolean
    childrenInRow?: boolean
  }
  if (variant === 'inline') {
    /* A `div`, not a `p`: the line may carry an element — a link, a button —
       and a paragraph cannot hold a block. The look is the one the sidebar,
       the folder picker and the board column share: a centred muted line
       with room above and below, so an empty list reads as quiet rather than
       broken. */
    return (
      <div
        data-slot="empty-state"
        data-variant="inline"
        className={cn(
          'min-w-0 text-sm leading-(--hd-line-sm) text-(--hd-muted-foreground)',
          align === 'start' ? 'py-2 text-left' : 'px-2.5 py-6 text-center',
          className,
        )}
        {...props}
      >
        {title}
        {description != null && <> {description}</>}
        {children != null && <> {children}</>}
      </div>
    )
  }
  if (variant === 'row') {
    return (
      <Row
        data-slot="empty-state"
        data-variant="row"
        mark={icon}
        title={title}
        desc={description}
        control={children}
        {...(className ? { className } : {})}
        {...props}
      />
    )
  }
  return (
    <div
      data-slot="empty-state"
      data-variant="panel"
      className={cn(
        'mx-auto flex w-full max-w-md flex-col items-center text-center',
        fill && 'flex-1 justify-center',
        // Inside a card the panel brings the card's side edge, as a card's rows do: without it a
        // description that wraps wide runs to the border.
        tight ? 'gap-2 px-(--hd-space-3) py-6' : 'gap-3 py-10',
        className,
      )}
      {...props}
    >
      {marks != null && <span data-slot="empty-state-marks" aria-hidden="true" className="inline-flex items-center gap-(--hd-space-2) text-(--hd-muted-foreground)">{marks}</span>}
      {icon != null && (
        <span
          aria-hidden
          className="inline-flex size-10 items-center justify-center rounded-full bg-(--hd-muted) text-(--hd-muted-foreground) [&_svg]:size-5"
        >
          {icon}
        </span>
      )}
      <div className="flex flex-col gap-1">
        <Text as="h3" role="subject" align="center">{title}</Text>
        {description != null && (
          <p className="text-base text-(--hd-muted-foreground)">{description}</p>
        )}
      </div>
      {children != null && <div className={cn('mt-2 flex w-full gap-2', childrenInRow ? 'flex-row flex-wrap justify-center' : 'flex-col', stretchChildren ? 'items-stretch' : 'items-center')}>{children}</div>}
      {footer != null && <div className="mt-1 text-xs text-(--hd-muted-foreground)">{footer}</div>}
    </div>
  )
}

/**
 * One of several ways to begin.
 *
 * A bordered row with a marked icon, a name, a line saying what happens if you
 * pick it, and a chevron that promises the press goes somewhere. It is a
 * button, not a link with a hover — the whole row is the target, because a
 * three-word title is a small thing to hit and the description is part of what
 * the reader is choosing.
 *
 * Here the second line is always earned: the reader is choosing between options
 * whose names cannot, by themselves, tell them apart.
 */
const ChoiceRow = ({
  className,
  icon,
  title,
  description,
  ...props
}: React.ComponentProps<'button'> & {
  icon?: React.ReactNode
  title: React.ReactNode
  description?: React.ReactNode
}) => (
  <button
    type="button"
    data-slot="choice-row"
    className={cn(
      'flex w-full items-start gap-3 rounded-(--hd-plate-radius) border border-(--hd-border) bg-(--hd-card) px-3 py-2.5 text-left',
      'hover:border-(--hd-border-strong) hover:bg-(--hd-hover)',
      className,
    )}
    {...props}
  >
    {icon != null && <span className="mt-[calc((var(--hd-line)-var(--hd-space-10))/2)] shrink-0">{icon}</span>}
    <span className="min-w-0 flex-1">
      <Text role="subject" truncate className="block">{title}</Text>
      {description != null && (
        <span className="block truncate text-xs text-(--hd-muted-foreground)">{description}</span>
      )}
    </span>
    <ChevronIcon aria-hidden className="size-4 shrink-0 text-(--hd-muted-foreground)" />
  </button>
)

export { EmptyState, ChoiceRow }
