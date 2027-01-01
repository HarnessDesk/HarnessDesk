import { Children, forwardRef, useImperativeHandle, useLayoutEffect, useRef, type ComponentProps } from 'react'

import { registerComposerDock } from './composer-toast-offset'

import { CrossIcon } from '@/components/Icons'
import styles from './composer.module.css'
import { cn } from '@/lib/utils'

/**
 * The reading-column inset that keeps the composer aligned with the
 * transcript — or, `floating`, the fade and top clearance the one pane whose
 * composer sits over scrolling content (rather than in flow below it) needs
 * above the whole dock, bars strip included.
 * `floating="bare"` keeps that top clearance without a fade, for cards that
 * float over content which must remain visible around and between them.
 *
 * Each mounted dock reports its visible window clearance to the shared toast
 * registry, including room and side-by-side composers. The app-level toaster
 * can then clear docks outside its own subtree; hidden panes reserve nothing.
 *
 * `edge="page"` is for a box that runs along the page's own edges, not a
 * scrolling column's: several chats' shared one.
 *
 * The two are mutually exclusive rather than additive: `floating` wraps the
 * outer dock (`Conversation.tsx`, around its bars strip and its composer
 * together), the default wraps the composer shell alone one level inside it
 * (here, and directly in `TeamRoomPane.tsx`) — and either giving the outer
 * wrapper the inner's own `px`/`pb` too, or the inner wrapper a second fade,
 * would double an inset the other side already pays.
 */
const ComposerDock = forwardRef<HTMLDivElement, ComponentProps<'div'> & { floating?: boolean | 'bare'; edge?: 'column' | 'page' }>(
  ({ className, floating = false, edge = 'column', ...props }, ref) => {
    const dock = useRef<HTMLDivElement>(null)
    useImperativeHandle(ref, () => dock.current!, [])
    useLayoutEffect(() => registerComposerDock(dock.current!), [])
    return <div
      ref={dock}
      data-slot="composer-dock"
      className={cn(
        'shrink-0',
        floating
          ? 'pt-(--hd-space-4)'
          : `${edge === 'page' ? 'relative px-(--hd-page-gutter)' : 'px-[calc(var(--hd-space-6)+var(--hd-scrollbar-width,8px))]'} pb-(--hd-space-5)`,
        floating === 'bare' && styles.shared,
        /* The fade spends only the dock's own top inset: everything the dock
           holds (the jobs strip, the queue, the composer) stands on solid
           ground. Fading over a quarter of the dock let a transcript row
           scrolled beneath show through the jobs strip's caption. */
        floating === true && 'bg-[linear-gradient(to_bottom,transparent,var(--hd-background,var(--hd-card))_var(--hd-space-4))]',
        className,
      )}
      {...props}
    />
  },
)
ComposerDock.displayName = 'ComposerDock'

/**
 * The box you type into, wherever you are typing.
 *
 * This is the shell `components/Composer.tsx` draws — a rounded layer-1 surface
 * with a hairline, a shadow that deepens on focus, the text on top and the
 * controls beneath. It matters because the composer stopped belonging to one
 * screen: the same box serves a private thread with one agent and a room with
 * five, and the moment those are two components they start to differ in the
 * small ways nobody notices until they are side by side. Which is exactly what
 * happened — the room's box had a *lighter* edge, a *shallower* shadow, tighter
 * text padding, an accent ring on focus the real one has never had, and a
 * rectangular Send where the conversation has a round accent coin.
 *
 * So every value here is copied from `components/Composer.module.css`, and
 * `composer.parity.test.ts` reads that file and fails if it moves without this
 * one. Two files, one shape, and the drift is caught rather than noticed.
 *
 * First-run drafts keep the text well mounted and enabled. The folder is a
 * toolbar control on the same centre line, not another row above the text;
 * choosing it cannot change the shell's height. Sending without a folder
 * waits for the shared picker, and cancellation preserves the draft.
 *
 * Presentation only, deliberately. It holds no draft, no queue, no attachments.
 * The app's Composer is the thing that knows about those and belongs inside
 * this; a screen that only needs somewhere to type — a mock, a preview, a room
 * whose transport is a channel rather than a turn — uses the shell alone.
 *
 * The focus treatment is `focus-within` on the shell rather than a ring on the
 * textarea, because the composer is one object to the reader: pressing the
 * attach button has not left the box. And it deepens the shadow rather than
 * lighting an accent ring — the box says it has your keystrokes; it is not
 * asking for attention.
 *
 * `reading` shares the positioned, centered session composer width with non-session threads.
 *
 * `resting` keeps everything it holds mounted: the field is the same one, and
 * the toolbar keeps its width and its place, out of sight but for its coin.
 */
