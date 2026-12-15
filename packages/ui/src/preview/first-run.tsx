/** Synthetic first-run desk: no native picker, host, or real account data. */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { runtimeId, sessionId, type AgentTemplateInfo } from '@harnessdesk/protocol'
import { App } from '../app/App'
import { StoreProvider } from '../state/context'
import { previewStore, runtime } from './harness'
import '../styles/app.css'

// Four programs installed but not added, so a ready desk shows two and folds the rest.
const names = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon']
// Gamma is known by a second name too, so the gallery and frames show the alias chip.
const ALIAS: Record<string, string> = { Gamma: 'Gamma Classic' }
const infos = names.map(name => ({ ...runtime(name.toLowerCase(), name), presentation: { name, ...(ALIAS[name] ? { alias: ALIAS[name] } : {}) } }))
const query = new URLSearchParams(location.search)
const alternate = query.has('registry') ? runtime('beta-agent', 'Beta Agent') : null
const templates: readonly AgentTemplateInfo[] = infos.slice(1).map(info => ({
  key: info.id, name: info.presentation.name, available: true, registered: false,
  ...(alternate && info === infos[1] ? { registryAlternative: alternate.id } : {}),
  requires: { command: `${info.id}-cli`, found: true },
  ...(info.presentation.alias ? { alias: info.presentation.alias } : {}),
}))
// `worked`: the same desk after a first finished turn, which opens drafts on the plain pane again.
const worked = query.has('worked')
  ? [{ id: sessionId('first'), runtime: runtimeId('alpha'), cwd: '/work/storefront', status: { type: 'idle' as const }, createdAt: 1, updatedAt: 2, lastCompletedAt: 2 }]
  : []
// `signedout`: Alpha has no account yet. `quota`: Alpha's window is spent and Beta, already added, takes the draft.
const signedIn = { accounts: [{ kind: 'oauth', label: 'dev@example.com' }], signInMethods: [] }
const signedOut = { accounts: [], signInMethods: [{ id: 'browser', label: 'Sign in', flow: 'browser' }] }
const quota = query.has('quota')
const spent = {
  runtime: 'alpha', account: null, plan: null, credits: null, spend: null, reached: 'session', error: null,
  lanes: [{ id: 'session', label: 'Session', usedPercent: 100, windowMinutes: 300, resetsAt: null }],
  source: { kind: 'api', label: 'from the account' }, fetchedAt: Date.now(), staleAfterMs: 600_000,
}
const registered = quota ? [infos[0]!, infos[1]!] : [infos[0]!]
const store = previewStore({
  status: 'open', theme: 'system', runtimes: registered, activeRuntime: runtimeId(quota ? 'beta' : 'alpha'),
  health: { state: 'ready' }, healthByRuntime: Object.fromEntries(registered.map(info => [info.id, { state: 'ready' }])),
  accountsByRuntime: Object.fromEntries(registered.map(info => [info.id, query.has('signedout') ? signedOut : signedIn])) as never,
  workspace: null, workspaces: [], worktrees: [], activeSessionKey: null, sessions: new Map(),
  // The desk's index has answered: a preview never connects, so it says so itself.
  history: worked, historyIdentity: worked, historyLoaded: true, deskWorked: worked.length > 0,
  teams: new Map(), goals: new Map(), draftOptions: [], tasks: new Map(), approvals: [], inbox: [], usage: (quota ? [spent] : []) as never,
})
store.agentCatalog = async () => query.has('none') ? [] : templates
if (alternate) {
  store.acpRegistry = async () => ({
    agents: [{ id: alternate.id, name: alternate.presentation.name, version: '1', run: 'npx', available: true, registered: false }],
    fetchedAt: 1,
  })
  store.addAgentTelling = async ({ registry }) => {
    if (registry?.id !== alternate.id) return { error: 'Unknown runtime' }
    const snapshot = store.getSnapshot()
    store.patch({
      runtimes: [...snapshot.runtimes, alternate],
      healthByRuntime: { ...snapshot.healthByRuntime, [alternate.id]: { state: 'ready' } },
    })
    return { runtime: alternate.id }
  }
}
store.addAgent = async ({ template }) => {
  const added = infos.find(info => info.id === template)!
  store.patch({ runtimes: [...store.getSnapshot().runtimes, added] })
  return added.id
}
store.selectRuntime = async id => { store.patch({ activeRuntime: id }) }
// `repo`: the folder is a committed repository, so a draft defaults to a new worktree, as on most real desks.
const folder = { path: '/work/storefront', name: 'storefront', lastOpenedAt: 1,
  ...(query.has('repo') ? { git: { branch: 'main', sha: 'a'.repeat(40) }, repo: { root: '/work/storefront', worktree: false }, realPath: '/work/storefront', checkoutRoot: '/work/storefront' } : {}) }
const request = store.transport.request.bind(store.transport)
store.transport.request = (async (method, params) => method === 'workspace/browse'
  ? { path: folder.path, parent: '/work', entries: [] }
  : request(method, params)) as typeof store.transport.request
store.openWorkspace = async () => { store.patch({ workspace: folder, workspaces: [folder] }); return true }
store.queue = async input => {
  document.documentElement.dataset.sentFolder = store.getSnapshot().workspace?.path ?? ''
  document.documentElement.dataset.sentText = input.flatMap(one => one.type === 'text' ? [one.text] : []).join(' ')
  return true
}
createRoot(document.getElementById('root')!).render(<StrictMode><StoreProvider store={store}><App /></StoreProvider></StrictMode>)
