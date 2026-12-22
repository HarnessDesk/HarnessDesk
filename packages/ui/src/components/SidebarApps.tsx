import { useEffect, useRef, useState } from 'react'

import { AppMark, Chip, ContextMenu, Dot, LeftColumnGroup, LeftColumnRow, MenuItem, MenuSeparator, ROW_STATE_TITLE, SidebarMenuState, Spinner, useContextMenu, type LeftColumnTrail } from '../design'
import { appActivity, appRowState, sidebarApps, type AppEntry, type AppRowState } from '../state/app-pages'
import { useSnapshot, useStore } from '../state/context'
import { ArrowRightIcon, HideIcon, PluginIcon, SettingsIcon, TrashIcon } from './Icons'
import { UninstallPlugin } from './UninstallPlugin'

/**
 * The sidebar's Apps group: one row per installed plugin with a screen of
 * its own, under the desk's own rows, sorted by name. It is not there at all
 * until an app is installed. A row's mark is the desk's, from the desk's
 * records; a page cannot set a badge, a count or a colour on it.
 */
export const SidebarApps = ({ selected }: { readonly selected: string | null }) => {
  const snapshot = useSnapshot()
  const apps = sidebarApps(snapshot.plugins, snapshot.hiddenApps)
  const store = useStore()
  const unread = apps.length > 0 && snapshot.pluginJobs === null && snapshot.status === 'open'
  // The rows say what a plugin's jobs are doing, so the list is read once an app is here; the host pushes every change after that.
  useEffect(() => { if (unread) void store.refreshJobs() }, [store, unread])
  if (apps.length === 0) return null
  return <LeftColumnGroup label="Apps">
    {apps.map(app => <AppRow key={app.id} app={app} selected={selected === app.id} />)}
  </LeftColumnGroup>
}

/** The row's one mark, in the order conversations use: Needs you, then a failure, then a job running. */
const trailOf = (state: AppRowState, progress: number | null): LeftColumnTrail | undefined => {
  switch (state.kind) {
    case 'needs-you': return { kind: 'mark', icon: <SidebarMenuState label="Needs you" title={ROW_STATE_TITLE.needsYou} tone="warning" state="limit" compact />, label: 'Needs you', title: ROW_STATE_TITLE.needsYou }
    case 'failed': return { kind: 'mark', icon: <Dot state="broken" variant="navigation" />, label: 'A job failed', title: state.title }
    case 'running': return { kind: 'mark', icon: <Spinner size="sm" aria-hidden />, label: 'A job is running', title: state.title,
      ...(progress !== null ? { prefix: `${Math.round(progress * 100)}%` } : {}) }
    default: return undefined
  }
}

const AppRow = ({ app, selected }: { readonly app: AppEntry; readonly selected: boolean }) => {
  const store = useStore()
  const menu = useContextMenu()
  const rowRef = useRef<HTMLButtonElement>(null)
  const [uninstall, setUninstall] = useState(false)
  const { pluginJobs, pendingConsent } = useSnapshot()
  const activity = appActivity(app.id, pluginJobs, pendingConsent)
  const state = appRowState(app.plugin, activity, selected)
  const open = () => store.openDestination({ kind: 'app', id: app.id })
  const title = state.kind === 'stopped' || state.kind === 'failed' || state.kind === 'running' ? `${app.name}\n${state.title}` : app.name
  return <>
    <LeftColumnRow ref={rowRef} label={app.name} title={title} selected={selected} onContextMenu={menu.open}
      icon={<AppMark icon={app.icon} fallback={<PluginIcon size={16} />} />}
      {...(state.kind === 'stopped' ? { badge: <Chip tone="neutral" variant="quiet" size="sm" label="Stopped" /> } : {})}
      trailing={trailOf(state, activity.running?.progress ?? null)} onClick={open}
      action={{ label: `Actions for ${app.name}`, expanded: menu.at !== null, onClick: event => { rowRef.current?.focus({ preventScroll: true }); menu.open(event) } }} />
    <ContextMenu at={menu.at} label={`Actions for ${app.name}`} onClose={menu.close} icons="all">
      <MenuItem icon={<ArrowRightIcon size={13} />} label="Open" onSelect={open} />
      <MenuItem icon={<SettingsIcon size={13} />} label="Plugin settings…" onSelect={() => store.openDestination({ kind: 'plugins', section: 'installed', id: app.id })} />
      <MenuItem icon={<HideIcon size={13} />} label="Hide from sidebar" title="It stays installed, in Customize › Plugins and ⌘K."
        onSelect={() => { void store.setAppHidden(app.id, true) }} />
      {app.plugin.identity.source.kind !== 'builtin' && <>
        <MenuSeparator />
        <MenuItem icon={<TrashIcon size={13} />} label="Uninstall…" danger onSelect={() => setUninstall(true)} />
      </>}
    </ContextMenu>
    {uninstall && <UninstallPlugin pluginId={app.id} name={app.name}
      onCancel={() => setUninstall(false)} onConfirmed={() => setUninstall(false)} />}
  </>
}
