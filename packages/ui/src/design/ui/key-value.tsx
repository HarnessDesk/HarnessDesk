import type * as React from 'react'
import { createContext, useContext, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { FRAME } from '../frame'
import { ChipLook } from './tone'

import { cn } from '@/lib/utils'

/**
 * One line that gives up its middle rather than its end.
 *
 * A path's two informative ends are where it starts (whose home, which
 * repository) and what it names (the file). Ellipsising the end, which is
 * what `truncate` does, keeps the part every path in the list shares and
 * throws away the part that tells them apart. So the text is split before
 * its last segment — at the last `/` or `\` — the head shortens with an
 * ellipsis, the tail stays whole, and `~/work/storefront/packages/…/retry.ts`
 * is what a narrow box shows. The split counts graphemes, so it never lands
 * inside an emoji or a combined letter; with no separator, the last twelve
 * graphemes are the tail. When even the tail is wider than what the head
 * leaves, it ellipsises too — the line never runs past its container.
 *
 * **The text is the whole path, once.** The two visible halves are layout:
 * flex items, which a copy and an accessible name would each join with a
 * break or a space ("…/triggers\n/review.json"). So a screen reader is given
 * the whole path as one visually hidden run and the halves are hidden from
 * it; and a copy of any selection that touches the path — a drag, a
 * double-click, a triple-click on the halves, which stay selectable — is
 * answered with the whole path, on one line. The whole path is also the
 * `title` while it is cut, decided as the pointer arrives, as `Clipped` does.
 */
const graphemes = (text: string): string[] =>
  typeof Intl.Segmenter === 'function'
    ? Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), (part) => part.segment)
    : Array.from(text)

/** Where each kind of name breaks: a path between its folders, a name between its words too. */
const BREAKS = { path: ['/', '\\'], word: ['/', '\\', '-', '_', '.', ' '] } as const

/**
 * Where a path gives way: before its last separator, or before its last
 * twelve graphemes. `at="word"` breaks a name before its last word instead,
 * so `…/sky-night` keeps `-night`: for names that share their start and
 * differ at their end — branches cut for worktrees, `sky-night` beside
 * `sky-dawn` — where the last folder is itself the shared part.
 */
export const splitPath = (text: string, at: keyof typeof BREAKS = 'path'): readonly [head: string, tail: string] => {
  const parts = graphemes(text)
  const breaks: readonly string[] = BREAKS[at]
  let cut = -1
  for (let index = parts.length - 1; index > 0; index -= 1) {
    if (breaks.includes(parts[index]!)) {
      cut = index
      break
    }
  }
  if (cut < 0) cut = Math.max(0, parts.length - 12)
  return [parts.slice(0, cut).join(''), parts.slice(cut).join('')]
}

/** Keep a whole last segment when possible, with one ellipsis inside the text. */
export const fitPath = (path: string, width: number, measure: (text: string) => number): string => {
  if (measure(path) <= width) return path
  const [head, tail] = splitPath(path)
  const preserveTail = measure(`…${tail}`) <= width
  const parts = graphemes(preserveTail ? head : tail)
  const candidate = (length: number) => preserveTail
    ? `${parts.slice(0, length).join('')}…${tail}`
    : `…${parts.slice(parts.length - length).join('')}`
  let low = 0
  let high = parts.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (measure(candidate(middle)) <= width) low = middle
    else high = middle - 1
  }
  return candidate(low)
}

type MiddleTruncateProps = Omit<React.ComponentProps<'span'>, 'children'> & {
  children: string
  /** A short visible label that shares the available line width with the path. */
  prefix?: React.ReactNode
  /** Where the kept end starts: the last folder (a path), or the last word (a name). */
  at?: 'path' | 'word'
  /** Use the entire line to fit a single visible path run with a continuous ellipsis. */
  fit?: 'line'
  renderPart?: (text: string, offset: number) => React.ReactNode
}

