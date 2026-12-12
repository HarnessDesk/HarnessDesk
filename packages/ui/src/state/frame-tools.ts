import type { CapabilityContribution } from '@harnessdesk/protocol'
import { fixedSubject, dock, dockViews, replaceView, activate, activeView, focusView, type Workbench } from './workbench'
import { findPane, sameView, type PaneView } from './layout'

export type WorkTool = 'conversation' | 'details' | 'changes' | 'activity' | 'browser' | 'simulator' | 'terminal' | 'files'
export interface WorkToolTab {
  readonly mode: string
  /** Exact resource that was showing when its tab moved to the background. */
  readonly mount?: string
}

export interface ToolIntent {
  /** Older layouts and single tools need only the selected tool and mode. */
  readonly tabs?: readonly WorkToolTab[]
  readonly tool: WorkTool
  readonly mode: string
  readonly open: boolean
  readonly railOpen?: boolean
  /** An explicit reveal beside the current tool; a different tool gets priority. */
  readonly railWithTool?: boolean
  readonly expanded?: boolean
  /** The selected shell belongs to this subject, independently of the shared cache. */
  readonly selectedTerminal?: string
  /** Conversation mode's panel, restored when this Editor visit ends. */
  readonly beforeEditor?: Omit<ToolIntent, 'beforeEditor'> & { readonly mount?: string }
}
export interface FixedToolContext { readonly editor: boolean; readonly view: PaneView }
export const conversationToolContext = (before: Workbench, editor: boolean): FixedToolContext => ({ editor, view: findPane(before.main, before.main.focused)!.view })
export const toolOf = (kind: string): WorkTool | null => {
  if (kind === 'terminal' || kind === 'files' || kind === 'simulator') return kind
  if (kind === 'conversation') return 'conversation'
  if (['run-details', 'agents', 'plugin', 'details'].includes(kind)) return 'details'
  if (kind === 'changes' || kind === 'git') return 'changes'
  if (kind === 'file' || kind === 'preview') return 'files'
  if (['activity', 'trajectory', 'tasks'].includes(kind)) return 'activity'
  return kind === 'browser' ? 'browser' : null
}
/** Retained compatibility payloads do not grant an undeclared fixed-panel mount. */
export const supportsFixedTool = (view: PaneView, contributions: readonly CapabilityContribution[] = [], context?: FixedToolContext): boolean => {
  if (view.kind === 'conversation') return context?.editor === true && view.session !== null && context.view.kind === 'conversation' && view.session === context.view.session
  if (!toolOf(view.kind)) return false
  if (view.kind !== 'plugin') return true
  if (!view.mounts.includes('right')) return false
  const current = contributions.find(one => one.kind === 'ui' && String(one.id) === view.contribution)
  // No loaded contribution keeps the existing unavailable-plugin placeholder.
  // An available declaration is authoritative, including an inline-only one.
  return current?.kind !== 'ui' || current.mounts?.includes('right') === true
}

/** Shared refusal for explicit cache consumers, before any legacy reveal fallback. */
export const fixedToolRefusal = (before: Workbench, id: string, contributions: readonly CapabilityContribution[] = []): string | null => {
  const held = [...dockViews(before.right), ...dockViews(before.bottom)].find(one => one.id === id)
  if (!held || !toolOf(held.view.kind)) return null
  if (!supportsFixedTool(held.view, contributions)) return 'This plugin panel does not support the fixed right panel.'
  const owner = before.toolOwners[id]
  return owner && !before.frameSubjects[owner] ? 'This tool’s work is no longer available.' : null
}

/** Removal revokes navigation, while resource payloads and their original owners stay retained. */
export const forgetFrameSubject = (before: Workbench, subject: string): Workbench => {
  if (!before.frameSubjects[subject] && !before.frameTools[subject]) return before
  const { [subject]: _scope, ...frameSubjects } = before.frameSubjects
  const { [subject]: _intent, ...frameTools } = before.frameTools
  return { ...before, frameSubjects, frameTools }
}

