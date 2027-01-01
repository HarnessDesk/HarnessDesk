import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode, type HTMLAttributes } from 'react'
import { cn } from '../../lib/utils'
import { REVEAL_FOLDED_EVENT } from '../../lib/focus-when-drawn'
import { SectionHead, Text } from './Settings'
import { GroupLabel } from '../ui/group-label'
import { ToolPaneBody } from '../ui/tool-pane'
import { SectionBody } from '../ui/section'
import { Button } from '../ui/button'
import { DisclosureChevron } from '../ui/disclosure-chevron'
import { ChipLook } from '../ui/tone'
import styles from './ToolBody.module.css'

/** Registered sections share the shell's one scroll owner; standalone bodies keep theirs. */
const SectionsOnly = createContext(false)
export const useToolBodySections = () => useContext(SectionsOnly)
export const ToolBodySections = ({ children }: { children: ReactNode }) => <SectionsOnly.Provider value>{children}</SectionsOnly.Provider>
export const ToolBody = ({ children }: { children: ReactNode }) => useContext(SectionsOnly) ? <>{children}</> : <div
  data-slot="tool-body" className="flex min-h-0 min-w-0 flex-1 flex-col">
  <ToolPaneBody data-slot="tool-scroll" inset="tool">{children}</ToolPaneBody>
</div>

/**
 * One card of the right panel (docs/design.md).
 *
 * The header is the card's label, a disclosure when it folds, and its `value`
 * — the summary a folded card still shows, so a glance down the panel reads
 * every card's state without opening one. The label is the card's name and
 * keeps its words: in a narrow card the value gives way first (it shrinks far
 * faster, and is whole on hover), and the label truncates only once the value
 * has. "Background ta…" beside a whole "1 finished" read the wrong way round.
 * A card named by a sentence somebody wrote, as a Flow's step is, passes
 * `wrapLabel`: the name takes the lines it needs and a state beside it stays
 * whole, where one line left "Ne…" of "Needs you".
 * A card's rows keep their own 12px
 * edge, which is the card's side padding; the card adds the top and bottom.
 *
 * So everything in a card stands on that row edge through a part that knows
 * it: rows (`Row`, `ListRows surface="panel"`, `SummaryList surface="panel"`,
 * `Checklist surface="panel"`), a group's label (`ToolGroup`), a sentence or a
 * note (`ToolProse`), buttons (`ToolBodyControls`). A bare `Button`, `Text` or
 * `SectionHead` has no edge of its own and lands on the card's border;
 * `e2e/ui-system/tool-section-inset.spec.ts` measures every card it reaches.
 */
