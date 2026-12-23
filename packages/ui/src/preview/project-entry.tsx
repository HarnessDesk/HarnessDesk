/** Synthetic project-entry fixture: no native picker, host, or account data. */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { contributionId, NO_PERMISSIONS, pluginInstanceId, runtimeId, sessionId, type PluginInstance, type PluginJob, type Session, type UiBlock, type UiContribution } from '@harnessdesk/protocol'
import { Composer } from '../components/Composer'
import { ConversationPlugins } from '../components/ConversationPlugins'
import { FrontDoor } from '../components/FrontDoor'
import type { Section } from '../components/Settings'
import { Sidebar } from '../components/Sidebar'
import { Button, Dialog, PaneColumn, Row, Text, ToolBody, ToolBodySections } from '../design'
import { PaneProvider } from '../state/context'
import type { AppSnapshot } from '../state/store'
import { useTheme } from '../state/theme'
import { installPanelComponent } from '../slots/PanelBlocks'
import { PREVIEW_GOALS } from './goal-fixture'
import { Mount, previewStore, store } from './harness'
import { teamStartStore } from './frames-team-start'
import '../styles/app.css'

const params = new URLSearchParams(location.search)
const scene = params.get('scene') ?? 'empty'
const seed = store.getSnapshot()
const baseGoal = PREVIEW_GOALS[0]!
const team = { ...baseGoal.board, id: 'project-entry-team', root: '/work/storefront', name: 'Finish checkout retry', members: [], intents: [], channel: [], updatedAt: 1, messaging: true }
const goal = { ...baseGoal, readyAt: Date.now() - 1000, lastSeenAt: 0, board: team, activity: 'ready-to-wrap' as const, members: [], waitingOn: [],
  goal: { ...baseGoal.goal, id: team.id, root: team.root, cwd: team.root, sentence: team.name, state: 'open' as const } }
const workspace = { path: goal.goal.root, name: 'storefront', lastOpenedAt: 1 }
// Two plugins, one with a screen of its own, and a conversation that used it.
const places = scene === 'plugin-places'
const withPanels = scene === 'plugin-panels' || places
const hasWorkspace = scene === 'finished' || withPanels
const panels: readonly UiContribution[] = ['Build monitor', 'Reports', 'Deployment'].map((label, index) => ({
  kind: 'ui', id: contributionId(`fixture-panel-${index}`), owner: pluginInstanceId(`demo.panel-${index}#installed`),
  scope: { kind: 'global' }, revision: 1, slot: 'sidebar.panel', label, component: 'hd.panel', order: index,
  data: {
    ...(index === 0 ? { title: 'Build monitor · Running' } : {}),
    blocks: [{ type: 'list', items: Array.from({ length: 24 }, (_, item) => ({ label: `Result ${item + 1}` })) }],
  },
}))
const instance = (id: string, name: string, app: boolean): PluginInstance => ({
  instanceId: pluginInstanceId(`${id}#installed`), identity: { id, name, version: '1.0.0', source: { kind: 'local', path: `/plugins/${id}` } },
  state: { type: 'active' }, revision: 1, enabled: true, permissions: { ...NO_PERMISSIONS, app }, injects: [], provides: [], contributions: [],
  ...(app ? { app: { icon: null } } : {}),
}) as unknown as PluginInstance
const placed = (plugin: string, label: string, blocks: readonly UiBlock[]): UiContribution => ({
  kind: 'ui', id: contributionId(`${plugin}:${label}`), owner: pluginInstanceId(`${plugin}#installed`), scope: { kind: 'global' }, revision: 1,
  slot: 'sidebar.panel', label, component: 'hd.panel', order: 0, data: { blocks },
}) as unknown as UiContribution
const placedPanels = [
  placed('demo.clips', 'Launch clip', [
    { type: 'keyValue', entries: [{ label: 'Length', value: '12 s' }, { label: 'Size', value: '1080p' }] },
    { type: 'markdown', text: 'Three title cards, **four seconds** each.' },
    { type: 'progress', label: 'Rendering', fraction: 0.42, value: '42%' },
  ]),
  placed('demo.builds', 'Last build', [{ type: 'keyValue', entries: [{ label: 'Result', value: 'Passed' }, { label: 'Longest wait', value: '40 s' }] }]),
  // A plugin names its own facts, so some names are longer than their column.
  placed('demo.builds', 'Limits', [{ type: 'keyValue', entries: [
    { label: 'Runs', value: 'web, desktop, phone' }, { label: 'Longest run allowed', value: '4,000 s' },
    { label: 'Signed report kept on record', value: 'Required' }, { label: 'notarization_ticket_reference_id', value: 'None' },
  ] }]),
  placed('demo.builds', 'Reports', [{ type: 'list', items: [{ label: 'Coverage' }, { label: 'Bundle size' }] },
    { type: 'code', text: 'Checked by hand.', path: 'notes.md', editable: true, onSave: { label: 'Save', command: 'builds-save-notes' } }]),
]
const clipJob = { id: 'job_00000001', plugin: 'demo.clips', kind: 'render', title: 'Render the launch clip', state: 'running', createdAt: 1, startedAt: 1,
  progress: { fraction: 0.42 }, startedBy: { kind: 'agent' }, artifacts: [], conversation: { runtime: 'codex', sessionId: 'panel-conversation-0' } } as unknown as PluginJob