const MiddleTruncate = ({ children, className, prefix, at = 'path', fit, title: suppliedTitle, renderPart, ...props }: MiddleTruncateProps) => {
  const [head, tail] = splitPath(children, at)
  const long = graphemes(head).length > 3
  const continuous = fit === 'line' && at === 'path' && !renderPart
  const line = useRef<HTMLSpanElement>(null)
  const ruler = useRef<HTMLSpanElement>(null)
  const [fitted, setFitted] = useState<{ path: string; visible: string }>()
  const visible = fitted?.path === children ? fitted.visible : children
  useLayoutEffect(() => {
    const node = line.current, probe = ruler.current
    if (!continuous || !node || !probe) return
    let live = true
    const measure = () => {
      if (!live) return
      const width = node.getBoundingClientRect().width - (node.querySelector('[data-part="prefix"]')?.getBoundingClientRect().width ?? 0)
      if (width <= 0) return
      const next = fitPath(children, width, text => {
        probe.textContent = text
        return probe.getBoundingClientRect().width
      })
      probe.textContent = ''
      setFitted(current => current?.path === children && current.visible === next ? current : { path: children, visible: next })
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    observer?.observe(node)
    void document.fonts?.ready.then(measure)
    return () => { live = false; observer?.disconnect() }
  }, [children, continuous, prefix])
  return (
    <span
      ref={line}
      data-slot="middle-truncate"
      className={cn('inline-flex min-w-0 max-w-full gap-0 overflow-hidden whitespace-nowrap align-bottom', continuous && 'relative w-full', className)}
      onMouseEnter={(event) => {
        const node = event.currentTarget
        const cut = [...node.querySelectorAll('[data-part]')].some((part) => part.scrollWidth > part.clientWidth)
        if (suppliedTitle !== undefined) node.title = suppliedTitle
        else if (cut || (continuous && visible !== children)) node.title = children
        else node.removeAttribute('title')
      }}
      onCopy={(event) => {
        const node = event.currentTarget
        const selection = window.getSelection()
        if (!selection || selection.isCollapsed) return
        // `intersectsNode`, not `containsNode(…, true)`: a selection wholly
        // inside the path does not "partially contain" the path itself.
        const ranges = Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index))
        const pathParts = node.querySelectorAll('[data-part="head"], [data-part="tail"]')
        if (![...pathParts].some(part => ranges.some(range => range.intersectsNode(part)))) return
        event.clipboardData.setData('text/plain', children)
        event.preventDefault()
      }}
      {...props}
      {...(suppliedTitle !== undefined ? { title: suppliedTitle } : {})}
    >
      {/* Out of the selection, so a copy that starts before the path does not
          take it twice. */}
      <span className="sr-only select-none">{children}</span>
      {prefix != null && <span aria-hidden="true" data-part="prefix" className="shrink-0">{prefix}</span>}
      {continuous ? <>
        <span ref={ruler} aria-hidden="true" className="pointer-events-none invisible absolute w-max select-none whitespace-pre" />
        <span aria-hidden="true" data-part="tail" className="min-w-0 truncate whitespace-pre">{visible}</span>
      </> : <>
      {/* Only the head gives way, so the name stays whole while there is any
          head left to give — and the head keeps enough of itself (`~/…`) to
          show that something was cut. A name wider than all of that is the
          one case where the tail ellipsises too. */}
      {/* Flex text trims edge spaces. Keep a name's word boundary visible;
          accessible text and copying still use the original string. */}
      {/* A name (`at="word"`) wraps its head anywhere and shows one line of
          it: drawn the same, but its narrowest is a character rather than all
          of it, so a box sized by its content — a chip in a row — can shrink
          the head away before it ever reaches the end the name is told by. */}
      {head !== '' && (
        <span aria-hidden="true" data-part="head" className={cn(at === 'word' ? 'line-clamp-1 whitespace-normal wrap-anywhere' : 'truncate', long ? 'min-w-6' : 'min-w-0')}>{renderPart ? renderPart(head, 0) : head.replace(/ +$/, spaces => '\u00a0'.repeat(spaces.length))}</span>
      )}
      <span aria-hidden="true" data-part="tail" className={cn('shrink-0 truncate', long ? 'max-w-[calc(100%-1.5rem)]' : 'max-w-full')}>{renderPart ? renderPart(tail, head.length) : tail.replace(/^ +/, spaces => '\u00a0'.repeat(spaces.length))}</span>
      </>}
    </span>
  )
}

