import { Button, MenuItem } from '../design'
import { TerminalIcon } from './Icons'
import { fixedSubject } from '../state/workbench'
import { useSnapshot, useStore } from '../state/context'
import { chordOf, SHORTCUTS } from '../lib/shortcuts'
import { terminalCwdForSnapshot } from '../lib/terminal-scope'
import type { AppStore } from '../state/store'

/** Menu and keyboard use the same subject-scoped pane intent as its bar door. */
export const toggleTerminal = (store: AppStore): void => {
  if (!terminalCwdForSnapshot(store.getSnapshot())) return
  store.chooseWorkTool('terminal', 'terminal', true)
}
/** Whether the work in front has its terminal showing: what the palette's one entry says it will do. */
export const terminalShown = (snapshot: ReturnType<AppStore['getSnapshot']>): boolean => {
  const subject = fixedSubject(snapshot.workbench.main)
  const intent = subject ? snapshot.workbench.frameTools[subject] : undefined
  return snapshot.workbench.navigation.current.kind === 'work' && intent?.tool === 'terminal' && intent.open === true
}

/**
 * Shows the terminal and puts the keyboard in it: the one already there when the work has one,
 * a new one only when it has none. The palette's "Show Terminal". A terminal that has ended
 * takes the keyboard on its New shell instead, not on a cursor in a screen nothing reads.
 */
export const showTerminal = (store: AppStore): void => {
  store.showView('terminal')
  requestAnimationFrame(() => {
    const visible = (node: HTMLElement) => !node.closest('[inert], [hidden], [data-hidden]')
    const frame = [...document.querySelectorAll<HTMLElement>('[data-terminal-frame]')].find(visible)
    const input = frame?.querySelector<HTMLElement>('[data-terminal-restart]')
      ?? frame?.querySelector<HTMLElement>('.xterm-helper-textarea')
    input?.focus()
  })
}

const useTerminalToggle = () => {
  const store = useStore(), snapshot = useSnapshot()
  const subject = fixedSubject(snapshot.workbench.main)
  const intent = subject ? snapshot.workbench.frameTools[subject] : undefined
  return { on: intent?.tool === 'terminal' && intent.open, run: () => toggleTerminal(store) }
}
export const TerminalToggle = () => {
  const { on, run } = useTerminalToggle()
  return <Button variant="ghost" size="icon-sm" aria-label={on ? 'Close terminal' : 'Open terminal'}
    title={on ? 'Close terminal' : 'Open terminal'} aria-pressed={on} onClick={run}><TerminalIcon /></Button>
}
export const TerminalMenuItem = ({ close }: { close: () => void }) => {
  const { on, run } = useTerminalToggle()
  const snapshot = useSnapshot()
  const cwd = terminalCwdForSnapshot(snapshot)
  if (!cwd) return null
  return <MenuItem label="Terminal" icon={<TerminalIcon size={16} />} selected={on}
    shortcut={chordOf(SHORTCUTS.find(one => one.action === 'toggle-terminal')!)}
    onSelect={() => { run(); close() }} />
}
