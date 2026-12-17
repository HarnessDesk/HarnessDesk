import { expect, it } from 'vitest'
import { frameDestinationStore } from '../preview/frame-destination-store'
import { PREVIEW_SESSION_KEY, previewStore } from '../preview/harness'
import { activeView, dockViews } from './workbench'
import { readToolIntents } from './frame-tools'
import '../panels/builtins'

it('remembers each open tool and the exact document when switching through other tools', () => {
  const store = frameDestinationStore(previewStore())
  store.showViewIn('main', { kind: 'conversation', session: PREVIEW_SESSION_KEY })
  store.openFile('/repo/first.ts')
  store.openFile('/repo/second.ts')
  const subject = store.workSubject()!
  const document = activeView(store.getSnapshot().workbench.right)!
  store.chooseWorkTool('changes')
  store.chooseWorkTool('activity')
  const tabs = () => store.getSnapshot().workbench.frameTools[subject]!.tabs
  expect(tabs()).toEqual([{ mode: 'file', mount: document.id }, { mode: 'changes', mount: expect.any(String) }, { mode: 'activity' }])
  expect(readToolIntents(JSON.parse(JSON.stringify(store.getSnapshot().workbench.frameTools)))[subject]?.tabs).toEqual(tabs())
  store.selectWorkToolTab('files')
  expect(activeView(store.getSnapshot().workbench.right)?.id).toBe(document.id)
  store.closeWorkToolTab()
  expect(store.getSnapshot().workbench.frameTools[subject]?.tool).toBe('changes')
  expect(dockViews(store.getSnapshot().workbench.right)).toContainEqual(document)
  store.closeWorkToolTab()
  expect(store.getSnapshot().workbench.frameTools[subject]?.tool).toBe('activity')
  store.closeWorkToolTab()
  expect(store.getSnapshot().workbench.frameTools[subject]).toMatchObject({ open: false, tabs: [] })
  store.chooseWorkTool('files')
  expect(tabs()?.length ?? 1).toBe(1)
})

it('returns to the same document after a different subject has used the right dock', () => {
  const store = frameDestinationStore(previewStore())
  store.showViewIn('main', { kind: 'conversation', session: PREVIEW_SESSION_KEY })
  store.openFile('/repo/first.ts')
  store.openFile('/repo/second.ts')
  const document = activeView(store.getSnapshot().workbench.right)!
  store.openTeamRoom('another-subject')
  store.openFile('/repo/team.ts')
  store.showViewIn('main', { kind: 'conversation', session: PREVIEW_SESSION_KEY })
  store.chooseWorkTool('changes')
  store.selectWorkToolTab('files')
  expect(activeView(store.getSnapshot().workbench.right)?.id).toBe(document.id)
})

it('retains ordinary tab edits made in Editor when returning to Conversation', () => {
  const store = frameDestinationStore(previewStore())
  store.showViewIn('main', { kind: 'conversation', session: PREVIEW_SESSION_KEY })
  store.chooseWorkTool('changes')
  store.chooseWorkTool('files')
  store.setWindowMode('editor')
  store.selectWorkToolTab('files')
  store.closeWorkToolTab()
  store.chooseWorkTool('activity')
  store.setWindowMode('conversation')
  const intent = store.getSnapshot().workbench.frameTools[store.workSubject()!]!
  expect(intent.tool).toBe('changes')
  expect(intent.tabs?.map(tab => tab.mode)).toEqual(['changes', 'activity'])
})

it('dismisses the adjacent reader when selecting a retained tool', () => {
  const store = frameDestinationStore(previewStore())
  store.showViewIn('main', { kind: 'conversation', session: PREVIEW_SESSION_KEY })
  store.chooseWorkTool('changes')
  store.chooseWorkTool('activity')
  Object.assign(store.getSnapshot(), { adjacentSession: { key: 'another:session', subject: store.workSubject(), loading: true, error: null } })
  store.selectWorkToolTab('changes')
  expect(store.getSnapshot().adjacentSession).toBeNull()
  expect(store.getSnapshot().workbench.frameTools[store.workSubject()!]?.tool).toBe('changes')
})

it('keeps the last document in a Files tab added during Editor', () => {
  const store = frameDestinationStore(previewStore())
  store.showViewIn('main', { kind: 'conversation', session: PREVIEW_SESSION_KEY })
  store.chooseWorkTool('changes')
  store.setWindowMode('editor')
  store.openFile('/repo/first.ts')
  store.openFile('/repo/second.ts')
  const selected = activeView(store.getSnapshot().workbench.right)!
  store.chooseWorkTool('activity')
  store.setWindowMode('conversation')
  store.selectWorkToolTab('files')
  expect(activeView(store.getSnapshot().workbench.right)?.id).toBe(selected.id)
})
