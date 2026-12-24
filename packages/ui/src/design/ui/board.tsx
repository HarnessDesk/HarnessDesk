import { Children, createContext, forwardRef, useContext, useEffect, useId, useRef, useState } from 'react'
import type * as React from 'react'

import { cn } from '@/lib/utils'
import { ArrowLeftIcon, MoreIcon, PaperclipIcon, PlusIcon, ReviewIcon } from '@/components/Icons'
import { AvatarStack, type StackMember } from './avatar-stack'
import { Button, buttonEdge } from './button'
import { EmptyState } from './empty-state'
import { dotTint, type Tint, type Tone } from './tone'
import { Chip } from '../patterns/Settings'

/** Shared fit geometry for readable open columns and their folded rails. */
export const BOARD_COLUMN_MIN_WIDTH = 220
export const BOARD_RAIL_WIDTH = 44

/**
 * Work in columns: what is waiting, what is being done, and who has it.
 *
 * A board is not a list with headings. The claim it makes — and the reason it
 * is worth the horizontal space — is that a card's *column is its state*, so
 * the state never has to be repeated on the card. Every card here therefore
 * says who, how urgent, and how much conversation has accumulated, and none of
 * them says "in progress": the column already did.
 *
 * Two things the references got right and are kept:
 *
 *   The column is a panel, not a gap.   A tinted ground with the cards floating
 *                                       on it means a half-empty column still
 *                                       reads as a column, and a drag has an
 *                                       obvious target. Columns separated by
 *                                       whitespace collapse into ambiguity the
 *                                       moment one of them empties.
 *
 *                                       That claim was only three-quarters
 *                                       true as drawn: the ground was there
 *                                       and the *edge* was not, so an empty
 *                                       column shrank to the height of its own
 *                                       name and the row of five read as three
 *                                       panels and two labels. A column now
 *                                       carries a border and a floor, and both
 *                                       exist for the empty case — the full
 *                                       one never needed either.
 *
 *   The count sits next to the name.    Not in a badge on the right. The
 *                                       question "how many are stuck in review"
 *                                       is asked while reading the name, and an
 *                                       answer at the other end of the header is
 *                                       a second saccade for no reason.
 *
 * One thing they got wrong and is not kept: colouring the column by *state*
 * with the state palette — a green "Done" column and a red "Blocked" column
 * push every card inside them into a verdict they have not earned, and a card
 * sitting in red for three days starts to read as an incident. Columns take a
 * `tint`, which identifies; only the card's `priority` takes a `tone`, which
 * judges. That is the rule in tone.ts, applied where it bites hardest.
 *
 * Drag-and-drop is deliberately not here. The board's *shape* is a design
 * question and belongs in the system; which dnd library moves the cards is an
 * application question, and every column and card below is a plain element a
 * draggable wrapper can take over without this file knowing.
 *
 * A scrolling board keeps its token-backed scrollbar visible at rest. Empty
 * states can use BoardColumn's controlled named rails, leaving room for work.
 */

type BoardProps = React.ComponentProps<'div'> & {
  /** Marks a board whose columns report facts and therefore cannot accept moves or additions. */
  derived?: boolean
  /**
   * Let the columns flow onto a second row instead of scrolling sideways.
   *
   * Off by default, and that default is the rule: columns keep their width and
   * the board scrolls, because a board that reflows its columns to fit has
   * stopped being a board — a column that moved is a column you have to find
   * again, and with user-defined columns there is no order to fall back on.
   *
   * On is for the one shape where the opposite is true: a **fixed, short set of
   * states** in a pane whose width is not the board's to choose. The room's
   * board is five states inside `main`, and `main` gives up width to the right
   * dock, the rail and the watch columns. Scrolling there does not shorten the
   * board, it *hides states* — and the state that scrolls out of sight is
   * Blocked, which is the one a person opened the board to find. Wrapping keeps
   * every column on screen and keeps reading order, which for a fixed set is
   * the whole of what the horizontal line was carrying.
   */
  wrap?: boolean
}

const BoardContext = createContext(false)