export const chooseTool = (before: ToolIntent | undefined, tool: WorkTool, mode = tool as string, toggle = false): ToolIntent => ({
  ...(before?.selectedTerminal ? { selectedTerminal: before.selectedTerminal } : {}),
  ...(before?.beforeEditor ? { beforeEditor: before.beforeEditor } : {}),
  ...(before?.railOpen === undefined ? {} : { railOpen: before.railOpen }),
  ...(before?.open && before.tool === tool && before.mode === mode && before.railWithTool ? { railWithTool: true } : {}),
  ...(before?.expanded === undefined ? {} : { expanded: toggle && before.open && before.tool === tool && before.mode === mode ? false : before.expanded }),
  tool, mode, open: !(toggle && before?.open && before.tool === tool && before.mode === mode),
})
/** A single-tool saved layout already describes its sole tab. */
const intentTabs = (intent: ToolIntent | undefined): readonly WorkToolTab[] =>
  intent?.tabs ?? (intent && (intent.mode !== 'details' || intent.open) ? [{ mode: intent.mode }] : [])

/** A shared dock can be showing another subject. Preserve the selected
 * resource when a tab could otherwise restore more than one document. */
const rememberMount = (bench: Workbench, subject: string, intent: ToolIntent, mount: string | undefined): ToolIntent => {
  if (!mount) return intent
  const matches = dockViews(bench.right).filter(entry => bench.toolOwners[entry.id] === subject && entry.view.kind === intent.mode)
  if (matches.length < 2 || !matches.some(entry => entry.id === mount)) return intent
  return { ...intent, tabs: intentTabs(intent).map(tab => tab.mode === intent.mode ? { mode: tab.mode, mount } : tab) }
}

export const chooseSubjectTool = (before: Workbench, subject: string, tool: WorkTool, mode: string = tool, toggle = false): ToolIntent => {
  const prior = before.frameTools[subject]
  const intent = chooseTool(prior, tool, mode, toggle && prior?.tabs?.length !== 0)
  const tabs = [...intentTabs(prior)]
  const active = activeView(before.right)
  if (prior && prior.tool !== tool && active && before.toolOwners[active.id] === subject && active.view.kind === prior.mode) {
    const outgoing = tabs.findIndex(tab => toolOf(tab.mode) === prior.tool)
    if (outgoing >= 0) tabs[outgoing] = { mode: prior.mode, mount: active.id }
  }
  const index = tabs.findIndex(tab => toolOf(tab.mode) === tool)
  if (index < 0) tabs.push({ mode })
  else tabs[index] = { mode }
  const next = tabs.length > 1 ? { ...intent, tabs } : intent
  // A visit to Editor restores the previous selection. Ordinary tabs opened
  // during the visit still belong to the subject after the visit ends.
  const saved = prior?.beforeEditor
  if (!saved || tool === 'conversation' || mode === 'details') return next
  const returning = intentTabs(saved)
  if (returning.some(tab => toolOf(tab.mode) === tool)) return next
  const beforeEditor = returning.length
    ? { ...saved, tabs: [...returning, { mode }] }
    : { ...saved, tool, mode, tabs: [{ mode }] }
  return { ...next, beforeEditor }
}

/**
 * Adds a tool's tab beside what the subject is showing, without selecting it:
 * a process started from the Browser runs in a Terminal tab while the page it
 * serves appears where the person pressed. With no tool open, it is chosen.
 */
export const addSubjectToolTab = (before: Workbench, subject: string, tool: WorkTool, mode: string = tool): ToolIntent => {
  const prior = before.frameTools[subject]
  if (!prior?.open || prior.tool === tool) return chooseSubjectTool(before, subject, tool, mode)
  const tabs = intentTabs(prior)
  if (tabs.some(tab => toolOf(tab.mode) === tool)) return prior
  return { ...prior, tabs: [...tabs, { mode }] }
}

/** A restored tab can never select another subject's retained mount. */
export const workToolTabs = (before: Workbench, subject: string, contributions: readonly CapabilityContribution[] = []): readonly WorkToolTab[] => {
  const entries = dockViews(before.right)
  const intent = before.frameTools[subject]
  return intentTabs(intent).filter(tab => {
    if (tab.mode === 'conversation') return intent?.beforeEditor !== undefined || intent?.tool === 'conversation'
    if (tab.mode === 'simulator' && subject.startsWith('team:')) return false
    if (tab.mount) return entries.some(entry => entry.id === tab.mount && entry.view.kind === tab.mode
      && before.toolOwners[entry.id] === subject && supportsFixedTool(entry.view, contributions))
    if (['browser', 'file', 'preview', 'git', 'plugin', 'agents'].includes(tab.mode)) {
      return entries.some(entry => entry.view.kind === tab.mode && before.toolOwners[entry.id] === subject && supportsFixedTool(entry.view, contributions))
    }
    return true
  })
}

