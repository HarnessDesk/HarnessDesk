import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'

import { cn } from '@/lib/utils'

import { Button } from '../ui/button'
import { DialogContent } from '../ui/dialog'
import { EmptyState } from '../ui/empty-state'
import { Separator } from '../ui/separator'
import { Keycap, NavigationList, Search, Text } from './Settings'
import styles from './CommandPalette.module.css'

type PanelProps = Omit<ComponentProps<typeof DialogContent>, 'bleed' | 'finalFocus' | 'inset' | 'placement' | 'viewportBounded' | 'width'>

/**
 * The fixed, viewport-bounded surface shared by the search palette.
 *
 * A palette is mounted only while it is open and its field takes focus as it
 * mounts, before the dialog records what had focus — so the dialog's own
 * return would hand focus back to that removed field, which lands on the
 * page. The panel therefore owns focus return: it reads the opener on its
 * first render and, once the panel is gone, gives focus back to it only if
 * focus fell to the page. A command that closed the palette by opening a
 * surface of its own (a dialog whose field took focus) keeps that focus.
 */
export const CommandPalettePanel = forwardRef<HTMLDivElement, PanelProps>(
  ({ className, ...props }, ref) => {
    const [opener] = useState(() => (typeof document === 'undefined' ? null : document.activeElement))
    useLayoutEffect(() => () => {
      queueMicrotask(() => {
        const active = document.activeElement
        if (opener instanceof HTMLElement && opener !== document.body && opener.isConnected && (!active || active === document.body)) {
          opener.focus({ preventScroll: true })
        }
      })
    }, [opener])
    return (
      <DialogContent
        {...props}
        ref={ref}
        finalFocus={false}
        bleed
        inset="dialog"
        placement="top"
        viewportBounded
        viewportHeight="palette"
        width="wide"
        surface="raised"
        className={cn(styles.surface, className)}
      />
    )
  },
)
CommandPalettePanel.displayName = 'CommandPalettePanel'

/** Header search without a second box or icon inset inside the panel. */
export const CommandPaletteSearch = (props: ComponentProps<typeof Search>) => (
  <Search {...props} size="bare" icon="none" className={cn(styles.search, props.className)} />
)

/** Type tabs and their tool-output filter wrap when the panel needs room. */
export const CommandPaletteControls = ({ children }: { children: ReactNode }) => (
  <div className={styles.controls}>{children}</div>
)

/** Divider between the search controls, results and keyboard hints. */
export const CommandPaletteDivider = (props: ComponentProps<typeof Separator>) => (
  <Separator {...props} className={cn(styles.separator, props.className)} />
)

/** Scrollable result list, inset to the panel's content edge. */
export const CommandPaletteResults = forwardRef<HTMLDivElement, ComponentProps<typeof NavigationList>>(
  ({ className, children, ...props }, ref) => {
    const space = useRef<HTMLDivElement>(null)
    const list = useRef<HTMLDivElement>(null)
    useImperativeHandle(ref, () => list.current!, [])
    useLayoutEffect(() => {
      const region = space.current
      const viewport = list.current
      if (!region || !viewport) return
      const measure = () => {
        const available = region.clientHeight
        const rows = viewport.querySelectorAll<HTMLElement>('[data-palette-result]')
        let whole = 0
        for (const row of rows) {
          const bottom = row.offsetTop + row.offsetHeight
          if (bottom > available) break
          whole = bottom
        }
        // Keep complete results above the footer on open. The full list is
        // still scrollable, including a result taller than the viewport.
        viewport.style.maxBlockSize = whole > 0 && whole < viewport.scrollHeight ? `${whole}px` : ''
      }
      measure()
      const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
      observer?.observe(region)
      return () => observer?.disconnect()
    }, [children])
    return <div ref={space} className={styles.resultsSpace}>
      <NavigationList {...props} ref={list} className={cn(styles.results, className)}>{children}</NavigationList>
    </div>
  },
)
CommandPaletteResults.displayName = 'CommandPaletteResults'

type ResultProps = Omit<ComponentProps<typeof Button>, 'children' | 'size' | 'variant'> & {
  readonly icon: ReactNode
  readonly label: ReactNode
  readonly meta?: ReactNode
  readonly metaInk?: 'secondary' | 'muted'
  /** `meta` describes the thing `label` names: the name is always whole, the description has at most one line. */
  readonly described?: boolean
  readonly shortcut?: string
  readonly match?: ReactNode
}

/** A title-led palette result with a trailing, right-aligned fact. The fact is cut to fit, so hover gives it whole. */
export const CommandPaletteResult = forwardRef<HTMLButtonElement, ResultProps>(
  ({ className, icon, label, meta, metaInk = 'muted', described, shortcut, match, title, ...props }, ref) => {
    const words = <>
      <Text as="span" role="subject" ink="primary" className={styles.resultTitle} data-palette-result-title="">{label}</Text>
      {meta != null && (
        <Text
          as="span"
          role={metaInk === 'secondary' ? 'meta' : 'muted'}
          ink={metaInk}
          className={styles.resultMeta}
          data-palette-result-meta=""
        >
          {meta}
        </Text>
      )}
    </>
    return <Button
      {...props}
      title={title ?? (typeof meta === 'string' ? meta : undefined)}
      ref={ref}
      type="button"
      variant="row"
      size="navigation-edge"
      className={cn(styles.result, className)}
      data-palette-result=""
      data-described={described ? '' : undefined}
      data-follows-highlight=""
    >
      <Text role="meta" className={styles.resultIcon} data-palette-result-icon="">{icon}</Text>
      {described ? <span className={styles.resultText}>{words}</span> : words}
      {shortcut && <Keycap emphasis>{shortcut}</Keycap>}
      {match != null && <Text role="meta" className={styles.resultMatch}>{match}</Text>}
    </Button>
  },
)
CommandPaletteResult.displayName = 'CommandPaletteResult'

/** An inline empty result state that stays on the list's reading edge. */
export const CommandPaletteEmpty = ({ children }: { children: ReactNode }) => (
  <EmptyState variant="inline" title={children} />
)

/** The compact keyboard-hint footer below the result list. */
export const CommandPaletteFooter = ({ children }: { children: ReactNode }) => (
  <div className={styles.footer} data-slot="command-palette-footer" aria-label="Keyboard hints">{children}</div>
)

/** A named action and the key that invokes it. */
export const CommandPaletteKeyHint = ({ label, keyName }: { label: string; keyName: string }) => (
  <span className={styles.keyHint}><Text role="meta">{label}</Text><Keycap>{keyName}</Keycap></span>
)