const ComposerShell = ({ className, reading = false, inline = false, resting = false, facts, carries, children, ref, ...props }: React.ComponentProps<'div'> & {
  reading?: boolean; inline?: boolean
  /** Nobody writes in it: one line, its words, its facts and one coin (`useComposerRest`). */
  resting?: boolean
  /** What a message from here will do, said on the resting line. */
  facts?: React.ReactNode
  /** What it carries besides words, such as a name it goes to: it is taller for it once it is open. */
  carries?: string | undefined
}) => {
  const shell = useRef<HTMLDivElement>(null)
  useImperativeHandle(ref, () => shell.current!, [])
  // The chat over it reaches down to the resting line, and keeps the air it opens into: as much as it is taller then.
  useLayoutEffect(() => {
    const box = resting ? shell.current : null
    const frame = box?.closest<HTMLElement>('[data-shared-composer], [data-slot="conversation-shell"]') ?? box?.closest('[data-slot="composer-dock"]')?.parentElement
    if (!box || !frame) return
    let width = -1
    // What was just sent may still give the field its height; the stylesheet has one for an empty one.
    box.querySelector<HTMLElement>('[data-slot="composer-text"]')?.style.removeProperty('height')
    const measure = (): void => {
      if (box.offsetWidth === width) return
      width = box.offsetWidth
      const rest = box.offsetHeight
      box.removeAttribute('data-resting')
      const open = box.offsetHeight
      box.setAttribute('data-resting', '')
      if (open > 0) frame.style.setProperty('--box-air', `${Math.max(0, open - rest)}px`)
    }
    frame.setAttribute('data-box-rests', '')
    measure()
    const size = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    size?.observe(box)
    return () => { size?.disconnect(); frame.removeAttribute('data-box-rests'); frame.style.removeProperty('--box-air') }
  }, [resting, carries])
  // The facts stand between the words and the coin, for the Tab key as for the eye: the toolbar is the last part.
  const parts = Children.toArray(children)
  return <div
    ref={shell}
    data-slot="composer"
    {...(resting ? { 'data-resting': '' } : {})}
    className={cn(
      'flex flex-col rounded-(--hd-composer-radius) bg-(--hd-card)',
      'shadow-(--hd-composer-shell-shadow) ring-1 ring-(--hd-border-emphasis) ring-inset',
      'data-[dropping]:shadow-(--hd-shadow-raised) data-[dropping]:ring-2 data-[dropping]:ring-(--hd-primary)',
      // The focused shadow carries `--hd-composer-ring` ahead of it, exactly as
      // the module does. Under Desk that token is `none` and this is one
      // shadow; under Studio it is the app's focus ring, and without it here
      // the two composers announced focus differently in the same interface —
      // one of them one keystroke from the other.
      'transition-shadow focus-within:shadow-[var(--hd-composer-ring,0_0_0_0_transparent),var(--hd-composer-shell-shadow-focus)]',
      'focus-within:ring-(--hd-border-heavy)',
      reading && styles.reading,
      inline && 'flex-row items-end [&>[data-slot=composer-text]]:min-h-0 [&>[data-slot=composer-text]]:min-w-0 [&>[data-slot=composer-text]]:flex-1 [&>[data-slot=composer-text]]:border-y-(length:--hd-space-3) [&>[data-slot=composer-tools]]:items-center [&>[data-slot=composer-tools]]:py-2',
      styles.shell,
      className,
    )}
    {...props}
  >
    {parts.slice(0, -1)}
    {resting && facts}
    {parts.at(-1)}
  </div>
}

/**
 * The facts on a resting line: what a message from here will do, quietly, each
 * whole or not at all. It is the way to change them by key too: a press opens
 * the box.
 */
const ComposerFacts = (props: Omit<React.ComponentProps<'button'>, 'type' | 'className'>) =>
  <button type="button" data-slot="composer-facts" className={styles.facts} {...props} />

/**
 * The text.
 *
 * `field-sizing-content` grows the box with what is in it — the browser's own
 * answer, and the reason there is no resize observer here. `rows` sets the
 * floor. Bare of chrome because the shell wears it.
 *
 * All of a visible line, always. The room above and below the text is a
 * transparent border rather than padding: padding scrolls with the text, so a
 * long message was cut through a line at both edges. The ceiling holds whole
 * lines, and a scroll that stops part way through one comes to rest on it.
 *
 * `focus-visible:outline-none` and not merely `outline-none`: `app.css` is
 * bundled last and carries a global `:focus-visible { outline: 2px solid }`,
 * which beats a plain `outline-none` on specificity and drew a bright accent
 * rectangle around the text well while the shell was already saying, quietly,
 * that it had the keystrokes. Two focus indications, one of them wrong. The
 * module the app's own composer uses spells the same rule out for the same
 * reason.
 */
