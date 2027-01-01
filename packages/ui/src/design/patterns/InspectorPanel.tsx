import { createContext, useContext,  type ReactNode } from 'react'

import { cn } from '../../lib/utils'
import { useToolBodySections } from './ToolBody'
import { ToolFooterPublisher } from './ToolFooter'
import { Button, buttonVariants } from '../ui/button'
import { ChangeStats } from './Change'
import { MiddleTruncate } from '../ui/key-value'
import { PaneColumn } from './PaneColumn'
import { Chip, Dot, Search, Text } from './Settings'
import { ChipLook } from '../ui/tone'

/**
 * The anatomy shared by the right-hand inspectors.
 *
 * Changes, Activity, Agents and background tasks are different lists inside
 * the same piece of furniture: ordinary control rows, recorded events or objects,
 * and shell-published facts. Owning those roles here means a selected row stays
 * a fill, a running mark stays the same dot, and the list's labels cannot
 * drift back into a fifth spelling.
 */

/** Standalone prose bodies keep their reading gutter; controls use the ordinary row inset. */
const PanelInset = createContext<'dense' | 'reading'>('dense')
const PanelFrame = ({ children, testId, inset = 'dense' }: { children: ReactNode; testId?: string; inset?: 'dense' | 'reading' }) => useToolBodySections() ? <>{children}</> : (
  <PanelInset.Provider value={inset}>
    <div data-slot="inspector-panel" data-inset={inset} data-testid={testId} className="flex h-full min-w-0 flex-col">
      {children}
    </div>
  </PanelInset.Provider>
)

const PanelBody = ({ children }: { children: ReactNode }) => {
  const reading = useContext(PanelInset) === 'reading'
  const sections = useToolBodySections()
  if (sections) return <>{children}</>
  return <div data-slot="inspector-body" className={cn('min-h-0 flex flex-col gap-(--hd-card-gap) flex-1 overflow-y-auto', !reading && 'p-(--hd-inset-dense)')}>
    {reading ? <PaneColumn inset="reading" className="flex min-w-0 flex-col gap-(--hd-card-gap)">{children}</PaneColumn> : children}
  </div>
}

/** Facts retain their existing calculations while the fixed shell owns their footer. */
const PanelFooter = ({ left, right }: { left: ReactNode; right: ReactNode }) => <ToolFooterPublisher left={left} right={right} />

/**
 * A count on the left, and a fact about the whole group on the right.
 *
 * `sticky` keeps the line at the top of the list while its rows scroll under
 * it, on the panel's own ground, for a list long enough that a row can be read
 * without the heading that says which group it is in — a turn of a
 * trajectory, say.
 */