const Board = ({ className, wrap = false, derived = false, onFocus, ...props }: BoardProps) => (
  <BoardContext.Provider value={derived}>
    <div
      data-slot="board"
      data-scroll-affordance={wrap ? undefined : ''}
      {...(wrap ? { 'data-wrap': '' } : {})}
      {...(derived ? { 'data-derived': '' } : {})}
      className={cn(
        'items-start gap-3 pb-2',
        wrap
          ? /* The parent decides the column is fluid; the column keeps its own
               fixed width for every other board, and knows nothing about this. */
            'grid grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] content-start ' +
            '[&>[data-slot=board-column]]:w-auto [&>[data-slot=board-column]]:min-w-0'
          : 'flex overflow-x-auto',
        className,
      )}
      onFocus={event => {
        onFocus?.(event)
        const { currentTarget: board, target } = event
        if (wrap || target === board || !board.contains(target) || !target.matches(':focus-visible') || !board.clientWidth || board.scrollWidth <= board.clientWidth) return
        // Tab can leave a control partially visible. Reveal its full focus ring without scrolling the outer pane.
        const bounds = target.getBoundingClientRect()
        const clip = board.getBoundingClientRect()
        // Bounds include document zoom, while client width and scroll offsets use the board's own units.
        const scale = clip.width / board.offsetWidth
        const reach = (Number.parseFloat(getComputedStyle(target).getPropertyValue('--hd-ring-reach')) || 0) * scale
        const left = clip.left + board.clientLeft * scale
        const before = bounds.left - reach - left
        const after = bounds.right + reach - (left + board.clientWidth * scale)
        if (before < 0) board.scrollLeft += Math.floor(before / scale)
        else if (after > 0) board.scrollLeft += Math.ceil(after / scale)
      }}
      {...props}
    />
  </BoardContext.Provider>
)

type BoardColumnProps = Omit<React.ComponentProps<'div'>, 'title'> & {
  /** A grid supplies the column width. Scrollable boards use their fixed lane width. */
  width?: 'lane' | 'fluid'
  headingAs?: 'h2' | 'h3'
  title: React.ReactNode
  /** A controlled rail: keep the contents mounted while the lane is folded. */
  collapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
  /** Shown beside the name. Pass `items.length`; it is not inferred. */
  count?: number
  /** Which column this is. Identity, never a verdict — see above. */
  tint?: Tint
  /** The ⋮ menu and anything else that acts on the whole column. */
  actions?: React.ReactNode
  /** Fires the add affordance in the header and the one at the foot. */
  onAdd?: () => void
  addLabel?: string
  /**
   * Take a title here, in the column, without opening anything.
   *
   * When given, the foot's slot stops being a button that opens a form
   * elsewhere and becomes the form: one field, Enter to add, Escape to leave.
   * The header's `+` still opens whatever `onAdd` opens, so the two doors are
   * the quick one and the complete one and each is where it belongs — the
   * quick one at the point the card will appear, the complete one with the
   * rest of the column's controls.
   *
   * It returns nothing on purpose: the caller posts, and the field clears the
   * moment it hands the title over. A field that waits for a promise to settle
   * before clearing is a field that eats the second card someone types.
   */
  onAddTitle?: (title: string) => void
  addPlaceholder?: string
}

