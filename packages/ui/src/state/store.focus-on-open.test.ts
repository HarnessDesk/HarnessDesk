import { expect, test, vi } from 'vitest'
import { sessionId } from '@harnessdesk/protocol'
import { AppStore } from './store'
import { dockViews } from './workbench'
import '../panels/builtins'

/* A docked terminal clicked earlier holds the keyboard (`workbench.focus`).
   Choosing a conversation must hand it back to the main area, or that
   conversation's approval neither takes the focus nor answers its number keys,
   and a 1 meant for the card goes to the shell. */
const withFocusedTerminal = () => {
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockResolvedValue(null as never)
  store.showViewIn('bottom', { kind: 'terminal', terminalId: 'fixture-terminal' } as never)
  const terminal = dockViews(store.getSnapshot().workbench.bottom).find(one => one.view.kind === 'terminal')!
  store.focusView(terminal.id)
  expect(store.getSnapshot().workbench.focus).toBe(terminal.id)
  return { store, terminal }
}

test('opening a conversation from the sidebar takes the keyboard back from a docked terminal', async () => {
  const { store } = withFocusedTerminal()
  await store.openSession(sessionId('fixture-session'), { runtime: 'fixture' as never }).catch(() => {})
  expect(store.getSnapshot().workbench.focus ?? null).toBeNull()
})

test('a layout restore leaves the keyboard where the person put it', async () => {
  const { store, terminal } = withFocusedTerminal()
  await store.openSession(sessionId('fixture-session'), { runtime: 'fixture' as never, restoring: true }).catch(() => {})
  expect(store.getSnapshot().workbench.focus).toBe(terminal.id)
})

/* The other half of the same 1 in the shell: a docked terminal re-attaches
   when the window moves to another conversation's folder, and it used to take
   the keyboard on every attach. Only a terminal the person just opened or
   picked takes it, and only once. */
test('only a terminal the person just asked for takes the keyboard when it attaches', () => {
  const store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockResolvedValue(null as never)
  store.showViewIn('bottom', { kind: 'terminal', terminalId: 'fixture-terminal' } as never)
  expect(store.takeTerminalKeys('fixture-terminal')).toBe(false)
  store.selectTerminal('fixture-terminal')
  expect(store.takeTerminalKeys('fixture-terminal')).toBe(true)
  expect(store.takeTerminalKeys('fixture-terminal')).toBe(false)
})

test('bringing a kept terminal back with its button, shortcut or menu gives it the keyboard, and putting it away does not', () => {
  const { store } = withFocusedTerminal()
  store.takeTerminalKeys('fixture-terminal')
  store.chooseWorkTool('terminal')
  expect(store.takeTerminalKeys('fixture-terminal')).toBe(true)
  store.chooseWorkTool('terminal', 'terminal', true)
  expect(store.takeTerminalKeys('fixture-terminal')).toBe(false)
  store.selectWorkToolTab('terminal')
  expect(store.takeTerminalKeys('fixture-terminal')).toBe(true)
})
