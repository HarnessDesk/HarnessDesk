import { Button } from '../ui/button'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { createElement, forwardRef } from 'react'

import { CrossIcon } from '../../components/Icons'
import { beginResize, endResize, markDragging } from '../../lib/resizing'
import { cn } from '../../lib/utils'
import railStyles from './DockPanel.module.css'
import { ResizeHandle } from '../ui/resize-handle'
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs'

/**
 * The furniture a docked panel wears, wherever it is docked.
 *
 * One component for the right panel, the bottom panel and the sidebar's lower
 * stack, because those three differ in exactly two ways — which edge they sit
 * against, and whether their size is a width or a height — and neither is a
 * reason for three implementations. Before this the app had a tab strip in
 * `Details`, a second one in the terminal dock, and a third in the browser
 * pane; each learned separately about close buttons, overflow and the active
 * state, and they never agreed about padding.
 *
 * The vocabulary is the one every IDE settled on, and it is worth being
 * explicit about which parts are load-bearing:
 *
 *   A tab per view.        Not a dropdown. The point of a second thing docked
 *                          in a panel is knowing it is there; a hidden tab is
 *                          a panel the reader has forgotten they left open.
 *                          Past what fits, the strip scrolls.
 *   Actions are the        Zoom, collapse and close act on the *panel*, not on
 *   panel's, not the       what is inside it. A view drawing its own expand
 *   view's.                button is a view that knows where it lives, which
 *                          is the coupling this whole system exists to remove.
 *   Collapsed keeps its    Collapsing hides the body and keeps the strip, so
 *   strip.                 the way back is where the way in was. Closing is
 *                          the other verb and takes the tab with it.
 *
 * Presentation and input only. Nothing here holds a size, an active id, or an
 * opinion about what may be docked where — those are `state/workbench.ts`'s,
 * and this draws what it is handed.
 */

export type PanelEdge = 'left' | 'right' | 'top' | 'bottom'

/** The grounded canvas the split tree and docks share. */
export const WorkbenchCanvas = forwardRef<HTMLDivElement, React.ComponentProps<'div'>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} data-slot="workbench-canvas" className={cn('bg-(--hd-background)', className)} {...props} />
  ),
)
WorkbenchCanvas.displayName = 'WorkbenchCanvas'

/** The navigation plate down the workbench's side. */
export const WorkbenchRail = forwardRef<HTMLElement, React.ComponentProps<'nav'> & { readonly as?: 'div' | 'nav'; readonly cards?: boolean; readonly sheet?: boolean; readonly stacked?: boolean }>(
  ({ as = 'div', cards = false, sheet = false, stacked = false, className, ...props }, ref) => createElement(as, {
    ref,
    'data-slot': 'workbench-rail',
    className: cn(cards && railStyles.activity, cards && !sheet && (stacked ? RULE.top : 'border-s border-(--hd-border)'), cards ? 'bg-(--hd-background) outline-none [&_[data-slot=tool-scroll]]:bg-transparent' : 'bg-(--hd-sidebar) outline-none data-[floating]:shadow-(--hd-shadow-lg)',
      sheet && 'rounded-(--hd-radius-matted) border border-(--hd-border) shadow-(--hd-shadow-raised)', className),
    ...props,
  }),
)
WorkbenchRail.displayName = 'WorkbenchRail'

/**
 * A navigation rail's two stretches: the short column of places at its head,
 * and the long list that scrolls under it.
 *
 * One part for both rails the app has — the workbench's sidebar and the
 * rail down the side of a full window (Settings, the dashboard, Agents). Both
 * hold their rows on a gutter, close the head with a short step before the
 * list's first label, keep a hair of air under that label, and leave a longer
 * step after the last row so it can be scrolled clear of what sits below.
 *
 * `density` is the one way they differ, and it is the rail's own density, the
 * word the window rail already carries as `data-hd-density`: `compact` is the
 * sidebar, whose rows stand on the rail's gutter (`--hd-rail-inset`) so their
 * ink lines up with the column's own top row; `comfortable` is the window rail, whose
 * rows carry a second line and take a wider gutter and longer steps.
 *
 * `corner` puts the head below the band the native window buttons sit in,
 * for a rail that owns the window's top-left corner with no bar of its own.
 * `ruled` is for a head that sits directly under a bar's rule — a pane's
 * own rail, under the pane's header — and opens with the same short step it
 * closes with, so its first row's ground never meets the line.
 */
