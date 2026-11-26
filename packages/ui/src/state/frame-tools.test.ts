import { expect, test } from 'vitest'
import { chooseTool, readToolIntents, setToolOpen, toolOf, settleConversationTool } from './frame-tools'
import { toggleWorkRail, togglePageRail, pageRailOpen, swapWorkPane, workRailOpen, workPaneExpanded } from './workbench'

test('the rail is independent of the selected pane and remembered per subject', () => {
  const before = emptyWorkbench()
  expect(workRailOpen(before)).toBe(true)
  const hidden = toggleWorkRail(before)
  expect(workRailOpen(hidden)).toBe(false)
  expect(hidden.frameTools[Object.keys(hidden.frameTools)[0]!]?.open).toBe(false)
  const subject = Object.keys(hidden.frameTools)[0]!
  const chosen = chooseTool(hidden.frameTools[subject], 'changes')
  expect(chosen.railOpen).toBe(false)
  expect(chooseTool(chosen, 'changes', 'changes', true).railOpen).toBe(false)
  expect(workRailOpen({ ...hidden, main: { ...hidden.main, focused: 'other', root: { kind: 'pane', id: 'other', view: { kind: 'conversation', session: null } } } })).toBe(true)
})

test('opening a tool gives it priority without losing the resting rail preference', () => {
  const resting = emptyWorkbench()
  const opened = admitFixedTool(resting, { kind: 'changes' })!
  expect(workRailOpen(resting)).toBe(true)
  expect(workRailOpen(opened)).toBe(false)
  const closed = admitFixedTool(opened, { kind: 'changes' }, true)!
  expect(workRailOpen(closed)).toBe(true)
  expect(closed.right.root).toEqual(opened.right.root)
})

test('a deliberate rail reveal beside a tool survives refresh and swap but not a new tool', () => {
  const opened = admitFixedTool(emptyWorkbench(), { kind: 'changes' })!
  const revealed = toggleWorkRail(opened)
  expect(workRailOpen(revealed)).toBe(true)
  expect(workRailOpen({ ...revealed, frameTools: readToolIntents(JSON.parse(JSON.stringify(revealed.frameTools))) })).toBe(true)
  expect(workRailOpen(swapWorkPane(revealed))).toBe(true)
  const another = admitFixedTool(revealed, { kind: 'activity' })!
  expect(workRailOpen(another)).toBe(false)
  expect(workRailOpen(admitFixedTool(another, { kind: 'activity' }, true)!)).toBe(true)
})

test('swapping a pane preserves its subject, payloads and rail preference', () => {
  const before = admitFixedTool(toggleWorkRail(emptyWorkbench()), { kind: 'changes' })!
  const swapped = swapWorkPane(before)
  expect(workPaneExpanded(swapped)).toBe(true)
  expect(swapped.main).toBe(before.main)
  expect(swapped.right).toBe(before.right)
  expect(swapped.toolOwners).toBe(before.toolOwners)
  expect(workRailOpen(swapped)).toBe(false)
  expect(workPaneExpanded(swapWorkPane(swapped))).toBe(false)
  const subject = Object.keys(swapped.frameTools)[0]!
  expect(chooseTool(swapped.frameTools[subject], 'changes', 'changes', true).expanded).toBe(false)
})

test('rail and swap preferences survive reading valid pane intents', () => {
  expect(readToolIntents({ subject: { tool: 'files', mode: 'files', open: true, railOpen: false, expanded: true } })).toEqual({
    subject: { tool: 'files', mode: 'files', open: true, railOpen: false, expanded: true },
  })
  expect(toolOf('terminal')).toBe('terminal')
})

test('Editor reload retains its prior expanded pane, rail preference and cached mount', () => {
  const stored = { subject: {
    tool: 'conversation', mode: 'conversation', open: true, railOpen: true,
    beforeEditor: { tool: 'files', mode: 'file', open: true, railOpen: false, expanded: true, mount: 'prior-file' },
  } }
  expect(readToolIntents(JSON.parse(JSON.stringify(stored)))).toEqual(stored)
})