const restOnALine = (box: HTMLTextAreaElement) => {
  const line = parseFloat(getComputedStyle(box).lineHeight)
  // The end is already a whole line, and jsdom has no line to measure.
  if (!line || box.scrollTop >= box.scrollHeight - box.clientHeight - 0.5) return
  const rest = Math.round(box.scrollTop / line) * line
  if (Math.abs(rest - box.scrollTop) >= 0.5) box.scrollTop = rest
}

const ComposerText = ({ className, rows = 1, onScrollEnd, ...props }: React.ComponentProps<'textarea'>) => (
  <textarea
    data-slot="composer-text"
    data-composer-text=""
    rows={rows}
    onScrollEnd={(event) => {
      restOnALine(event.currentTarget)
      onScrollEnd?.(event)
    }}
    className={cn(
      'field-sizing-content max-h-(--hd-composer-max) min-h-(--hd-composer-min) w-full resize-none border-x-0 border-t-(length:--hd-space-4) border-b-(length:--hd-space-1-5) border-transparent bg-transparent px-4 py-0 text-base leading-(--hd-composer-line) outline-none focus-visible:outline-none placeholder:text-(--hd-muted-foreground)',
      className,
    )}
    {...props}
  />
)

/**
 * The row under the text: what this message will be, and how to send it.
 *
 * Left is context the message carries — which agent, which model, what is
 * attached. Right is the act. That order is not decorative: the reader sets up
 * on the left and commits on the right, and a send button that drifts left of a
 * model picker gets pressed before the model is chosen.
 */
const ComposerTools = ({ className, ref, ...props }: React.ComponentProps<'div'> & { 'data-composer-layout'?: 'draft' | 'live' }) => {
  const wrapped = Boolean(props['data-composer-layout'])
  const toolbar = useRef<HTMLDivElement>(null)
  useImperativeHandle(ref, () => toolbar.current!, [wrapped])
  useLayoutEffect(() => {
    const tools = toolbar.current!
    let releaseCorner: (() => void) | undefined
    const enter = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || releaseCorner) return
      const corner = tools.querySelector<HTMLElement>(':scope > [data-composer-track="send"]')
      if (!corner) return

      // Pin the width before actions can disappear. Observe further growth
      // even when the pointer stays still.
      let widest = 0
      const holdWidth = () => {
        const width = corner.getBoundingClientRect().width
        if (width <= widest) return
        widest = width
        corner.style.minWidth = `${width}px`
      }
      holdWidth()
      const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(holdWidth)
      resize?.observe(corner)
      releaseCorner = () => {
        resize?.disconnect()
        corner.style.removeProperty('min-width')
      }
    }
    const leave = (event?: PointerEvent) => {
      if (event?.pointerType === 'touch') return
      releaseCorner?.()
      releaseCorner = undefined
    }
    // Native boundary events follow the toolbar's DOM, including when
    // the pointer leaves for a menu or tooltip rendered in a portal.
    tools.addEventListener('pointerenter', enter)
    tools.addEventListener('pointerleave', leave)
    return () => {
      leave()
      tools.removeEventListener('pointerenter', enter)
      tools.removeEventListener('pointerleave', leave)
    }
  }, [wrapped])
  const tools = <div
    ref={toolbar}
    data-slot="composer-tools"
    data-surface=""
    className={cn(styles.tools, 'flex min-w-0 items-center gap-1 pt-1 pr-2 pb-2 pl-2.5', className)}
    {...props}
  />
  return wrapped ? <div className={styles.toolbarWidth}>{tools}</div> : tools
}

/**
 * Send.
 *
 * The round ink coin the conversation's composer has always had — accent
 * until the token layer split ink from brand, and ink now, with every other
 * filled control. The room used a rectangular button with the word on it,
 * which is a different act to the eye — and the two boxes sit one keystroke
 * apart.
 *
 * `data-when="later"` is the second weight, and it turned out the channel needs
 * it after all. It was skipped here on the reasoning that a channel has no
 * turns — but its *receivers* do: a post to a member who is mid-turn is held
 * by the host and delivered when that turn ends, which is the same fact the
 * conversation's coin has always drawn. So the tint is the module's tint,
 * value for value, down to the 78% edge that keeps a tinted glyph legible in
 * both themes.
 */