export const RailSection = forwardRef<
  HTMLDivElement,
  React.ComponentProps<'div'> & {
    stretch: 'head' | 'list'
    density?: 'compact' | 'comfortable'
    corner?: boolean
    ruled?: boolean
    as?: 'div' | 'nav'
  }
>(({ stretch, density = 'compact', corner = false, ruled = false, as = 'div', className, ...props }, ref) => {
  const Component = as
  const compact = density === 'compact'
  return (
    <Component
      ref={ref}
      data-slot="rail-section"
      data-stretch={stretch}
      data-density={density}
      {...(stretch === 'head' && ruled ? { 'data-ruled': '' } : {})}
      className={cn(
        compact ? 'px-(--hd-rail-inset)' : 'px-3',
        stretch === 'head' && corner && 'pt-(--hd-titlebar-height)',
        stretch === 'head' && ruled && !corner && (compact ? 'pt-(--hd-space-1)' : 'pt-2'),
        stretch === 'head' && (compact ? 'pb-(--hd-space-1)' : 'pb-2'),
        stretch === 'list' && (compact ? 'pt-(--hd-space-0-5)' : 'pt-1.5'),
        stretch === 'list' && 'pb-3',
        className,
      )}
      {...props}
    />
  )
})
RailSection.displayName = 'RailSection'

/** The dim between a floating rail and the workbench it covers. */
export const WorkbenchScrim = ({ className, ...props }: React.ComponentProps<'div'>) => (
  <div data-slot="workbench-scrim" className={cn('bg-(--hd-scrim)', className)} {...props} />
)

/** A view's grounded plate inside the split tree. */
export const PaneSurface = ({
  as = 'div',
  className,
  ...props
}: React.ComponentProps<'div'> & { as?: 'div' | 'section' }) => {
  const Component = as
  return <Component data-slot="pane-surface" className={cn('bg-(--hd-background)', className)} {...props} />
}

/** The narrow landing band that makes an otherwise empty dock reachable. */
export const DockDropEdge = ({
  area,
  className,
  ...props
}: React.ComponentProps<'div'> & { area: 'right' | 'bottom' }) => (
  <div
    data-slot="dock-drop-edge"
    data-area={area}
    className={cn(
      'relative shrink-0 self-stretch data-[area=right]:w-45 data-[area=bottom]:h-30',
      className,
    )}
    {...props}
  />
)

/** The one highlighted landing target under a dragged panel tab. */
export const DockDropTarget = ({
  active = false,
  label,
  className,
  ...props
}: React.ComponentProps<'div'> & { active?: boolean; label: ReactNode }) => (
  <div
    data-slot="dock-drop-target"
    {...(active ? { 'data-over': '' } : {})}
    className={cn(
      'group/drop absolute inset-0 grid place-items-center rounded-(--hd-radius) border-2 border-dashed border-transparent',
      'transition-[background,border-color] data-[over]:border-(--hd-accent) data-[over]:bg-(--hd-accent-dim)',
      className,
    )}
    {...props}
  >
    <span
      data-slot="dock-drop-label"
      className="pointer-events-none rounded-(--hd-radius-sm) bg-(--hd-accent) px-2 py-1 text-xs font-medium text-(--hd-accent-foreground) opacity-0 group-data-[over]/drop:opacity-100"
    >
      {label}
    </span>
  </div>
)

/**
 * Which side the panel's dividing rule is drawn on. `edge` names that side —
 * the right panel's rule is on its left, the bottom panel's is on its top —
 * because the rule is the seam with whatever the panel is beside.
 */
const RULE: Record<PanelEdge, string> = {
  left: 'border-l border-(--hd-border)',
  right: 'border-r border-(--hd-border)',
  top: 'border-t border-(--hd-border)',
  bottom: 'border-b border-(--hd-border)',
}

const PAINTED_RULE: Record<PanelEdge, string> = {
  left: 'after:inset-y-0 after:left-0 after:w-(--hd-border-width)',
  right: 'after:inset-y-0 after:right-0 after:w-(--hd-border-width)',
  top: 'after:inset-x-0 after:top-0 after:h-(--hd-border-width)',
  bottom: 'after:inset-x-0 after:bottom-0 after:h-(--hd-border-width)',
}

/**
 * The frame: a column with its own ground and an optional edge rule.
 *
 * One component for the right panel, the bottom panel and the sidebar's lower
 * stack, because those three differ in exactly two ways — which edge they sit
 * against, and whether their size is a width or a height — and neither is a
 * reason for three implementations.
 */