export const ToolSection = ({ label, wrapLabel = false, children, action, value, valueTitle, fold, defaultOpen = true, pinHead, hideHeading = false }: {
  label: string
  /** The label is a sentence of somebody's own: it wraps, and the value keeps its width up to half the head. */
  wrapLabel?: boolean
  /** A function draws the content only while the card is open: for a long list, which a folded card would still pay for. */
  children?: ReactNode | (() => ReactNode)
  action?: ReactNode
  /** The card's summary, read whether or not it is open: a state, a count. */
  value?: ReactNode
  /**
   * The summary in full when `value` is a short form of it: shown on hover, and
   * what the fold button is described by, so a screen reader hears it too.
   */
  valueTitle?: string
  /** The card folds to its header; `defaultOpen` says how it starts. */
  fold?: boolean
  defaultOpen?: boolean
  /**
   * The header stays in view while the card scrolls inside a box shorter than it: its title and its action with it. A
   * box with padding names `--tool-pin-top` (its padding, negated) so the header covers that strip too.
   */
  pinHead?: boolean
  /** A plain section can keep its accessible label under an adjacent tab of the same name. */
  hideHeading?: boolean
}) => {
  const [open, setOpen] = useState(defaultOpen)
  const bodyId = useId(), card = useRef<HTMLElement>(null)
  const shown = !fold || open
  // A door to a row inside the folded card unfolds it, so the row can be shown and focused (`focusWhenDrawn`).
  useEffect(() => {
    const node = card.current
    if (!fold || !node) return
    // Only a folded card answers; an open one has nothing to unfold, so the ask goes on unheard.
    const reveal = (event: Event) => { if (!node.hasAttribute('data-folded')) return; event.preventDefault(); setOpen(true) }
    node.addEventListener(REVEAL_FOLDED_EVENT, reveal)
    return () => node.removeEventListener(REVEAL_FOLDED_EVENT, reveal)
  }, [fold])
  const summary = value !== undefined && value !== null
    ? <span id={`${bodyId}-summary`} data-slot="tool-section-value" title={valueTitle ?? (typeof value === 'string' ? value : undefined)}
      className={cn("ms-auto max-w-1/2 truncate text-right tabular-nums", wrapLabel ? 'shrink-0' : 'min-w-0 flex-1')}><Text role="muted" ink="secondary" align="end" truncate className="block [&>[data-slot=state-mark]]:flex [&>[data-slot=state-mark]]:min-h-(--hd-line) [&>[data-slot=state-mark]]:justify-end"><ChipLook.Provider value="quiet">{value}</ChipLook.Provider></Text></span> : null
  const name = wrapLabel ? { className: 'min-w-0 whitespace-normal [overflow-wrap:anywhere]' } : { truncate: true, title: label, className: 'min-w-0' }
  const showHeading = !hideHeading || fold || action != null || summary != null
  return <section ref={card} data-slot="tool-section" data-folded={shown ? undefined : ''} aria-label={label}
    className={cn(styles.section, "min-w-0 rounded-(--hd-panel-card-radius) border border-(--hd-panel-card-border) bg-(--hd-panel-card-fill) py-(--hd-panel-card-pad-y) [[data-slot=tool-section]+&]:shadow-[inset_0_1px_0_var(--hd-panel-card-rule)]")}>
    {showHeading && <GroupLabel as="div" surface="tool" data-pinned={pinHead ? '' : undefined} className={pinHead ? 'sticky top-[var(--tool-pin-top,0)] z-(--hd-z-sticky) bg-(--hd-panel-card-fill)' : undefined}>
      {fold ? <Button variant="ghost" size="content-min" bordered={false} data-slot="tool-section-fold" aria-label={label} aria-describedby={summary ? `${bodyId}-summary${valueTitle ? '-full' : ''}` : undefined} aria-expanded={open} aria-controls={bodyId}
        className="hd-no-drag min-w-0 flex-1 shrink justify-start gap-(--hd-space-1) -ms-(--hd-space-2) px-(--hd-space-2) last:-me-(--hd-space-2) text-left aria-expanded:bg-transparent aria-expanded:hover:bg-(--hd-hover)" onClick={() => setOpen(value => !value)}>
        {/* The chevron follows the label, and open has no fill: the chevron
            already says open, and a lit header read as a menu left open. */}
        <Text role="row" ink="primary" {...name}>{label}</Text><DisclosureChevron open={open} size="sm" />{summary}
      </Button> : <><Text role="row" ink="primary" {...name}>{label}</Text>{summary}</>}
      {action && <span data-slot="tool-section-actions" data-edge-pull-slot="" className={`${fold || summary ? '' : 'ms-auto '}flex shrink-0 items-center gap-(--hd-space-1)`}>{action}</span>}
    </GroupLabel>}
    {summary && valueTitle && <span id={`${bodyId}-summary-full`} hidden>{valueTitle}</span>}
    {children !== undefined && children !== null && <div id={bodyId} data-slot="tool-section-body" hidden={!shown} className={cn('min-w-0', showHeading && 'mt-(--hd-space-1)')}>{typeof children === 'function' ? shown && children() : children}</div>}
  </section>
}
/** The rest of a card behind one quiet line: "All facts", "Show all". */
export const ToolFold = ({ label, title, icon, value, inset = 'row', children }: { label: string; title?: string; icon?: ReactNode; value?: ReactNode; inset?: 'row' | 'frame'; children: ReactNode }) => {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  return <div data-slot="tool-fold" data-inset={inset} className={styles.fold}>
    <div className={cn(styles.foldRow, "flex min-h-(--hd-panel-row-h) items-center", inset === 'row' && "px-(--hd-inset-row)")}>
      <Button variant="ghost" size="content-min" bordered={false} data-disclosure="" title={title} aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(value => !value)}
        className={cn("hd-no-drag min-w-0 flex-1 justify-start gap-(--hd-space-1) text-left",
          inset === 'frame' ? "px-(--hd-inset-row)" : "-mx-(--hd-space-2) px-(--hd-space-2)")}>
        {icon && <span aria-hidden="true" className="me-(--hd-space-1) flex shrink-0 items-center text-(--hd-secondary-foreground) [&_svg]:size-4">{icon}</span>}
        <Text role={icon ? 'prose' : 'muted'} ink={icon ? 'primary' : 'secondary'} className={icon ? 'min-w-0 flex-1 whitespace-normal [overflow-wrap:anywhere]' : undefined}>{label}</Text>
        {value != null && <Text role="muted" ink="secondary" className="ms-auto shrink-0">{value}</Text>}
        <DisclosureChevron open={open} size="sm" placement="trailing" />
      </Button>
    </div>
    <div id={bodyId} hidden={!open}>{open && children}</div>
  </div>
}