const BoardColumn = ({
  className,
  width = 'lane',
  headingAs: Heading = 'h3',
  title,
  count,
  collapsed = false,
  onCollapsedChange,
  tint = 'blue',
  actions,
  onAdd,
  addLabel = 'Add card',
  onAddTitle,
  addPlaceholder = 'What needs doing?',
  children,
  style,
  ...props
}: BoardColumnProps) => {
  const contentId = useId()
  const railRef = useRef<HTMLButtonElement>(null)
  const foldRef = useRef<HTMLButtonElement>(null)
  const [focusPending, setFocusPending] = useState<boolean | null>(null)
  const toggle = (next: boolean) => {
    setFocusPending(next)
    onCollapsedChange?.(next)
  }
  useEffect(() => {
    if (focusPending === null) return
    setFocusPending(null)
    // A controlled owner may refuse the request. Retire it at this commit,
    // so a later resize cannot inherit a click's focus transfer.
    if (collapsed !== focusPending) return
    const target = collapsed ? railRef : foldRef
    target.current?.focus()
  }, [collapsed, focusPending])
  const derived = useContext(BoardContext)
  const empty = Children.toArray(children).length === 0

  return <section
    data-slot="board-column"
    data-collapsed={collapsed || undefined}
    className={cn(
      /* The border is the half of "a column is a panel" that was missing, and
         `min-h` is the other: an empty column has nothing to give it height,
         and one that collapses to its own title has stopped being a target to
         drop on. The floor is roughly two cards' worth — enough to read as a
         column, short enough that five of them still fit a pane. */
      /* A container, so a card can ask how much room *this column* has rather
         than how wide the pane is. The two are the same question on a board
         of one column and a very different one on a board of five inside a
         room's right half. */
      '@container/board-column flex h-fit min-w-0 min-h-40 shrink-0 flex-col gap-2 rounded-(--hd-plate-radius)',
      'border border-(--hd-border-strong) bg-(--hd-muted) p-(--hd-inset-dense)',
      width === 'fluid' ? 'w-full' : 'w-(--hd-board-column-width)',
      collapsed && 'w-(--board-rail-width) self-stretch items-center px-(--hd-space-1-5)',
      className,
    )}
    {...props}
    style={collapsed ? { ...style, '--board-rail-width': `${BOARD_RAIL_WIDTH}px` } as React.CSSProperties : style}
  >
    {collapsed && <Button ref={railRef} variant="ghost" size="content-min" className="flex h-full w-full flex-col justify-start gap-2 py-2" aria-label={`${title}${count != null ? ` ${count}` : ''} — Open column`} aria-expanded={false} aria-controls={contentId} onClick={() => toggle(false)}>
      <span className="whitespace-nowrap [writing-mode:vertical-rl] rotate-180">{title}</span>
      <span className="text-xs tabular-nums text-(--hd-muted-foreground)">{count}</span>
    </Button>}
    {/* The state dot hangs before the card's text column. Its size and gap
        spend part of the card inset; the rest is clearance for the heading. */}
    <header hidden={collapsed} className={cn(collapsed ? 'hidden' : 'flex', "items-center gap-1.5 pb-0.5 ps-[calc(var(--hd-inset-card)+var(--hd-border-width)-2*var(--hd-space-1-5))]")}>
      <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', dotTint({ tint }))} />
      <Heading className="min-w-0 flex-1 truncate text-base font-medium">{title}</Heading>
      {count != null && (
        <span
          /* A count is a fact, so it is set in the figure face and given a
             ground of its own: at 280px the bare number sat close enough to
             the ⋮ and the + to read as a third control. */
          className="inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-(--hd-radius-sm) bg-(--hd-background) px-1 text-xs tabular-nums text-(--hd-muted-foreground)"
        >
          {count}
        </span>
      )}
      {!derived && onAdd && (
        <button
          type="button"
          onClick={onAdd}
          title={addLabel}
          aria-label={addLabel}
          className={cn(
            'inline-flex size-(--hd-icon-target) shrink-0 items-center justify-center rounded-(--hd-radius-sm) text-(--hd-muted-foreground) hover:bg-(--hd-hover) hover:text-(--hd-foreground) [&_svg]:size-3.5',
            /* Only the header's actual last item earns the pull onto the
               column's own inset — with `actions` after it, the + is not
               that item, and pulling it too would crowd it into `actions`
               instead of the gap the two currently share. */
            !actions && buttonEdge('icon-xs', 'end', 14).className,
          )}
          style={!actions ? buttonEdge('icon-xs', 'end', 14).style : undefined}
        >
          <PlusIcon />
        </button>
      )}
      {onCollapsedChange && <Button ref={foldRef} variant="ghost" size="icon-xs" className="my-[calc((var(--hd-line)-var(--hd-icon-target))/2)]" aria-label={`Fold ${title}`} title={`Fold ${title}`} aria-expanded={true} aria-controls={contentId} onClick={() => toggle(true)}><ArrowLeftIcon /></Button>}
      {actions}
    </header>
    <div id={contentId} data-slot="board-column-content" hidden={collapsed} className={cn(collapsed ? 'hidden' : 'flex', 'min-w-0 flex-col gap-2')}>{children}</div>
    {!collapsed && derived && empty && (
      <EmptyState variant="inline" data-slot="board-empty" className="ps-[calc(var(--hd-inset-card)+var(--hd-border-width))] text-left" title="Nothing here" />
    )}
    {/* The second entry point, at the foot where the eye ends after reading the
        column. A composer when the column can take a title on the spot, and a
        plain slot when adding means opening something. */}
    {!collapsed && !derived && (onAddTitle ? (
      <BoardAddCard onAdd={onAddTitle} label={addLabel} placeholder={addPlaceholder} />
    ) : (
      onAdd && (
        <button
          type="button"
          onClick={onAdd}
          /* Dashed rather than filled: it is a slot, not a card. */
          className="flex items-center justify-center gap-1.5 rounded-(--hd-radius-md) border border-dashed border-(--hd-border-strong) py-2 text-xs text-(--hd-muted-foreground) hover:bg-(--hd-hover) hover:text-(--hd-foreground) [&_svg]:size-3.5"
        >
          <PlusIcon />
          {addLabel}
        </button>
      )
    ))}
  </section>
}

