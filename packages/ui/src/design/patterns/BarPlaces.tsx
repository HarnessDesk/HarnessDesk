import { createContext, useContext, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { renderShellSlot } from '../ui/dialog'
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs'
import { CaretIcon } from '../../components/Icons'
import { Menu, MenuItem } from './Menu'
import { Popover } from './Popover'
import { Dot } from './Settings'
import styles from './BarPlaces.module.css'

/**
 * The places of the window's bar that the page under it fills: its name, its
 * views, and what can be done on it. One row says all of it, so no page draws
 * a head of its own (docs/decisions.md, "One row says where you are").
 *
 * A page fills a place through a portal. What stands in the bar still belongs
 * to its page: a search field keeps its words as it is typed in, a menu keeps
 * its state. Three cases, one for each value of the context:
 *
 *   places     the bar over this page: its parts are drawn there
 *   null       there is a bar, but another page has it: they are drawn nowhere
 *   undefined  no bar at all (a test, the gallery): they are drawn in place
 */
export type BarPlace = 'name' | 'views' | 'acts'
/** What a bar too narrow for everything gives up, in this order, one after the other. */
export const BAR_GIVES = ['fields', 'tools', 'acts', 'views'] as const
export type BarGives = (typeof BAR_GIVES)[number]
export interface BarPlaces {
  readonly nodes: Readonly<Record<BarPlace, HTMLElement>>
  readonly given: Readonly<Record<BarGives, boolean>>
  /** Too narrow for a page to have a head of its own under it (`FRAME.bar.narrow`): then the bar names every page. */
  readonly narrow: boolean
  /** A part changed what it draws: measure again. */
  readonly changed: () => void
}

const Places = createContext<BarPlaces | null | undefined>(undefined)
export const BarPlacesProvider = Places.Provider
export const useBarPlaces = (): BarPlaces | null | undefined => useContext(Places)

/** Draws its children in one place of the bar. */
export const BarPart = ({ place, children }: { readonly place: BarPlace; readonly children: ReactNode }) => {
  const bar = useBarPlaces()
  useLayoutEffect(() => { bar?.changed() })
  if (bar === undefined) return <>{children}</>
  return bar && renderShellSlot(children, bar.nodes[place])
}

/**
 * What a page can do, in the bar. `movable`: the page has a place of its own
 * for it when the bar has none. One with a natural place there (a run's Stop at
 * the end of its Flow) goes before the views do; one the page has only its
 * first row for goes `last`.
 */
export const BarAct = (props: ActProps) => <BarPart place="acts"><Act {...props} /></BarPart>

interface ActProps { readonly movable?: boolean | 'last'; readonly children: ReactNode }

/**
 * The act by itself, for a page that puts more than one part in the same place: drawn in one `BarPart` they stand in
 * the order they are written, while parts of their own stand in the order they came.
 */
export const Act = ({ movable = false, children }: ActProps) => {
  const bar = useBarPlaces(), given = movable && bar?.given.acts
  return <span data-bar-act {...(movable ? { 'data-moves': 'acts', 'data-movable': movable === 'last' ? 'last' : '' } : {})} hidden={given || undefined} className={styles.act}>{given ? null : children}</span>
}

/**
 * The page's own place for an act its bar had no room for. It scrolls with the
 * page, so it says when it is out of sight, and the bar shows the act's mark
 * until it is back (`BarMark`): a Stop is one press away wherever the page is.
 * A strip of it at the page's edge is not something to press.
 */
const IN_SIGHT = 0.6
export const ActInPage = ({ onSight, children }: { readonly onSight: (seen: boolean) => void; readonly children: ReactNode }) => {
  const place = useRef<HTMLSpanElement>(null)
  const tell = useRef(onSight)
  useLayoutEffect(() => { tell.current = onSight })
  useEffect(() => {
    if (!place.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => { const last = entries.at(-1); if (last) tell.current(last.intersectionRatio >= IN_SIGHT) }, { threshold: [0, IN_SIGHT, 1] })
    observer.observe(place.current)
    return () => { observer.disconnect(); tell.current(true) }
  }, [])
  return <span ref={place} data-act-in-page data-moves="acts" className={styles.act}>{children}</span>
}

/** The mark of an act that is out of sight in the page. The name gives way to it. */
export const BarMark = ({ children }: { readonly children: ReactNode }) => <BarPart place="acts"><span data-bar-mark className={styles.act}>{children}</span></BarPart>

export interface BarView {
  readonly value: string
  readonly label: string
  readonly count?: number
  readonly title?: string
  /** Something behind this view waits for the person. */
  readonly waiting?: boolean
}

/**
 * A page's views, after its name. A bar too narrow for all of them says the
 * one that is on, and its arrow opens the others. A press on the view that is
 * on goes there again: a page may show something inside it (a Team's Findings).
 */
export const BarViews = ({ label, items, value, onChange, trailing }: {
  readonly label: string
  readonly items: readonly BarView[]
  readonly value: string
  readonly onChange: (value: string) => void
  /** A short fact about one of them that changes ("3 low"). */
  readonly trailing?: ReactNode
}) => {
  const given = useBarPlaces()?.given.views ?? false
  const on = items.find(one => one.value === value)
  const waits = items.some(one => one.waiting)
  return <BarPart place="views">
    <span data-bar-views data-moves="views" hidden={given} className={styles.views}>
      <Tabs value={value} trailing={trailing} onValueChange={next => onChange(String(next))}>
        <TabsList aria-label={label} data-look="quiet">{items.map(view => <TabsTrigger key={view.value} value={view.value} data-bar-tab={view.value} count={view.count} title={view.title}
          onClick={view.value === value ? () => onChange(value) : undefined}>{view.waiting && <Dot tone="warning" pulse aria-hidden />}{view.label}</TabsTrigger>)}</TabsList>
      </Tabs>
    </span>
    {given && <span data-bar-view data-moves="views" className={styles.view}>
      <Popover title={label} aria-label={[on ? `${label}: ${on.label}` : label, waits && 'something waits for you'].filter(Boolean).join(', ')} icons="none" triggerVariant={{ variant: 'secondary', size: 'sm' }}
        label={<>{waits && <Dot tone="warning" pulse aria-hidden />}{on?.label ?? 'Views'}<CaretIcon /></>}>
        {close => <Menu close={close}>{items.map(view => <MenuItem key={view.value} label={view.label} value={view.count} title={view.title} badge={view.waiting && <Dot tone="warning" role="img" aria-label="waits for you" />}
          selected={view.value === value} onSelect={() => { onChange(view.value); close() }} />)}</Menu>}
      </Popover>
      {trailing}
    </span>}
  </BarPart>
}

/** One low row over a page, for what the bar has no place for: what stands beside the view, then its menu. The words of
 * both stand on the page's edges. */
export const ViewRow = ({ beside, children }: { readonly beside?: ReactNode; readonly children?: ReactNode }) =>
  <div data-slot="work-view-row" className={styles.row}><span className={styles.beside}>{beside}</span><span data-moves="acts" className={styles.end}>{children}</span></div>
