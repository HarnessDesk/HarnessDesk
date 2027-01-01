import { createContext, type HTMLAttributes, type ReactNode } from 'react'

import { PaneColumn } from './PaneColumn'
import styles from './Page.module.css'

/** What a page holds decides its measure: words, a table, or a surface of its own. */
export type PageWidth = 'reading' | 'settings' | 'wide' | 'canvas'

/** The measure of the page around a part, for the bar that heads it (`PageName`). */
export const PageMeasure = createContext<PageWidth | undefined>(undefined)

/**
 * A page's column — the one way a page sets its width and its margins.
 * It tells the bar over it which measure it took, so the page's name stands
 * over the page's first words at every measure (`PageName`).
 *
 * A screen says what kind of page it is and passes its blocks; it does not
 * write a max-width, a padding or an outer margin of its own. `reading` is the
 * app's reading measure (`--hd-column`), centred: a conversation or a round's
 * findings. `settings` gives descriptions and their controls a wider column.
 * `wide` is for tables and card grids (`--hd-page-wide`),
 * centred. `canvas` fills the width and keeps `PaneColumn`'s dense canvas
 * inset (`--hd-space-2`) on all four edges. A canvas may name a `measure` for
 * its page blocks: the canvas keeps its frame inset while those blocks use the
 * chosen centred page measure. A dense canvas with topInset="page" replaces
 * its smaller top inset with the page's top content inset while keeping the
 * same full-width canvas frame.
 * Reading and wide pages keep the reading inset (`--hd-page-gutter`) at their
 * sides and foot, and start 16px under the bar that names them (`--page-top`):
 * no page draws a head of its own. A surface that brings its own geometry — a
 * terminal, a diff, a graph — bleeds instead of taking a page.
 *
 * Blocks inside sit one stack gap (`--hd-page-stack`) apart; a `Section` brings
 * its own larger step. A Team's Findings drew its
 * facts against the sidebar, a button across the window and a switch in the
 * middle of it because nothing told the page what width it was.
 */
export const Page = ({ width, measure, align = 'center', gutter = 'page', fill = false, scroll = false, topInset, children, ...props }: Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'style'> & {
  readonly width: PageWidth
  /** A centred block measure inside a full-width canvas page. */
  readonly measure?: 'reading' | 'wide'
  /** `start` keeps the page's first words at the gutter in a window wider than its measure: one of several views under a name that stands still. */
  readonly align?: 'center' | 'start'
  /** `none` lets an enclosing frame own the inset while this pattern owns its stack and measure. */
  readonly gutter?: 'page' | 'none'
  /** Fill the destination body's height so a page empty state can centre in its remaining space. */
  readonly fill?: boolean
  /** The page is its own scroll box, for when it sits in a body that clips rather than scrolls. */
  readonly scroll?: boolean
  /** A canvas can keep the page inset; a compact board starts on the 16px stack. */
  readonly topInset?: 'page' | 'compact'
  readonly children: ReactNode
}) => {
  const attributes = { 'data-slot': 'page', 'data-width': width, 'data-gutter': gutter, ...(align === 'start' ? { 'data-align': 'start' } : {}), ...(measure ? { 'data-measure': measure } : {}), ...(fill ? { 'data-fill': '' } : {}), ...(topInset ? { 'data-top-inset': topInset } : {}), className: styles.page, ...props }
  const content = measure ? <div data-page-measure={measure} className={styles.measure}>{children}</div> : children
  const page = gutter === 'none' ? <div {...attributes}>{content}</div> : <PaneColumn {...(width === 'canvas' ? { inset: 'canvas' as const } : { inset: 'reading' as const, page: true })}
    style={{ paddingInlineEnd: `calc(${width === 'canvas' ? 'var(--hd-space-2)' : 'var(--hd-page-gutter)'} - var(--page-scrollbar, 0px))`, ...(topInset ? { paddingTop: 'var(--hd-space-4)' } : {}) }} {...attributes}>{content}</PaneColumn>
  return <PageMeasure.Provider value={measure ?? width}>{scroll ? <div data-slot="page-scroll" className={styles.scroll}>{page}</div> : page}</PageMeasure.Provider>
}


/** Content blocks share a page's stack; fact cards and captions use the smaller named steps. */
export const PageStack = ({ spacing = 'page', children, ...props }: Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'style'> & {
  readonly spacing?: 'page' | 'compact' | 'caption'
  readonly children: ReactNode
}) => <div data-slot="page-stack" data-spacing={spacing} {...props} className={`flex min-w-0 flex-col *:my-0 ${spacing === 'compact' ? 'gap-(--hd-space-3)' : spacing === 'caption' ? 'gap-(--hd-space-1-5)' : 'gap-(--hd-page-stack)'}`}>{children}</div>

/**
 * A detail's reading body and its fact column (`--hd-page-aside`) become one column when the page itself is
 * narrower than 56rem — measured on the page, not the window, so a sidebar and a docked terminal that leave the
 * page narrow in a wide window fold it too, instead of leaving the body a sliver beside the aside (a review once
 * read its code in a 185px column).
 * `stuck` is for an aside the reader navigates by — a file list beside a long diff: it stays in view while the
 * body scrolls (taller than the scrolling box under the bar, it scrolls on its own), and when the columns fold it leads rather than trails.
 * Its height also gives back the toast clearance the scroll owner loses while a result toast shows (#2561).
 */
export const PageColumns = ({ children, aside, asideProps, stuck = false, ...props }: Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'style'> & {
  readonly children: ReactNode
  readonly aside: ReactNode
  readonly asideProps?: Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'style'> & { 'data-slot'?: string }
  readonly stuck?: boolean
}) => <div data-slot="page-columns-frame" className="@container min-w-0">
  <div data-slot="page-columns" {...props} className="grid min-w-0 grid-cols-1 items-start gap-(--hd-space-4) @4xl:grid-cols-[minmax(0,1fr)_var(--hd-page-aside)]">
    {children}
    {stuck
      ? <div data-slot="page-aside" className="min-w-0 @max-4xl:order-first @4xl:sticky @4xl:top-(--hd-space-4) @4xl:max-h-[calc(100dvh-var(--hd-bar-h)-var(--hd-space-8)-var(--hd-toast-clearance))] @4xl:overflow-y-auto"><PageStack spacing="compact" {...asideProps}>{aside}</PageStack></div>
      : <PageStack spacing="compact" {...asideProps}>{aside}</PageStack>}
  </div>
</div>