export const DockPanel = ({
  edge,
  collapsed,
  paintedRule = false,
  rule = true,
  floating = false,
  className,
  ...props
}: React.ComponentProps<'section'> & { edge: PanelEdge; collapsed?: boolean; paintedRule?: boolean; rule?: boolean; floating?: boolean }) => (
  <section
    data-slot="dock-panel"
    data-edge={edge}
    {...(collapsed ? { 'data-collapsed': '' } : {})}
    className={cn(
      'flex min-h-0 min-w-0 flex-col overflow-hidden bg-(--hd-card)',
      floating && '[box-shadow:var(--hd-shadow-lg)]',
      rule && (paintedRule ? cn('relative after:absolute after:pointer-events-none after:bg-(--hd-border)', PAINTED_RULE[edge]) : RULE[edge]),
      className,
    )}
    {...props}
  />
)

/**
 * The strip: tabs on the left, the panel's own controls on the right.
 *
 * The controls act on the *panel*, never on what is inside it. A view drawing
 * its own expand button is a view that knows where it lives, which is the
 * coupling the whole panel system exists to remove.
 */
export const DockPanelBar = ({ className, contentInset, heading, actions, children, ...props }: React.ComponentProps<'header'> & { contentInset?: 'tool' | 'canvas'; heading?: ReactNode; actions?: ReactNode }) => (
  <header
    data-slot="dock-panel-bar"
    className={cn(
      /* The window's top row, shared with the conversation's header and every
         tool's — see `--hd-topbar-h`. A strip 14px shorter than the header
         beside it put a step in the one horizontal line the eye follows
         across the window. */
      // A plain view title shares the inspector search's leading glyph inset.
      'flex h-(--hd-bar-h) shrink-0 items-center gap-1 border-b border-(--hd-border)',
      'pr-(--hd-bar-pad)', /* desk: 8 → 12, every bar's edge (FRAME.bar.pad) */
      contentInset === undefined && '[&>[data-slot=text]]:ml-1.5', /* a plain title keeps its 18 */
      /* And a top row is a handle for the window, like every other one: the
         conversation's header, a tool's, the sidebar's title bar. This strip
         was the only chrome in the app that was not, so a room or a board in
         the middle drew a full-width bar under the traffic lights that could
         not be dragged — the window moved from the conversation header below
         it and from nowhere else. The tabs and the verbs opt back out; see
         `hd-no-drag` in `app.css`. */
      'hd-drag',
      /* A strip can be the row under the macOS window buttons — a panel zoomed
         to fill the window, a board in the middle with the sidebar away — so
         its left padding is the greater of its own and whatever room the shell
         says this box owes them. See `--titlebar-inset` in `app.css`. */
      /* A strip over panel cards names their text: the rail's pad, the
         card's border and its row edge (desk: 12 → 21, the cards' ink). */
      contentInset === 'tool'
        ? 'pl-[max(calc(var(--hd-panel-pad)+var(--hd-border-width)+var(--hd-inset-row)),var(--titlebar-inset,0px))]'
        : contentInset === 'canvas' ? 'pl-[max(var(--hd-inset-dense),var(--titlebar-inset,0px))]' : 'pl-[max(var(--hd-bar-pad),var(--titlebar-inset,0px))]',
      className,
    )}
    {...props}
  >{heading !== undefined && <span className="min-w-0 flex-1 truncate text-sm font-medium">{heading}</span>}{children}{actions && <div className="hd-no-drag flex shrink-0 items-center gap-1">{actions}</div>}</header>
)

/**
 * Keeps the tab a panel is actually showing inside the strip.
 *
 * "Past what fits, the strip scrolls" is only half a promise: the browser
 * scrolls a *newly mounted* tab into view and never touches the strip again,
 * so bringing an existing tab forward — from the View menu, from the palette,
 * from a neighbour closing — switched the body and left the strip where it
 * was. With six tabs in a 460px panel that means every tab on screen reads
 * unselected while the panel shows a seventh, and the way back to it is a
 * horizontal scrollbar that is not drawn.
 *
 * `scrollLeft` rather than `scrollIntoView`: the latter is free to scroll every
 * scrollable ancestor, and the ancestors here are the panel body and the
 * window.
 */
