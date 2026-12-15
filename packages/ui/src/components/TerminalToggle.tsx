import { Button, MenuItem } from '../design'
import { TerminalIcon } from './Icons'
import { fixedSubject } from '../state/workbench'
import { toolOf, workToolTabs } from '../state/frame-tools'
import { useSnapshot, useStore } from '../state/context'
import { chordOf, SHORTCUTS } from '../lib/shortcuts'
import { terminalCwdForSnapshot } from '../lib/terminal-scope'
import type { AppStore } from '../state/store'

/**
 * Menu and keyboard use the same subject-scoped pane intent as its bar door.
 *
 * Putting the terminal away puts away the terminal, not the pane it shares:
 * beside a Browser or Changes tab, only the Terminal tab goes and the pane
 * stays on its neighbour. Alone, the pane closes as before. Either way the
 * shells are kept, and showing the terminal again brings the same one back.
 */
export const toggleTerminal = (store: AppStore): void => {
  const snapshot = store.getSnapshot()
  if (!terminalCwdForSnapshot(snapshot)) return
  if (terminalShown(snapshot) && terminalHasCompany(snapshot)) {
    store.closeWorkToolTab()
    return
  }
  store.chooseWorkTool('terminal', 'terminal', true)
}
/** Whether the subject's tools pane holds a tab besides the terminal, which stays when the terminal goes. */
const terminalHasCompany = (snapshot: ReturnType<AppStore['getSnapshot']>): boolean => {
  const subject = fixedSubject(snapshot.workbench.main)
  return subject !== null && workToolTabs(snapshot.workbench, subject, snapshot.contributions)
    .some(tab => toolOf(tab.mode) !== 'terminal')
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