/** Switching and closing a tool tab are navigation. Resource lifetime belongs
 * to the shell, document and browser controls inside their own tools. */
export const selectWorkToolTab = (before: Workbench, subject: string, tool: WorkTool, contributions: readonly CapabilityContribution[]): Workbench => {
  if (fixedSubject(before.main) !== subject) return before
  const target = workToolTabs(before, subject, contributions).find(tab => toolOf(tab.mode) === tool)
  if (!target) return before
  const intent = chooseSubjectTool(before, subject, tool, target.mode)
  const next = target.mount ? activate(before, 'right', target.mount) : before
  return { ...next, focus: null, right: { ...next.right, collapsed: false },
    frameTools: { ...next.frameTools, [subject]: rememberMount(next, subject, intent, target.mount) } }
}

export const closeWorkToolTab = (before: Workbench, subject: string, contributions: readonly CapabilityContribution[]): Workbench => {
  const intent = before.frameTools[subject]
  if (fixedSubject(before.main) !== subject || !intent?.open) return before
  const tabs = workToolTabs(before, subject, contributions)
  const index = tabs.findIndex(tab => toolOf(tab.mode) === intent.tool)
  const remaining = tabs.filter(tab => toolOf(tab.mode) !== intent.tool)
  const neighbor = remaining[Math.max(0, index - 1)]
  const next = neighbor ? selectWorkToolTab(before, subject, toolOf(neighbor.mode)!, contributions) : before
  const { tabs: _oldTabs, ...selected } = next.frameTools[subject]!
  const updated = neighbor ? rememberMount(next, subject, { ...selected, ...(remaining.length > 1 ? { tabs: remaining } : {}) }, neighbor.mount)
    : { ...selected, tool: 'details' as const, mode: 'details', open: before.navigation.current.kind === 'work', expanded: false, tabs: [] }
  let beforeEditor = intent.beforeEditor
  if (beforeEditor && intent.tool !== 'conversation') {
    const returning = intentTabs(beforeEditor).filter(tab => toolOf(tab.mode) !== intent.tool)
    if (beforeEditor.tool === intent.tool) {
      const replacement = returning.find(tab => tab.mode === neighbor?.mode) ?? returning[0]
      const { mount: _closed, ...prior } = beforeEditor
      beforeEditor = replacement
        ? { ...prior, tool: toolOf(replacement.mode)!, mode: replacement.mode, mount: replacement.mount, tabs: returning }
        : { ...prior, tool: 'details', mode: 'details', tabs: [] }
    } else beforeEditor = { ...beforeEditor, tabs: returning }
  }
  return { ...next, focus: null, right: { ...next.right, collapsed: !updated.open },
    frameTools: { ...next.frameTools, [subject]: beforeEditor ? { ...updated, beforeEditor } : updated } }
}

const readTabs = (raw: unknown): readonly WorkToolTab[] | undefined => {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set<WorkTool>()
  return raw.flatMap(tab => {
    const tool = typeof tab?.mode === 'string' ? toolOf(tab.mode) : null
    if (!tool || seen.has(tool)) return []
    seen.add(tool)
    return [{ mode: tab.mode, ...(typeof tab.mount === 'string' ? { mount: tab.mount } : {}) }]
  })
}
export const setToolOpen = (before: ToolIntent, open: boolean): ToolIntent => ({ ...before, open })
export const readToolIntents = (raw: unknown): Readonly<Record<string, ToolIntent>> => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  return Object.fromEntries(Object.entries(raw).flatMap(([key, value]) => {
    if (typeof value !== 'object' || value === null) return []
    const record = value as Record<string, unknown>
    const tool = record.tool === 'activity' && record.mode === 'git' ? 'changes'
      : record.tool === 'changes' && (record.mode === 'file' || record.mode === 'preview') ? 'files'
      : typeof record.tool === 'string' ? toolOf(record.tool) : null
    const validMode = typeof record.mode === 'string' && toolOf(record.mode) === tool
    // The old Details pane is now the independent card rail. Explicit
    // plugin, Run inspection and Agents modes still select real pane bodies.
    const pureDetails = tool === 'details' && record.mode === 'details' && !(Array.isArray(record.tabs) && record.tabs.length === 0)
    const open = !pureDetails && record.open === true
    const rawPrior = record.beforeEditor as Record<string, unknown> | undefined
    const prior = rawPrior && typeof rawPrior === 'object' ? readToolIntents({ prior: {
      tool: rawPrior.tool, mode: rawPrior.mode, open: rawPrior.open,
      railOpen: rawPrior.railOpen, railWithTool: rawPrior.railWithTool, expanded: rawPrior.expanded,
      selectedTerminal: rawPrior.selectedTerminal, tabs: rawPrior.tabs,
    } }).prior : undefined
    const beforeEditor = prior && prior.tool !== 'conversation' ? { ...prior, ...(typeof rawPrior?.mount === 'string' ? { mount: rawPrior.mount } : {}) } : undefined
    return tool && validMode && typeof record.mode === 'string' && typeof record.open === 'boolean'
      ? [[key, { tool, mode: record.mode, open,
        ...(Array.isArray(record.tabs) ? { tabs: readTabs(record.tabs) } : {}),
        ...(typeof record.railOpen === 'boolean' ? { railOpen: record.railOpen } : pureDetails ? { railOpen: record.open } : {}),
        ...(record.railWithTool === true ? { railWithTool: true } : {}),
        ...(typeof record.expanded === 'boolean' ? { expanded: record.expanded && open } : {}),
        ...(typeof record.selectedTerminal === 'string' ? { selectedTerminal: record.selectedTerminal } : {}),
        ...(beforeEditor ? { beforeEditor } : {}) }]] : []
  }))
}