test('a terminal tool retains the process cache and reveals its captured subject', () => {
  const before = emptyWorkbench()
  const admitted = admitFixedTool(before, { kind: 'terminal', terminalId: 'fixture-pty', runtime: runtimeId('fixture'), cwd: '/repo' })!
  expect(admitted.right.root).toBe(before.right.root)
  const held = admitted.bottom.root.kind === 'stack' ? admitted.bottom.root.views[0]! : null
  expect(held?.view.kind).toBe('terminal')
  const other = { ...admitted, main: { ...admitted.main, root: { kind: 'pane' as const, id: 'other', view: { kind: 'conversation' as const, session: null } }, focused: 'other' } }
  const restored = revealFixedTool(other, held!.id)!
  expect(restored.main).toEqual(admitted.main)
  expect(restored.frameTools[Object.keys(admitted.frameTools)[0]!]?.tool).toBe('terminal')
})
test('each subject retains its selected shell across visits, tool changes and reloads', () => {
  let state = emptyWorkbench()
  const main = state.main, subject = fixedSubject(main)!
  const terminal = (terminalId: string) => ({ kind: 'terminal' as const, terminalId, runtime: runtimeId('fixture'), cwd: '/repo' })
  state = admitFixedTool(state, terminal('A1'))!
  state = admitFixedTool(state, terminal('A2'))!
  const a2 = dockViews(state.bottom).find(one => one.view.kind === 'terminal' && one.view.terminalId === 'A2')!
  state = activate(state, 'bottom', a2.id)
  state = { ...state, main: { ...main, focused: 'B', root: { kind: 'pane', id: 'B', view: { kind: 'room', room: 'B' } } } }
  state = admitFixedTool(state, terminal('B1'))!
  state = { ...state, main }
  expect(activeTerminal(state)?.terminalId).toBe('A2')
  state = { ...state, frameTools: readToolIntents({ ...state.frameTools, [subject]: chooseTool(state.frameTools[subject], 'changes') }) }
  expect(activeTerminal(state)?.terminalId).toBe('A2')
  state = settleConversationTool(state, true, true)
  expect(activeTerminal(state)?.terminalId).toBe('A2')
  state = settleConversationTool(state, false)
  expect(activeTerminal(state)?.terminalId).toBe('A2')
  state = undock(state, a2.id)
  expect(activeTerminal(state)?.terminalId).toBe('A1')
})
test('every historical tool has one fixed destination', () => {
  expect(['run-details', 'agents', 'plugin'].map(kind => toolOf(kind))).toEqual(['details', 'details', 'details'])
  expect(['file', 'preview', 'changes'].map(kind => toolOf(kind))).toEqual(['files', 'files', 'changes'])
  expect(['activity', 'trajectory', 'tasks'].map(kind => toolOf(kind))).toEqual(['activity', 'activity', 'activity'])
  expect(toolOf('git')).toBe('changes')
  expect(toolOf('browser')).toBe('browser')
  expect(toolOf('terminal')).toBe('terminal')
  expect(toolOf('run-steps')).toBeNull()
})
test('only a toggle request closes a selected tool; reveal and subject memories are independent', () => {
  const first = chooseTool(undefined, 'details', 'run-details', false)
  expect(chooseTool(first, 'details', 'run-details', false).open).toBe(true)
  expect(chooseTool(first, 'details', 'run-details', true).open).toBe(false)
  expect(setToolOpen(first, false)).toEqual({ ...first, open: false })
})

import { admitFixedTool, revealFixedTool, supportsFixedTool, conversationToolContext } from './frame-tools'
import { emptyWorkbench, fixedSubject, dockViews, activate, activeTerminal, undock } from './workbench'
import { sessionKey, sessionId, runtimeId } from '@harnessdesk/protocol'
test('Conversation admission requires Editor and exactly its live main subject', () => {
  const session = sessionKey(runtimeId('fixture'), sessionId('one'))
  const base = emptyWorkbench(), view = { kind: 'conversation' as const, session }
  const main = { ...base.main, root: { kind: 'pane' as const, id: 'current', view }, focused: 'current' }
  const workbench = { ...base, main }
  expect(toolOf('conversation')).toBe('conversation')
  expect(supportsFixedTool(view)).toBe(false)
  expect(admitFixedTool(workbench, view)).toBeNull()
  expect(admitFixedTool(workbench, view, false, conversationToolContext(workbench, false))).toBeNull()
  const context = conversationToolContext(workbench, true)
  expect(supportsFixedTool(view, [], context)).toBe(true)
  expect(admitFixedTool(workbench, { ...view, session: null }, false, context)).toBeNull()
  expect(admitFixedTool(workbench, { ...view, session: sessionKey(runtimeId('fixture'), sessionId('two')) }, false, context)).toBeNull()
  const admitted = admitFixedTool(workbench, view, false, context)!
  expect(admitted.main).toBe(main)
  expect(admitted.right.root).toBe(workbench.right.root)
  expect(admitted.frameTools[`session:${session}`]).toEqual({ tool: 'conversation', mode: 'conversation', open: true })
})

test('a page rail stands open until closed, leaves the work rail alone and survives a restart', () => {
  const before = emptyWorkbench()
  expect(pageRailOpen(before, 'lead')).toBe(true)
  const closed = togglePageRail(before, 'lead')
  expect(pageRailOpen(closed, 'lead')).toBe(false)
  expect(pageRailOpen(closed, 'settings')).toBe(true)
  expect(workRailOpen(closed)).toBe(workRailOpen(before))
  expect(pageRailOpen({ ...closed, frameTools: readToolIntents(JSON.parse(JSON.stringify(closed.frameTools))) }, 'lead')).toBe(false)
  expect(pageRailOpen(togglePageRail(closed, 'lead'), 'lead')).toBe(true)
})

test('Changes opened on a folder re-points the one on screen, and opening it plainly follows the conversation again (#2442)', () => {
  const own = admitFixedTool(emptyWorkbench(), { kind: 'changes' })!
  const elsewhere = admitFixedTool(own, { kind: 'changes', root: '/repo/other' })!
  const changes = dockViews(elsewhere.right).filter(one => one.view.kind === 'changes')
  // Still one Changes, still open, now on History's repository.
  expect(changes).toHaveLength(1)
  expect(changes[0]!.view).toEqual({ kind: 'changes', root: '/repo/other' })
  expect(changes[0]!.id).toBe(dockViews(own.right).find(one => one.view.kind === 'changes')!.id)
  expect(elsewhere.right.collapsed).toBe(false)
  const back = admitFixedTool(elsewhere, { kind: 'changes' })!
  expect(dockViews(back.right).filter(one => one.view.kind === 'changes').map(one => one.view)).toEqual([{ kind: 'changes' }])
})
