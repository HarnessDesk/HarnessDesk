import { Children, createContext, forwardRef, useContext, useEffect, useRef, useState } from 'react'
import type * as React from 'react'

import { cn } from '@/lib/utils'
import { MoreIcon, PaperclipIcon, PlusIcon, ReviewIcon } from '@/components/Icons'
import { AvatarStack, type StackMember } from './avatar-stack'
import { Button, buttonEdge } from './button'
import { type Tint, type Tone } from './tone'
import { Chip } from '../patterns/Settings'

/** How far a lane that reports facts may give way, and how wide it may grow: a card stays readable at both. */
export const BOARD_COLUMN_MIN_WIDTH = 220
export const BOARD_COLUMN_MAX_WIDTH = 640

/**
 * Work in columns: what is waiting, what is being done, and who has it.
 *
 * A board is not a list with headings. The claim it makes — and the reason it
 * is worth the horizontal space — is that a card's *column is its state*, so
 * the state never has to be repeated on the card. Every card here therefore
 * says who, how urgent, and how much conversation has accumulated, and none of
 * them says "in progress": the column already did.
 *
 * Three rules draw it:
 *
 *   A lane with cards is a ground.      Its cards float on one quiet step, so
 *                                       the lane needs no line round itself
 *                                       and no dot before its name.
 *
 *   A lane with nothing is its name.    "In review 0" on the page, with no box
 *                                       under it: an empty panel is the
 *                                       largest thing on a board and says the
 *                                       least. A lane a person can add to is
 *                                       never bare, because the ground is
 *                                       where the card will land.
 *
 *   The count sits beside the name.     The question "how many are stuck in
 *                                       review" is asked while reading the
 *                                       name, and an answer at the other end
 *                                       of the heading is a second look for no
 *                                       reason.
 *
 * A lane never takes a colour of its own. A green "Done" lane and a red
 * "Blocked" lane push every card inside them into a verdict they have not
 * earned, and a card sitting in red for three days starts to read as an
 * incident. Only a card says what it needs.
 *
 * Drag-and-drop is deliberately not here. The board's *shape* is a design
 * question and belongs in the system; which dnd library moves the cards is an
 * application question, and every column and card below is a plain element a
 * draggable wrapper can take over without this file knowing.
 *
 * A scrolling board keeps its token-backed scrollbar visible at rest.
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
        /* A board of facts stands on the page itself: its inset puts a bare
           lane's name on the page title's own line. */
        derived && 'gap-4 px-(--hd-inset-dense) pt-(--hd-space-1)',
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
  /** Shown beside the name. Pass `items.length`; it is not inferred. */
  count?: number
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
  actions,
  onAdd,
  addLabel = 'Add card',
  onAddTitle,
  addPlaceholder = 'What needs doing?',
  children,
  style,
  ...props
}: BoardColumnProps) => {
  const derived = useContext(BoardContext)
  const takesCards = !derived && (onAdd != null || onAddTitle != null)
  const bare = !takesCards && Children.toArray(children).length === 0
  /* Facts share the room the pane has: a lane of them gives way to its floor
     and stops growing where a card would stretch. Lanes a person fills keep
     the one width, so a card never moves under the pointer. */
  const shares = derived && !bare && width === 'lane'

  return <section
    data-slot="board-column"
    data-bare={bare || undefined}
    className={cn(
      'flex min-w-0 flex-col',
      /* A container, so a card can ask how much room *this column* has rather
         than how wide the pane is. The two are the same question on a board
         of one column and a very different one on a board of five inside a
         room's right half. A bare lane is as wide as its words, which a
         container cannot be. */
      !bare && '@container/board-column h-fit gap-2 rounded-(--hd-plate-radius) bg-(--hd-muted) p-(--hd-inset-dense)',
      bare ? 'shrink-0' : shares ? 'flex-1' : width === 'fluid' ? 'w-full shrink-0' : 'w-(--hd-board-column-width) shrink-0',
      className,
    )}
    {...props}
    style={shares ? { minWidth: BOARD_COLUMN_MIN_WIDTH, maxWidth: BOARD_COLUMN_MAX_WIDTH, ...style } : style}
  >
    {/* A name stands on the line its cards' own words start on; a bare one keeps the height that puts it level with them. */}
    <header className={cn('flex items-center gap-2', bare ? 'p-(--hd-inset-dense)' : 'ps-[calc(var(--hd-inset-row)+var(--hd-border-width))]')}>
      <Heading className={cn('min-w-0 truncate text-sm leading-(--hd-line-sm) font-medium', bare && 'text-(--hd-muted-foreground)')}>{title}</Heading>
      {count != null && <span className="shrink-0 text-xs tabular-nums text-(--hd-muted-foreground)">{count}</span>}
      {!derived && onAdd && (
        <button
          type="button"
          onClick={onAdd}
          title={addLabel}
          aria-label={addLabel}
          className={cn(
            'ms-auto inline-flex size-(--hd-icon-target) shrink-0 items-center justify-center rounded-(--hd-btn-radius) text-(--hd-muted-foreground) hover:bg-(--hd-hover) hover:text-(--hd-foreground) [&_svg]:size-3.5',
            /* Only the header's actual last item earns the pull onto the
               column's own inset — with `actions` after it, the + is not
               that item, and pulling it too would crowd it into `actions`
               instead of the gap the two currently share. */
            !actions && buttonEdge('icon-xs', 'end').className,
          )}
          style={!actions ? buttonEdge('icon-xs', 'end').style : undefined}
        >
          <PlusIcon />
        </button>
      )}
      {actions}
    </header>
    {!bare && <div data-slot="board-column-content" className="flex min-w-0 flex-col gap-2">{children}</div>}
    {/* The second entry point, at the foot where the eye ends after reading the
        column. A composer when the column can take a title on the spot, and a
        plain slot when adding means opening something. */}
    {!derived && (onAddTitle ? (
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
  /** The card's number, at the end of its title. It gives its place to `actions` while the card is pointed at. */
  aside?: React.ReactNode
  /** What the card asks of a person, straight under its title. */
  attention?: React.ReactNode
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
  /** The current or recorded owner, on the card's second line. */
  owner?: React.ReactNode
  /** How the work stands, at the far end of the owner's line. */
  standing?: React.ReactNode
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
   * Facts the card has besides who and when: files, dependencies, evidence. A
   * card with none passes nothing and draws no line for them. An item that
   * needs the card's width marks itself `data-board-row` and gets a line of
   * its own above the rest.
   */
  meta?: React.ReactNode
  /** The card's menu. It stands on the title's line, shown while the card is pointed at, focused or open. */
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
        <Button variant="link" size="inline" edgePlate="line" className="self-start text-xs" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
        </Button>
      )}
    </>
  )
}