/** The key column's look, one spelling for every shape of the list. */
const KEY_CLASS = 'text-start text-(--hd-muted-foreground)'

/** Names and paths stay on one line with both ends; sentences retain their full wrapping text. */
const valueOf = (children: React.ReactNode, kind: 'text' | 'path' | 'name'): React.ReactNode =>
  kind !== 'text' && typeof children === 'string' ? <MiddleTruncate>{children}</MiddleTruncate> : children

/**
 * Facts about one thing, in the shape a reader scans them.
 *
 * A definition list, spelled `<dl>` because that is what it is — which means
 * a screen reader announces "term, value" instead of reading two columns of
 * loose text and leaving the pairing to be inferred.
 *
 * **The inspector shape.** Keys are muted and sit in one column whose width
 * is shared — by every pair in the list, and at least `5rem`, so two lists
 * in one dialog start their values on the same line. Values are left-aligned
 * and read as sentences: they wrap inside their column and never push it past
 * the container. A path is given as `kind="path"` and gives up its middle,
 * with the whole path in its title while it is cut. Numbers — a count, a
 * total, money — are right-aligned on tabular figures when the row says
 * `numeric`, including beside words and paths. The page's measure keeps a
 * fact near its key; alignment preserves the numeric column's reading rule.
 *
 * `emphasis` on the last pair is the totals-line rule: the figure everything
 * above was building toward gets weight, and it gets it from a prop rather
 * than from a caller adding `font-semibold` in one place and `font-bold` in
 * the next.
 */

const KeyValueSurface = createContext<'default' | 'panel'>('default')
const KeyValue = ({
  className,
  columns = 1,
  variant = 'default',
  inset,
  style,
  ...props
}: React.ComponentProps<'dl'> & {
  columns?: 1 | 2
  variant?: 'default' | 'panel'
  /** `row`: the facts stand on the row edge, as a panel card's rows and headings do. */
  inset?: 'row'
}) => (
  <KeyValueSurface.Provider value={variant}><dl
    style={{ ...style, ...(variant === 'panel' ? { '--summary-key': `${FRAME.summaryKey.panel}px` } : {}) } as CSSProperties}
    data-slot="key-value"
    data-variant={variant}
    className={cn(
      'group/kv grid min-w-0',
      variant === 'default' && 'gap-x-6 gap-y-2 text-base',
      /* The panel gutter is SummaryList's, so a card's summary and its Details put their values on one line. */
      variant === 'panel' && 'gap-x-(--hd-bar-gap) gap-y-0.5 text-sm',
      inset === 'row' && 'px-(--hd-inset-row)',
      /* `minmax(0, 1fr)` says outright that the value column may be narrower
         than its content — the value's own `min-w-0` already let it. That is
         not what kept the path in the dialog: the path was one unbreakable
         word painted past its box. What holds a value inside is the value
         itself — `break-words` wraps a long word, and `kind="path"` cuts
         the middle of a path. */
      /* A panel's key column keeps its drawn width (the key's own floor) and
         grows for a longer name, up to half the list. A plugin or a tool names
         its own facts, so no fixed column can hold every one of them. */
      variant === 'panel' ? columns === 2 ? 'grid-cols-[fit-content(25%)_minmax(0,1fr)_fit-content(25%)_minmax(0,1fr)]' : 'grid-cols-[fit-content(50%)_minmax(0,1fr)]' : columns === 2 ? 'grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)]' : 'grid-cols-[auto_minmax(0,1fr)]',
      className,
    )}
    {...props}
  /></KeyValueSurface.Provider>
)