const useTabInView = (value: string | null): RefObject<HTMLDivElement | null> => {
  const list = useRef<HTMLDivElement>(null)

  const show = useCallback(() => {
    const box = list.current
    /* `aria-selected`, read off the live DOM rather than off Base UI's docs —
       this build spells the *styling* hook `data-active`, and a selector that
       guesses wrong here fails silently and permanently. */
    const tab = box?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
    if (!box || !tab) return
    const strip = box.getBoundingClientRect()
    const at = tab.getBoundingClientRect()
    /* Round-trip through the rects rather than `offsetLeft`, so a tab inside
       the draggable span each one is wrapped in is still measured against the
       strip it has to fit in. */
    if (at.left < strip.left) box.scrollLeft += at.left - strip.left
    else if (at.right > strip.right) box.scrollLeft += at.right - strip.right
  }, [])

  useLayoutEffect(show, [show, value])

  /* And when the panel is narrowed, which walks the same tab off the edge
     without the active one ever changing. */
  useEffect(() => {
    const box = list.current
    if (!box || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(show)
    observer.observe(box)
    return () => observer.disconnect()
  }, [show])

  return list
}

/**
 * The tabs.
 *
 * Base UI's tabs underneath, so the roving focus, the arrow keys and the
 * `aria-controls` wiring are the platform's rather than three hand-rolled
 * copies. `variant="line"` with the indicator suppressed: the strip already
 * sits on a rule, and a second line under the active tab is one line too many
 * at this height.
 */
export const DockPanelTabs = ({
  value,
  onValueChange,
  className,
  children,
  label,
}: {
  value: string | null
  onValueChange: (next: string) => void
  className?: string
  children: ReactNode
  label: string
}) => {
  const list = useTabInView(value)
  return (
  <Tabs
    value={value ?? ''}
    onValueChange={(next) => onValueChange(String(next))}
    className="min-w-0 flex-1 gap-0"
  >
    <TabsList
      ref={list}
      variant="line"
      data-slot="dock-panel-tabs"
      aria-label={label}
      /*
       * The height goes on the list, not on the tab.
       *
       * `TabsTrigger` carries `group-data-[orientation=horizontal]/tabs:h-[calc(100%-1px)]`
       * — a variant-prefixed height, which `tailwind-merge` will not dedupe
       * against a plain `h-…` on the trigger, so setting one there silently
       * loses. The tab fills the list; the list is what has a height. Three
       * attempts at a taller tab went nowhere before this was read.
       */
      className={cn('h-(--hd-control-h) w-full justify-start gap-0.5 overflow-x-auto', className)}
    >
      {children}
    </TabsList>
  </Tabs>
  )
}

/**
 * One tab, and the ✕ welded to it rather than inside it.
 *
 * A button inside a button is invalid markup and browsers resolve it by
 * dropping one of them — usually the one that was wanted. So the close control
 * is a sibling pulled back over the tab's own padding: it looks attached, it is
 * separately reachable by keyboard, and the tab's own click never has to guess
 * which of the two it was meant for.
 *
 * Every tab says its name, truncated rather than hidden. The Details column
 * this replaces showed the name only for the active tab, and that was right
 * for a 360px column carrying four fixed tabs — but a panel can be the width
 * of the window, and a row of anonymous glyphs in nine hundred pixels is a
 * puzzle, not a saving.
 */
export const DockPanelTab = ({
  value,
  icon,
  onClose,
  label,
  live,
  closeOnHover = false,
  unsaved,
  className,
  ...props
}: Omit<React.ComponentProps<typeof TabsTrigger>, 'children'> & {
  value: string
  icon?: ReactNode
  label: string
  onClose?: () => void
  /**
   * The view has something going on — a task still running. The tab wears a
   * small dot after its name, so a panel that is collapsed or showing another
   * tab still says there is something in here to look at.
   */
  live?: boolean
  /** Keep the close control hidden on the active tab until hover or keyboard focus. */
  closeOnHover?: boolean
  /** Document edits occupy the same trailing slot as the hover close control. */
  unsaved?: boolean
}) => (
  /* Out of the strip's drag region, and the *tab* rather than the tab list:
     the list is `w-full`, so no-dragging it would hand the whole strip back
     and leave the window with no handle at all. Past the last tab the strip
     is empty space and stays a handle, which is where a person grabs a window
     anyway. A tab is also the thing you drag to another dock — HTML5 drag and
     drop does not survive inside an app-region drag rect. */
  <span className="group/tab hd-no-drag flex shrink-0 items-center">
    <TabsTrigger
      data-slot="dock-panel-tab"
      value={value}
      title={live ? `${label} — something is still running` : label}
      aria-label={live ? `${label}, something is still running` : label}
      {...(live ? { 'data-live': '' } : {})}
      className={cn(
        /* One glyph size across this row. The tab's mark, its ✕ and the
           panel's verbs beside them were 16, 12 and 13 — three sizes in one
           strip, which reads as a wobble rather than as three things. The
           mark's size is passed by the caller, because `Icons` sets a width
           attribute that a utility class was not beating. */
        /*
         * The app's one tab height — 26px, which is what `ToolPanes .tab` uses
         * for the browser's own strip, because a 14px label needs a 21px line.
         * A status chip stays 22: it carries 12px text and is not a tab.
         *
         * The variant prefix is not decoration. `TabsTrigger` sets
         * `group-data-[orientation=horizontal]/tabs:h-[calc(100%-1px)]`, and
         * `tailwind-merge` only dedupes two classes that carry the *same*
         * variant — so a plain `h-…` here loses silently, which it did three
         * times before this was read rather than guessed at.
         */
        // The tab's mark precedes words on the inspector search's text column.
        'peer/tab group-data-[orientation=horizontal]/tabs:h-(--hd-control-h) flex-none gap-3 px-2 text-(--hd-text-sm)',
        'text-(--hd-secondary-foreground) hover:bg-(--hd-hover)',
        /*
         * A document tab, not a section tab: the active one is a filled pill,
         * the way the browser's own strip and the terminal's have always drawn
         * theirs. An underline is for switching between views *of one thing*;
         * these tabs switch between different things, and the browser sitting
         * directly underneath with pills of its own made the mismatch plain.
         *
         * Both the fill and the suppressed underline carry the base's own
         * variant prefix, because `tailwind-merge` only dedupes classes whose
         * variants match — without it the library's
         * `group-data-[variant=line]/tabs-list:data-active:after:opacity-100`
         * wins and the underline comes back.
         */
        'group-data-[variant=line]/tabs-list:data-active:bg-(--hd-selected)',
        'data-active:font-medium data-active:text-(--hd-foreground)',
        'group-data-[variant=line]/tabs-list:data-active:after:opacity-0',
        '[&_svg]:shrink-0',
        onClose && 'pr-5',
        className,
      )}
      {...props}
    >
      {icon}
      <span className="max-w-40 truncate">{label}</span>
      {live && (
        <span
          aria-hidden
          data-slot="dock-panel-tab-live"
          className="size-1.5 shrink-0 rounded-full bg-(--hd-success)"
        />
      )}
    </TabsTrigger>
    {onClose && (
      <Button variant="ghost" size="sm"
        type="button"
        aria-label={`Close ${label}`}
        title={`Close ${label}`}
        /* The click stops here. It used to bubble to the tab list, which read
           it as "select this tab" and activated the very view being undocked —
           a close that first brought forward what it was closing. */
        onClick={(event) => {
          event.stopPropagation()
          onClose()
        }}
        /*
         * A press on the ✕ must never become a drag, and `mousedown` is the
         * only place that can stop one.
         *
         * The caller wraps every tab in a `draggable` span so it can be pulled
         * to another dock, and a gesture beginning on a non-draggable
         * descendant takes the nearest draggable *ancestor* as its source node.
         * Two earlier attempts here were both dead code, and both looked
         * verified:
         *
         *   `onDragStart` on this button — `dragstart` is fired AT the source
         *   node, so a descendant is never on its path and the handler cannot
         *   run. "Proved" by dispatching a synthetic `dragstart` at the button.
         *
         *   `event.target.closest(…)` on the wrapper — `event.target` there IS
         *   the wrapper, and `closest` walks *up*, so it can never find a
         *   descendant. "Proved" by a probe that overwrote `event.target`.
         *
         * Preventing the default action of `mousedown` is what actually stops
         * the browser starting a drag from this point, and it leaves `click`
         * alone: a click is synthesised from the press/release pair regardless.
         * It also drops focus-on-press, which is why the ✕ still reveals itself
         * on `focus-visible` for anyone reaching it by keyboard.
         */
        data-slot={unsaved !== undefined ? "file-tab-trailing" : "dock-panel-tab-close"}
        draggable={false}
        onMouseDown={(event) => {
          event.preventDefault()
        }}
        /*
         * Revealed by its own tab, not by the panel. `group/tab` was declared
         * on the trigger and never read by anything; the reveal hung off
         * `group/panel`, so pointing anywhere in the panel lit up every tab's
         * ✕ at once and pointing at a tab in a panel you were not over lit
         * none. By default the active tab keeps its ✕ shown; `closeOnHover`
         * opts into the quieter hover-and-focus reveal used by shell tabs.
         *
         * `group-hover/panel` is gone rather than kept as a wider reveal: with
         * it here the paragraph above was a description of what the code did
         * not do, since one pointer anywhere in the panel still lit every ✕.
         */
        /*
         * `relative` is load-bearing, and its absence is the whole bug.
         *
         * The ✕ is pulled back over the tab's own right padding with `-ml-5`,
         * and `TabsTrigger` is `position: relative` (it needs to be — the
         * underline is an `::after` on it). A positioned element paints above
         * a static one whatever the DOM order, so the trigger covered all 16px
         * of this button and `elementFromPoint` at its centre returned the tab.
         * It was painted, focusable and keyboard-operable, and no pointer could
         * ever reach it: the ✕ did nothing when clicked. Positioning it puts it
         * back on top, where being the later sibling wins.
         */
        className={cn(
          'relative -ml-5 inline-flex size-4 items-center justify-center rounded-(--hd-radius-sm) text-(--hd-muted-foreground) opacity-0 hover:bg-(--hd-hover) hover:text-(--hd-foreground) focus-visible:opacity-100 group-hover/tab:opacity-100 [&_svg]:size-3.5',
          !closeOnHover && 'peer-data-active/tab:opacity-100',
          unsaved !== undefined && 'ml-[calc(-1*var(--hd-icon-target-sm))] size-(--hd-icon-target-sm)',
          unsaved && 'opacity-100',
          unsaved !== undefined && 'group-focus-within/tab:opacity-100',
        )}
      >
        {unsaved !== undefined ? <>
          {unsaved && <span data-slot="file-tab-unsaved" aria-hidden className="absolute size-1.5 rounded-full bg-(--hd-foreground) group-hover/tab:opacity-0 group-focus-within/tab:opacity-0" />}
          <CrossIcon className="opacity-0 group-hover/tab:opacity-100 group-focus-within/tab:opacity-100" />
        </> : <CrossIcon />}
      </Button>
    )}
  </span>
)

/** Where the panel's own verbs sit: move, expand, collapse. */
export const DockPanelActions = ({ className, ...props }: React.ComponentProps<'div'>) => (
  <div
    data-slot="dock-panel-actions"
    /* Out of the strip's drag region. A drag region eats the press: the window
       slides and the button fires only when the pointer happened not to move,
       which reads as a control that works every other time. */
    className={cn('hd-no-drag flex shrink-0 items-center gap-0.5', className)}
    {...props}
  />
)

/**
 * The box the mounted views are drawn into.
 *
 * Every one of them stays mounted and the ones not on screen are hidden rather
 * than unmounted — a diff's scroll position, a shell's screen and a page's
 * history all survive a change of tab that way.
 */
export const DockPanelBody = ({ className, decision = false, ...props }: React.ComponentProps<'div'> & { decision?: boolean }) => (
  <div
    data-slot="dock-panel-body"
    className={cn('flex min-h-0 min-w-0 flex-col', decision
      ? 'max-h-(--hd-composer-notices-max-height) shrink-0 overflow-y-auto'
      : 'flex-1 overflow-hidden', className)}
    {...props}
  />
)

/**
 * The seam between two areas, in pixels.
 *
 * `ResizeHandle` speaks fractions, because that is what a split between two
 * documents is. A dock is not that: it holds rows and lines, and 12% of a
 * 3440px display is a different panel than 12% of a laptop. So the size stays
 * in pixels and the handle is driven through a normalised value — one
 * component, two ways of measuring, and the keyboard, the ARIA values and the
 * grip come along for free.
 *
 * The drag is measured as a delta from where the pointer went down rather than
 * against the frame's box. A delta needs no parent rectangle, so a seam can be
 * dropped anywhere in a layout without also being told what it is inside — and
 * it stays correct while the thing it is resizing is what is moving. It also
 * means the seam never jumps out from under the pointer at the moment you take
 * hold of it: you keep the pixel you grabbed, wherever in the hit area it was.
 *
 * Nothing here is React state. The live size goes out through `onResize` on
 * every frame, and where it lands — `AreaSeam`, in the workbench — that is a
 * custom property written straight to the DOM. `onCommit` is handed the value
 * the gesture ended on, read back from a ref rather than from the `size` prop:
 * a caller that does not re-render mid-drag has been passing this component
 * the *committed* size all along, and committing that put the panel straight
 * back where it started.
 */
export const PanelSeam = ({
  orientation,
  size,
  min,
  max,
  /** +1 when dragging toward the end grows the panel, -1 when it shrinks it. */
  direction,
  onResize,
  onCommit,
  onCancel,
  label,
  className,
  ...props
}: Omit<React.ComponentProps<'div'>, 'onChange'> & {
  orientation: 'vertical' | 'horizontal'
  size: number
  min: number
  max: number
  direction: 1 | -1
  onResize: (next: number) => void
  onCommit?: (next: number) => void
  /**
   * The gesture was abandoned — cancelled, or the seam went away under the
   * pointer. Whoever is painting the live size has to put it back.
   *
   * `onCommit` cannot stand in for this. A caller that drags a CSS property
   * rather than React state has drawn a size nothing else knows about, and on
   * a cancel there is no commit to overwrite it: without this the panel keeps
   * whatever width the abandoned drag last reached, while the store still says
   * the old one.
   */
  onCancel?: () => void
  label: string
}) => {
  const from = useRef<{ readonly at: number; readonly size: number } | null>(null)
  const clamp = useCallback((next: number) => Math.min(max, Math.max(min, next)), [min, max])
  const span = max - min

  /** Where the gesture is now — the number `onCommit` will be handed. */
  const live = useRef(size)

  const captured = useRef<{ readonly node: HTMLDivElement; readonly pointer: number } | null>(null)

  const push = useCallback(
    (next: number) => {
      live.current = next
      onResize(next)
    },
    [onResize],
  )

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (captured.current !== null) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      captured.current = { node: event.currentTarget, pointer: event.pointerId }
      markDragging(event.currentTarget, true)
      beginResize(orientation)
      live.current = clamp(size)
      from.current = { at: orientation === 'vertical' ? event.clientX : event.clientY, size: clamp(size) }
    },
    [orientation, size, clamp],
  )

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const start = from.current
      if (!start || captured.current?.pointer !== event.pointerId) return
      const now = orientation === 'vertical' ? event.clientX : event.clientY
      push(clamp(start.size + (now - start.at) * direction))
    },
    [orientation, direction, clamp, push],
  )

  /**
   * The end of a gesture, however it ended, and only once.
   *
   * The guard is the whole point. `stop` is now reached from four directions —
   * pointer up, pointer cancel, `lostpointercapture`, and the seam unmounting
   * under the pointer — and two of those fire for the *same* gesture:
   * releasing the capture ourselves raises `lostpointercapture` a moment
   * later. Without the early return that second call would hand back a
   * suppression this drag never took, unbalancing the window's resize flag for
   * whatever drag came next.
   */
  const stop = useCallback(
    (commit: boolean) => {
      if (from.current === null) return
      from.current = null
      // Released explicitly rather than left to the browser's own cleanup: a
      // capture that outlives the drag is a handle that keeps eating pointer
      // events, and "it works because the platform tidies up" is a thing that
      // stops being true.
      const held = captured.current
      if (held?.node.hasPointerCapture(held.pointer)) held.node.releasePointerCapture(held.pointer)
      markDragging(held?.node, false)
      captured.current = null
      endResize()
      if (commit) onCommit?.(clamp(live.current))
      else onCancel?.()
    },
    [onCommit, onCancel, clamp],
  )

  /*
   * A seam can be taken off the screen mid-drag — a pane closed by a shortcut,
   * a panel zoomed, a view moved to another edge. The pointer events that
   * would have ended the gesture go to an element that no longer exists, so
   * the teardown has to be owed to the unmount as well. Without this the
   * window keeps `data-hd-resizing` for the rest of the session: no
   * transitions anywhere, a cursor stuck on `col-resize`, nothing selectable,
   * and every `<iframe>` and `<webview>` inert.
   */
  const onUnmount = useRef(stop)
  onUnmount.current = stop
  useEffect(() => () => onUnmount.current(false), [])

  return (
    <ResizeHandle
      data-slot="panel-seam"
      appearance="line"
      orientation={orientation}
      label={label}
      /* Normalised, so the handle's arrows, Home/End and screen-reader values
         all work in the same units it already understands. */
      value={span === 0 ? 0 : (size - min) / span}
      min={0}
      max={1}
      onChange={(ratio) => push(clamp(min + ratio * span))}
      /* The keyboard's own commit. Without it an arrow key moved the preview
         and nothing else — the nudge was drawn and then forgotten, so a panel
         resized from the keyboard snapped back at the next render. */
      onCommit={() => onCommit?.(clamp(live.current))}
      /* `direction` says which way the panel grows, and the keyboard has to
         agree with the screen: on the right and bottom panels a larger size
         moves the seam *toward* the start, so ArrowRight there would have
         walked the seam left. The handle flips its own mapping instead of
         each caller second-guessing the arrow keys. */
      invert={direction === -1}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={event => { if (captured.current?.pointer === event.pointerId) stop(true) }}
      onPointerCancel={event => { if (captured.current?.pointer === event.pointerId) stop(false) }}
      /* Capture can end without either of those: the browser drops it when the
         captured node is removed, and some inputs surrender it on their own.
         That path used to leave the drag running forever. */
      onLostPointerCapture={event => { if (captured.current?.pointer === event.pointerId) stop(true) }}
      className={cn(
        'z-10 transition-colors',
        orientation === 'vertical' ? 'w-px cursor-col-resize' : 'h-px cursor-row-resize',
        /* The visible line is a hair; the hit area is a finger. Without the
           pseudo-element a 1px seam is a target nobody can hit twice. */
        'after:absolute after:content-[""]',
        orientation === 'vertical' ? 'after:inset-y-0 after:-inset-x-1' : 'after:inset-x-0 after:-inset-y-1',
        className,
      )}
      {...props}
    />
  )
}

