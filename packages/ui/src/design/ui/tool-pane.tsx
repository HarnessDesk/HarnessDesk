import * as React from 'react'

import { CrossIcon } from '@/components/Icons'
import { cn } from '@/lib/utils'

import { sortableItemClass } from './sortable-list'
import { Text } from '../patterns/Settings'
import { TabsList, TabsTrigger } from './tabs'

/**
 * The frame every tool wears.
 *
 * A terminal, a browser, an editor, a repository, a file tree — each has its
 * own body and each needs the same three things around it: a mark saying which
 * tool this is, a line saying what it is pointed at, and the controls that act
 * on the whole pane. Building that frame once is what stops the browser pane's
 * reload button sitting 2px from where the terminal's clear button sits.
 *
 * The subtitle is the pane's *subject* and is nearly always earned: a terminal
 * without its working directory, a browser without its URL, an editor without
 * its path — each is a pane you cannot trust, because you cannot tell what it
 * is showing. This is the exception the second-line rule allows for: a fact
 * that varies, which the title cannot carry.
 *
 * It is set in the code face because that subject is nearly always a *machine
 * string* — a path, a URL, a branch — and those want the figure widths and the
 * unambiguous l/1/O of a mono. `subtitleFace="text"` is for the panes whose
 * subject is a sentence instead: the board's subject is a tally of its own
 * columns, and a tally in a code face reads as a filename that failed to
 * resolve. Two faces and no more; a third would be a pane deciding its own
 * typography.
 *
 * `bleed` is for a body that must reach the frame's edge — a viewport, a
 * terminal, a video. Padding inside a pane whose content has its own ground
 * draws a border nobody asked for.
 * `contentInset="board"` aligns the header with board-card text.
 * `contentInset="page"` aligns it with a reading PaneColumn while keeping
 * the native window corner clear.
 * `contentInset="reading-table"` aligns it with the first cell text inside
 * a framed table in a reading PaneColumn (reading gutter plus table edge).
 *
 * `ground="page"` is a pane that is one tab of a page: it stands on the page's
 * own ground, so moving between the tabs never changes the paper.
 */

const ToolPane = ({
  className,
  variant = 'default',
  ground = 'pane',
  ...props
}: React.ComponentProps<'section'> & { variant?: 'default' | 'integrated'; ground?: 'pane' | 'page' }) => (
  <section
    data-slot="tool-pane"
    data-variant={variant}
    className={cn(
      'flex min-h-0 flex-col overflow-hidden',
      ground === 'page' ? 'bg-(--hd-background)' : 'bg-(--hd-card)',
      variant === 'default' && 'rounded-(--hd-plate-radius) border border-(--hd-border)',
      variant === 'integrated' && 'size-full rounded-none border-0',
      className,
    )}
    {...props}
  />
)