/**
 * One thing in a card, on one line: its mark, its name, a short reading and an
 * action, with whatever else there is to read behind the row.
 *
 * It is `ToolFold`'s row with a place for an action. The whole row opens it,
 * and the chevron, the reading and the action keep the card's trailing edge, so
 * the rows of every card end in the same columns. The name gives way first:
 * it truncates, is whole on hover, and is whole on the row once that is open.
 * `detail` is an earned second line, on the name's edge.
 */
export const ToolRow = ({ mark, name, title, quiet = false, reading, action, reserveAction = false, detail, foldLabel, nest = false, children, ...props }: {
  mark: ReactNode
  name: ReactNode
  /** The whole of what the row shortens, on hover. */
  title?: string | undefined
  /** Over and done with: the name takes secondary ink. */
  quiet?: boolean
  reading?: ReactNode
  /** One small control, beside the fold and never inside it. */
  action?: ReactNode
  /** Keep the action's place empty, so readings line up with the rows that have one. */
  reserveAction?: boolean
  detail?: ReactNode
  /** What pressing the row opens, for a reader who cannot see the row. */
  foldLabel?: string
  /** What opens is more rows of the same list: they stand in under this row's name. */
  nest?: boolean
  children?: ReactNode
} & Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'style' | 'title'>) => {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  // A row that is open keeps its fold even if what it held goes away, so the focus on it is not lost.
  const folds = (children !== undefined && children !== null) || open
  return <div data-slot="tool-row" {...props}>
    <div data-tool-row-line="" className="relative flex min-h-(--hd-panel-row-h) min-w-0 items-center gap-(--hd-space-2) px-(--hd-inset-row)" title={folds ? undefined : title}>
      {folds && <Button variant="ghost" size="content-min" bordered={false} data-disclosure="" title={title} aria-label={foldLabel} aria-expanded={open} aria-controls={bodyId}
        className="hd-no-drag absolute inset-x-(--hd-space-1) inset-y-0 aria-expanded:bg-transparent aria-expanded:hover:bg-(--hd-hover)" onClick={() => setOpen(value => !value)} />}
      <span data-slot="tool-row-mark" className="pointer-events-none relative grid size-4 shrink-0 place-items-center text-(--hd-secondary-foreground) [&_svg]:max-h-4 [&_svg]:max-w-4">{mark}</span>
      <Text data-tool-row-name="" role="prose" ink={quiet ? 'secondary' : 'primary'} truncate={!open} className={cn('pointer-events-none relative min-w-0 flex-1', open && 'py-(--hd-space-1) [overflow-wrap:anywhere]')}>{name}</Text>
      {reading !== undefined && reading !== null && <Text role="muted" ink="secondary" numeric data-tool-row-reading="" className="pointer-events-none relative shrink-0">{reading}</Text>}
      {(action != null || reserveAction) && <span data-slot="tool-row-action" className="relative -mx-(--hd-space-1) flex min-w-(--hd-target-min) shrink-0 items-center justify-end">{action}</span>}
      {folds && <span aria-hidden="true" className="pointer-events-none relative flex shrink-0 items-center"><DisclosureChevron open={open} size="sm" placement="trailing" /></span>}
    </div>
    {detail != null && <div data-slot="tool-row-detail" className="-mt-(--hd-space-1) min-w-0 wrap-anywhere pe-(--hd-inset-row) pb-(--hd-space-1) ps-[calc(var(--hd-inset-row)_+_var(--hd-space-6))]">{detail}</div>}
    <div id={bodyId} hidden={!open} data-slot="tool-row-body" className={nest ? 'ps-(--hd-space-6)' : undefined}>{open && children}</div>
  </div>
}

