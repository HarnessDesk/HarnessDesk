import { createContext, useContext, type ReactNode } from 'react'
import { Button } from '../ui/button'
import { NativeSelect } from '../ui/native-select'
import { Menu, MenuItem } from './Menu'
import { Popover } from './Popover'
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

/** Current choices, search and read actions in the first body block. A title
 * uses the page role on the content edge, with the primary choice and the
 * page's act on the right. Search and secondary choices follow at the page
 * stack gap; long titles and menu choices wrap within the page.
 *
 * The act is the page's one filled button and it stands last, on the content's
 * right edge, so it is in the same place on every page: a page is read from
 * its name to what can be done with it. A row under a title or beside a field
 * is 32px tall and so is the act; a bare tool row is 28px, like the tabs and
 * the View beside it. */
export const PageOptions = ({ title, choices = [], search, read, action, children }: {
  /** A standalone page names itself in the content column beside its own controls. */
  readonly title?: string
  readonly children?: ReactNode
  readonly choices?: readonly PageOption[]
  readonly search?: { readonly label: string; readonly value: string; readonly change: (value: string) => void }
  readonly read?: ReactNode
  readonly action?: { readonly label: string; readonly icon?: ReactNode; readonly disabled?: boolean | string
    /** A way out or an act on what is already here, not the thing this page is for: it is drawn as an outline. */
    readonly quiet?: boolean; readonly run: () => void }
}) => {
  const mode = useContext(ChoiceMode)
  const besideFields = Boolean(title || search || children) || choices.length > 0
  const verb = action && <Button variant={action.quiet ? 'outline' : 'default'} size={besideFields ? 'default' : 'sm'} aria-label={action.label} disabled={Boolean(action.disabled)} title={typeof action.disabled === 'string' ? action.disabled : undefined} onClick={action.run}>{action.icon}{action.label}</Button>
  const controls = (items: readonly PageOption[], primary = true, filters = true) => <div data-slot={title ? undefined : 'page-options'} data-page-controls className={styles.options}>
  {/* When the page was last read belongs beside the action that reads it again, not on a line of its own. */}
  {title && primary && read && <Text role="meta">{read}</Text>}
  {items.map(choice => {
    const current = choice.items.find(item => item.value === choice.value)
    return (choice.mode ?? mode) === 'menu'
    ? <Popover key={choice.id} title={choice.label} icons="none" disabled={choice.disabled} label={<><span className={styles.current}>{current?.label ?? choice.value}</span>{choice.showCount && current?.count !== undefined && <Text role="meta">{current.count}</Text>}<CaretIcon size={13} /></>}
        triggerVariant={{ variant: 'outline', size: 'wrap', className: choice.width === 'settings' ? styles.settingsChoice : undefined }}>{close => <Menu close={close}>
        {choice.items.map(item => <MenuItem key={item.value} label={item.label} value={item.count}
          title={item.title} selected={item.value === choice.value} disabled={item.disabled}
          onSelect={() => { choice.change(item.value); close() }} />)}
      </Menu>}</Popover>
    : <NativeSelect key={choice.id} aria-label={choice.label} value={choice.value} disabled={choice.disabled} width={choice.width}
        onChange={event => choice.change(event.target.value)}>
        {choice.items.map(item => <option key={item.value} value={item.value} disabled={Boolean(item.disabled)}>
          {item.label}{item.count === undefined ? '' : ` · ${item.count}`}
        </option>)}
      </NativeSelect>
  })}
  {filters && search && <Search label={search.label} placeholder={search.label} value={search.value} onChange={search.change} />}
  {!title && filters && read && <Text role="meta">{read}</Text>}
  {primary && children}
  {primary && verb}
</div>
  return title ? <div data-slot="page-options" className={styles.group}>
    <PageTitle title={title}>{controls(choices.slice(0, 1), true, false)}</PageTitle>
    {(choices.length > 1 || search) && controls(choices.slice(1), false)}
  </div> : controls(choices)
}

/** A page's name as its h1 and what the page can do at its end, on one line as
 * tall as the bar, so the title stands on the sidebar wordmark's line.
 * `PageOptions` heads a page with it; a pane heads its tabs with it
 * (`PaneTabsRow title`). */
export const PageTitle = ({ title, children }: { readonly title: ReactNode; readonly children?: ReactNode }) => (
  <div data-page-head className={styles.head}>
    <Text as="h1" role="page" className={styles.title}>{titleWords(title)}</Text>
    {children}
  </div>
)
