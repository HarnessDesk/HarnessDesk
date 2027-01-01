import { CaretIcon } from '../components/Icons'
import { TerminalMenuItem } from '../components/TerminalToggle'
import { WindowControls, useHistoryInBar } from '../components/WindowControls'
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { BarAct, BarMark, BarPlacesProvider, Button, Menu, MenuLabel, MenuSeparator, TopBar, Popover, ViewRow, useBarPlaces, type BarPlaces, type TopBarProps, type TopBarAction } from '../design'
export type ViewSlots = Pick<TopBarProps, 'verb' | 'view'> & {
  readonly more?: readonly TopBarAction[]
  /** A reason that refuses every `more` row; More says it once above them. */
  readonly moreRefusal?: string | false
  /** The view has a place of its own for its act when the bar is too narrow for it. */
  readonly verbInPage?: boolean
  /** The act's glyph, while that place is scrolled out of sight: the bar shows it alone, so the act is still one press away. */
  readonly verbMark?: ReactNode
  /** `view` is a few menu rows: when the bar is too narrow for it they stand first in More, under this word, instead of in a row of their own in the page. */
  readonly viewInMore?: string
}
type Entry = {
  readonly base?: TopBarProps
  readonly view?: ViewSlots
  readonly more?: TopBarProps['more']
  readonly details?: ReactNode
}
type Published = { readonly value: Entry; readonly tokens: Partial<Record<keyof Entry, object>> }
const registry = () => {
  let entries = new Map<string, Published>()
  const claims = new Map<string, Partial<Record<keyof Entry, object>>>()
  let places = new Map<string, BarPlaces>(), bars = 0
  const listeners = new Set<() => void>()
  const emit = () => { for (const listener of listeners) listener() }
  const place = (owner: string, value: BarPlaces | null): void => {
    if ((places.get(owner) ?? null) === value) return
    places = new Map(places)
    if (value) places.set(owner, value)
    else places.delete(owner)
    emit()
  }
  const publish = <K extends keyof Entry>(owner: string, part: K, value: Entry[K], token: object): void => {
    if (claims.get(owner)?.[part] !== token) return
    const before = entries.get(owner)
    if (before?.tokens[part] === token && before.value[part] === value) return
    entries = new Map(entries).set(owner, {
      value: { ...before?.value, [part]: value }, tokens: { ...before?.tokens, [part]: token },
    })
    emit()
  }
  const remove = (owner: string, part: keyof Entry, token: object): void => {
    const before = entries.get(owner)
    if (before?.tokens[part] !== token) return
    const value = { ...before.value }, tokens = { ...before.tokens }
    delete value[part]; delete tokens[part]
    entries = new Map(entries)
    if (Object.keys(tokens).length) entries.set(owner, { value, tokens })
    else entries.delete(owner)
    emit()
  }
  return { claim: (owner: string, part: keyof Entry, token: object) => {
    claims.set(owner, { ...claims.get(owner), [part]: token })
  }, place, mountBar: () => { bars++; emit(); return () => { bars--; emit() } },
    /** The places of `owner`'s bar; null while the bar is another page's, undefined where no bar is drawn. */
    placesOf: (owner: string): BarPlaces | null | undefined => bars ? places.get(owner) ?? null : undefined, publish, remove, subscribe: (fn: () => void) => {
    listeners.add(fn); return () => { listeners.delete(fn) }
  }, getSnapshot: () => entries }
}
const emptyRegistry = registry()
const Context = createContext<ReturnType<typeof registry> | null>(null)
export const TopBarProvider = ({ children }: { children: ReactNode }) => {
  const value = useMemo(registry, [])
  return <Context.Provider value={value}>{children}</Context.Provider>
}
const usePart = <K extends keyof Entry>(owner: string, part: K, value: Entry[K], enabled: boolean): void => {
  const source = useContext(Context)
  const token = useRef<object>({})
  useLayoutEffect(() => {
    const identity = token.current
    if (enabled) source?.claim(owner, part, identity)
    return () => source?.remove(owner, part, identity)
  }, [source, owner, part, enabled])
  useLayoutEffect(() => {
    if (enabled) source?.publish(owner, part, value, token.current)
  }, [source, owner, part, value, enabled])
}
export const useTopBar = (owner: string, slots: TopBarProps, enabled = true): void => usePart(owner, 'base', slots, enabled)
export const useTopBarView = (owner: string, slots: ViewSlots, enabled = true): void => usePart(owner, 'view', slots, enabled)
export const useTopBarMore = (owner: string, rows: TopBarProps['more'], enabled = true): void => usePart(owner, 'more', rows, enabled)
export const useWorkDetails = (owner: string, body: ReactNode, enabled = true): void => usePart(owner, 'details', body, enabled)
export const useRegisteredOwner = (owner: string): boolean => {
  const source = useContext(Context)
  if (!source) throw new Error('useRegisteredOwner requires TopBarProvider')
  return useSyncExternalStore(source.subscribe,
    () => source.getSnapshot().get(owner)?.value.base !== undefined, () => false)
}
/** Whether `owner` has a rail to draw: a page earns the rail column only by registering one. */
export const useRegisteredDetails = (owner: string): boolean => {
  const source = useContext(Context) ?? emptyRegistry
  return useSyncExternalStore(source.subscribe,
    () => source.getSnapshot().get(owner)?.value.details != null, () => false)
}
const RailHost = createContext(false)
/** Set by the shell that draws page rails; a page mounted without one has no rail to toggle. */
export const PageRailHost = RailHost.Provider
export const usePageRailHost = (): boolean => useContext(RailHost)
const RailLeave = createContext<() => void>(() => undefined)
/** Set by the shell around the rail: puts a floating rail away, and does nothing for a rail standing beside the page. */
export const RailLeaveProvider = RailLeave.Provider
/** A rail row that takes the person somewhere else calls this after it opens it, so a floating rail does not stay over
 * where they went (#2175). */