const ToolPaneHeader = ({
  className,
  icon,
  title,
  lead,
  subtitle,
  subtitleFace = 'code',
  actions,
  corner = false,
  variant = 'default',
  hint,
  contentInset,
  ...props
}: Omit<React.ComponentProps<'header'>, 'title'> & {
  icon?: React.ReactNode
  title: React.ReactNode
  /** Interactive content that replaces the title while the accessible name remains on the header. */
  lead?: React.ReactNode
  subtitle?: React.ReactNode
  /** `code` for a path, a URL, a branch; `text` for a sentence. */
  subtitleFace?: 'code' | 'text'
  actions?: React.ReactNode
  /** Leave room for the native window controls when this pane owns the corner. */
  corner?: boolean
  variant?: 'default' | 'window'
  /** Align the title with board text, a reading page, receipt content, or a framed table. */
  contentInset?: 'board' | 'page' | 'reading' | 'reading-table'
  hint?: string
}) => (
  <header
    data-slot="tool-pane-header"
    data-variant={variant}
    data-content-inset={contentInset}
    title={hint}
    {...(corner ? { 'data-corner': '' } : {})}
    className={cn(
      /* A bar, at the height every other bar in the window stands at. It used
         to reach one by adding its padding to whatever the tallest control in
         it happened to be, which put it at 45 — one off the bar above it, and
         one off the bar in the panel beside it, which was 47 by the same
         arithmetic. */
      'flex shrink-0 items-center gap-(--hd-bar-gap) border-b border-(--hd-border)',
      'h-(--hd-bar-h)',
      /* A default header names a dense canvas and starts with it; its controls keep the bar's 12. */
      variant === 'default' && 'pl-(--hd-inset-dense) pr-(--hd-bar-pad)',
      variant === 'window' && 'pr-3 pl-4',
      corner && 'pl-[max(var(--hd-space-4),var(--titlebar-inset,0px))]',
      contentInset === 'page' && 'pl-[max(var(--hd-space-6),var(--titlebar-inset,0px))]',
      contentInset === 'reading' && 'pl-[calc(var(--hd-space-6)+var(--hd-table-edge)+var(--hd-border-width))]',
      contentInset === 'board' && (icon != null
        ? 'pl-[calc(2*var(--hd-inset-dense)+var(--hd-inset-card)+2*var(--hd-border-width)-var(--hd-space-4)-var(--hd-bar-gap))]'
        : 'pl-[calc(2*var(--hd-inset-dense)+var(--hd-inset-card)+2*var(--hd-border-width))]'),
      contentInset === 'reading-table' && (icon != null
        ? 'pl-[calc(var(--hd-space-6)+var(--hd-table-edge)-var(--hd-space-4)-var(--hd-bar-gap))] pr-(--hd-space-6)'
        : 'pl-[calc(var(--hd-space-6)+var(--hd-table-edge))] pr-(--hd-space-6)'),
      className,
    )}
    {...props}
  >
    {icon != null && (
      <span aria-hidden className="shrink-0 text-(--hd-muted-foreground) [&_svg]:size-4">
        {icon}
      </span>
    )}
    {lead != null ? (
      <div className="flex min-w-0 flex-1 items-center">{lead}</div>
    ) : (
    <div className="flex min-w-0 flex-1 items-baseline gap-2">
      {/* The title truncates rather than holding its width. `shrink-0` here
          meant that a pane narrow enough — a board inside a room's right half,
          a tool in a three-way split — painted its title straight over its own
          actions, because the flex parent it overflowed was already at zero.
          An ellipsis is a title you can still read the start of. */}
      <span className={cn('min-w-0 truncate font-medium', variant === 'window' ? 'text-base' : 'text-sm')}>{title}</span>
      {subtitle != null && (
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-xs text-(--hd-muted-foreground)',
            subtitleFace === 'code' && 'text-left font-(family-name:--hd-font-code) [direction:rtl]',
          )}
        >
          {subtitle}
        </span>
      )}
    </div>
    )}
    {actions != null && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
  </header>
)

const ToolPaneBody = ({
  className,
  bleed,
  inset = 'dense',
  ...props
}: React.ComponentProps<'div'> & {
  bleed?: boolean
  /** `dense`: the canvas gutter; `page`: the reading gutter; `tool`: panel cards on the column ground. */
  inset?: 'dense' | 'page' | 'tool'
}) => (
  <div
    data-slot="tool-pane-body"
    {...(bleed ? { 'data-bleed': '' } : {})}
    data-inset={inset}
    className={cn('min-h-0 flex flex-col flex-1 overflow-auto', inset === 'tool' ? 'gap-(--hd-panel-card-gap) bg-(--hd-background)' : 'gap-(--hd-card-gap)', bleed ? 'p-0' : inset === 'tool' ? 'p-(--hd-panel-pad)' : inset === 'page' ? 'p-(--hd-page-gutter)' : 'p-(--hd-inset-dense)', className)}
    {...props}
  />
)

/** A divider between controls for the tool and controls for its panel. */
const ToolPaneHeaderDivider = () => (
  <span
    data-slot="tool-pane-header-divider"
    aria-hidden
    className="mx-0.5 h-3.5 w-px shrink-0 self-center bg-(--hd-border-strong)"
  />
)

/**
 * A bar of the tool's own controls under its header.
 *
 * `tools` is the one whose controls are the tool's verbs and filters rather
 * than a single field — a repository's actions, its history's scope and
 * search, the head of the commit it has open. It stands at the same 36px as
 * `find`, and it is a floor rather than a height (the 32px switcher with 1px above and below and the border still fits it): a pane narrower than its
 * controls wraps them onto a second line, and the bar grows with them instead
 * of cutting the last one off. A bar whose one line must never break — a head
 * whose title ellipsises instead — says `flex-nowrap`. A bar that is a set of
 * controls says so with `role="toolbar"`, the one role a bar may take.
 */