/**
 * A group of a card's rows under its own label: "Needs you · 1", "Rules".
 * The label stands on the card's row edge; the rows under it bring their own
 * edge, so the group adds none. The region is named by its visible label
 * (`aria-labelledby`), so a reader hears it once: `heading` when it carries
 * more than `label` (a count), `label` otherwise.
 *
 * The label is a quiet band, in muted ink: the card's own title keeps the
 * secondary ink above it and the rows' names the foreground below, so it reads
 * as a label of its rows rather than one more row. It sits nearer the rows it
 * names (4px) than the group before it (12px more above every group after the
 * first). Only the group's own label takes that 4px; a head inside its rows
 * keeps its own rhythm.
 */
export const ToolGroup = ({ label, heading, children, ...props }: { label: string; heading?: ReactNode; children: ReactNode } & Omit<HTMLAttributes<HTMLElement>, 'className' | 'style' | 'aria-label' | 'aria-labelledby'>) => {
  const headId = useId()
  return <section {...props} data-slot="tool-group" aria-labelledby={headId} className="[[data-slot=tool-group]+&]:mt-(--hd-space-3) [&>[data-tool-group-head]>[data-section-head]]:mb-(--hd-space-1)">
    <SectionBody spacing="inline" data-tool-group-head=""><SectionHead id={headId} level="label" ink="muted" name={heading ?? label} /></SectionBody>
    {children}
  </section>
}

/** Prose and a missing-fact note stand on the card's row edge; a note takes second-line type. */
export const ToolProse = ({ children, variant = 'prose' }: { children: ReactNode; variant?: 'prose' | 'note' }) => <SectionBody data-slot="tool-prose" spacing={variant === 'note' ? 'inline' : 'tool-prose'}><Text role={variant === 'note' ? 'meta' : 'prose'} ink="secondary">{children}</Text></SectionBody>

/**
 * Several things said one after another in a card, such as a review's findings: the lines of one stand 4px apart and
 * the next one 12px below it, so two never read as one. The section around them holds the row edge.
 */
export const ToolEntries = ({ entries }: { entries: readonly { readonly key: string; readonly content: ReactNode }[] }) => <div data-slot="tool-entries"
  className="flex min-w-0 flex-col gap-(--hd-space-3)">{entries.map(({ key, content }) => <div key={key} className="flex min-w-0 flex-col gap-(--hd-space-1)">{content}</div>)}</div>

/**
 * What a row of a card's buttons acts on, named on the row itself: a folder by
 * its name, the full path on hover. It takes the width the buttons leave and
 * truncates there, so the row stays one row instead of the name taking one
 * of its own.
 */
export const ToolBodyControlsName = ({ children, title }: { children: ReactNode; title?: string }) =>
  <Text role="meta" ink="secondary" truncate title={title} data-tool-controls-name="" className="min-w-0 flex-1">{children}</Text>

/**
 * The controls a card is asking for, pinned to the bottom of the scrolling
 * body that holds them: a long proposal scrolls above while its answer, note
 * and Abandon stay in view (UX round 12-15, sam-52). It sits on the card's own
 * ground, with a hairline over it, so what scrolls under it does not show
 * through.
 */
export const ToolBodyPinnedFoot = ({ children, ...props }: { children: ReactNode } & Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'style'>) => <div {...props} data-slot="tool-pinned-foot"
  className="sticky bottom-0 z-(--hd-z-sticky) flex min-w-0 flex-col gap-(--hd-space-2) border-t border-(--hd-border-strong) bg-(--hd-panel-card-fill) py-(--hd-space-2)">{children}</div>

/**
 * A card's buttons, on the card's row edge: "Review update…". Never a bare `Button` in a card.
 * Use end placement for controls beside a heading that already has its own inset.
 *
 * A strip of tabs takes the last line of its own. Beside a filter it would
 * squeeze the field to a glyph in a 248px card (the trajectory's All, Timed,
 * Events); on its own line the filter keeps the first line with its button.
 */
export const ToolBodyControls = ({ children, wrap = true, placement = 'row', ...props }: { children: ReactNode; wrap?: boolean; placement?: 'row' | 'end' } & Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'style'>) => <div {...props} data-slot="tool-controls" data-surface=""
  className={cn("hd-no-drag flex min-w-0 shrink-0 items-center gap-(--hd-space-2)",
    placement === 'end' ? "ms-auto max-w-full justify-end" : "px-(--hd-inset-row) py-(--hd-space-2)",
    wrap && "flex-wrap [&>[data-slot=tabs]]:order-last [&>[data-slot=tabs]]:basis-full")}>{children}</div>
