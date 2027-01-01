// packages/ui/src/design/patterns/MainDestination.tsx
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { dismissOverlays } from '../../lib/overlays'
import styles from './MainDestination.module.css'
/** Keep work and visited pages mounted; only the active main layer is interactive.
 * Page scroll owners end above the measured floating result stack. */
export const MainDestination = ({ page, work, pages, heading }: {
  readonly page: boolean; readonly work: ReactNode; readonly pages?: ReactNode
  /** What the work in front is, as the screen's level-one heading; read by a screen reader, not drawn (#2400).
   * Only while the work is in front: a page brings its own h1, and a hidden one ahead of it is the first heading.
   * Drawn after the work, so the work's own text still leads the box it is in (the layout audits name a box by it). */
  readonly heading?: string
}) => {
  useLayoutEffect(() => { if (page) dismissOverlays() }, [page])
  useReturnFocusFromPages(page)
  return <div data-slot="main-destinations" className={styles.root}>
  <div data-slot="retained-work" {...(page ? { 'data-hidden': '' } : {})} inert={page} className={styles.work}>{work}{heading && !page && <h1 data-slot="work-heading" className="sr-only">{heading}</h1>}</div>
  <div data-slot="destination-pages" hidden={!page} inert={!page} className={styles.pages}>{pages}</div>
</div>
}
/**
 * Leaving the pages for the work gives the keyboard back to where it was when
 * they opened (#2396): the composer, the sidebar row, the button that opened
 * them. Only while nothing else has claimed it, so a page that sends the
 * person somewhere on purpose keeps that.
 */
const useReturnFocusFromPages = (page: boolean): void => {
  const before = useRef<HTMLElement | null>(null)
  const shown = useRef(page)
  useLayoutEffect(() => {
    if (page === shown.current) return
    shown.current = page
    if (page) {
      const active = document.activeElement
      before.current = active instanceof HTMLElement && active !== document.body ? active : null
      return
    }
    const target = before.current
    before.current = null
    const now = document.activeElement
    const lost = !now || now === document.body || now.closest('[data-slot="destination-pages"]') !== null
    if (target?.isConnected && lost && !target.closest('[inert]')) target.focus({ preventScroll: true })
  }, [page])
}

/** Where a page takes the keyboard when it opens: a field it marks, else its title, which stands in the window's bar. */
const PAGE_FOCUS = '[data-page-focus], h1'
const BAR_NAME = '[data-slot="top-bar"] :is(h1, [role="heading"][aria-level="1"])'

/**
 * A page that opens takes the keyboard (#2396). Focus left on the body, or on
 * the work the page now covers, made the next Tab start at the top of the
 * window, and a screen reader said nothing about the change of page. A page
 * that already put focus inside itself keeps it; one still loading is waited
 * for, unless the person moves the focus first.
 */
const focusArrivingPage = (body: HTMLElement): (() => void) => {
  const arrival = document.activeElement
  // The bar draws the page's name a step after the page itself, so its region is asked each time and watched too.
  const shell = body.closest('[data-slot="fixed-shell"]')
  const top = shell?.querySelector('[data-frame-region="top"]') ?? body.ownerDocument.querySelector('[data-slot="top-bar"]')
  const settle = (): boolean => {
    const now = document.activeElement
    if (body.contains(now) || now !== arrival && top?.contains(now)) return true
    if (now !== arrival && now !== document.body && now !== null) return true
    const target = [...body.querySelectorAll<HTMLElement>(PAGE_FOCUS), ...top?.querySelectorAll<HTMLElement>(BAR_NAME) ?? []]
      .find(node => !node.closest('[hidden], [inert]'))
    if (!target) return false
    if (!target.hasAttribute('tabindex') && !target.matches('input, textarea, select, button, a[href]')) target.tabIndex = -1
    target.focus({ preventScroll: true })
    return true
  }
  if (settle() || typeof MutationObserver === 'undefined') return () => {}
  const observer = new MutationObserver(() => { if (settle()) observer.disconnect() })
  observer.observe(body, { childList: true, subtree: true })
  if (top) observer.observe(top, { childList: true, subtree: true })
  return () => observer.disconnect()
}

/** Each visited page owns one scroll element for the current project. It keeps
 * its scrollbar's strip whether or not it scrolls, so a page and its name in
 * the bar stand still; `Page` takes the strip out of its own end gutter. */
export const DestinationBody = ({ active, id, scrollKey, scrollReturn = false, children }: {
  readonly active: boolean; readonly id: string; readonly children: ReactNode
  /** A sibling page sharing this scroll owner starts at the top. Omit for a targeted arrival. */
  readonly scrollKey?: string | undefined
  /** Coming back to a page, such as a list one of its items was opened from, finds it where it was left. */
  readonly scrollReturn?: boolean
}) => {
  const body = useRef<HTMLDivElement>(null)
  const left = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    if (scrollKey !== undefined && body.current) body.current.scrollTop = scrollReturn ? left.current.get(scrollKey) ?? 0 : 0
  }, [scrollKey, scrollReturn])
  useEffect(() => { const element = body.current; return active && element ? focusArrivingPage(element) : undefined }, [active])
  return <div ref={body} role="region" aria-label={id === 'changes-review' ? 'Changes review' : id.charAt(0).toUpperCase() + id.slice(1)} data-page-destination={id} hidden={!active} inert={!active} data-slot="destination-scroll" className={styles.body}
    onScroll={event => { if (scrollReturn && scrollKey !== undefined && event.target === event.currentTarget) left.current.set(scrollKey, event.currentTarget.scrollTop) }}>{children}</div>
}