const ToolPaneBar = ({
  as = 'div',
  variant,
  className,
  ...props
}: Omit<React.ComponentProps<'div'>, 'role'> & {
  as?: 'div' | 'form'
  variant: 'terminal' | 'address' | 'address-slim' | 'find' | 'annotate' | 'tools'
  role?: 'toolbar'
}) => {
  const height =
    variant === 'terminal'
      ? 'h-(--hd-control-h)'
      : variant === 'address-slim'
        ? 'h-(--hd-control-h)'
        : variant === 'address'
        ? 'h-10'
        : variant === 'tools' || variant === 'annotate'
          ? 'min-h-9 flex-wrap gap-y-1 py-px'
          : 'h-9'
  return React.createElement(as, {
    ...props,
    'data-slot': 'tool-pane-bar',
    'data-variant': variant,
    className: cn(
      'flex shrink-0 items-center',
      height,
      variant === 'annotate' && 'absolute inset-x-0 bottom-0 z-(--hd-z-sticky) border-t border-(--hd-border) bg-(--hd-card) [&>[data-annotation-hint]]:hidden @[36rem]/browser:[&>[data-annotation-hint]]:block',
      variant === 'terminal'
        ? 'gap-2 pr-2 pl-[max(var(--hd-space-2-5),var(--titlebar-inset,0px))] text-sm text-(--hd-secondary-foreground) select-none'
        : 'gap-1 border-b border-(--hd-border) bg-(--hd-card) px-2',
      className,
    ),
  })
}

const ToolPaneNotice = ({
  tone = 'neutral',
  placement = 'top',
  className,
  children,
  ...props
}: Omit<React.ComponentProps<'div'>, 'role'> & {
  tone?: 'neutral' | 'warning' | 'danger'
  placement?: 'top' | 'bottom'
}) => (
  <div
    data-slot="tool-pane-notice"
    data-placement={placement}
    className={cn(
      'flex shrink-0 items-center gap-2.5 bg-(--hd-muted) px-3 py-2 text-base leading-(--hd-line) text-(--hd-secondary-foreground)',
      placement === 'top' ? 'border-b border-(--hd-border)' : 'border-t border-(--hd-border)',
      tone === 'warning' && 'bg-(--hd-warning-dim) text-(--hd-warning-ink)',
      tone === 'danger' && 'bg-(--hd-danger-dim) text-(--hd-danger)',
      className,
    )}
    {...props}
  >
    {children}
  </div>
)

const ToolPaneMessage = ({
  as = 'p',
  className,
  children,
  ...props
}: Omit<React.ComponentProps<'p'>, 'role'> & { as?: 'p' | 'div' }) => (
  React.createElement(as, {
    ...props,
    'data-slot': 'tool-pane-message',
    className: cn('m-0 p-4 text-base leading-(--hd-line) text-(--hd-muted-foreground)', className),
  }, children)
)

const ToolPaneEmptyState = ({
  icon,
  title,
  description,
  children,
  over = false,
}: {
  icon?: React.ReactNode
  title: React.ReactNode
  description?: React.ReactNode
  children?: React.ReactNode
  over?: boolean
}) => (
  <div
    data-slot="tool-pane-empty"
    {...(over ? { 'data-over': '' } : {})}
    className={cn(
      'flex max-w-full flex-1 flex-col items-center justify-center gap-3 bg-(--hd-card) p-6 text-center',
      over && 'absolute inset-0',
    )}
  >
    {icon != null && <span className="inline-grid place-items-center text-(--hd-border-emphasis)">{icon}</span>}
    <Text role="prose" ink="secondary">{title}</Text>
    {description != null && <Text as="p" role="muted" ink="muted" className="m-0 max-w-[40ch]">{description}</Text>}
    {children}
  </div>
)

/**
 * Where a tool shows a page that is not ours — a site in the browser, a file's
 * rendered preview. It fills the body; `framed` is for a page shown at a
 * device's size instead, set on the muted ground a device frame stands on so
 * its edge reads as the device's and not the pane's.
 */
const ToolPaneStage = ({
  className,
  framed = false,
  inset = false,
  ...props
}: React.ComponentProps<'div'> & { framed?: boolean; inset?: boolean }) => (
  <div
    data-slot="tool-pane-stage"
    {...(framed ? { 'data-framed': '' } : {})}
    className={cn('flex min-h-0 flex-1', framed && 'items-center justify-center overflow-hidden bg-(--hd-muted)', inset && 'p-(--hd-inset-dense)', className)}
    {...props}
  />
)