const BoardCard = ({
  className,
  title,
  aside,
  attention,
  assignees,
  priority,
  tag,
  attachments,
  comments,
  cover,
  owner,
  standing,
  nextAction,
  note,
  meta,
  actions,
  ...props
}: BoardCardProps) => (
  <article
    data-slot="board-card"
    className={cn(
      /* The registry card's own edge and ground, at a row's inset: a board is
         read down its lanes, so a card is two lines and stands close. */
      'group/board-card flex min-w-0 flex-col gap-2 rounded-(--hd-plate-radius) border border-(--hd-card-border) bg-(--hd-card) [--stack-surface:var(--hd-card)] p-(--hd-inset-row)',
      className,
    )}
    {...props}
  >
    {cover}
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-start gap-2">
        {/* `min-w-0` and `break-words`, together, and both for the same string:
            a title that is one long token with no spaces in it — a path or a
            symbol. A flex child's minimum size is its content, so without the
            first the card widens to fit it; a word with no break opportunity
            does not wrap, so without the second it runs through the edge. */}
        <h4 className="min-w-0 flex-1 text-base leading-(--hd-line) font-(--hd-member-weight) break-words">{title}</h4>
        {(aside != null || actions != null) && (
          <span className={cn('relative flex h-(--hd-line) shrink-0 items-center justify-end gap-1', actions != null && 'min-w-(--hd-icon-target)')}>
            {aside != null && (
              <span
                className={cn(
                  'text-xs tabular-nums text-(--hd-muted-foreground)',
                  actions != null && '[@media(hover:hover)]:group-focus-within/board-card:opacity-0 [@media(hover:hover)]:group-hover/board-card:opacity-0 [@media(hover:hover)]:group-has-[[aria-expanded=true]]/board-card:opacity-0',
                )}
              >
                {aside}
              </span>
            )}
            {actions != null && (
              <span className="flex items-center group-focus-within/board-card:opacity-100 group-hover/board-card:opacity-100 has-[[aria-expanded=true]]:opacity-100 [@media(hover:hover)]:absolute [@media(hover:hover)]:end-0 [@media(hover:hover)]:opacity-0">
                {actions}
              </span>
            )}
          </span>
        )}
      </div>
      {attention}
      {note && <BoardCardNote note={note} />}
    </div>
    {(owner != null || assignees != null || tag != null || priority != null || standing != null) && (
      /* One line while there is room and two when there is not: what cannot be
         cut — a judgement, a time — moves down whole rather than being
         crushed to a letter. */
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
        {owner != null && <div className="flex max-w-full min-w-0 flex-auto">{owner}</div>}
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
        {standing != null && <span className="ms-auto inline-flex max-w-full min-w-0 shrink-0">{standing}</span>}
      </div>
    )}
    {nextAction && <div className="flex min-w-0">{nextAction}</div>}
    {(attachments != null || comments != null || meta != null) && (
      /* A row of evidence, whose facts are sentences, marks itself
         `data-board-row`: the group holding it flattens into this line's own
         items, so the row takes the card's full width and the small facts
         share the line under it. */
      <div
        className={cn(
          'flex items-center gap-3 text-xs text-(--hd-muted-foreground)',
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
      </div>
    )}
  </article>
)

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
        'inline-flex size-(--hd-icon-target) shrink-0 items-center justify-center rounded-(--hd-btn-radius) text-(--hd-muted-foreground) hover:bg-(--hd-hover) hover:text-(--hd-foreground) [&_svg]:size-3.5',
        buttonEdge('icon-xs', 'end').className,
        className,
      )}
      style={{ ...buttonEdge('icon-xs', 'end').style, ...style }}
      {...props}
    >
      <MoreIcon />
    </button>
  ),
)
BoardMenuButton.displayName = 'BoardMenuButton'

export { Board, BoardColumn, BoardCard, BoardAddCard, BoardMenuButton }
