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