export const admitFixedTool = (before: Workbench, view: PaneView, toggle = false, context?: FixedToolContext): Workbench | null => {
  if (view.kind === 'tasks') view = { kind: 'activity' }
  const subject = fixedSubject(before.main), tool = toolOf(view.kind)
  if (!subject || !tool || !supportsFixedTool(view, [], context)) return null
  if (tool === 'simulator' && subject.startsWith('team:')) return null
  if (view.kind === 'terminal') {
    const routed = dock(before, 'bottom', view, subject)
    const mounted = dockViews(routed.bottom).find(one => sameView(one.view, view))!
    const pane = findPane(before.main, before.main.focused)!
    return { ...routed, toolOwners: { ...routed.toolOwners, [mounted.id]: subject },
      frameTools: { ...routed.frameTools, [subject]: { ...chooseSubjectTool(before, subject, 'terminal', 'terminal', toggle), selectedTerminal: mounted.id } },
      frameSubjects: { ...routed.frameSubjects, [subject]: { paneId: pane.id, view: pane.view } } }
  }
  if (view.kind === 'conversation') {
    const intent = chooseSubjectTool(before, subject, tool, view.kind, toggle)
    const pane = findPane(before.main, before.main.focused)!
    return { ...before, ...(intent.open ? { focus: null } : {}), right: { ...before.right, collapsed: !intent.open },
      frameTools: { ...before.frameTools, [subject]: intent },
      frameSubjects: { ...before.frameSubjects, [subject]: { paneId: pane.id, view: pane.view } } }
  }
  let routed = dock(before, 'right', view, subject)
  // Plugin identity is its contribution; a new accepted manifest must update
  // that payload rather than reuse an obsolete hidden declaration verbatim.
  if (view.kind === 'plugin') {
    const held = dockViews(routed.right).find(one => routed.toolOwners[one.id] === subject && sameView(one.view, view))
    if (held) routed = replaceView(routed, held.id, view)
  }
  // One Changes per subject, pointed at whichever folder last asked for it:
  // History's own repository, or — with no folder — the conversation's (#2442).
  if (view.kind === 'changes') {
    const held = dockViews(routed.right).find(one => routed.toolOwners[one.id] === subject && one.view.kind === 'changes')
    if (held && held.view.kind === 'changes' && held.view.root !== view.root) routed = replaceView(routed, held.id, view)
  }
  const previousIds = new Set(dockViews(before.right).map(one => one.id))
  const owners = { ...routed.toolOwners }
  for (const one of dockViews(routed.right)) {
    if (!previousIds.has(one.id) || (owners[one.id] === subject && sameView(one.view, view))) owners[one.id] = subject
  }
  const intent = chooseSubjectTool(before, subject, tool, view.kind, toggle)
  const pane = findPane(before.main, before.main.focused)!
  const owned = { ...routed, toolOwners: owners }
  return { ...owned, right: { ...routed.right, collapsed: !intent.open },
    frameTools: { ...routed.frameTools, [subject]: rememberMount(owned, subject, intent, activeView(routed.right)?.id) },
    frameSubjects: { ...routed.frameSubjects, [subject]: { paneId: pane.id, view: pane.view } } }
}