const usedIt = { id: sessionId('panel-conversation-0'), runtime: runtimeId('codex'), turns: [] } as unknown as Session
const history = withPanels ? [
  'Prepare the launch notes for the web app',
  'Prepare the launch notes for the desktop app',
  'Review the screenshots for the store listing',
  'Read the new error reports',
  'Check the keyboard shortcuts',
].map((title, index) => ({
  ...seed.history[0]!, id: sessionId(`panel-conversation-${index}`), title, cwd: workspace.path,
  updatedAt: 100 - index, git: undefined, worktree: undefined, folderBinding: null,
})) : []
if (withPanels) installPanelComponent()
const target = previewStore({ ...seed, history, sessions: new Map(), approvals: [], inbox: [], usage: [],
  workspace: hasWorkspace ? workspace : null, workspaces: hasWorkspace ? [workspace] : [],
  contributions: places ? placedPanels : withPanels ? panels : [],
  ...(places ? { plugins: [instance('demo.clips', 'Clip Maker', true), instance('demo.builds', 'Build Watch', false)], pluginJobs: [clipJob] } : {}),
  worktrees: [], activeSessionKey: null, teams: scene === 'finished' ? new Map([[team.id, team]]) : new Map(),
  goals: scene === 'finished' ? new Map([[goal.goal.id, goal]]) : new Map(), flowExecutions: new Map(),
  foldersGone: params.has('gone') ? new Map([[team.root, 'This project folder no longer exists.']]) : new Map(), tasks: new Map(), queues: new Map(),
  listPrefs: { ...seed.listPrefs, pinned: [], pinnedSessions: [], collapsed: [] },
} satisfies Partial<AppSnapshot>)

const Preview = () => {
  const [picker, setPicker] = useState(false)
  const [wrapped, setWrapped] = useState(false)
  const [section, setSection] = useState<Section | null>(null)
  const chooseProject = () => setPicker(true)
  return <Mount with={target}><div className="flex h-screen bg-background text-foreground"><aside className="w-72 shrink-0 h-full">
    <Sidebar onOpenSettings={next => setSection(next ?? 'general')} onOpenTeams={() => {}} onOpenAgents={() => {}}
      settings={section ? { section, onSection: setSection, onBack: () => setSection(null) } : undefined}
      onOpenUsage={() => {}} onBrowseFolders={chooseProject} onSignIn={() => {}} onSearch={() => {}} /></aside>
    <main className="flex min-w-0 flex-1 flex-col justify-end py-6">
      {scene === 'finished' ? <PaneColumn inset="reading"><Row title="Storefront" control={<Button onClick={() => {
        target.patch({ goals: new Map([[goal.goal.id, { ...goal, goal: { ...goal.goal, state: 'wrapped' } }]]) })
        setWrapped(true)
      }} disabled={wrapped}>{wrapped ? 'Wrapped' : 'Wrap Team'}</Button>} /></PaneColumn>
        : <><PaneColumn inset="bars"><Text role="page">Start a conversation</Text></PaneColumn>
          <PaneProvider scope={{ paneId: 'entry', view: { kind: 'conversation', session: null }, sessionKey: null }}><Composer onChooseProject={chooseProject} /></PaneProvider></>}
    </main>
    {places && <aside aria-label="Details" className="h-full w-96 shrink-0 border-l border-border">
      <ToolBody><ToolBodySections><ConversationPlugins session={usedIt} /></ToolBodySections></ToolBody>
    </aside>}
  </div>{picker && <Dialog title="Open a project folder" onClose={() => setPicker(false)}><Text>Choose a project folder.</Text></Dialog>}</Mount>
}
const Shapes = () => {
  const [own] = useState(teamStartStore)
  return <Mount with={own}><div className="min-h-screen bg-background text-foreground"><FrontDoor context={{ kind: 'project', root: '/work/storefront' }} onClose={() => {}} onStarted={() => {}} /></div></Mount>
}
const ThemedPreview = () => {
  useTheme()
  return scene === 'shapes' ? <Shapes /> : <Preview />
}
createRoot(document.getElementById('root')!).render(<Mount with={target}><ThemedPreview /></Mount>)