/** Fixed shell regions retain native guest/grid geometry while out of the row. */
export const FixedPanelFrame = ({ open, edge, style, className, heading, actions, children, ...props }: React.ComponentProps<'div'> & { open: boolean; edge: 'right' | 'bottom'; heading?: ReactNode; actions?: ReactNode }) => <div
  {...(open ? {} : { 'data-hidden': '', inert: true })}
  className={cn('flex flex-col data-[hidden]:absolute data-[hidden]:inset-y-0 data-[hidden]:right-0 data-[hidden]:invisible data-[hidden]:pointer-events-none data-[hidden]:overflow-hidden', edge === 'bottom' && 'data-[hidden]:left-0', className)}
  style={{ ...(edge === 'bottom' ? { height: open ? '100%' : 'var(--frame-bottom-retained)' } : {}), ...style }} {...props}>
    {heading !== undefined && <DockPanelBar contentInset="canvas" data-work-pane-header heading={heading} actions={actions} />}{children}
  </div>

/** The retained frame's containing block, shared by standing and floating modes. */
export const FixedPanelRow = ({ className, ...props }: React.ComponentProps<'div'>) => <div className={cn('relative', className)} {...props} />

/**
 * `subject` names what the body shows, under the panel's bar: a row on the
 * bar's own inset, closed by the app's hairline so a scrolled body below is
 * cut at a rule rather than under the words. A bare line here started against
 * the divider and read as part of the transcript (2026-12-15). Its parts
 * wrap as words do; a status or an alert in it takes a line of its own.
 */
export const FixedPanelBody = ({ className, heading, actions, subject, children, ...props }: React.ComponentProps<'div'> & { heading?: ReactNode; actions?: ReactNode; subject?: ReactNode }) => <div
  className={cn('flex min-h-0 min-w-0 flex-1 flex-col', className)} {...props}>
  {heading !== undefined && <DockPanelBar contentInset="canvas" data-shell-main-header heading={heading} actions={actions} />}
  {subject !== undefined && <div data-slot="fixed-panel-subject"
    className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-(--hd-space-2) gap-y-(--hd-space-1) border-b border-(--hd-border) py-(--hd-space-2) pl-(--hd-inset-dense) pr-(--hd-bar-pad) text-sm [overflow-wrap:anywhere] [&>[role=alert]]:basis-full [&>[role=status]]:basis-full">{subject}</div>}
  {children}
  </div>
/** Plugin sections join Details' flow; hidden native layers keep their existing boxes. */
export const FixedToolLayer = ({ section, className, ...props }: React.ComponentProps<'div'> & { section?: boolean }) => <div
  className={cn(section ? 'flex min-h-0 min-w-0 flex-col' : className)} {...props} />
