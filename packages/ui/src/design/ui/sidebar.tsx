import { cva, type VariantProps } from 'class-variance-authority'
import type * as React from 'react'

import { cn } from '@/lib/utils'
import './sidebar.css'

/*
 * Vendored from shadcn/ui's Base UI Sidebar grammar, adapted to the desk's
 * workbench. The workbench already owns width, collapse, resizing and the
 * narrow-window floating state; a second provider, shortcut, rail or Sheet
 * would give one sidebar two owners. This file supplies its presentational
 * parts, and leaves the outer column and its state to the workbench.
 *
 * Menu rows keep one measure at every size and density. Hover actions take
 * the end rail while marks step left. A full state chip uses its real width
 * at rest and yields to those actions; narrow state rows hide counts first. The app's document
 * rule draws the one focus ring.
 */

const sidebarMenuTrailingSlotClass =
  'sidebar-menu-trailing-slot absolute end-(--sidebar-menu-end-rail) top-1/2 z-10 inline-flex size-(--hd-icon-target) -translate-y-1/2 items-center justify-center rounded-md text-sidebar-foreground transition-colors'

const SidebarGroup = ({ className, inset = true, ...props }: React.ComponentProps<'section'> & { inset?: boolean }) => (
  <section data-slot="sidebar-group" data-sidebar="group" data-inset={inset ? undefined : 'false'} className={cn('relative flex w-full min-w-0 flex-col', inset ? 'px-(--hd-space-2)' : 'px-0', className)} {...props} />
)

const sidebarNestedClass = 'ms-(--hd-space-5) w-[calc(100%-var(--hd-space-5))] border-s border-sidebar-border ps-(--hd-space-2)'

const SidebarGroupContent = ({ className, nested = false, ...props }: React.ComponentProps<'div'> & { nested?: boolean }) => (
  <div data-slot="sidebar-group-content" data-sidebar="group-content" data-sidebar-indent={nested ? 'true' : undefined}
    className={cn('min-w-0 text-sm', className)} {...props} />
)

type SidebarMenuProps = { nested?: boolean; horizontal?: boolean; inset?: 'tree' | 'rail' } & (
  | ({ as: 'section' } & React.ComponentProps<'section'>)
  | ({ as?: 'ul' } & React.ComponentProps<'ul'>)
)
const SidebarMenu = (props: SidebarMenuProps) => {
  const { nested = false, horizontal = false, inset = 'tree' } = props
  const className = cn('flex w-full min-w-0 gap-0',
    horizontal ? 'flex-row items-center gap-(--hd-space-1) px-(--hd-space-2)' : 'flex-col',
    nested && (inset === 'rail' ? 'm-0 w-full border-0 p-0' : sidebarNestedClass), props.className)
  if (props.as === 'section') {
    const { as: _as, nested: _nested, horizontal: _horizontal, inset: _inset, ...rest } = props
    return <section data-slot="sidebar-menu" data-sidebar="menu" data-nested={nested ? 'true' : undefined} {...rest} className={className} />
  }
  const { as: _as, nested: _nested, horizontal: _horizontal, inset: _inset, ...rest } = props
  return <ul data-slot="sidebar-menu" data-sidebar="menu" data-nested={nested ? 'true' : undefined} {...rest} className={className} />
}

const SidebarMenuItem = ({ className, style, trailingActions = 1, trailingMarks = 0, ...props }: React.ComponentProps<'li'> & { trailingActions?: 1 | 2; trailingMarks?: 0 | 1 | 2 | 3 | 4 }) => (
  <li
    data-slot="sidebar-menu-item"
    data-sidebar="menu-item"
    data-sidebar-trailing-actions={trailingActions}
    data-sidebar-trailing-marks={trailingMarks}
    style={{
      ...style,
      '--sidebar-menu-trailing-actions': trailingActions,
      '--sidebar-menu-trailing-marks': trailingMarks,
    } as React.CSSProperties}
    className={cn(
      'group/menu-item relative min-w-0',
      className,
    )}
    {...props}
  />
)