/**
 * The slot at the foot of a column, which becomes a field when pressed.
 *
 * A board's quick path has to land where the card will: the reader is looking
 * at the column, they know what the card is called, and the distance between
 * that thought and a card on the board should be a click and a line of text.
 * Putting that field in the pane's header instead — which is what this board
 * did — costs nothing in pixels and everything in meaning, because a field in
 * a header is a filter everywhere else in this app.
 *
 * Three details, each of which is the difference between a composer and a
 * frustration:
 *
 *   Enter adds and stays open.   Boards are filled in runs of three or four.
 *                                Closing after the first would make the second
 *                                a second click.
 *   Escape leaves, and so does   Two ways out, because the field opened from a
 *   a blur with nothing typed.   single click and must not become a mode. A
 *                                blur with text in it keeps the text.
 *   The title clears on hand-    Not on a promise settling. The caller may be
 *   over.                        talking to a host over a socket, and a field
 *                                that waits eats the next thing typed into it.
 */
const BoardAddCard = ({
  onAdd,
  label = 'Add card',
  placeholder = 'What needs doing?',
  className,
}: {
  /* Deliberately not `ComponentProps<'div'>`. This renders a `button` when it
     is closed and a `div` when it is open, so a spread of div props reached
     only half of its own lifetime — every prop a caller passed vanished the
     moment the slot closed. Two elements, one prop set: the set has to be the
     part they share, and that is `className`. */
  onAdd: (title: string) => void
  label?: string
  placeholder?: string
  className?: string
}) => {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const derived = useContext(BoardContext)

  useEffect(() => {
    if (open) field.current?.focus()
  }, [open])

  const commit = (): void => {
    const text = title.trim()
    if (!text) return
    setTitle('')
    onAdd(text)
  }

  if (derived) return null

  if (!open) {
    return (
      <button
        type="button"
        data-slot="board-add"
        onClick={() => setOpen(true)}
        className={cn(
          'flex items-center justify-center gap-1.5 rounded-(--hd-radius-md) border border-dashed border-(--hd-border-strong) py-2 text-xs text-(--hd-muted-foreground) hover:bg-(--hd-hover) hover:text-(--hd-foreground) [&_svg]:size-3.5',
          className,
        )}
      >
        <PlusIcon />
        {label}
      </button>
    )
  }

  return (
    <div
      data-slot="board-add"
      data-open=""
      className={cn(
        'rounded-(--hd-plate-radius) border border-(--hd-border-strong) bg-(--hd-card) p-1.5 shadow-(--hd-shadow-xs)',
        className,
      )}
    >
      <input
        ref={field}
        value={title}
        placeholder={placeholder}
        aria-label={label}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commit()
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            setTitle('')
            setOpen(false)
          }
        }}
        onBlur={() => {
          if (!title.trim()) setOpen(false)
        }}
        className="w-full bg-transparent px-1 py-0.5 text-base outline-none placeholder:text-(--hd-muted-foreground)"
      />
    </div>
  )
}

type BoardCardProps = Omit<React.ComponentProps<'div'>, 'title'> & {
  title: React.ReactNode
  /** Who has it. Empty means unassigned, which the card says out loud. */
  assignees?: StackMember[]
  /** The one judgement a card carries. */
  priority?: { label: React.ReactNode; tone: Tone }
  /** A label that identifies rather than judges — a repo, an agent, a workspace. */
  tag?: { label: React.ReactNode; tint: Tint }
  attachments?: number
  comments?: number
  /** A cover image, a diff stat, a `Progress` — anything above the title. */
  cover?: React.ReactNode
  /** The current or recorded owner, immediately after the task description. */
  owner?: React.ReactNode
  /** A direct response to work that needs a person. */
  nextAction?: React.ReactNode
  /**
   * The one line that explains the card, under the title.
   *
   * Clamped to two lines, because this is a card and not a document: the
   * board's job is to let the reader skip what is not theirs, and a card that
   * grows with its description stops being scannable at the fourth one. It
   * exists because the alternative — putting the explanation in the title —
   * makes the title unreadable, and leaving it out makes a card that says
   * "blocked" and not why.
   */
  note?: React.ReactNode
  /**
   * The foot's left end: a timestamp, a dependency count, anything small. An
   * item in it that needs the card's width marks itself `data-board-row` and
   * gets a line of its own above the rest (see the foot below).
   */
  meta?: React.ReactNode
  actions?: React.ReactNode
}

