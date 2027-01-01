/** Synthetic first-run desk: no native picker, host, or real account data. */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { runtimeId, sessionId, type AgentTemplateInfo } from '@harnessdesk/protocol'
import { App } from '../app/App'
import { StoreProvider } from '../state/context'
import { draftsOf, newSessionDraftKey } from '../state/drafts'
import { previewStore, runtime } from './harness'
import '../styles/app.css'
import { draftIdOf } from '../state/snapshot'

// Four programs installed but not added, so a ready desk shows two and folds the rest.
const names = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon']
// Gamma is known by a second name too, so the gallery and frames show the alias chip.
const ALIAS: Record<string, string> = { Gamma: 'Gamma Classic' }
const infos = names.map(name => ({ ...runtime(name.toLowerCase(), name), presentation: { name, ...(ALIAS[name] ? { alias: ALIAS[name] } : {}) } }))
const templates: readonly AgentTemplateInfo[] = infos.slice(1).map(info => ({
  key: info.id, name: info.presentation.name, available: true, registered: false,
  requires: { command: `${info.id}-cli`, found: true },
  ...(info.presentation.alias ? { alias: info.presentation.alias } : {}),
}))
const query = new URLSearchParams(location.search)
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
// `clean`: a Mac with no runtime installed. Alpha is on the desk with its two install commands, Beta runs from the copy the app carries.
const clean = query.has('clean')
const missing = {
  state: 'unavailable' as const, reason: 'notInstalled' as const, message: 'Alpha is not installed on this machine.',
  remediation: 'Install it with `brew install alpha-cli` or `npm i -g @example/alpha`.',
}
const registered = quota ? [infos[0]!, infos[1]!] : [infos[0]!]
const store = previewStore({
  status: 'open', theme: 'system', runtimes: registered, activeRuntime: runtimeId(quota ? 'beta' : 'alpha'),
  health: clean ? missing : { state: 'ready' }, healthByRuntime: Object.fromEntries(registered.map(info => [info.id, clean ? missing : { state: 'ready' }])),
  accountsByRuntime: Object.fromEntries(registered.map(info => [info.id, query.has('signedout') ? signedOut : signedIn])) as never,
  workspace: null, workspaces: [], worktrees: [], activeSessionKey: null, sessions: new Map(),
  // The desk's index has answered: a preview never connects, so it says so itself.
  history: worked, historyIdentity: worked, historyLoaded: true, deskWorked: worked.length > 0,
  teams: new Map(), goals: new Map(), draftOptions: [], tasks: new Map(), approvals: [], inbox: [], usage: (quota ? [spent] : []) as never,
})
store.agentCatalog = async () => query.has('none') ? []
  : clean ? [{ ...templates[0]!, requires: { command: 'beta-cli', found: false, carried: true } }, { ...templates[1]!, available: false, requires: { command: 'gamma-cli', found: false } }]
    : templates
store.addAgent = async ({ template }) => {
  const added = infos.find(info => info.id === template)!
  store.patch({ runtimes: [...store.getSnapshot().runtimes, added] })
  return added.id
}
// As the real store does: what a person picked for the draft is kept when a runtime is added afterwards.
store.selectRuntime = async (id, { welcomeAdd = false } = {}) => {
  const snapshot = store.getSnapshot()
  store.patch({ activeRuntime: id, ...(welcomeAdd ? {} : { draftRuntimeChoices: new Map(snapshot.draftRuntimeChoices).set(draftIdOf(snapshot), 'person') }) })
}
store.notice = (level, message) => store.resultNotice(level, message)
// `repo`: the folder is a committed repository, so a draft defaults to a new worktree, as on most real desks.
const folderName = query.has('long-folder') ? 'storefront-international-checkout' : 'storefront'
const folderPath = `/work/${folderName}`
const folder = { path: folderPath, name: folderName, lastOpenedAt: 1,
  ...(query.has('repo') ? { git: { branch: 'main', sha: 'a'.repeat(40) }, repo: { root: folderPath, worktree: false }, realPath: folderPath, checkoutRoot: folderPath } : {}) }
const request = store.transport.request.bind(store.transport)
store.transport.request = (async (method, params) => method === 'workspace/browse'
  ? { path: folder.path, parent: '/work', entries: [] }
  : request(method, params)) as typeof store.transport.request
store.openWorkspace = async () => {
  // As the real store does: choosing a folder takes the words already written along.
  const { chatsFolderRoots } = store.getSnapshot()
  draftsOf(store).moveLive(newSessionDraftKey(store.getSnapshot()), newSessionDraftKey({ workspace: folder, chatsFolderRoots }))
  store.patch({ workspace: folder, workspaces: [folder] })
  return true
}
store.queue = async input => {
  document.documentElement.dataset.sentFolder = store.getSnapshot().workspace?.path ?? ''
  document.documentElement.dataset.sentText = input.flatMap(one => one.type === 'text' ? [one.text] : []).join(' ')
  return true
}
createRoot(document.getElementById('root')!).render(<StrictMode><StoreProvider store={store}><App /></StoreProvider></StrictMode>)
