import { PageTitle } from './PageOptions'
import { forwardRef, useEffect, useState, type ComponentProps, type RefCallback, type RefObject, type ReactNode } from 'react'

/**
 * The inline and bottom inset a scrolling pane's own reading column keeps —
 * lined up with whatever gutter its own scrollbar reserves, and clear of a
 * floating composer where one sits over it.
 *
 * A prose `page` takes the reading inset above and below its content too;
 * a message stream keeps its smaller vertical air.
 *
 * Four screens each drew a version of this by hand. Two of them were never
 * two shapes: the transcript's own scroll box (`Conversation.tsx`) and the
 * room's own stream (`TeamRoomPane.tsx`) are the same role — a reading
 * column in a pane — and both already ask their own scroll box to reserve
 * the gutter physically (`scrollbar-gutter: stable both-edges`), so `reading`
 * is a flat `var(--hd-space-6)`: the browser adds the gutter back, and adding
 * it again in this padding double-counted it, narrowing the transcript 16px
 * against the composer under it below the column's own cap (#1016 review).
 *
 * The other two remain distinct, each for a stated reason:
 * - `bars`: the strip above the transcript's composer is not itself a scroll
 *   box, so nothing gives it the gutter for free — it adds the scrollbar's
 *   own width back explicitly, the one place that math is still correct.
 * - `jobs`: a background-jobs strip nested inside `bars`, at its own smaller
 *   scale (`var(--hd-space-3)`), not the reading column's edge at all.
 *
 * `rail` is the sidebar's own indent (`--hd-rail-inset`, a token this file
 * owns rather than a class string a screen composes around it). `canvas`
 * keeps the frame's dense inset on all four sides for uncapped pages.
 *
 * `clearComposer` is `reading`'s alone: only a floating composer needs its
 * measured height cleared. A tile under a shared floating composer supplies
 * `--shared-composer-h` in addition to its own dock's measurement; its local
 * bars sit above that shared dock. The room's Chat composer remains in flow.
 */

type ReadingInset = 'reading'
type StaticInset = 'bars' | 'docked' | 'jobs' | 'rail' | 'canvas'
export type PaneColumnInset = ReadingInset | StaticInset

/** Each inset's own inline (left/right) padding. Never a screen's prop — the
 *  point of naming the shape is that no caller spells out a pixel value. */
const dockGutter = 'calc(var(--hd-space-6) + var(--hd-scrollbar-width, 8px))'
const INLINE: Record<PaneColumnInset, string> = {
  reading: 'var(--hd-space-6)',
  bars: dockGutter,
  docked: dockGutter,
  jobs: 'var(--hd-space-3)',
  rail: 'var(--hd-rail-inset)',
  canvas: 'var(--hd-space-2)',
}

/** Each inset's own static top-and-bottom padding — `0` unless named here.
 *  `reading`'s own static value is the room's: a flat breath, top and
 *  bottom. The transcript's own scroll box never takes this branch — it
 *  always sets `clearComposer`, which computes its own vertical pair. */
const VERTICAL: Partial<Record<PaneColumnInset, string>> = {
  reading: 'var(--hd-space-2)',
  docked: 'var(--hd-space-2)',
  canvas: 'var(--hd-space-2)',
}

/** What a floating composer covers at the column's foot: its height, a shared dock's, and a breath. */
const CLEAR_COMPOSER = 'calc(var(--composer-h, 150px) + var(--shared-composer-h, 0px) + 16px)'

type PaneColumnCommonProps = Omit<ComponentProps<'div'>, 'inset'>

export type PaneColumnProps =
  | (PaneColumnCommonProps & {
      inset: ReadingInset
      /**
       * The transcript's own composer floats over the column rather than
       * sitting in flow below it, so the column's bottom must clear its
       * measured height (`--composer-h`, set by `useComposerHeightVar`
       * below) plus a notice banner's own inset above (`--hd-notice-inset`).
       * Absent (the room's own stream), the column keeps `reading`'s flat
       * vertical air instead.
       */
      clearComposer?: boolean
      /** A prose page keeps the reading gutter on all four edges. */
      page?: boolean
      /** The scroll box around it keeps a scrollbar's strip at the end only, so
       *  the end inset gives that much back and both edges stay the page's. */
      besideScrollbar?: boolean
    })
  | (PaneColumnCommonProps & {
      inset: StaticInset
      /** Meaningless off `reading`: nothing else floats a composer over it. */
      clearComposer?: never
      page?: never
      besideScrollbar?: never
    })