const KeyValueRow = ({
  className,
  label,
  children,
  emphasis,
  note,
  footer = false,
  numeric = false,
  kind = 'text',
  variant: suppliedVariant,
  ...props
}: Omit<React.ComponentProps<'div'>, 'children'> & {
  label: React.ReactNode
  children: React.ReactNode
  emphasis?: boolean
  /** A sentence below the pair, spanning both tracks so only labels size the key column. */
  note?: React.ReactNode
  /** The total of the preceding readings, under the shared strong rule. */
  footer?: boolean
  /** A count, a total, money: right-aligned on tabular figures so a column of them lines up by place. */
  numeric?: boolean
  /** Names and paths give up the middle of a string, with the full accessible value and a title while cut. */
  kind?: 'text' | 'path' | 'name'
  variant?: 'default' | 'panel'
}) => {
  const inheritedVariant = useContext(KeyValueSurface)
  const variant = suppliedVariant ?? inheritedVariant
  return (
  /* Ordinary pairs join the parent columns; a footer inherits those same
     columns through subgrid, so its strong rule crosses the whole list. */
  <div
    data-slot="key-value-row"
    {...(footer ? { 'data-footer': '' } : {})}
    data-variant={variant}
    {...(numeric ? { 'data-numeric': '' } : {})}
    {...(kind === 'path' ? { 'data-kind': 'path' } : {})}
    className={cn(footer ? 'col-span-full grid grid-cols-subgrid items-center gap-y-0.5 border-t border-(--hd-border-strong) pt-(--hd-space-3)' : note ? 'col-span-2 grid grid-cols-subgrid items-center gap-y-0.5' : 'contents', className)}
    {...props}
  >
    <dt
      className={cn(
        KEY_CLASS,
        variant === 'default' && 'min-w-20',
        /* A key is the size of its value, and one line for as long as half the
           list holds it: a smaller, wrapping key on a taller value is what made
           a card's facts unreadable as pairs. Past that it wraps, inside a long
           word too, because the other end is on top of its value. */
        variant === 'panel' && 'min-w-(--summary-key) text-sm wrap-anywhere',
        emphasis && 'font-medium text-(--hd-foreground)',
      )}
    >
      {label}
    </dt>
    <dd
      /* No preflight here: a bare dd keeps the browser's 40px indent, which pushed
         every panel value a column's width away from its key. */
      className={cn(
        'm-0 min-w-0 break-words',
        numeric ? 'text-right tabular-nums' : 'text-left',
        variant === 'panel' && 'text-sm',
        emphasis && 'font-semibold',
      )}
    >
      {valueOf(children, kind)}
    </dd>
    {note && <dd data-slot="key-value-note" className="col-span-full m-0 min-w-0 whitespace-normal break-words text-sm text-(--hd-muted-foreground)">{note}</dd>}
  </div>
)
}

/**
 * Several facts about one thing, in one card.
 *
 * The third shape of the same list. `KeyValue` is the bare inspector (a
 * dialog's facts, a panel's), and `SummaryList` is that inspector drawn as a
 * settings card — the `Rows` ground, edge, corner and hairline, read from the
 * same `--hd-card-*` tokens — for a page that has five facts about one object
 * and used to spend five labelled one-row cards on them.
 * The edge is painted inside the card, so its row inset remains the content
 * edge without a border width changing the shared reading alignment.
 *
 * Each `SummaryItem` is a row of three columns shared by the whole card: the
 * key, muted, in a column as wide as the widest key; the value, left-aligned
 * and wrapping as a sentence (`kind="path"` gives up the middle, `numeric`
 * right-aligns tabular figures — the `KeyValueRow` rules); and an
 * optional trailing `action`, a small button or a ⋯ menu, at the row's end.
 * A `note` is one line of explanation under the value, in the secondary ink,
 * and wraps rather than ellipsises: it is a sentence.
 *
 * When any row has an action, every row stands as tall as one, and the text
 * sits on the action's centre line — so a card of facts keeps one row height
 * whether or not a given fact can be acted on.
 *
 * Narrow (under 28rem of card), the key rises onto its own line above the
 * value, and the action keeps the row's end beside the value, as a wrapped
 * `Row` control does.
 *
 * **Icon rows.** `keys="icon"` draws each key as its `icon` — a folder, a
 * branch, a clock, a cost — in a 16px column, with the label still the term a
 * screen reader announces and the title on hover. It is for facts whose value
 * says what it is once the icon names its kind ("harnessdesk", "Round 2 of
 * 4", "12m"); a fact that needs its name to be read ("Requested ceiling",
 * "No progress") keeps a key column. A value is a word slot: a state chip in
 * it reads as its word (`ChipLook`).
 */