const ComposerSend = ({ className, ...props }: React.ComponentProps<'button'>) => (
  <button
    type="button"
    data-slot="composer-send"
    className={cn(
      /* Resting is the ink, with every other filled control — and the glyph is
         the solid's own foreground, not `text-white`: in the dark theme the
         coin is near-white and a white arrow is not there.

         The queued weight below stays mixed from the **accent**, and that is
         a decision rather than an oversight. Three states have to be told
         apart at 28px: `nothing` is a flat grey plate, `later` is queued, and
         `now` is ink. Mixing `later` from the ink at 22% lands on a light
         grey — which is what `nothing` already is, and what a disabled
         control looks like everywhere else in the app. Worse, the coin that
         `later` appears *beside* is Stop, which is ink-filled: two greys of
         one hue, side by side, is the exact arrangement the Stop comment in
         Composer.module.css was written to prevent. A different hue is what
         makes "this will go when the turn ends" read as a state rather than
         as an unavailable button. */
      'inline-grid size-(--hd-composer-send-size) shrink-0 place-items-center rounded-full bg-(--hd-solid) text-(--hd-solid-foreground)',
      'transition-[background,transform] hover:bg-(--hd-solid-hover) active:scale-90',
      'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-(--hd-solid)',
      'data-[when=later]:bg-[color-mix(in_srgb,var(--hd-accent)_22%,transparent)]',
      'data-[when=later]:text-[color-mix(in_srgb,var(--hd-accent)_74%,var(--hd-foreground))]',
      'data-[when=later]:shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--hd-accent)_78%,transparent)]',
      'data-[when=later]:hover:bg-[color-mix(in_srgb,var(--hd-accent)_32%,transparent)]',
      '[&_svg]:size-4',
      className,
    )}
    {...props}
  />
)

/** The gap that pushes the send side to the right. One per row. */
const ComposerGap = ({ className, ...props }: React.ComponentProps<'div'>) => (
  <div data-slot="composer-gap" aria-hidden className={cn('min-w-0 flex-1', className)} {...props} />
)

/**
 * A thing the message will carry, shown above the text.
 *
 * An addressed agent, an attached file, a quoted turn. Removable, and it says
 * so with a real button rather than a hover-only ✕ — a chip whose removal is
 * invisible until the pointer arrives is a chip a keyboard cannot get rid of.
 */
const ComposerChip = ({
  className,
  onRemove,
  removeLabel = 'Remove',
  tone = 'neutral',
  children,
  ...props
}: React.ComponentProps<'span'> & {
  onRemove?: () => void
  removeLabel?: string
  tone?: 'neutral' | 'brand'
}) => (
  <span
    data-slot="composer-chip"
    data-tone={tone}
    className={cn(
      'inline-flex h-(--hd-chip-h) min-w-0 max-w-full items-center gap-1 [&>svg]:shrink-0 rounded-full bg-(--hd-muted) pl-2 text-xs',
      tone === 'brand' && 'bg-(--hd-accent-dim) text-(--hd-primary-ink)',
      onRemove ? 'pr-0.5' : 'pr-2',
      className,
    )}
    {...props}
  >
    {children}
    {onRemove && (
      <button
        type="button"
        onClick={onRemove}
        aria-label={removeLabel}
        className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-(--hd-muted-foreground) hover:bg-(--hd-hover) hover:text-(--hd-foreground) [&_svg]:size-3"
      >
        <CrossIcon />
      </button>
    )}
  </span>
)

/** The whole composer becomes the drop target while an image is over it. */
const ComposerDropHint = ({ className, ...props }: React.ComponentProps<'div'>) => (
  <div
    data-slot="composer-drop-hint"
    aria-hidden="true"
    className={cn(
      'pointer-events-none absolute inset-0 z-6 flex items-center justify-center gap-2 rounded-[inherit]',
      'bg-(--hd-accent-dim) text-base font-medium text-(--hd-primary-ink)',
      className,
    )}
    {...props}
  />
)

/** `flush` lines the row up with the content around it, outside a message box. */
const ComposerChips = ({ className, flush, ...props }: React.ComponentProps<'div'> & { flush?: boolean }) => (
  <div
    data-slot="composer-chips"
    className={cn('flex flex-wrap items-center gap-1.5 pt-2.5', !flush && 'px-3', className)}
    {...props}
  />
)

export {
  ComposerDock,
  ComposerFacts,
  ComposerShell,
  ComposerText,
  ComposerTools,
  ComposerGap,
  ComposerSend,
  ComposerChip,
  ComposerChips,
  ComposerDropHint,
}
