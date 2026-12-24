import { useCallback, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'

import { CaretIcon, MoreIcon } from '../../components/Icons'
import { Menu, MenuItem, MenuSeparator } from './Menu'
import { Popover } from './Popover'
import { ToolPaneTabViewport } from '../ui/tool-pane'

export interface DocumentTab {
  readonly id: string
  readonly label: string
  readonly title?: string
}

const NO_EDGES = { start: false, end: false }

/** Keep the selected document in view and expose every clipped tab by name. */
export const DocumentTabStrip = ({
  tabs, value, onValueChange, children, menuActions, ...props
}: Omit<ComponentProps<typeof ToolPaneTabViewport>, 'edges'> & {
  tabs: readonly DocumentTab[]
  value: string | null
  onValueChange: (id: string) => void
  menuActions?: ReactNode
}) => {
  const strip = useRef<HTMLDivElement>(null)
  const focusTab = useRef<string | null>(null)
  const [clipped, setClipped] = useState<number[]>([])
  const measure = useCallback(() => {
    const node = strip.current
    if (!node || !node.clientWidth) return
    const bounds = node.getBoundingClientRect()
    const elements = [...node.querySelectorAll<HTMLElement>(':scope > [role="tab"]')]
    const active = elements.find(tab => tab.getAttribute('aria-selected') === 'true')
    const selected = active?.getBoundingClientRect()
    if (selected && selected.left < bounds.left) node.scrollLeft += selected.left - bounds.left
    else if (selected && selected.right > bounds.right) node.scrollLeft += selected.right - bounds.right
    const hidden: number[] = []
    elements.forEach((tab, index) => {
      const { left, right } = tab.getBoundingClientRect()
      const outside = tab !== active && (left < bounds.left - 1 || right > bounds.right + 1)
      tab.toggleAttribute('data-clipped', outside)
      if (outside) hidden.push(index)
    })
    setClipped(previous => previous.length === hidden.length && previous.every((index, at) => index === hidden[at]) ? previous : hidden)
    if (value != null && focusTab.current === value) {
      focusTab.current = null
      active?.focus({ preventScroll: true })
    }
  }, [value])

  // Titles can change independently of the active tab. Measure after each
  // commit and again when the viewport or any tab is resized.
  useLayoutEffect(measure)
  useLayoutEffect(() => {
    const node = strip.current
    if (!node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    for (const child of node.children) observer.observe(child)
    return () => observer.disconnect()
  }, [measure, tabs.length])

  return <>
    <ToolPaneTabViewport {...props} ref={strip} edges={NO_EDGES} wholeTabs role="tablist" onKeyDown={event => {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey ||
          !(event.target instanceof HTMLElement) || event.target.getAttribute('role') !== 'tab') return
      const at = tabs.findIndex(tab => tab.id === value)
      const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1)
        : event.key === 'ArrowLeft' ? tabs[(at + tabs.length - 1) % tabs.length]
        : event.key === 'ArrowRight' ? tabs[(at + 1) % tabs.length] : undefined
      if (!next || next.id === value) return
      event.preventDefault()
      focusTab.current = next.id
      onValueChange(next.id)
    }}>{children}</ToolPaneTabViewport>
    {(clipped.length > 0 || menuActions) && <Popover
      label={clipped.length > 0 ? <CaretIcon /> : <MoreIcon />} triggerVariant={{ variant: 'ghost', size: 'icon-sm' }}
      title={clipped.length > 0 ? `More tabs (${clipped.length})` : 'Tab actions'} align="right" icons="none">
      {close => <Menu close={close}>
        {clipped.map(index => tabs[index]).filter(tab => tab !== undefined).map(tab => (
          <MenuItem key={tab.id} label={tab.label} title={tab.title} onSelect={() => onValueChange(tab.id)} />
        ))}
        {clipped.length > 0 && menuActions && <MenuSeparator />}
        {menuActions}
      </Menu>}
    </Popover>}
  </>
}