const sidebarMenuButtonVariants = cva(
  'peer/menu-button flex w-full min-w-0 items-center gap-(--hd-space-2) overflow-hidden rounded-(--hd-nav-radius) ps-(--hd-sidebar-start-inset) text-left text-base text-sidebar-foreground transition-colors hover:bg-sidebar-accent focus-visible:bg-sidebar-accent active:bg-sidebar-accent disabled:pointer-events-none disabled:opacity-50 data-[active=true]:bg-(--hd-sidebar-selected) data-[active=true]:text-[var(--hd-sidebar-selected-foreground,var(--hd-foreground))] data-[active=true]:[&_[data-slot=text]]:text-[var(--hd-sidebar-selected-foreground,var(--hd-foreground))] data-[active=true]:[&_[data-role=meta]]:text-[var(--hd-sidebar-selected-muted-foreground,var(--hd-muted-foreground))] [&>svg]:size-4 [&>svg]:shrink-0',
  {
    variants: {
      size: {
      sm: 'min-h-(--hd-nav-h) h-(--hd-nav-h)',
        default: 'h-(--hd-nav-h)',
        lg: 'h-(--hd-control-h-lg)',
      },
    },
    defaultVariants: { size: 'default' },
  },
)

type SidebarMenuButtonVariants = VariantProps<typeof sidebarMenuButtonVariants>
type SidebarMenuButtonProps = Omit<React.ComponentProps<'button'>, 'children'> &
  SidebarMenuButtonVariants & {
    children?: React.ReactNode
    icon?: React.ReactNode
    iconSize?: 'default' | 'lg'
    label?: React.ReactNode
    trailingOverlay?: boolean
    labelEnd?: React.ReactNode
    labelTrailingContent?: boolean
    isActive?: boolean
    trailingActions?: 1 | 2
  }

const SidebarMenuButton = ({
  className,
  size = 'default',
  icon,
  iconSize = 'default',
  label,
  trailingOverlay = false,
  labelTrailingContent = false,
  labelEnd,
  children,
  isActive = false,
  trailingActions = 1,
  type = 'button',
  ...props
}: SidebarMenuButtonProps) => (
  <button
    type={type}
    data-slot="sidebar-menu-button"
    data-sidebar="menu-button"
    data-size={size}
    data-active={isActive ? 'true' : undefined}
    className={cn(sidebarMenuButtonVariants({ size }), className)}
    {...props}
  >
    {icon === undefined ? null : <span data-slot="sidebar-menu-icon" data-size={iconSize} className={cn('inline-flex shrink-0 items-center justify-center', iconSize === 'lg' ? 'size-6' : 'size-4')}>{icon}</span>}
    <span data-sidebar-menu-label="" data-slot="sidebar-menu-label" className={cn('block min-w-0 flex-1 truncate', labelEnd && 'flex items-center gap-(--hd-space-2)', (trailingOverlay || trailingActions === 2) && 'sidebar-menu-label-fade [mask-image:linear-gradient(to_right,black_calc(100%-var(--hd-space-8)),transparent)]')}>
      <span data-sidebar-menu-label-content="" data-slot="sidebar-menu-label-content" className={cn('block min-w-0 truncate', labelTrailingContent && 'pe-(--hd-space-8)', labelEnd && 'flex-1')}>{label ?? children}</span>
      {labelEnd}
    </span>
  </button>
)

type SidebarMenuActionProps = React.ComponentProps<'button'> & { showOnHover?: boolean }

const SidebarMenuAction = ({ className, showOnHover = false, type = 'button', ...props }: SidebarMenuActionProps) => (
  <button
    type={type}
    data-slot="sidebar-menu-action"
    data-sidebar="menu-action"
    {...(showOnHover ? { 'data-show-on-hover': '' } : {})}
    className={cn(
      sidebarMenuTrailingSlotClass,
      'bg-sidebar hover:bg-sidebar-accent focus-visible:bg-sidebar-accent',
      showOnHover && 'pointer-events-none opacity-0 data-[state=open]:pointer-events-auto data-[state=open]:opacity-100 data-[popup-open]:pointer-events-auto data-[popup-open]:opacity-100',
      className,
    )}
    {...props}
  />
)

const SidebarMenuBadge = ({ className, onClick, kind = 'mark', ...props }: React.ComponentProps<'span'> & { kind?: 'mark' | 'count' }) => {
  const mark = props.role === 'img'
  return (
    <span
      data-slot="sidebar-menu-badge"
      data-sidebar="menu-badge"
      data-sidebar-count={kind === 'count' ? '' : undefined}
      className={cn(sidebarMenuTrailingSlotClass, 'pointer-events-none whitespace-nowrap px-(--hd-space-1) text-xs tabular-nums transition-transform', mark && 'pointer-events-auto', className)}
      onClick={mark ? (event) => {
        onClick?.(event)
        const button = event.currentTarget.closest('[data-slot="sidebar-menu-item"]')?.querySelector<HTMLButtonElement>('[data-slot="sidebar-menu-button"]')
        button?.click()
      } : onClick}
      {...props}
    />
  )
}

export {
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
}