/** `data-slot`/`data-inset` are for a test or a screen's own CSS to read, the
 *  same convention the rest of `design/patterns` stamps. A prose `page`
 *  keeps the full reading inset above and below its content; `Page` may set
 *  `--page-top` to start a page that opens with its title at the top. */
export const PaneColumn = forwardRef<HTMLDivElement, PaneColumnProps>(
  ({ inset, clearComposer = false, page = false, besideScrollbar = false, style, ...props }, ref) => (
    <div
      ref={ref}
      data-slot="pane-column"
      data-inset={inset}
      style={{
        padding: clearComposer
          ? `calc(8px + var(--hd-notice-inset, 0px)) ${INLINE[inset]} ${CLEAR_COMPOSER}`
          : page ? `var(--page-top, ${INLINE.reading}) ${INLINE[inset]} ${INLINE.reading}` : `${VERTICAL[inset] ?? '0'} ${INLINE[inset]}`,
        // Scrolling a turn into view stops above the floating composer, not behind it.
        ...(clearComposer ? { scrollPaddingBottom: CLEAR_COMPOSER } : {}),
        ...(besideScrollbar ? { paddingInlineEnd: `calc(${INLINE.reading} - var(--hd-scrollbar-width, 8px))` } : {}),
        ...style,
      }}
      {...props}
    />
  ),
)
PaneColumn.displayName = 'PaneColumn'

/** Tabs under a pane's top bar keep the reading gutter and a small vertical
 * step. Tabs yield and scroll; their current view and action stay beside them.
 *
 * With a `title` the pane gives its h1 the full measure. Tabs and actions
 * share the next row when they fit and wrap independently when they don't.
 * The head declares the page inset: its h1 stands on the pane's gutter while
 * the cards under it keep their own inner column. */
export const PaneTabsRow = ({ children, controls, title }: { readonly children: ReactNode; readonly controls?: ReactNode; readonly title?: ReactNode }) => {
  const actions = controls != null && <div className="ms-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">{controls}</div>
  return title != null
    ? <PaneColumn inset="reading" className="flex shrink-0 flex-col gap-2" data-pane-tabs-row="" data-pane-head="" data-content-inset="page">
      <PageTitle title={title} />
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="min-w-0 max-w-full">{children}</div>
        {actions}
      </div>
    </PaneColumn>
    : <PaneColumn inset="reading" className="flex shrink-0 items-start gap-2" data-pane-tabs-row="">
      <div className="min-w-0">{children}</div>
      {actions}
    </PaneColumn>
}

/**
 * The transcript's composer floats over its own scrolling column, so the
 * column's bottom inset has to know how tall the composer currently is —
 * a value only the browser can measure, not a screen can guess.
 *
 * Owned here rather than in the screen: `root` is the ancestor both the
 * measured dock and the column needing its height sit under (`--composer-h`
 * is a CSS custom property, visible to descendants of whichever element
 * carries it, not to a sibling), and `dock` is the element to measure —
 * typically the strip holding the bars and the composer together. A screen
 * wires the two refs to its own markup; the observing and the `setProperty`
 * call are this hook's alone. Observe the border box so padding and border
 * changes update the same full height that offsetHeight measures. The callback
 * ref follows conditional docks: release the previous observer when the dock
 * leaves, clear the root clearance, then measure and observe the new element when it mounts.
 */
export const useComposerHeightVar = (root: RefObject<HTMLElement | null>): RefCallback<HTMLDivElement> => {
  const [dockElement, setDock] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    const rootElement = root.current
    if (!dockElement || !rootElement) return
    const apply = (): void => rootElement.style.setProperty('--composer-h', `${dockElement.offsetHeight}px`)
    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(dockElement, { box: 'border-box' })
    return () => { observer.disconnect(); rootElement.style.removeProperty('--composer-h') }
  }, [dockElement, root])
  return setDock
}

/** A notice in the transcript or composer follows the same capped reading measure. */
export const ReadingMeasure = ({ style, ...props }: ComponentProps<'div'>) => <div
  data-slot="reading-measure"
  style={{ width: '100%', maxWidth: 'var(--hd-column)', marginInline: 'auto', ...style }}
  {...props}
/>