/** An explicit resource reveal returns to its recorded work before selecting its tool. */
export const revealFixedTool = (before: Workbench, id: string): Workbench | null => {
  const held = [...dockViews(before.right), ...dockViews(before.bottom)].find(one => one.id === id)
  const owner = before.toolOwners[id]
  const tool = held && toolOf(held.view.kind)
  const scope = owner ? before.frameSubjects[owner] : undefined
  if (!held || !owner || !tool || !scope || !supportsFixedTool(held.view)) return null
  const main = fixedSubject(before.main) === owner ? before.main : {
    root: { kind: 'pane' as const, id: scope.paneId, view: scope.view }, focused: scope.paneId, expanded: null,
  }
  const next = focusView(activate({ ...before, main }, held.view.kind === 'terminal' ? 'bottom' : 'right', id), id)
  return { ...next, right: { ...next.right, collapsed: false },
    frameTools: { ...next.frameTools, [owner]: rememberMount(next, owner, chooseSubjectTool(before, owner, tool, held.view.kind), id) } }
}

/** The Conversation body moves; the subject and ordinary tool cache never do. */
export const settleConversationTool = (before: Workbench, editor: boolean, entering = false): Workbench => {
  const subject = editor ? fixedSubject(before.main) : null
  let next = before
  for (const [owner, intent] of Object.entries(before.frameTools)) {
    if (owner === subject) continue
    if (intent.beforeEditor || intent.tool === 'conversation') {
      const { mount, ...prior } = intent.beforeEditor ?? { tool: 'details', mode: 'details', open: false }
      // Return to the original selected document, but carry each other
      // tab's last visited resource back from the Editor.
      const liveTabs = intentTabs(intent)
      const tabs = prior.tabs?.map(tab => {
        const tool = toolOf(tab.mode)
        if (tool === prior.tool && mount) return tab
        return liveTabs.find(live => toolOf(live.mode) === tool) ?? tab
      })
      const selectedTab = tabs?.find(tab => toolOf(tab.mode) === prior.tool)
      const restored = { ...prior, ...(tabs ? { tabs } : {}), mode: selectedTab?.mode ?? prior.mode,
        ...(intent.railOpen === undefined ? {} : { railOpen: intent.railOpen }),
        ...(intent.selectedTerminal === undefined ? {} : { selectedTerminal: intent.selectedTerminal }) }
      const target = mount ?? selectedTab?.mount
      const held = target ? dockViews(next.right).find(one => one.id === target && next.toolOwners[one.id] === owner && one.view.kind === restored.mode) : undefined
      if (held) next = activate(next, 'right', held.id)
      next = { ...next, frameTools: { ...next.frameTools, [owner]: restored } }
      const focused = next.focus ? dockViews(next.right).find(one => one.id === next.focus) : undefined
      if (focused && (owner === fixedSubject(next.main) || next.toolOwners[focused.id] === owner)) {
        const visible = owner === fixedSubject(next.main) && restored.open && next.toolOwners[focused.id] === owner && activeView(next.right)?.id === focused.id
          && focused.view.kind === restored.mode && (restored.tool !== 'details' || restored.mode === 'plugin')
        if (!visible) next = { ...next, focus: null }
      }
    }
  }
  if (subject && (entering || !next.frameTools[subject]?.beforeEditor)) {
    const prior = next.frameTools[subject]
    const current = activeView(next.right)
    const beforeEditor = prior?.beforeEditor ?? (prior && prior.tool !== 'conversation' ? { ...prior,
      ...(current && next.toolOwners[current.id] === subject && current.view.kind === prior.mode ? { mount: current.id } : {}) }
      : { tool: 'details' as const, mode: 'details', open: false })
    next = { ...next, focus: null, frameTools: { ...next.frameTools, [subject]: {
      ...chooseSubjectTool(before, subject, 'conversation'), beforeEditor,
      ...(prior?.railOpen === undefined ? {} : { railOpen: prior.railOpen }),
      ...(prior?.selectedTerminal === undefined ? {} : { selectedTerminal: prior.selectedTerminal }),
    } } }
  }
  const active = fixedSubject(next.main), selected = active ? next.frameTools[active] : undefined
  if (next !== before && selected) next = { ...next, right: { ...next.right, collapsed: !selected.open } }
  return next
}
