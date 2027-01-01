import { createContext, useContext, type ReactNode } from 'react'
import { Button } from '../ui/button'
import { NativeSelect } from '../ui/native-select'
import { Menu, MenuItem } from './Menu'
import { Popover } from './Popover'
import { Act, BarPart, BarPlacesProvider, useBarPlaces } from './BarPlaces'
import { PageMeasure } from './Page'
import { Search, Text } from './Settings'
import { CaretIcon } from '../../components/Icons'
import { titleWords } from '../../lib/whole-tokens'
import styles from './PageOptions.module.css'
/** Current page choices, search and read actions in the first body block, wrapping within the page. */
export interface PageOption {
  readonly id: string; readonly label: string; readonly value: string
  readonly items: readonly { readonly value: string; readonly label: string; readonly count?: number; readonly disabled?: string | false; readonly title?: string }[]
  readonly change: (value: string) => void
  readonly mode?: 'select' | 'menu'
  readonly disabled?: boolean
  /** Align the choice with other controls in a settings card. */
  readonly width?: 'settings'
  /** Keep the selected section's size visible beside its label. */
  readonly showCount?: boolean
}
/*
  How a page draws a choice that does not say. A native <select> is the
  default: forms and tests can drive it. Its popup, though, is drawn by the
  system outside the page, so no picture of the window ever shows it, and a
  control driven through one (the phone's view of the desk, a test desk)
  opens nothing visible: the Dashboard's range, measure and chart controls
  looked dead (UX round 12-15). A page made of such controls says so once,
  with `PageOptionsMenus`, and every choice on it opens an in-page menu.
*/
const ChoiceMode = createContext<'select' | 'menu'>('select')

/** Every page choice under it opens an in-page menu unless the choice names its own mode. */
export const PageOptionsMenus = ({ children }: { readonly children?: ReactNode }) =>
  <ChoiceMode.Provider value="menu">{children}</ChoiceMode.Provider>

/** What a page is called, what narrows it and what can be done on it.
 *
 * With a `title` it is the page's head, and the head is the window's bar
 * (`BarPlaces`): the name over the page's first words, then search, the
 * choices and, last, the page's act, so the act is in the same place on every
 * page. Nothing of it is drawn in the page. A bar too narrow for all of it
 * gives search and the choices to the page's first row, and last the act.
 *
 * A page whose column is centred (Settings, one Agent) names itself in the
 * page: its name in the bar stood alone over the middle of the window, higher
 * than the sidebar's wordmark and smaller. There it stands on the wordmark's
 * line in the wordmark's size, with what can be done at its end. In a narrow
 * window it is in the bar like every other.
 *
 * Without a title it is a row of a page's own controls. The act is the page's
 * one filled button and it stands last, on the content's right edge. A row
 * beside a field is 32px tall and so is the act; a bare tool row is 28px, like
 * everything in the bar. */