const GroupLine = ({ left, right, actions, sticky = false, as = 'div' }: { left: ReactNode; right?: ReactNode; /** Verbs that act on the whole group — small ghost buttons, after the reading. */ actions?: ReactNode; sticky?: boolean; as?: 'div' | 'h3' }) => {
  const Element = as
  return <Element
    data-slot="inspector-group"
    data-inspector-group=""
    {...(sticky ? { 'data-sticky': '' } : {})}
    className={cn('m-0 flex flex-wrap items-center gap-2 p-(--hd-inset-dense) ps-(--hd-inset-row) pe-(--hd-space-3)', sticky && 'sticky top-0 z-1 bg-(--hd-background)')}
  >
    {/* The label is a name and stays whole; the reading beside it gives way. */}
    <Text role="meta" weight="medium" ink="secondary" className="shrink-0 whitespace-nowrap">{left}</Text>
    <span className="flex-1" />
    {right != null && <Text role="meta" truncate title={typeof right === 'string' ? right : undefined} className="min-w-0 text-right tabular-nums">{right}</Text>}
    {actions != null && <span data-slot="inspector-group-actions" className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1">{actions}</span>}
  </Element>
}

const PanelEmpty = ({ children }: { children: ReactNode }) => (
  <p data-slot="inspector-empty" className="m-0 px-(--hd-inset-row) py-6 text-center text-sm leading-(--hd-line-sm) text-(--hd-muted-foreground)">
    {children}
  </p>
)

const PanelRow = ({
  lead,
  mark,
  title,
  prefix,
  chip,
  sub,
  ask,
  askLines = 2,
  meta,
  trail,
  subPath,
  tall,
  selected,
  tooltip,
  wrapTitle = false,
  layout = 'beside',
  onClick,
}: {
  /**
   * A word before the mark that says who or what produced the row — the
   * trajectory's "You", "Shell", "Thinking". Set at the meta step in sentence
   * case: a column of capitals is a column shouting its own heading.
   */
  lead?: ReactNode
  mark?: ReactNode
  title: ReactNode
  /**
   * Where the title lives — a file's folder — set before it on the same line
   * in secondary ink. It gives way before the title does, so a row stays one
   * line and the name stays whole.
   */
  prefix?: string
  /**
   * A state that fits in a word — a file's "modified" — as a chip on the
   * title's own line, rather than a second line under it (rule 9).
   */
  chip?: ReactNode
  sub?: ReactNode
  ask?: ReactNode
  /** Prompts stay at two lines; a refusal must be readable in full. */
  askLines?: 2 | 'all'
  meta?: ReactNode
  trail?: ReactNode
  subPath?: boolean
  tall?: boolean
  selected?: boolean
  tooltip?: string
  /** Let sentence-like row titles use their own wrapping/clamp treatment. */
  wrapTitle?: boolean
  /**
   * `below`: the face centres on the heading (title, sub, trail) and the ask
   * and the readings span the row's inner width beneath it — a Seat row's
   * anatomy. Without it a face centres on the whole block, which put a
   * sub-agent's avatar beside the middle of its prompt.
   */
  layout?: 'beside' | 'below'
  onClick?: () => void
}) => {
  const below = layout === 'below' && Boolean(ask || meta)
  /* A sentence that wraps keeps an icon lead on its first line: the mark is a
     line tall (the face's width, so the column still lines up) and the row's
     padding centres a single line in the row's bare height. */
  const firstLine = wrapTitle && !below
  const askText = ask ? <Text role="meta" ink="secondary" className={cn('mt-(--hd-table-line-gap) [overflow-wrap:anywhere]', askLines === 2 && 'line-clamp-2')}>{ask}</Text> : null
  const metaText = meta ? <Text role="meta" numeric className="mt-1">{meta}</Text> : null
  const trailed = trail != null ? <ChipLook.Provider value="quiet">{trail}</ChipLook.Provider> : null
  const heading = (
    <>
      {lead != null ? (
        <Text role="meta" className="shrink-0">{lead}</Text>
      ) : null}
      {mark ? (
        <span
          data-slot="inspector-row-mark"
          className={cn('inline-grid w-(--hd-table-face) shrink-0 place-items-center', firstLine ? 'h-(--hd-line-sm)' : 'h-(--hd-table-face)', ' rounded-(--hd-radius-sm) has-[[data-shape=face]]:rounded-(--hd-table-face-radius) text-(--hd-muted-foreground) [&>[data-slot=icon-tile]]:size-full [&>[data-shape=face]]:rounded-[inherit]')}
        >
          {mark}
        </span>
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <Text role="row" truncate={!wrapTitle} className={cn('flex min-w-0 gap-2', wrapTitle ? 'items-start [overflow-wrap:anywhere]' : 'items-center')}>
          {prefix ? (
            <span data-slot="inspector-row-name" className="flex min-w-0">
              <Text role="row" ink="secondary" truncate className="min-w-0 shrink">{prefix}</Text>
              <span className="min-w-0 max-w-full shrink-0 truncate">{title}</span>
            </span>
          ) : typeof title === 'string' && !wrapTitle ? <MiddleTruncate>{title}</MiddleTruncate> : title}
          {chip != null ? <span data-slot="inspector-row-chip" className="inline-flex shrink-0">{chip}</span> : null}
        </Text>
        {sub ? (
          <Text
            role="meta"
            truncate
            className="mt-(--hd-table-line-gap)"
          >
            {subPath && typeof sub === 'string' ? <MiddleTruncate>{sub}</MiddleTruncate> : sub}
          </Text>
        ) : null}
        {!below && askText}
        {!below && metaText}
      </span>
      {trailed != null && (firstLine ? <span data-slot="inspector-row-trail" className="flex h-(--hd-line-sm) shrink-0 items-center">{trailed}</span> : trailed)}
    </>
  )
  const content = below
    ? <span className="flex min-w-0 flex-1 flex-col"><span className="flex min-w-0 items-center gap-(--hd-table-lead-gap)">{heading}</span>{askText}{metaText}</span>
    : heading
  const className = cn(
    buttonVariants({ variant: 'row', size: 'row' }),
    'w-full gap-(--hd-table-lead-gap) border-0 px-(--hd-table-edge)',
    firstLine ? 'items-start' : 'items-center',
    below ? 'min-h-(--hd-table-row-min) py-(--hd-space-2)'
      : (sub || tall || ask || meta) ? 'min-h-(--hd-table-row-min) py-0'
      : firstLine ? 'min-h-(--hd-table-row-min-bare) py-[calc((var(--hd-table-row-min-bare)_-_var(--hd-line-sm))_/_2)]'
      : 'min-h-(--hd-table-row-min-bare) py-1',
    !onClick && 'cursor-default hover:bg-transparent',
  )
  const attrs = {
    'data-slot': 'inspector-row',
    'data-hd-table': 'compact',
    ...(selected ? { 'data-selected': '' } : {}),
    ...(tooltip ? { title: tooltip } : {}),
  }

  return onClick ? (
    <Button variant="row" size="row" bordered={false} className={className} onClick={onClick} {...attrs}>
      {content}
    </Button>
  ) : (
    <div className={className} {...attrs}>{content}</div>
  )
}

const Counts = ({ added, removed, binary }: { added: number; removed: number; binary?: boolean }) => (
  <ChangeStats added={added} removed={removed} binary={binary} />
)

const RowTime = ({ children }: { children: ReactNode }) => (
  <Text role="meta" numeric className="shrink-0">{children}</Text>
)

const RunDot = () => <Dot state="signin" pulse aria-label="Running" />

const PanelFilter = ({
  value,
  placeholder,
  onChange,
}: {
  value: string
  placeholder: string
  onChange: (next: string) => void
}) => (
  <Search
    className="min-w-0 flex-1"
    value={value}
    placeholder={placeholder}
    label={placeholder}
    onChange={onChange}
  />
)

/**
 * The line over a list: its filter, the states to narrow it by, and its menu
 * at the end. Short of room, the states and the menu move under the filter
 * together, so the menu is never left on a line of its own.
 */
const PanelFilterBar = ({ filter, end, children }: { filter: ReactNode; end?: ReactNode; children?: ReactNode }) => (
  <div data-slot="panel-filter-bar" className="flex flex-wrap items-center gap-(--hd-space-2)">
    <div className="min-w-0 basis-48">{filter}</div>
    <div className="flex min-w-0 flex-auto items-center gap-(--hd-space-2)">
      {children}
      {end && <div className="ms-auto shrink-0">{end}</div>}
    </div>
  </div>
)

export {
  Counts,
  GroupLine,
  PanelBody,
  PanelEmpty,
  PanelFilter,
  PanelFilterBar,
  PanelFooter,
  PanelFrame,
  PanelRow,
  RowTime,
  RunDot,
}
