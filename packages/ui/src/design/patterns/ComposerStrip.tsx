import type { ComponentProps, ReactNode } from 'react'
import { ChevronIcon } from '../../components/Icons'
import { cn } from '../../lib/utils'
import { Button } from '../ui/button'
import { Text } from './Settings'
import styles from './ComposerStrip.module.css'

/**
 * One of the things that stand over the message box: the goal, a note, what
 * waits, what runs, whose turn it is. They all have one shell — the box's
 * width, one corner, one hairline, the page's own ground — so several of them
 * read as one stack with the box (docs/decisions.md, "What stands over the box
 * has one shell").
 *
 * What one line can say is one 36px line: what it is first, in full, then the
 * rest, cut where the line ends and whole on hover. A sentence that has to be
 * read is never cut: `whole` lets the shell grow, and its corner stays.
 *
 * Several of a kind rest as how many there are and the first one; a press
 * anywhere on the line opens them all under it (`fold`, `rows`).
 */
export const ComposerStrip = ({ mark, name, words, whole = false, floating = false, fold, rows, children, className, ...props }: ComponentProps<'div'> & {
  /** A dot, a spinner or a glyph: what kind of thing it is, or how it stands. */
  readonly mark?: ReactNode
  readonly name: ReactNode
  /** The rest of the line. A string is whole on hover. */
  readonly words?: ReactNode
  readonly whole?: boolean
  /** For a fact that comes and goes by itself: it stands in the air over a dock whose box rests, and takes no room. */
  readonly floating?: boolean
  /** There is more under the line: whether it is open, and what a press on it does. */
  readonly fold?: { readonly open: boolean; readonly show: string; readonly hide: string; readonly disabled?: boolean; readonly onToggle: () => void } | undefined
  /** What stands under the line while it is open. */
  readonly rows?: ReactNode
  /** What can be done about it, or a fact, at the end. */
  readonly children?: ReactNode
}) => <div data-slot="composer-strip" data-strip="" {...(whole ? { 'data-whole': '' } : {})} {...(floating ? { 'data-floating': '' } : {})} {...(fold && typeof words === 'string' ? { title: words } : {})} {...(fold?.open ? { 'data-open': '' } : {})} {...props} className={cn(styles.strip, className)}>
  <div className={styles.line} data-part="strip-line">
    {mark && <span className={styles.mark}>{mark}</span>}
    <span className={styles.words}>
      <Text role="navigation" truncate={words == null && !whole} title={words == null && typeof name === 'string' ? name : undefined} className={words == null ? styles.rest : styles.name}>{name}</Text>
      {words != null && <Text role="muted" ink="muted" truncate={!whole} title={typeof words === 'string' ? words : undefined} className={styles.rest}>{words}</Text>}
    </span>
    {(children || fold) && <span className={styles.end}>
      {children}
      {fold && <Button variant="muted" size="icon-xs" className={styles.toggle} aria-expanded={fold.open} aria-label={fold.open ? fold.hide : fold.show} disabled={fold.disabled} onClick={fold.onToggle}><ChevronIcon size={12} /></Button>}
    </span>}
  </div>
  {fold?.open && rows}
</div>

/** What an open strip holds, one row each. */
export const StripRows = ({ label, children }: { readonly label: string; readonly children: ReactNode }) =>
  <ul aria-label={label} className={styles.rows}>{children}</ul>

export const StripRow = ({ name, title, words, children }: {
  readonly name: ReactNode; readonly title?: string | undefined; readonly words?: ReactNode; readonly children?: ReactNode
}) => <li className={styles.line}>
  <Text role="muted" ink="primary" truncate title={title ?? (typeof name === 'string' ? name : undefined)} className={words == null ? styles.rest : styles.name}>{name}</Text>
  {words != null && <span className={styles.rest}>{words}</span>}
  {children && <span className={styles.end}>{children}</span>}
</li>