/**
 * The guest itself: a web view or a captured image. A capture retains its
 * proportions and fits within the stage.
 *
 * Its ground is the one a web page assumes when it paints none of its own —
 * white, whatever the app's theme (`--hd-external-canvas`) — because a page
 * with no background of its own set in dark ink on the app's dark card is a
 * page nobody can read. `framed` gives it the device's corner and hairline,
 * and holds it at the size the caller sets: a flex item that may shrink was
 * squeezed to the pane's width while keeping the device's height, so a
 * 1280 × 800 desktop rendered as a narrow portrait page in its compact
 * layout. The caller scales the whole box down to fit instead.
 * `as="webview"` is Electron's guest tag, which JSX has no type for; the
 * attributes it takes (`partition`, `allowpopups`, `useragent`) pass through.
 */
const ToolPaneGuest = ({
  as = 'iframe',
  framed = false,
  className,
  ...props
}: Omit<React.ComponentProps<'iframe'>, 'ref'> & {
  as?: 'iframe' | 'webview' | 'img'
  framed?: boolean
  /* Whichever element it is, typed by the caller: a `<webview>` ref is
     Electron's own element type, which no DOM type describes. */
  ref?: React.Ref<never>
  [attribute: string]: unknown
}) =>
  React.createElement(as, {
    ...props,
    'data-slot': 'tool-pane-guest',
    ...(framed ? { 'data-framed': '' } : {}),
    className: cn(
      as === 'img' ? 'min-h-0 max-h-full max-w-full object-contain'
        : framed ? 'flex-none border-0 bg-(--hd-external-canvas)'
        : 'size-full flex-1 border-0 bg-(--hd-external-canvas)',
      framed && 'rounded-(--hd-radius-sm) shadow-(--hd-hairline)',
      className,
    ),
  })

/**
 * A manual document tab for native guests that must remain mounted. Its close
 * button is its last child, pulled to the end so its × sits on the tab's text
 * column, as far in as the title starts. The tab's end padding is the same as
 * its start and larger than the pull, so the button's hover fill stays inside
 * the tab.
 */
const ToolPaneDocumentTab = ({ className, ...props }: React.ComponentProps<'span'>) => (
  <span
    data-slot="tool-pane-document-tab"
    className={cn(
      'flex h-(--hd-control-h) min-w-24 shrink cursor-pointer items-center gap-1.5 rounded-(--hd-radius-sm) py-0 pr-2 pl-2 text-base leading-(--hd-line) whitespace-nowrap text-(--hd-secondary-foreground)',
      'hover:bg-(--hd-hover) hover:text-(--hd-foreground)',
      'data-[clipped]:invisible [&>svg]:shrink-0',
      'data-[active]:bg-(--hd-muted) data-[active]:text-(--hd-foreground) data-[active]:shadow-[inset_0_0_0_1px_var(--hd-border)]',
      // A tab in a strip the person orders draws its move the way every sortable item does.
      sortableItemClass('horizontal'),
      className,
    )}
    {...props}
  />
)

const ToolPaneTabViewport = React.forwardRef<
  HTMLDivElement,
  React.ComponentProps<'div'> & { edges: { start: boolean; end: boolean }; wholeTabs?: boolean }
>(({ className, edges, style, wholeTabs, ...props }, ref) => {
  const maskImage = edges.start && edges.end
    ? 'linear-gradient(to right, transparent, #000 20px, #000 calc(100% - 20px), transparent)'
    : edges.start
      ? 'linear-gradient(to right, transparent, #000 20px)'
      : edges.end
        ? 'linear-gradient(to right, #000 calc(100% - 20px), transparent)'
        : undefined
  return (
    <div
      ref={ref}
      data-slot="tool-pane-tab-viewport"
      {...(edges.start ? { 'data-more-start': '' } : {})}
      {...(edges.end ? { 'data-more-end': '' } : {})}
      className={cn('flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
        wholeTabs && 'overflow-hidden [&>[role=tab]]:max-w-full [&>[role=tab]]:min-w-0 [&>[role=tab]]:shrink-0', className)}
      style={{ ...style, maskImage }}
      {...props}
    />
  )
})
ToolPaneTabViewport.displayName = 'ToolPaneTabViewport'

