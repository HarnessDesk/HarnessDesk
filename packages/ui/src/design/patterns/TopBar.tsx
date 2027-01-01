/**
 * The fixed toolbar shared by every destination, and the head of the page
 * under it: the page's name, its views and what can be done there stand in
 * this one row (`BarPlaces`), then the window's tools over the right column.
 *
 * More is conditional on the current page, view and fold: without an action
 * row there is no button and no empty menu. The shell recomputes it from the
 * current slots, so moving to a page with actions brings the door back.
 */
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type ComponentProps } from 'react'
import { FRAME } from '../frame'
import { Bar } from '../ui/bar'
import { Button } from '../ui/button'
import { Text } from './Settings'
import { hasMenuContent, Menu, MenuGroup, MenuItem } from './Menu'
import { Popover } from './Popover'
import { BAR_GIVES, type BarGives, type BarPlaces } from './BarPlaces'
import { holdMovedFocus } from '../../lib/moved-focus'
import { ArrowRightIcon, MoreIcon, CaretIcon } from '../../components/Icons'
import styles from './TopBar.module.css'

export interface TopBarAction {
  readonly label: string
  readonly icon?: ReactNode
  readonly disabled?: string | false
  /** Not the thing the view is for (a stop, a decision on one run): drawn as an outline where the view draws its act. */
  readonly quiet?: boolean
  readonly run: () => void
}
export interface TopBarProps {
  readonly lead?: ReactNode
  readonly parent?: { readonly label: string; readonly run: () => void }
  readonly parents?: readonly { readonly label: string; readonly run: () => void }[]
  readonly placeAvatar?: ReactNode
  /** A small glyph before the title, in the title's own gap: a plugin app's icon. */
  readonly mark?: ReactNode
  readonly place: ReactNode
  /** The subject's own verbs: the title becomes a menu button with a ⌄. */
  readonly placeMenu?: (close: () => void) => ReactNode
  /** The name is this page's level-one heading: a page that names itself here and not with `PageName`. */
  readonly heading?: boolean
  /** The whole name on hover, when `place` is a shortened one. */
  readonly placeTitle?: string
  readonly titleAside?: ReactNode
  readonly state?: ReactNode
  readonly verb?: TopBarAction
  readonly view?: { readonly label?: string; readonly disabled?: string | false; readonly narrowed?: boolean; readonly content: (close: () => void) => ReactNode }
  readonly tools?: ReactNode
  /** A narrow bar, or one too crowded for `tools`, has them in More. */
  readonly compact?: { readonly more: (close: () => void) => ReactNode }
  /** What stands in front of the name in a narrow bar (`FRAME.bar.narrow`), and the rows More has for the rest. By the bar's width alone, so it is the same on every page. */
  readonly narrowLead?: { readonly lead: ReactNode; readonly more: (close: () => void) => ReactNode }
  /** Told of the places a page fills, and of what the bar has given up; null once this bar is gone. */
  readonly places?: (places: BarPlaces | null) => void
  readonly more: (close: () => void, compact?: boolean) => ReactNode
  /** The page's own rows, before the window's: what its bar had no room for. */
  readonly moreFirst?: ((close: () => void) => ReactNode) | undefined
  /** The surface has a working folder and can open its terminal. */
  readonly terminal?: boolean
  readonly extraMore?: readonly TopBarAction[]
  /**
   * A reason that refuses every `extraMore` row, said once above them as a
   * `MenuGroup` note rather than under each row (AGENTS.md rule 9). While it
   * holds, a row's own `disabled` is not shown.
   */
  readonly extraMoreRefusal?: string | false
  readonly corner?: boolean
}

/** Compatibility actions stay reachable while each screen moves its choices into its body. */
const moreRows = (props: TopBarProps, compact = false) => (close: () => void) => <>
  {props.verb && <MenuItem icon={props.verb.icon ?? <ArrowRightIcon />} label={props.verb.label}
    disabled={props.verb.disabled} onSelect={() => { props.verb?.run(); close() }} />}
  {(props.parents ?? (props.parent ? [props.parent] : [])).map((one, index) => <MenuItem key={`${index}:${one.label}`}
    icon={<ArrowRightIcon />} label={one.label} onSelect={() => { one.run(); close() }} />)}
  {props.more(close, compact)}
  <MenuGroup refusal={props.extraMoreRefusal}>
    {props.extraMore?.map(one => <MenuItem key={one.label} icon={one.icon ?? <ArrowRightIcon />} label={one.label}
      disabled={one.disabled} onSelect={() => { one.run(); close() }} />)}
  </MenuGroup>
</>