const SummarySurface = createContext<'card' | 'panel'>('card')
const SummaryKeys = createContext<'label' | 'icon'>('label')
const SummaryList = ({ className, children, surface = 'card', keys = 'label', style, ...props }:
  React.ComponentProps<'dl'> & {
    surface?: 'card' | 'panel'
    /** `icon`: each item's `icon` stands in the key column, its label kept for a screen reader and the title. */
    keys?: 'label' | 'icon'
  }) => <SummarySurface.Provider value={surface}><SummaryKeys.Provider value={keys}>
  <div data-slot="summary-list" className={cn('@container/summary min-w-0', className)}>
    <dl data-slot="summary-card" data-surface={surface} data-keys={keys}
      style={{ ...style, ...(surface === 'panel' ? { '--summary-key': keys === 'icon' ? 'var(--hd-space-4)' : `${FRAME.summaryKey.panel}px` } : {}) } as CSSProperties}
      className={cn('m-0 grid min-w-0 overflow-hidden text-(length:--hd-text-sm) leading-(--hd-line-sm)', ACTION_LINE_PAD,
        surface === 'panel'
          ? cn('grid-cols-[var(--summary-key)_minmax(0,1fr)_auto] px-(--hd-inset-row) border-0 bg-transparent', keys === 'icon' ? 'gap-x-(--hd-space-2)' : 'gap-x-(--hd-bar-gap)')
          : 'grid-cols-[auto_minmax(0,1fr)_auto] rounded-[var(--hd-card-radius,var(--hd-plate-radius))] border-0 shadow-[inset_0_0_0_var(--hd-border-width)_var(--hd-card-border,var(--hd-border))] bg-[var(--hd-card-fill,var(--hd-card))] @max-md/summary:grid-cols-[minmax(0,1fr)_auto]')}
      {...props}>{children}</dl>
  </div>
</SummaryKeys.Provider></SummarySurface.Provider>
/* The text's padding when the card holds an action: half of what a small
   button stands above a line of text, so the line sits on the button's centre.
   The card works it out and its lines inherit it: a `:has()` that reaches down
   to every line makes the browser restyle whatever a row is added to. */
const ACTION_LINE_PAD =
  '[--summary-line-pad:0px] has-[[data-slot=summary-action]]:[--summary-line-pad:calc((var(--hd-btn-h-sm)_-_var(--hd-line-sm))_/_2)]'
const ON_ACTION_LINE =
  'py-(--summary-line-pad)'
/* A panel row with an action pads its own key and value the same way, and
   gives that padding back from the row's, so the row keeps its height, the
   line keeps its place, and the action's box holds the whole button. A fixed
   line-tall slot centred the button on the line but left a 28px control
   sticking 4px out of a 20px box above and below. */
const PANEL_ACTION_LINE = 'py-[calc((var(--hd-btn-h-sm)_-_var(--hd-line-sm))_/_2)]'
const PANEL_ACTION_ROW = 'py-[max(0px,calc(var(--hd-space-2)_-_(var(--hd-btn-h-sm)_-_var(--hd-line-sm))_/_2))]'

