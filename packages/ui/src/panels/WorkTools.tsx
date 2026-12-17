import { teamChangesUnavailable } from '../lib/team-changes'
import type { ReactNode } from 'react'
import { goalRunOf } from '../lib/goal-run'
import { toolOf, workToolTabs, type WorkTool } from '../state/frame-tools'
import { effectiveWindowMode } from '../editor'
import { MenuItem, TopBarToolButton, WorkToolTabBar } from '../design'
import { FilePlusIcon, FolderIcon, PanelRightIcon, TrajectoryIcon, GlobeIcon, MobileIcon, SquareMenuIcon, SessionIcon, TerminalIcon } from '../components/Icons'
import { isSimulatorCall } from '../components/SimulatorPane'
import { useActiveSession, useSnapshot, useStore } from '../state/context'
import { pageRailOpen, workRailOpen } from '../state/workbench'
const conversationTool = { value: 'conversation', label: 'Conversation', Icon: SessionIcon } as const
const detailsTool = { value: 'details', label: 'Details', Icon: PanelRightIcon } as const
const trajectoryTool = { value: 'activity', label: 'Trajectory', Icon: TrajectoryIcon } as const
const tools = [
  { value: 'terminal', label: 'Terminal', Icon: TerminalIcon },
  { value: 'changes', label: 'Changes', Icon: FilePlusIcon },
  { value: 'browser', label: 'Browser', Icon: GlobeIcon },
  { value: 'simulator', label: 'Simulator', Icon: MobileIcon },
  { value: 'files', label: 'Files', Icon: FolderIcon },
] as const
/** Subject cards are independent of the selected tool pane. */
export const WorkTools = ({ draft = false, changesRefusal, menu = false, close }: { draft?: boolean; changesRefusal?: string; menu?: boolean; close?: () => void }) => {
  const store = useStore(), snapshot = useSnapshot()
  const session = useActiveSession()
  const subject = store.workSubject()
  if (!subject) return null
  const current = snapshot.workbench.frameTools[subject]
  const simulatorVisible = !subject.startsWith('team:') && ((current?.tool === 'simulator' && current.open)
    || (subject.startsWith('session:') && (menu || session?.turns.some(turn => turn.items.some(isSimulatorCall)))))
  const sessionTools = simulatorVisible ? tools : tools.filter(one => one.value !== 'simulator')
  const available = effectiveWindowMode(snapshot.windowMode, snapshot.workbench) === 'editor'
    && subject.startsWith('session:') ? [conversationTool, ...sessionTools] : sessionTools
  const activate = (value: typeof available[number]['value']) => {
    const pressed = current?.open === true && current.tool === value
    if (!pressed && workToolTabs(snapshot.workbench, subject, snapshot.contributions).some(tab => toolOf(tab.mode) === value)) {
      store.selectWorkToolTab(value)
      return
    }
    if (value === 'browser' && !pressed) { void store.openBrowser(); return }
    store.chooseWorkTool(value, current?.tool === value ? current.mode : value, true)
  }
  return <>
    {menu ? <MenuItem icon={<SquareMenuIcon />} label="Toggle rail" selected={workRailOpen(snapshot.workbench)} onSelect={() => { store.toggleWorkRail(); close?.() }} /> : <>
      <TopBarToolButton data-work-rail-toggle aria-label="Toggle rail" title="Toggle rail"
        aria-expanded={workRailOpen(snapshot.workbench)} aria-pressed={workRailOpen(snapshot.workbench)} onClick={() => store.toggleWorkRail()}><SquareMenuIcon /></TopBarToolButton>
      <span data-work-tools-divider aria-hidden="true" />
    </>}
    {available.map(one => {
      const reason = draft && one.value === 'changes' ? 'Available after the first message' : one.value === 'changes' ? changesRefusal : undefined
      const pressed = current?.open === true && current.tool === one.value
      return menu ? <MenuItem key={one.value} icon={<one.Icon />} label={one.label} selected={pressed} disabled={reason ?? false}
        onSelect={() => { activate(one.value); close?.() }} /> : <TopBarToolButton key={one.value} data-work-tool={one.value} aria-label={one.label} title={reason ?? one.label}
        disabled={Boolean(reason)} aria-pressed={pressed} onClick={() => activate(one.value)}><one.Icon /></TopBarToolButton>
    })}
  </>
}
/** Every tab belongs to this work subject; only actual tools can enter the strip. */
/**
 * What an open tool's tab says. The Changes tool also holds the repository's
 * history, and its tab read "Changes" over the commit graph (#2450): the tab
 * names the view that is showing.
 */
export const workToolLabel = (mode: string | undefined, label: string): string => (mode === 'git' ? 'History' : label)

export const WorkPaneTabs = ({ subject, panelId, leading, actions }: { subject: string; panelId: string; leading?: ReactNode; actions: ReactNode }) => {
  const store = useStore(), snapshot = useSnapshot()
  const workbench = snapshot.workbench
  const intent = workbench.frameTools[subject]
  if (!intent) return null
  const onPage = workbench.navigation.current.kind !== 'work'
  const room = subject.startsWith('team:') ? subject.slice('team:'.length) : null
  const session = subject.startsWith('session:')
  const editor = session && effectiveWindowMode(snapshot.windowMode, workbench) === 'editor'
  const changesRefusal = room ? teamChangesUnavailable(snapshot, room)
    : subject.startsWith('draft:') ? 'Available after the first message' : undefined
  const descriptors = [...tools, trajectoryTool, detailsTool, conversationTool]
  const tabs = workToolTabs(workbench, subject, snapshot.contributions)
  const open = tabs.flatMap(tab => {
    const item = descriptors.find(one => one.value === toolOf(tab.mode))
    if (!item || (onPage && item.value !== 'terminal')) return []
    return [{ value: item.value, label: workToolLabel(tab.mode, item.label), icon: <item.Icon />,
      ...(item.value === 'changes' && item.value !== intent.tool ? { disabled: changesRefusal } : {}),
      select: () => store.selectWorkToolTab(item.value) }]
  })
  const add = onPage ? [] : descriptors.flatMap(item => {
    if (open.some(tab => tab.value === item.value)) return []
    if (item.value === 'conversation' && !editor) return []
    if (item.value === 'simulator' && !session) return []
    if (item.value === 'details' && !session && !(room && goalRunOf(room, snapshot.goals.get(room), snapshot.flowExecutions))) return []
    const select = (value: WorkTool) => {
      if (value === 'browser') store.openBrowser()
      else if (value === 'details' && session) store.openDetailsTab('agents')
      else if (value === 'details') store.chooseWorkTool('details', 'run-details')
      else store.chooseWorkTool(value)
    }
    return [{ value: item.value, label: item.label, icon: <item.Icon />, disabled: item.value === 'changes' ? changesRefusal : undefined,
      select: () => select(item.value) }]
  })
  return <WorkToolTabBar tabs={open} add={add} selected={intent.tool} panelId={panelId} leading={leading} actions={actions} onClose={() => store.closeWorkToolTab()} />
}

/** A destination page's rail, toggled from its bar the way a session's is. */
export const PageRailToggle = ({ page }: { page: string }) => {
  const store = useStore(), open = pageRailOpen(useSnapshot().workbench, page)
  return <TopBarToolButton data-work-rail-toggle aria-label="Toggle rail" title="Toggle rail"
    aria-expanded={open} aria-pressed={open} onClick={() => store.togglePageRail(page)}><SquareMenuIcon /></TopBarToolButton>
}