/**
 * The note, clamped at two lines — and, when the clamp hides some of it, a
 * Show all that opens the rest in place. Hover alone was the only way to
 * the third line, and a click on the card did nothing, so a reader with the
 * pointer already on it had no way to read why (blind test, 2026-12-15).
 */
const BoardCardNote = ({ note }: { readonly note: React.ReactNode }) => {
  const ref = useRef<HTMLParagraphElement>(null)
  const [clipped, setClipped] = useState(false)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const node = ref.current
    if (!node || open) return
    const measure = (): void => setClipped(node.scrollHeight > node.clientHeight + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [note, open])
  return (
    <>
      <p
        ref={ref}
        data-slot="board-card-note"
        className={cn(!open && 'line-clamp-2', 'text-xs leading-(--hd-line-sm) break-words text-(--hd-muted-foreground)')}
        {...(typeof note === 'string' && !open ? { title: note } : {})}
      >
        {note}
      </p>
      {(clipped || open) && (
        <Button variant="link" size="inline" className="self-start text-xs" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
        </Button>
      )}
    </>
  )
}

const BoardCard = ({
  className,
  title,
  assignees,
  priority,
  tag,
  attachments,
  comments,
  cover,
  owner,
  nextAction,
  note,
  meta,
  actions,
  ...props
}: BoardCardProps) => {
  const hasFoot = attachments != null || comments != null || meta != null || actions != null

  return (
    <article
      data-slot="board-card"
      className={cn(
        /* A card is a container, so it takes the container rung of the shape
           ladder rather than the control rung it used to share with the chips
           printed on it. The edge is the stronger of the two border steps:
           a card floating on the column's own grey needs to enclose, and the
           4%-black hairline it had reads as a fold in the ground rather than
           as the edge of an object. */
        'flex min-w-0 flex-col gap-2.5 rounded-(--hd-plate-radius) border border-(--hd-border-strong) bg-(--hd-card) [--stack-surface:var(--hd-card)] p-(--hd-inset-card) shadow-(--hd-shadow-xs)',
        className,
      )}
      {...props}
    >
      {cover}
      {/* `min-w-0` and `break-words`, together, and both for the same string:
          a title that is one long token with no spaces in it.

          A card's title is written by whoever added the work, and on this
          board that is often a path or a symbol —
          `packages/server/src/methods/conversation.ts::resumeAfterCompaction`
          is a real one. A flex child's minimum size is its content, so
          without `min-w-0` the card widened to fit it; and a word with no
          break opportunity does not wrap, so without `break-words` the text
          simply ran on. Drawn together they let a card push its title
          through its own edge, across the column beside it and out of the
          pane — which is what it did until this fixture was written. */}
      <div className="flex min-w-0 flex-col gap-1">
        <h4 className="text-base leading-(--hd-line) font-medium break-words">{title}</h4>
        {note && (
          /* Clamped at two lines, and reachable in full on hover when it is
             plain text. The clamp is the right call — a card that grows with
             its description stops being scannable — but a blocked card whose
             reason is three lines long was showing two of them and no way to
             the third, which is the trip to the channel this line exists to
             save. */
          <BoardCardNote note={note} />
        )}
      </div>
      {owner}
      {(assignees != null || priority != null || tag != null) && (
        /* Wraps, and the wrap is the point.
           ------------------------------------------------------------------
           Three things share this row and only two of them can give ground:
           the avatars are a fixed size and the judgement is the news, so a
           narrow column used to crush the tag down to `p.` — a chip with one
           letter in it, which reads as breakage rather than as a truncated
           path. Allowed to wrap, the tag takes a line of its own instead,
           which costs 22px on a card that is already a column and keeps the
           thing it was drawn to say.

           `justify-end` with `mr-auto` on the avatars rather than a spacer
           element, because a spacer is a flex item and would have taken a
           whole line to itself the moment the row wrapped. */
        <div className="flex flex-wrap items-center justify-end gap-2">
          {assignees != null &&
            (assignees.length > 0 ? (
              <AvatarStack className="mr-auto" members={assignees} size="sm" max={3} />
            ) : (
              /* Said, not left blank. An unassigned card and a card whose
                 avatars failed to load look identical otherwise, and the
                 board's whole job is to show who has what. */
              <span className="mr-auto text-xs text-(--hd-muted-foreground)">Unassigned</span>
            ))}
          {tag && (
            /* A tag stays on one line: wrapping it spills into the note and foot. */
            <Chip
              size="sm"
              tint={tag.tint}
              className="min-w-0 max-w-full truncate"
              {...(typeof tag.label === 'string' ? { title: tag.label } : {})}
            >
              {tag.label}
            </Chip>
          )}
          {priority && (
            /* Keep the priority whole: shrinking can wrap its reading through the pill. */
            <Chip tone={priority.tone} className="shrink-0 whitespace-nowrap">{priority.label}</Chip>
          )}
        </div>
      )}
      {nextAction && <div className="flex min-w-0">{nextAction}</div>}
      {hasFoot && (
        /* A meta item that needs the card's whole width — a row of evidence
           chips, whose facts are sentences — marks itself `data-board-row`.
           The foot then flattens the group holding it into its own items and
           wraps: the row takes a line of its own at the full width, and the
           small facts and the ⋯ share the last line, the ⋯ at its end as on
           every other card. Without the mark the foot is one line, as it
           always was. */
        <div
          className={cn(
            'flex items-center gap-3 border-t border-(--hd-border) pt-2 text-xs text-(--hd-muted-foreground)',
            '[&:has(>*>[data-board-row])]:flex-wrap [&:has(>*>[data-board-row])]:gap-y-1.5 [&>:has(>[data-board-row])]:contents',
          )}
        >
          {meta}
          {attachments != null && (
            <span className="inline-flex items-center gap-1 [&_svg]:size-3.5" title="Attachments">
              <PaperclipIcon />
              <span className="tabular-nums">{attachments}</span>
            </span>
          )}
          {comments != null && (
            <span className="inline-flex items-center gap-1 [&_svg]:size-3.5" title="Comments">
              <ReviewIcon />
              <span className="tabular-nums">{comments}</span>
            </span>
          )}
          {/* Pushed to the end by a margin rather than a spacer: an empty
              spacer is one more flex item, and the gap on each side of it
              took 12px from the meta beside it — the width a card's evidence
              chips need to show their fact whole. */}
          {actions != null && <span className="ms-auto flex shrink-0 items-center gap-3">{actions}</span>}
        </div>
      )}
    </article>
  )
}