export const useRailLeave = (): (() => void) => useContext(RailLeave)
export const WorkDetailsOutlet = ({ owner }: { owner: string }) => {
  const source = useContext(Context)
  if (!source) throw new Error('WorkDetailsOutlet requires TopBarProvider')
  const entries = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
  return entries.get(owner)?.value.details ?? null
}
/**
 * Gives the page under it the places of the window's bar (`BarPlaces`) while
 * the bar is this page's. `inFront` is false for a page kept behind another:
 * it draws no name and no act anywhere. Where no bar is drawn (a part shown on
 * its own), a page draws its head in place.
 */
export const BarPlacesScope = ({ owner, inFront = true, children }: { readonly owner: string; readonly inFront?: boolean; readonly children: ReactNode }) => {
  const source = useContext(Context) ?? emptyRegistry
  const places = useSyncExternalStore(source.subscribe, () => source.placesOf(owner), () => undefined)
  return <BarPlacesProvider value={places === undefined ? undefined : inFront ? places : null}>{children}</BarPlacesProvider>
}
const ViewVerb = ({ verb }: { readonly verb: TopBarAction }) => <Button variant={verb.quiet ? 'outline' : 'default'} size="sm" aria-label={verb.label}
  disabled={Boolean(verb.disabled)} title={typeof verb.disabled === 'string' ? verb.disabled : undefined} onClick={verb.run}>{verb.icon}{verb.label}</Button>
const ViewMenu = ({ view, rows = false }: { readonly view: NonNullable<ViewSlots['view']>; readonly rows?: boolean }) => <Popover narrowed={view.narrowed} title={view.label ?? 'View'} aria-label={view.label ?? 'View'}
  label={<>{view.label ?? 'View'}<CaretIcon /></>} icons={rows ? 'all' : 'none'} triggerVariant={{ variant: 'ghost', size: 'sm' }}>{close => rows ? <Menu close={close}>{view.content(close)}</Menu> : view.content(close)}</Popover>
/**
 * What the view in front can do. The bar takes one thing, since the window's
 * tools stand there too: the view's act, or its menu when it has no act.
 * What else there is stands over the view in one row of its own, `beside`
 * first; so does the act once the bar has no room for it, unless the view
 * draws it itself (`verbInPage`).
 */
export const WorkViewControlsOutlet = ({ owner, beside }: { readonly owner: string; readonly beside?: ReactNode }) => {
  const source = useContext(Context) ?? emptyRegistry
  const entries = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
  const slots = entries.get(owner)?.value.view
  const menu = slots?.view && !slots.view.disabled ? <ViewMenu view={slots.view} rows={Boolean(slots.viewInMore)} /> : null
  const act = slots?.verb ? <ViewVerb verb={slots.verb} /> : menu
  const given = useBarPlaces()?.given.acts ?? false
  const ends = [slots?.verb ? menu : null, given && !(slots?.verb ? slots.verbInPage : slots?.viewInMore) ? act : null]
  return <>
    {act && <BarAct movable>{act}</BarAct>}
    {given && slots?.verb && slots.verbInPage && slots.verbMark != null && <BarMark><Button variant="outline" size="icon-sm" aria-label={slots.verb.label} disabled={Boolean(slots.verb.disabled)}
      title={slots.verb.disabled || slots.verb.label} onClick={slots.verb.run}>{slots.verbMark}</Button></BarMark>}
    {(beside || ends.some(Boolean)) && <ViewRow beside={beside}>{ends[0]}{ends[1]}</ViewRow>}
  </>
}
export const TopBarOutlet = ({ owner, fallback }: { owner: string; fallback: TopBarProps }) => {
  const source = useContext(Context)
  if (!source) throw new Error('TopBarOutlet requires TopBarProvider')
  const entries = useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot)
  const current = entries.get(owner)?.value
  const base = current?.base ?? fallback
  const { place, mountBar } = source
  useLayoutEffect(mountBar, [mountBar])
  const [given, setGiven] = useState(false)
  const places = useCallback((value: BarPlaces | null) => { place(owner, value); setGiven(value?.given.acts ?? false) }, [place, owner])
  const choice = given && current?.view?.viewInMore && !current.view.verb ? current.view.view : undefined
  // Under 700px the arrows are in More on every page, whatever else its bar holds; the sidebar's button stays.
  const history = useHistoryInBar() && base.lead != null
  return <TopBar {...base} places={places} verb={base.verb}
    moreFirst={choice && (close => <><MenuLabel>{current?.view?.viewInMore}</MenuLabel>{choice.content(close)}<MenuSeparator /></>)}
    {...(history ? { narrowLead: { lead: <WindowControls history={false} />, more: (close: () => void) => <WindowControls menu close={close} /> } } : {})}
    view={undefined}
    more={(close, compact) => <>{base.more(close)}{current?.more?.(close)}{base.terminal && !compact && <TerminalMenuItem close={close} />}</>} extraMore={current?.view?.more} extraMoreRefusal={current?.view?.moreRefusal} />
}
