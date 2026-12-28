import { useMemo } from 'react'
import { itemId, turnId, type Approval, type Session } from '@harnessdesk/protocol'

import { App } from '../app/App'
import { MAIN_PAGE_ENTRIES } from '../app/main-page-entries'
import { Dialog, FaultBoundary } from '../design'
import { registerView } from '../panels/views'
import { StoreProvider } from '../state/context'
import { show } from '../state/layout'
import { useTheme } from '../state/theme'
import { previewStore, PREVIEW_SESSION_KEY as KEY } from './harness'

const Undrawable = (): never => { throw new Error('A scene that cannot be drawn') }

const items = [
  { id: itemId('ask'), type: 'userMessage', content: [{ type: 'text', text: 'Does the build pass?' }] },
  { id: itemId('answer'), type: 'assistantMessage', text: 'It passes. Two tests were slow, and I made both faster.' },
]
/** Its words are not words, so this one row cannot be drawn. */
const broken = { id: itemId('broken'), type: 'error', message: {} }
/** The change list is missing, so the card that asks cannot be drawn. */
const asked = { id: 'ask-1', sessionId: 's1', requestedAt: 1, type: 'fileChange', changes: null, actions: [], options: [
  { id: 'yes', label: 'Allow', intent: 'approve' }, { id: 'no', label: 'Reject', intent: 'deny' },
] } as unknown as Approval

/** The desk's own question, which stands over the composer. */
const push = { ...asked, id: 'push-1', type: 'permission', gateway: true, summary: 'Push the branch' } as unknown as Approval

/** The tool the `area` scene opens on the right. */
const BROKEN_TOOL = { kind: 'changes', label: 'Changes', icon: () => null, mounts: ['right'], defaultMount: 'right', component: Undrawable } as const

/** What `App` does for the theme, for the one scene that has no `App`. */
const Theme = () => { useTheme(); return null }

/**
 * The real window with one thing in it that cannot be drawn:
 * `?faults=item`, `approval`, `composer`, `area`, `page`, `dialog` or `window`.
 * Each is data the app cannot draw, or a part that throws, never a drawing of the notice.
 */
export const FaultFrames = () => {
  const params = new URLSearchParams(window.location.search)
  const scene = params.get('faults') || 'item'
  const store = useMemo(() => {
    const waiting = scene === 'approval' || scene === 'composer'
    const own = previewStore({ theme: params.get('theme') === 'dark' ? 'dark' : 'light', approvals: waiting ? [{ key: KEY, approval: scene === 'composer' ? push : asked }] : [] })
    const now = own.getSnapshot()
    const main = show(now.workbench.main, now.workbench.main.focused, { kind: 'conversation', session: KEY })
    const turns = [{ id: turnId('t-1'), ...(waiting ? { status: 'inProgress', startedAt: 1 } : { status: 'completed', startedAt: 1, completedAt: 2 }),
      items: scene === 'item' ? [items[0], broken, items[1]] : items }]
    own.patch({
      ...(scene === 'composer' ? { switchingConversations: null as never } : {}),
      layout: main, sessions: new Map(now.sessions).set(KEY, { ...now.sessions.get(KEY)!, turns, ...(waiting ? { status: { type: 'running' } } : {}) } as unknown as Session),
      workbench: { ...now.workbench, main, ...(scene === 'page' ? { navigation: { ...now.workbench.navigation, current: { kind: 'settings', route: { kind: 'section', section: 'general', focus: null } } } } : {}) } as typeof now.workbench,
    })
    if (scene === 'page') MAIN_PAGE_ENTRIES.settings = () => <Undrawable />
    if (scene === 'area') { registerView(BROKEN_TOOL); own.chooseWorkTool('changes') }
    return own
  }, [scene])
  return <StoreProvider store={store}>
    {scene === 'window' ? <><Theme /><FaultBoundary part="window" size="window"><Undrawable /></FaultBoundary></> : <App />}
    {scene === 'dialog' && <Dialog title="New worktree" onClose={() => {}}><Undrawable /></Dialog>}
  </StoreProvider>
}
