import { contributionId, pluginInstanceId, runtimeId, sessionId, type CapabilityContribution, type PluginInstance, type Session } from '@harnessdesk/protocol'
import { EditorView } from '@codemirror/view'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

import { installPanelComponent } from '../slots/PanelBlocks'
import { StoreProvider } from '../state/context'
import type { AppStore } from '../state/store'
import { emptySnapshot, type AppSnapshot } from '../state/snapshot'
import { ConversationPlugins } from './ConversationPlugins'

const owner = pluginInstanceId('studio#installed')
const studio = { instanceId: owner, enabled: true, identity: { id: 'studio', name: 'Studio' }, app: { icon: null } } as unknown as PluginInstance
const tool = { kind: 'tool', id: contributionId('tool'), owner, name: 'render' } as unknown as CapabilityContribution
const panel = (label: string, scope: object, blocks: readonly object[]) => ({ kind: 'ui', id: contributionId(label), owner, scope, revision: 1, slot: 'sidebar.panel', component: 'hd.panel', order: 0, label, data: { blocks } }) as unknown as CapabilityContribution
const conversation = (id: string, used = true) => ({ runtime: runtimeId('agent'), id: sessionId(id), turns: used ? [{ items: [{ type: 'toolCall', tool: 'render', source: { kind: 'dynamic' } }] }] : [] }) as unknown as Session

let container: HTMLDivElement
let root: Root
beforeAll(() => { installPanelComponent() })
beforeEach(() => { container = document.createElement('div'); document.body.append(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })

const mount = (contributions: readonly CapabilityContribution[]) => {
  const snapshot = { ...emptySnapshot(), plugins: [studio], contributions, pluginJobs: [] } as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, openDestination: vi.fn(), setListPrefs: vi.fn(), runCommand: vi.fn() } as unknown as AppStore
  return (session: Session) => act(() => root.render(<StoreProvider store={store}><ConversationPlugins session={session} /></StoreProvider>))
}

it('leaves out a panel that belongs to another conversation', () => {
  const show = mount([tool, panel('Mine', { kind: 'session', sessionId: 'one', runtime: 'agent' }, [{ type: 'markdown', text: 'the first clip' }])])
  show(conversation('one'))
  expect(container.textContent).toContain('the first clip')
  show(conversation('two'))
  expect(container.textContent).not.toContain('the first clip')
})

it('keeps what was typed in one conversation, and out of the others', async () => {
  const show = mount([tool, panel('Notes', { kind: 'global' }, [{ type: 'code', text: 'Saved', editable: true, onSave: { label: 'Save', command: 'save' } }])])
  const typed = () => EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-content')!)?.state.doc.toString()
  show(conversation('one'))
  await vi.waitFor(() => expect(typed()).toBe('Saved'))
  act(() => EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-content')!)!.dispatch({ changes: { from: 0, to: 5, insert: 'Unsaved' } }))
  show(conversation('two'))
  await vi.waitFor(() => expect(typed()).toBe('Saved'))
  show(conversation('three', false))
  expect(container.textContent).toBe('')
  show(conversation('one'))
  await vi.waitFor(() => expect(typed()).toBe('Unsaved'))
})