/**
 * The ⋮ a column or a card hands to a menu. Sized for both.
 *
 * Forwards its ref, because the only thing this button is ever for is opening
 * a menu — and a menu trigger that cannot be given a ref renders, warns on the
 * console, and then does not position its popover. A component whose single
 * purpose fails silently is worse than one that does not exist.
 */
const BoardMenuButton = forwardRef<HTMLButtonElement, React.ComponentProps<'button'>>(
  ({ className, style, ...props }, ref) => (
    <button
      ref={ref}
      type="button"
      aria-label="More"
      className={cn(
        /* `--hd-icon-target`, not `size-5`: this was 20px, four under the floor
           the system declares, on the one control a card's whole menu hangs
           from. The corner of a card is empty, so it grows into nothing.
           This box is always the trailing thing wherever it lands — a
           column's header or a card's foot — so it always earns the pull
           that lands its own ⋮ (14px, `[&_svg]:size-3.5`) on the column
           rather than the box's invisible 5px of clearance either side. */
        'inline-flex size-(--hd-icon-target) shrink-0 items-center justify-center rounded-(--hd-radius-sm) text-(--hd-muted-foreground) hover:bg-(--hd-hover) hover:text-(--hd-foreground) [&_svg]:size-3.5',
        buttonEdge('icon-xs', 'end', 14).className,
        className,
      )}
      style={{ ...buttonEdge('icon-xs', 'end', 14).style, ...style }}
      {...props}
    >
      <MoreIcon />
    </button>
  ),
)
BoardMenuButton.displayName = 'BoardMenuButton'

export { Board, BoardColumn, BoardCard, BoardAddCard, BoardMenuButton }