const SummaryItem = ({ className, label, icon, children, note, noteKind = 'text', action, numeric = false, kind = 'text', ...props }:
  Omit<React.ComponentProps<'div'>, 'children'> & {
    label: React.ReactNode; children: React.ReactNode; note?: React.ReactNode; action?: React.ReactNode
    /** The key's glyph in a `keys="icon"` list; the label stays the announced term. */
    icon?: React.ReactNode
    numeric?: boolean; kind?: 'text' | 'path' | 'name'
    /** `path` gives a one-line note its middle to lose, as `kind` does the value: for a hash or a path, never a sentence. */
    noteKind?: 'text' | 'path'
  }) => {
  const panel = useContext(SummarySurface) === 'panel'
  const iconKeys = useContext(SummaryKeys) === 'icon'
  const iconKey = iconKeys && icon != null
  const onLine = panel && action != null
  return <div data-slot="summary-item" {...(numeric ? { 'data-numeric': '' } : {})}
    {...(kind === 'path' ? { 'data-kind': 'path' } : {})}
    className={cn('col-span-full grid grid-cols-subgrid gap-y-(--hd-space-0-5)',
      panel ? iconKeys
        /* Named by glyphs, the facts are one column of short lines: each is `--hd-panel-row-h` tall like every other row in the card, and needs no rule. */
        ? !onLine && 'py-[calc((var(--hd-panel-row-h)_-_var(--hd-line-sm))_/_2)]'
        : cn(onLine ? PANEL_ACTION_ROW : 'py-(--hd-space-2)', 'border-b-(length:--hd-border-width) border-(--hd-border) last:border-b-0') : 'p-(--hd-inset-row) gap-x-(--hd-space-6) border-b-(length:--hd-border-width) border-[color:var(--hd-card-divider,var(--hd-border))] last:border-b-0', className)} {...props}>
    {iconKey
      /* The glyph sits on the value's first line: one line box tall, centred in it. */
      ? <dt data-slot="summary-icon" title={typeof label === 'string' ? label : undefined}
          className={cn(KEY_CLASS, 'box-content flex h-(--hd-line-sm) items-center [&_svg]:size-4 [&_svg]:shrink-0', !panel && '@max-md/summary:col-span-full @max-md/summary:pb-0!', !panel && ON_ACTION_LINE, onLine && PANEL_ACTION_LINE)}>
          <span aria-hidden="true" className="contents">{icon}</span><span className="sr-only">{label}</span>
        </dt>
      : <dt className={cn(KEY_CLASS, !panel && 'min-w-20 @max-md/summary:col-span-full @max-md/summary:pb-0!', !panel && ON_ACTION_LINE, onLine && PANEL_ACTION_LINE)}>{label}</dt>}
    <dd className="col-span-2 m-0 grid min-w-0 grid-cols-subgrid">
      <div data-slot="summary-value" className={cn('min-w-0 break-words text-(--hd-foreground)',
        numeric ? panel ? 'text-left tabular-nums' : 'text-right tabular-nums' : 'text-left',
        action == null && 'col-span-2', !panel && ON_ACTION_LINE, onLine && PANEL_ACTION_LINE)}>
        <ChipLook.Provider value="quiet">{valueOf(children, kind)}</ChipLook.Provider>
        {note != null && <p data-slot="summary-note" className="m-0 mt-(--hd-space-0-5) text-left text-(--hd-secondary-foreground)">{valueOf(note, noteKind)}</p>}
      </div>
      {/* An unpainted slot, so a trailing icon button may pull its glyph onto
          the row edge. On a panel it is a small button tall and stands at the
          row's top, which centres the action on the value's first line. */}
      {action != null && <div data-slot="summary-action" data-edge-pull-slot="" className={cn('col-start-2 flex min-w-0 justify-end gap-(--hd-space-2)', panel ? 'min-h-(--hd-btn-h-sm) self-start items-center' : 'items-start')}>{action}</div>}
    </dd>
  </div>
}

export { KeyValue, KeyValueRow, MiddleTruncate, SummaryItem, SummaryList }