export const PageOptions = ({ title, about, choices = [], search, read, action, children }: {
  /** The page's name. */
  readonly title?: string
  /** What the page is for, on the name's hover. A fact that varies, or a consequence, is said in the page. */
  readonly about?: string
  readonly children?: ReactNode
  readonly choices?: readonly PageOption[]
  readonly search?: { readonly label: string; readonly value: string; readonly change: (value: string) => void }
  /** When the page was last read: on the hover of the act that reads it again. */
  readonly read?: ReactNode
  readonly action?: { readonly label: string; readonly icon?: ReactNode; readonly disabled?: boolean | string
    /** A way out or an act on what is already here, not the thing this page is for: it is drawn as an outline. */
    readonly quiet?: boolean; readonly run: () => void }
}) => {
  const mode = useContext(ChoiceMode), bar = useBarPlaces()
  const narrows = Boolean(search) || choices.length > 0
  const own = useOwnHead()
  const away = { fields: !own && (bar?.given.fields ?? false), acts: !own && (bar?.given.acts ?? false) }
  const small = title !== undefined && !away.fields || !(search || children || narrows)
  const readWords = title !== undefined && typeof read === 'string' ? read : undefined
  const verb = action && <Button variant={action.quiet ? 'outline' : 'default'} size={title !== undefined && !(away.acts && narrows) || small ? 'sm' : 'default'} aria-label={action.label} disabled={Boolean(action.disabled)}
    title={typeof action.disabled === 'string' ? action.disabled : readWords} onClick={action.run}>{action.icon}{action.label}</Button>
  const drawn = choices.map(choice => {
    const current = choice.items.find(item => item.value === choice.value)
    return (choice.mode ?? mode) === 'menu'
    ? <Popover key={choice.id} title={choice.label} icons="none" disabled={choice.disabled} label={<><span className={styles.current}>{current?.label ?? choice.value}</span>{choice.showCount && current?.count !== undefined && <Text role="meta">{current.count}</Text>}<CaretIcon size={13} /></>}
        triggerVariant={{ variant: 'outline', size: small ? 'sm' : 'wrap', className: choice.width === 'settings' ? styles.settingsChoice : undefined }}>{close => <Menu close={close}>
        {choice.items.map(item => <MenuItem key={item.value} label={item.label} value={item.count}
          title={item.title} selected={item.value === choice.value} disabled={item.disabled}
          onSelect={() => { choice.change(item.value); close() }} />)}
      </Menu>}</Popover>
    : <NativeSelect key={choice.id} aria-label={choice.label} value={choice.value} disabled={choice.disabled} width={choice.width} controlSize={small ? 'compact' : undefined}
        onChange={event => choice.change(event.target.value)}>
        {choice.items.map(item => <option key={item.value} value={item.value} disabled={Boolean(item.disabled)}>
          {item.label}{item.count === undefined ? '' : ` · ${item.count}`}
        </option>)}
      </NativeSelect>
  })
  const field = search && <Search size={small ? 'bar' : 'default'} label={search.label} placeholder={search.label} value={search.value} onChange={search.change} />
  if (title === undefined) return <div data-slot="page-options" data-page-controls className={styles.options}>
    {drawn}{field}{read && <Text role="meta">{read}</Text>}{children}{verb}
  </div>
  const act = Boolean(children || verb) && <>{children}{verb}</>
  const head = <>
    <PageName title={title} about={about} own={own} />
    {/* One place for both, so that a choice which comes later still stands before the act. */}
    {(narrows || act) && <BarPart place="acts">
      {narrows && <span data-bar-fields data-moves="fields" hidden={away.fields} className={styles.fields}>{!away.fields && <>{field}{drawn}</>}</span>}
      {act && <Act movable="last">{act}</Act>}
    </BarPart>}
  </>
  if (bar === undefined || own) return <BarPlacesProvider value={undefined}><div data-slot="page-options" data-page-head {...(own ? { 'data-own': '' } : {})} className={styles.head}>{head}</div></BarPlacesProvider>
  const fields = away.fields && narrows, last = away.acts && act
  return <>{head}{(fields || last) && <div data-slot="page-options" data-page-controls className={styles.first}>
    {fields && <span data-moves="fields" className={styles.narrows}>{field}{drawn}</span>}
    {last && <span data-moves="acts" className={styles.act}>{act}</span>}
  </div>}</>
}

/** Whether the page around this has a head of its own: its column is centred, and the window has the room. */
const useOwnHead = (): boolean => {
  const measure = useContext(PageMeasure), bar = useBarPlaces()
  return (measure === 'settings' || measure === 'reading') && bar !== undefined && !bar?.narrow
}

/** A page's name, the page's h1, in the bar. `Page` says how wide the page is, so the name stands over its words. */
export const PageName = ({ title, about, own = false }: { readonly title: ReactNode; readonly about?: string; readonly own?: boolean }) => {
  const measure = useContext(PageMeasure)
  return <BarPart place="name"><span data-bar-name data-measure={measure} className={styles.name}>
    <Text as="h1" role={own ? 'page' : 'section'} truncate title={[typeof title === 'string' ? title : undefined, about].filter(Boolean).join(' — ') || undefined} className={styles.title}>{titleWords(title)}</Text>
  </span></BarPart>
}