const ToolPaneTabIcon = ({ className, ...props }: React.ComponentProps<'img'>) => (
  <img
    data-slot="tool-pane-tab-icon"
    className={cn('size-3.5 shrink-0 rounded-(--hd-radius-2xs) object-contain', className)}
    {...props}
  />
)

const ToolPaneActivity = ({ className, ...props }: React.ComponentProps<'div'>) => (
  <div
    data-slot="tool-pane-activity"
    className={cn(
      'absolute right-3 bottom-3 left-3 flex items-center gap-2.5 rounded-(--hd-plate-radius) bg-(--hd-card) px-3 py-2 shadow-[var(--hd-shadow),inset_0_0_0_1px_var(--hd-border-strong)]',
      className,
    )}
    {...props}
  />
)

const ToolPaneActivityMark = ({ className, ...props }: React.ComponentProps<'span'>) => (
  <span
    data-slot="tool-pane-activity-mark"
    className={cn('inline-grid size-(--hd-chip-h) shrink-0 place-items-center rounded-full text-(--hd-accent) shadow-[inset_0_0_0_1.5px_var(--hd-accent)]', className)}
    {...props}
  />
)

const ToolPaneToolGroup = ({ className, ...props }: React.ComponentProps<'div'>) => (
  <div
    data-slot="tool-pane-tool-group"
    className={cn('inline-flex shrink-0 gap-0.5 rounded-(--hd-radius-sm) bg-(--hd-card-raised) p-0.5', className)}
    {...props}
  />
)


/**
 * The strip of tabs a tool pane can carry.
 *
 * `TabsList variant="line"` from the system's tabs, with the pane's own
 * padding and a divider under it — not a second tab component. Everything that
 * makes a tab a tab (roving focus, arrow keys, `aria-controls` wired to the
 * panel) comes from Base UI through `tabs.tsx`; what is added here is the two
 * things a *document* tab has that a section tab does not: it scrolls rather
 * than shrinking, and it can be closed.
 *
 * Tabs, not a dropdown, while there are few enough to see at once: the point
 * of a second open file is knowing it is there. Past what fits, the strip
 * scrolls — a hidden tab is a file the reader has forgotten they left open.
 */
const ToolPaneTabs = ({ className, ...props }: React.ComponentProps<typeof TabsList>) => (
  <TabsList
    variant="line"
    data-slot="tool-pane-tabs"
    className={cn(
      'w-full shrink-0 justify-start gap-0.5 overflow-x-auto border-b border-(--hd-border) px-1.5 py-1',
      className,
    )}
    {...props}
  />
)

/**
 * One tab, and the ✕ that is welded to it rather than inside it.
 *
 * The close control cannot live within the trigger — a button inside a button
 * is invalid markup, and browsers resolve it by dropping one of them, usually
 * the one you wanted. So it is a sibling pulled back over the tab's own
 * padding: it looks welded on, it is separately reachable by keyboard, and the
 * tab's click never has to guess whether it was meant for the ✕.
 */
const ToolPaneTab = ({
  className,
  icon,
  onClose,
  children,
  ...props
}: React.ComponentProps<typeof TabsTrigger> & {
  icon?: React.ReactNode
  onClose?: () => void
}) => (
  <span className="flex shrink-0 items-center">
    <TabsTrigger
      className={cn(
        'h-(--hd-control-h-sm) flex-none gap-1.5 px-2',
        '[&_svg]:size-3.5 [&_svg]:shrink-0',
        onClose && 'pr-5',
        className,
      )}
      {...props}
    >
      {icon}
      <span className="max-w-40 truncate">{children}</span>
    </TabsTrigger>
    {onClose && (
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="-ml-5 inline-flex size-4 items-center justify-center rounded-(--hd-radius-sm) text-(--hd-muted-foreground) hover:bg-(--hd-hover) hover:text-(--hd-foreground) [&_svg]:size-3"
      >
        <CrossIcon />
      </button>
    )}
  </span>
)

export {
  ToolPane,
  ToolPaneActivity,
  ToolPaneActivityMark,
  ToolPaneBar,
  ToolPaneBody,
  ToolPaneDocumentTab,
  ToolPaneEmptyState,
  ToolPaneGuest,
  ToolPaneHeader,
  ToolPaneHeaderDivider,
  ToolPaneMessage,
  ToolPaneNotice,
  ToolPaneStage,
  ToolPaneTab,
  ToolPaneTabIcon,
  ToolPaneTabViewport,
  ToolPaneTabs,
  ToolPaneToolGroup,
}
