import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { CrossIcon, MoreIcon, PlusIcon } from '../../components/Icons'
import { Button } from '../ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu'
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs'
import { DockPanelBar } from './DockPanel'
import styles from './WorkToolTabBar.module.css'

interface ToolTab {
  readonly value: string
  readonly label: string
  readonly icon: ReactNode
  readonly disabled?: string
  readonly select: () => void
}

/** The fixed tool pane's primary tabs. The terminal shells, browser pages and
 * other tool-specific choices stay in a second row owned by the active tool. */
export const WorkToolTabBar = ({ tabs, add, selected, panelId, onClose, leading, actions }: {
  readonly tabs: readonly ToolTab[]
  readonly add: readonly ToolTab[]
  readonly selected: string
  readonly panelId: string
  readonly onClose: () => void
  readonly leading?: ReactNode
  readonly actions?: ReactNode
}) => {
  const list = useRef<HTMLDivElement>(null)
  const measureRow = useRef<HTMLDivElement>(null)
  const moreButton = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const pickedFromMenu = useRef(false)
  const [visible, setVisible] = useState<readonly string[] | null>(null)
  const order = tabs.map(tab => tab.value).join(',')
  const visibleTabs = tabs.filter(tab => tab.value === selected || visible === null || visible.includes(tab.value))
  const hidden = tabs.filter(tab => !visibleTabs.includes(tab))
  useLayoutEffect(() => {
    const strip = list.current, row = measureRow.current
    if (!strip || !row) return
    const measure = () => {
      if (!strip.clientWidth) return
      const items = Array.from(row.children) as HTMLElement[]
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0
      const headerGap = parseFloat(getComputedStyle(strip.closest('header')!).columnGap) || 0
      const button = (closeButton.current?.offsetWidth ?? 0) + headerGap
      const available = strip.clientWidth + (moreButton.current ? button : 0)
      const total = items.reduce((width, item, i) => width + item.getBoundingClientRect().width + (i ? gap : 0), 0)
      const shown = new Set<string>()
      if (total > available) {
        const active = items.find(item => item.dataset.tool === selected)
        let room = available - button
        if (active) { shown.add(selected); room -= active.getBoundingClientRect().width + gap }
        for (const item of items) {
          if (item === active) continue
          const width = item.getBoundingClientRect().width
          if (width <= room) { shown.add(item.dataset.tool!); room -= width + gap }
        }
      } else {
        for (const item of items) shown.add(item.dataset.tool!)
      }
      const next = items.map(item => item.dataset.tool!).filter(key => shown.has(key))
      setVisible(old => old?.join(',') === next.join(',') ? old : next)
    }
    measure()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : undefined
    observer?.observe(strip)
    observer?.observe(row)
    return () => observer?.disconnect()
  }, [selected, order, Boolean(hidden.length)])

  const selectFromMenu = (item: ToolTab) => {
    item.select()
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true }))
  }
  const menu = (items: readonly ToolTab[], title: string, glyph: ReactNode, more = false) =>
    <DropdownMenu icons="all" onOpenChange={open => { if (open) pickedFromMenu.current = false }}>
      <DropdownMenuTrigger render={<Button ref={more ? moreButton : undefined} className="hd-no-drag" variant="ghost" size="icon-sm" aria-label={title} title={title}>{glyph}</Button>} />
      <DropdownMenuContent align="end" aria-label={title} finalFocus={() => pickedFromMenu.current
        ? list.current?.querySelector<HTMLElement>('[aria-selected="true"]') ?? true : true}>
        {items.map(item => <DropdownMenuItem key={item.value} icon={item.icon} label={item.label} disabled={Boolean(item.disabled)} title={item.disabled}
          onClick={() => { pickedFromMenu.current = true; selectFromMenu(item) }} />)}
      </DropdownMenuContent>
    </DropdownMenu>
  return <DockPanelBar data-work-pane-header contentInset="canvas" className={styles.bar}>
    {leading}
    <div className={styles.slot}>
      <div className={styles.measure} ref={measureRow} aria-hidden="true">
        {tabs.map(tab => <span key={tab.value} className={styles.tab} data-tool={tab.value}>{tab.icon}<span>{tab.label}</span></span>)}
      </div>
      {tabs.length ? <Tabs value={selected} onValueChange={value => tabs.find(tab => tab.value === value)?.select()}>
        <TabsList ref={list} variant="line" activateOnFocus aria-label="Open tools" className={styles.list}
          onKeyDownCapture={event => {
            if (!hidden.length || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
            const enabled = tabs.filter(tab => !tab.disabled)
            const index = enabled.findIndex(tab => tab.value === selected)
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1
              : (index + (event.key === 'ArrowLeft' ? -1 : 1) + enabled.length) % enabled.length
            if (enabled[next]) { event.preventDefault(); event.stopPropagation(); selectFromMenu(enabled[next]) }
          }}>
          {visibleTabs.map(tab => <TabsTrigger key={tab.value} value={tab.value} data-tool={tab.value} id={panelId + '-' + tab.value}
            className={styles.tab} aria-controls={panelId} aria-label={tab.label} title={tab.disabled ?? tab.label} disabled={Boolean(tab.disabled)}>
            {tab.icon}<span>{tab.label}</span>
          </TabsTrigger>)}
        </TabsList>
      </Tabs> : <span className={styles.heading}>Tools</span>}
    </div>
    {add.length > 0 && menu(add, 'Add tool', <PlusIcon />)}
    {hidden.length > 0 && menu(hidden, 'More tabs', <MoreIcon />, true)}
    {tabs.length > 0 && <Button ref={closeButton} className="hd-no-drag" variant="ghost" size="icon-sm" aria-label="Close selected tab" title="Close selected tab" onClick={() => {
      onClose()
      requestAnimationFrame(() => {
        const header = measureRow.current?.closest('header')
        const target = header?.querySelector<HTMLElement>('[aria-selected="true"], [aria-label="Add tool"]')
        target?.focus({ preventScroll: true })
      })
    }}><CrossIcon /></Button>}
    {actions}
  </DockPanelBar>
}