const NOTHING: Record<BarGives, boolean> = { fields: false, tools: false, acts: false, views: false }

export const TopBar = (props: TopBarProps) => {
  const rows = moreRows(props)
  const baseMore = hasMenuContent(rows(() => {}))
  const [given, setGiven] = useState(NOTHING)
  const [titleFloor, setTitleFloor] = useState(0)
  const [narrow, setNarrow] = useState(false)
  const rowRef = useRef<HTMLDivElement>(null)
  const leadRef = useRef<HTMLSpanElement>(null)
  const narrowLeadRef = useRef<HTMLSpanElement>(null)
  const toolsRef = useRef<HTMLSpanElement>(null)
  const measurementOptions = useRef({ compact: Boolean(props.compact), narrowLead: Boolean(props.narrowLead), baseMore })
  const measureContent = useRef<(() => void) | null>(null)
  /** What the bar gave up at the last measure, and how the keyboard comes along with it. */
  const stands = useRef({ given: NOTHING, narrow: false }), follow = useRef<(() => void) | null>(null)
  /** How wide the parts that left the bar were in it, so it knows when they fit again. */
  const known = useRef({ fields: 0, acts: 0 })
  const folded = given.tools
  const hasMore = baseMore || Boolean(props.moreFirst) || (folded && Boolean(props.compact)) || (narrow && Boolean(props.narrowLead))
  const [nameNode, setNameNode] = useState<HTMLElement | null>(null)
  const [viewsNode, setViewsNode] = useState<HTMLElement | null>(null)
  const [actsNode, setActsNode] = useState<HTMLElement | null>(null)
  const changed = useCallback(() => measureContent.current?.(), [])
  const places = useMemo<BarPlaces | null>(() => nameNode && viewsNode && actsNode
    ? { nodes: { name: nameNode, views: viewsNode, acts: actsNode }, given, narrow, changed } : null, [nameNode, viewsNode, actsNode, given, narrow, changed])
  const { places: tell } = props
  useLayoutEffect(() => { tell?.(places) }, [tell, places])
  useLayoutEffect(() => () => tell?.(null), [tell])
  // The page draws its half of what moved in the update this one starts, and only then is there something to focus.
  useLayoutEffect(() => {
    const back = follow.current
    follow.current = null
    if (back) queueMicrotask(back)
  }, [given, narrow])
  useLayoutEffect(() => {
    measurementOptions.current = { compact: Boolean(props.compact), narrowLead: Boolean(props.narrowLead), baseMore }
    measureContent.current?.()
  })
  useLayoutEffect(() => {
    const row = rowRef.current
    if (!row) return
    const intrinsicWidth = (node: HTMLElement | null): number => {
      if (!node) return 0
      const copy = node.cloneNode(true) as HTMLElement
      copy.removeAttribute('hidden')
      Object.assign(copy.style, { position: 'fixed', visibility: 'hidden', display: 'flex', width: 'max-content', maxWidth: 'none', minWidth: 'max-content', flex: 'none' })
      row.append(copy)
      const width = copy.getBoundingClientRect().width
      copy.remove()
      return width
    }
    /** How wide the views are as one button: the one that is on, its arrow, and the fact beside them. */
    const foldedViews = (tabs: HTMLElement | null): number => {
      if (!tabs) return 0
      const copy = tabs.cloneNode(true) as HTMLElement
      copy.removeAttribute('hidden')
      Object.assign(copy.style, { position: 'fixed', visibility: 'hidden', width: 'max-content' })
      row.append(copy)
      const wide = (selector: string): number => copy.querySelector(selector)?.getBoundingClientRect().width ?? 0
      const on = wide('[aria-selected="true"]'), fact = wide('[data-slot="tabs-trailing"]')
      copy.remove()
      return (on ? on + FRAME.bar.viewArrow : FRAME.bar.viewMin) + (fact ? fact + FRAME.bar.actGap : 0)
    }
    const measure = (): void => {
      const { compact, narrowLead, baseMore } = measurementOptions.current
      const width = row.getBoundingClientRect().width
      if (width <= 0) {
        // Nothing to measure in a bar nobody sees; but tools without a place in More stand in the bar.
        if (!compact && stands.current.given.tools) { stands.current = { ...stands.current, given: { ...stands.current.given, tools: false } }; setGiven(stands.current.given) }
        return
      }
      const isNarrow = width + 2 * FRAME.bar.pad < FRAME.bar.narrow
      const css = getComputedStyle(row)
      const metric = (name: string, fallback: number) => Number.parseFloat(css.getPropertyValue(name)) || fallback
      const title = row.querySelector<HTMLElement>('[data-topbar-title], [data-bar-name]')
      const floor = Math.min(intrinsicWidth(title), metric('--hd-bar-title-min', FRAME.bar.titleMin))
      const gap = metric('--hd-bar-gap', FRAME.bar.gap)
      const toolGap = metric('--hd-bar-tool-gap', FRAME.bar.toolGap)
      const part = (kind: 'fields' | 'acts', selector: string): number => {
        const node = row.querySelector<HTMLElement>(selector)
        if (!node) return known.current[kind] = 0
        return node.hidden ? known.current[kind] : known.current[kind] = node.getBoundingClientRect().width
      }
      const act = row.querySelector<HTMLElement>('[data-bar-act]'), tabs = row.querySelector<HTMLElement>('[data-bar-views]')
      const parts = { fields: part('fields', '[data-bar-fields]'), acts: part('acts', '[data-bar-act]'), views: intrinsicWidth(tabs), view: foldedViews(tabs) }
      const can: Record<BarGives, boolean> = { fields: parts.fields > 0, tools: compact, acts: parts.acts > 0 && Boolean(act?.hasAttribute('data-movable')), views: parts.views > 0 }
      const start = intrinsicWidth(narrowLead && isNarrow ? narrowLeadRef.current : leadRef.current)
      const tools = intrinsicWidth(toolsRef.current)
      const state = row.querySelector<HTMLElement>('[data-topbar="state"]')?.getBoundingClientRect().width ?? 0
      const more = baseMore ? row.querySelector<HTMLElement>('[data-topbar="more"]')?.getBoundingClientRect().width ?? FRAME.bar.iconButton : 0
      const titleCss = title ? getComputedStyle(title) : null
      const margins = (Number.parseFloat(titleCss?.marginLeft ?? '') || 0) + (Number.parseFloat(titleCss?.marginRight ?? '') || 0)
      // Read above the row, which has none of it once its tools are in More.
      const column = Math.max(0, (Number.parseFloat(getComputedStyle(row.parentElement ?? row).getPropertyValue('--frame-rail')) || 0) - FRAME.bar.pad)
      /** How wide the bar is with these parts given up. */
      const needs = (up: Record<BarGives, boolean>): number => {
        // Without its tools the bar keeps no room over the right column: nothing of it stands there.
        const rail = up.tools ? 0 : column
        const end = up.tools ? FRAME.bar.iconButton : tools + more + (tools && more ? toolGap : 0)
        const between = [up.fields ? 0 : parts.fields, up.acts ? 0 : parts.acts].filter(Boolean)
        // The name's own start over the page's words, and what the page's acts keep before the tools.
        const edges = (start ? 0 : FRAME.page.gutter - FRAME.bar.pad) + (between.length ? Math.min(Math.max(rail, 2), FRAME.page.gutter - FRAME.bar.gap) : 0)
        return start + floor + margins + (state ? state + gap : 0)
          + (parts.views ? (up.views ? parts.view : parts.views) + FRAME.bar.viewsAfterName : 0)
          + between.reduce((sum, one) => sum + one + FRAME.bar.actGap, 0)
          + edges + Math.max(end, rail) + gap * (start ? 3 : 2)
      }
      // A narrow bar says where you are first: its tools are in More on every page, as the arrows are.
      const next = { ...NOTHING, tools: isNarrow && can.tools }
      // An act the page has only a first row for stays until the views are one button.
      const order: readonly BarGives[] = act?.dataset.movable === 'last' ? ['fields', 'tools', 'views', 'acts'] : BAR_GIVES
      for (const one of order) {
        if (needs(next) <= width) break
        if (can[one]) next[one] = true
      }
      // What still does not fit is taken from the name, which is cut and whole on hover: the page's acts never leave the bar's end.
      const mark = row.querySelector('[data-bar-mark]')?.getBoundingClientRect().width ?? 0
      setTitleFloor(Math.max(0, floor - Math.max(0, needs(next) + (mark ? mark + FRAME.bar.actGap : 0) - width)))
      const was = stands.current
      if (was.narrow === isNarrow && BAR_GIVES.every(one => was.given[one] === next[one])) return
      follow.current ??= holdMovedFocus(row)
      stands.current = { given: next, narrow: isNarrow }
      setNarrow(isNarrow)
      setGiven(next)
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    const observed = new Set<Element>()
    let lastContent: string | null = null
    const syncContent = (): void => {
      const nodes = new Set<Element>([row, leadRef.current, toolsRef.current,
        row.querySelector('[data-topbar-title]'), row.querySelector('[data-topbar="state"]'), row.querySelector('[data-topbar="name"]'),
        row.querySelector('[data-topbar="views"]'), row.querySelector('[data-topbar="acts"]')].filter((node): node is Element => node !== null))
      for (const node of observed) if (!nodes.has(node)) { observer?.unobserve(node); observed.delete(node) }
      for (const node of nodes) if (!observed.has(node)) { observer?.observe(node); observed.add(node) }
      // Parent snapshots create new React nodes and callbacks even when the bar's
      // contents are unchanged. Only committed markup needs an intrinsic measure;
      // resize and font events still measure independently of this content check.
      const { compact, narrowLead, baseMore } = measurementOptions.current
      const content = `${compact}:${narrowLead}:${baseMore}:${new XMLSerializer().serializeToString(row)}`
      if (content === lastContent) return
      lastContent = content
      measure()
    }
    measureContent.current = syncContent
    syncContent()
    window.addEventListener('resize', measure)
    document.fonts?.addEventListener('loadingdone', measure)
    return () => { measureContent.current = null; observer?.disconnect(); window.removeEventListener('resize', measure); document.fonts?.removeEventListener('loadingdone', measure) }
  }, [])
  return <Bar as="header" data-content-inset="frame" corner={props.corner} className={`${styles.bar} hd-drag`}>
    <div ref={rowRef} data-slot="top-bar" data-fold={folded ? '1' : '0'} className={styles.row} style={{ '--topbar-title-floor': `${titleFloor}px` } as CSSProperties}>
      <div data-topbar="lead" className={`${styles.fixed} ${styles.lead}`}>
        <span ref={leadRef} data-topbar-full-lead data-moves="lead" hidden={narrow && Boolean(props.narrowLead)}>{props.lead}</span>
        {props.narrowLead && <span ref={narrowLeadRef} data-topbar-narrow-lead data-moves="lead" hidden={!narrow}>{props.narrowLead.lead}</span>}
      </div>
      <div data-topbar="place" className={styles.place}>
        {!props.placeAvatar && props.state && <div data-topbar="state" className={styles.fixed}>{props.state}</div>}
        {props.place != null && <div data-topbar-title className={styles.title} title={props.placeTitle} {...(props.heading ? { role: 'heading', 'aria-level': 1 } : {})}>
          {props.mark != null && !props.placeMenu && <span data-topbar="mark" className="inline-flex shrink-0" aria-hidden="true">{props.mark}</span>}
          {props.placeMenu ? <Popover title={props.placeTitle} triggerVariant={{ variant: 'ghost', size: 'sm', className: 'border-0 px-2' }} icons="all" panelWidth={props.placeAvatar ? 'wide' : 'content'}
            label={<span data-topbar-place-menu className={styles.placeMenu}>{props.placeAvatar && <span className="inline-flex shrink-0" aria-hidden="true">{props.placeAvatar}</span>}<Text role="section" truncate>{props.place}</Text><CaretIcon /></span>}>
            {close => <Menu close={close}>{props.placeMenu?.(close)}</Menu>}
          </Popover> : <Text role="section" truncate>{props.place}</Text>}
          {props.titleAside}
        </div>}
        <div ref={setNameNode} data-topbar="name" className={styles.name} />
        {props.placeAvatar && props.state && <div data-topbar="state" className={styles.fixed}>{props.state}</div>}
      </div>
      <div ref={setViewsNode} data-topbar="views" className={styles.views} />
      <div data-topbar="spacer" className={styles.spacer} />
      <div ref={setActsNode} data-topbar="acts" className={styles.acts} />
      <div data-topbar="tools" className={styles.tools}><span ref={toolsRef} data-topbar-full-tools data-moves="tools" hidden={folded} className={`${styles.fixed} ${styles.toolDoors}`}>{props.tools}</span>
        <div data-topbar="more" className={styles.fixed}>{hasMore && <Popover title="More" label={<MoreIcon />}
          triggerVariant={{ variant: 'ghost', size: 'icon-sm' }} icons="all">
          {close => <Menu close={close}>{props.moreFirst?.(close)}{narrow && props.narrowLead?.more(close)}{folded && props.compact?.more(close)}{moreRows(props, folded)(close)}</Menu>}
        </Popover>}</div>
      </div>
    </div>
  </Bar>
}

/** A fixed tool's 28px door with the drawing's small activity dot. */
export const TopBarToolButton = ({ attention = false, children, ...props }: ComponentProps<typeof Button> & { attention?: boolean }) =>
  <Button {...props} variant="ghost" size="icon-sm" className={styles.toolButton}>{children}
    {attention && <span data-slot="tool-dot" className={styles.dot} aria-hidden="true" />}
  </Button>
