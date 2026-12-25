import { contributionId, GLOBAL_SCOPE, type CapabilityContribution, type PluginInstance, type PluginSecretStatus, type PluginSecretWrite, type ProjectPlugins } from '@harnessdesk/protocol'
import { frameDestinationStore } from './frame-destination-store'
import { previewStore } from './harness'
import { framePageIds, framePageRoute } from './frame-page-route'

const browserTools = (owner: PluginInstance['instanceId']): CapabilityContribution[] => {
  const tools = [
    ['browser_open', 'Open a page', "Open a URL in the browser and return a screenshot. A screenshot's pixels are the coordinates a click takes."],
    ['browser_screenshot', 'Screenshot', 'Screenshot the browser as it is right now — the viewport, the whole scrollable page, or one element.'],
    ['browser_read_page', 'Read the page', 'What is on the page: an accessibility outline whose interactive parts carry ref_N handles the other tools take, or the page as plain text. Prefer this over measuring a screenshot. A password or one-time-code field reads as "secret filled" or "secret empty" rather than carrying its value — that is deliberate and not a gap to work around; you can still fill one with browser_fill.'],
    ['browser_click', 'Click', 'Click an element by its ref, or at screenshot pixels (origin top-left). Returns a fresh screenshot.'],
    ['browser_pointer', 'Pointer', 'Pointer gestures beyond a click: hover, scroll, press, drag or pinch. Press and drag also support touch.'],
    ['browser_key', 'Press a key', 'Press a key, optionally several times, or hold several keys together with modifiers.'],
    ['browser_type', 'Type', 'Type a whole string, optionally into a field named by its ref first, and optionally press Enter after. For a select, a checkbox, or replacing an existing value, use browser_fill.'],
    ['browser_steps', 'Run browser steps', 'Run up to 20 steps in 45 seconds. Each step checks the current site.'],
    ['browser_fill', 'Fill a form', 'Set a form control to a value — text field, textarea, select (by value or label), or checkbox (true/false). Fires the events a framework listens for, so the form really does hold the value.'],
    ['browser_page', 'The page itself', 'The page itself: go back or forward, reload, wait for something to appear, emulate a device or colour scheme, save it as a PDF file, or hand files to a file input.'],
    ['browser_console', 'Read the console', "What the page has logged since it was opened — console calls, uncaught exceptions, and the browser's own complaints (a blocked load, a CSP refusal)."],
    ['browser_network', 'Read network activity', "What the page asked the network for since it was opened, one line per request. Pass a requestId to read that response's body in full."],
    ['browser_evaluate', 'Run page script', 'Evaluate a JavaScript expression in the page and return its JSON value — for state a screenshot cannot show, like a score variable. Results are unredacted except for secrets filled by saved sign-ins, so an expression that reads a password or card field puts that value in the transcript: this tool does what you ask it, and what you ask for is on you.'],
    ['browser_cdp', 'Use browser protocol', 'Send any browser debugging protocol command to the page and return its result — Accessibility, DOM, Storage, Performance, Debugger, anything the other tools do not model. With events: true, read the raw event stream instead. Only secrets filled by saved sign-ins are masked here — Accessibility.getFullAXTree and DOM.getOuterHTML both carry secret field values.'],
    ['browser_sign_in', 'Use a saved sign-in', 'Ask the person to sign in on the current site using saved credentials. Supply a username to choose between accounts.'],
    ['browser_close', 'Close the browser', 'Close the browser and end its profile session.'],
  ] as const
  return tools.map(([name, title, description]) => ({
    id: contributionId(`browser/${name}`), owner, revision: 1, scope: GLOBAL_SCOPE,
    kind: 'tool' as const, namespace: 'browser', name, title, description, inputSchema: { type: 'object' },
  } satisfies CapabilityContribution))
}

/** Synthetic plugin states served through the shared App destination. */
export const pluginsDestinationStore = (query: URLSearchParams) => {
const fixture = previewStore()
const snapshot = fixture.getSnapshot()
if (query.get('frame-plugin-reach') === '1') {
  const active = snapshot.activeRuntime ?? snapshot.runtimes[0]!.id
  Object.assign(snapshot, { activeRuntime: active, runtimes: snapshot.runtimes.map(info => info.id === active
    ? { ...info, capabilities: { ...info.capabilities, pluginTools: true } } : info) })
}
const first = snapshot.plugins[0]!
const configured = { ...first, identity: { ...first.identity, id: 'browser', name: 'Browser', description: 'Open, see, click and type in a browser — read its page, console and network, and drive it with protocol commands.' }, contributions: browserTools(first.instanceId), configSchema: { type: 'object', properties: {
  greeting: { type: 'string', title: 'Greeting', default: 'Ready to help' },
  enabled: { type: 'boolean', title: 'Include context', default: true },
} }, config: { greeting: 'Ready to help' } }
const failed = { ...first, instanceId: 'fixture-failed' as typeof first.instanceId,
  identity: { ...first.identity, id: 'fixture-failed', name: 'Unavailable helper', source: { kind: 'local' as const, path: '/work/plugins/sample' } },
  state: { type: 'failed' as const, message: 'Synthetic manifest could not be loaded.' } }
// This project: a .harnessdesk/plugins.json naming one plugin in each state the section draws.
const projectFrame = query.get('frame-project-plugins') === '1'
const projectReleaseNotes = { ...failed, instanceId: 'release-notes' as typeof first.instanceId, state: { type: 'active' as const },
  identity: { ...failed.identity, id: 'release-notes', name: 'Release notes', version: '2.4.0', source: { kind: 'local' as const, path: '/work/acme-app/tools/release-notes' } } }
const projectPlugins: ProjectPlugins | null = projectFrame ? {
  root: snapshot.workspace?.path ?? '/work/acme-app',
  exists: true,
  plugins: [
    { id: 'browser', state: 'builtin' },
    { id: 'store-listing', version: '^2.0.0', from: '@acme/store-listing', state: 'missing', reason: 'it is not installed', install: '@acme/store-listing' },
    { id: 'fixture-failed', version: '^1.0.0', state: 'refused', reason: 'it is installed, but does not load: Synthetic manifest could not be loaded' },
    { id: 'release-notes', version: '^3.1.0', from: './tools/release-notes', state: 'outOfRange', reason: '2.4.0 is installed; this project accepts ^3.1.0', installedVersion: '2.4.0', install: '/work/acme-app/tools/release-notes' },
    { id: 'plugin-1', version: '^1.0.0', digest: `sha256:${'4f'.repeat(32)}`, state: 'ready', installedVersion: '1.0.0' },
    { id: 'plugin-2', state: 'refused', reason: 'settings.track must be one of "beta", "stable"', installedVersion: '1.0.0' },
  ],
} : null
// A plugin the desk stopped for its memory and started again: only on its own frame, so the list frames keep their rows.
const stoppedFrame = query.get('frame-plugin-page') === 'stopped'
const stopped = { ...first, instanceId: 'fixture-stopped' as typeof first.instanceId,
  identity: { ...first.identity, id: 'clip-maker', name: 'Clip Maker', description: 'Cuts long recordings into short clips.', source: { kind: 'local' as const, path: '/work/plugins/clip-maker' } },
  contributions: [],
  lastStop: { at: new Date(2026, 11, 20, 14, 31).getTime(), cause: 'memory' as const, reason: 'Clip Maker used 1.2 GB of memory, more than its limit of 1 GB, so HarnessDesk stopped it.' } }
// A plugin that declares secrets, one of each kind, shown only on its own page.
// Secrets are the `secrets` proposed API, so its manifest names it, and a
// released build runs it only with Allow proposed APIs on: this page has it on.
const secretsPage = query.get('frame-plugin-page') === 'secrets'
const release = { ...first, instanceId: 'store-release#installed' as typeof first.instanceId,
  identity: { ...first.identity, id: 'store-release', name: 'Store release', description: 'Uploads builds and their store listings.', source: { kind: 'local' as const, path: '/work/plugins/store-release' } },
  contributions: [], configSchema: undefined, config: undefined,
  permissions: { ...first.permissions, network: { hosts: ['api.appstoreconnect.apple.com', 'androidpublisher.googleapis.com', 'api.acme.dev'] }, secrets: [
    { name: 'asc', label: 'App Store Connect', kind: 'asc-jwt' as const, hosts: ['api.appstoreconnect.apple.com'] },
    { name: 'play', label: 'Google Play', kind: 'google-service-account' as const, hosts: ['androidpublisher.googleapis.com'] },
    { name: 'deploy', label: 'Deploy token', kind: 'bearer' as const },
    { name: 'ci', label: 'CI login', kind: 'basic' as const, read: true as const },
  ] } }
let secrets: PluginSecretStatus[] = [
  { name: 'asc', label: 'App Store Connect', kind: 'asc-jwt', set: true, owner: 'lead', role: 'App Manager', hosts: ['api.appstoreconnect.apple.com'] },
  { name: 'play', label: 'Google Play', kind: 'google-service-account', set: false, hosts: ['androidpublisher.googleapis.com'] },
  { name: 'deploy', label: 'Deploy token', kind: 'bearer', set: true, owner: 'person', role: 'Developer' },
  { name: 'ci', label: 'CI login', kind: 'basic', set: false },
]
const secretsView = () => ({ pluginId: release.identity.id, items: secrets, protection: 'Keychain', available: true })
// Updates: a git install with the copy its last update replaced kept, an npm one with a newer version out, and an index.
const updates = query.get('frame-plugin-updates') === '1'
const RELEASE_COMMIT = '3f2a9c41d07e5b8a6c1f0e9d2b4a7c6e5f8d1a20'
const releaseNotes = { ...first, instanceId: 'fixture-release-notes' as typeof first.instanceId, contributions: [],
  identity: { ...first.identity, id: 'release-notes', name: 'Release notes', version: '1.1.0', description: 'Drafts release notes from merged changes.',
    source: { kind: 'git' as const, url: 'https://example.com/acme/plugins.git', ref: 'v1.1.0', commit: RELEASE_COMMIT, directory: 'release-notes' } },
  installed: { digest: `sha256:${'7c'.repeat(32)}`, previous: { version: '1.0.0', commit: '9b1e0d7c3a5f2e4d6c8b0a1f3e5d7c9b2a4f6e81' } } }
const wordCount = { ...first, instanceId: 'fixture-word-count' as typeof first.instanceId, contributions: [],
  identity: { ...first.identity, id: 'word-count', name: 'Word count', version: '0.3.1', description: 'Counts the words in a changed file.',
    source: { kind: 'npm' as const, specifier: '@acme/word-count@0.3.1', version: '0.3.1' } },
  installed: { digest: `sha256:${'4e'.repeat(32)}` } }
const CHECKED_AT = Date.UTC(2026, 11, 20, 17, 42)
const updateCheck = { checkedAt: CHECKED_AT, updates: [
  { pluginId: 'word-count', installed: { version: '0.3.1' }, available: { version: '0.4.0', specifier: '@acme/word-count@0.4.0' } },
  { pluginId: 'release-notes', installed: { version: '1.1.0', commit: RELEASE_COMMIT } },
] }
const pluginIndex = { url: 'https://example.com/plugins.json', readAt: CHECKED_AT, entries: [
  { id: 'changelog-lint', name: 'Changelog lint', description: 'Checks that each change names what it fixed.', version: '2.0.1', source: { kind: 'npm' as const, specifier: '@acme/changelog-lint@2.0.1' }, digest: `sha256:${'1a'.repeat(32)}` },
  { id: 'word-count', name: 'Word count', version: '0.4.0', source: { kind: 'npm' as const, specifier: '@acme/word-count@0.4.0' }, digest: `sha256:${'2b'.repeat(32)}` },
  { id: 'screen-reader-check', name: 'Screen reader check', version: '3.0.0', source: { kind: 'git' as const, url: 'https://example.com/acme/plugins.git', commit: 'c'.repeat(40), directory: 'a11y' }, digest: `sha256:${'3c'.repeat(32)}`, engines: { harnessdesk: '^9.0' }, unavailable: 'It needs a newer HarnessDesk (plugin API ^9.0); this one provides 1.6.0. Update HarnessDesk, or install an older version of the plugin.' },
] }
const wordCountUpdate = {
  id: 'word-count', name: 'Word count', version: '0.4.0', permissions: ['Read files in the open project', 'Reach api.example.com'],
  alreadyInstalled: true, manifestDigest: '5'.repeat(64), source: { kind: 'npm' as const, specifier: '@acme/word-count@0.4.0', version: '0.4.0' },
  update: {
    from: { version: '0.3.1' },
    changes: [
      { area: 'permission' as const, change: 'added' as const, line: 'Reach api.example.com' },
      { area: 'action' as const, change: 'changed' as const, line: 'Post the count to the pull request', was: 'Post the count as a comment', note: 'It can no longer be undone', step: { id: 'post', was: 'ask' as const, now: 'ask' as const } },
      { area: 'proposal' as const, change: 'removed' as const, line: 'Uses the proposed API jobs' },
      { area: 'requirement' as const, change: 'added' as const, line: 'Needs pandoc on this computer' },
    ],
    apiStep: { from: 1, to: 2, guide: 'https://github.com/HarnessDesk/HarnessDesk/blob/main/docs/plugin-api/upgrades/2.0.0.md' },
  },
  steps: [{ action: { id: 'post', sentence: 'Post the count to the pull request', undoable: false, audience: 'public' as const, defaultMode: 'ask' as const, fromNowOn: false }, mode: 'ask' as const, chosen: [] }],
}
// Allow proposed APIs: a released build with it off, unless the frame asks for a build run from source
// or shows the plugin with secrets, which runs only with it on.
const source = query.get('frame-proposed-api') === 'source'
let proposedSaved = secretsPage
// Reload from the command line: the same two builds, beside it in Developer.
let reloadSaved = false
Object.assign(snapshot, {
  plugins: [configured, ...snapshot.plugins.slice(1), ...(projectFrame ? [projectReleaseNotes] : updates ? [releaseNotes] : []), ...(updates ? [wordCount] : []), failed, ...(stoppedFrame ? [stopped] : []), ...(secretsPage ? [release] : [])], contributions: configured.contributions,
  proposedApi: { packaged: !source, saved: proposedSaved, allowed: source || proposedSaved },
  projectPlugins,
  pluginReload: { packaged: !source, saved: false, allowed: source },
})
// A save from `harnessdesk plugin dev` whose manifest now asks for more: the window shows the update review.
const review = query.get('frame-plugin-review') === '1'
if (review) Object.assign(snapshot, { pluginReview: { pluginId: 'sample', name: 'Sample plugin', source: '/work/plugins/sample', manifestDigest: '1'.repeat(64) } })
const store = frameDestinationStore(fixture)
const request = store.transport.request.bind(store.transport)
store.transport.request = (async (method, params) => {
  if (method === 'capability/list') {
    if (query.get('frame-plugin-pending') === '1') return new Promise(() => {})
    return snapshot.contributions.filter(contribution => contribution.kind === (params as { kind: string }).kind)
  }
  if (method === 'plugin/inspect') {
    if ((params as { projectPlugin?: string }).projectPlugin) {
      return { id: 'release-notes', name: 'Release notes', version: '2.4.0', permissions: ['Read workspace files'], alreadyInstalled: true, manifestDigest: '0'.repeat(64),
        refused: 'This package is release-notes 2.4.0, and this project accepts ^3.1.0. Nothing was installed.' }
    }
    if (updates && (params as { specifier: string }).specifier === '@acme/word-count@0.4.0') return wordCountUpdate
    return review
      ? { id: 'sample', name: 'Sample plugin', description: 'Synthetic permissions example.', source: { kind: 'local', path: '/work/plugins/sample' }, permissions: ['Read workspace files', 'Run shell commands'], alreadyInstalled: true, manifestDigest: '1'.repeat(64) }
      : { id: 'sample', name: 'Sample plugin', permissions: ['Read workspace files'], alreadyInstalled: false, manifestDigest: '0'.repeat(64) }
  }
  if (method === 'plugin/updates/check') return updates ? updateCheck : { checkedAt: CHECKED_AT, updates: [] }
  if (method === 'plugin/index/read' || method === 'plugin/index/set') return updates ? pluginIndex : { url: null, entries: [] }
  if (method === 'plugin/rollback') return null
  if (method === 'plugin/project/read' || method === 'plugin/project/pin') return projectPlugins
  if (method === 'plugin/list') return snapshot.plugins
  if (method === 'plugin/secrets/list') return secretsView()
  if (method === 'plugin/secrets/set') {
    const { name, owner, role } = params as PluginSecretWrite
    secrets = secrets.map(one => one.name === name ? { ...one, set: true, owner, ...(role ? { role } : {}) } : one)
    return secretsView()
  }
  if (method === 'plugin/secrets/remove') {
    const { name } = params as { name: string }
    secrets = secrets.map(one => one.name === name
      ? { name: one.name, label: one.label, kind: one.kind, set: false, ...(one.hosts ? { hosts: one.hosts } : {}) } : one)
    return secretsView()
  }
  if (method === 'plugin/install' || method === 'plugin/configure' || method === 'plugin/setEnabled') return undefined
  if (method === 'plugin/uninstall') return {}
  if (method === 'plugin/data/read') return { kept: true }
  if (method === 'plugin/proposedApi/read' || method === 'plugin/proposedApi/set') {
    if (method === 'plugin/proposedApi/set') proposedSaved = (params as { allowed: boolean }).allowed
    return { packaged: !source, saved: proposedSaved, allowed: source || proposedSaved }
  }
  if (method === 'plugin/reload/read' || method === 'plugin/reload/allow') {
    if (method === 'plugin/reload/allow') reloadSaved = (params as { allowed: boolean }).allowed
    return { packaged: !source, saved: reloadSaved, allowed: source || reloadSaved }
  }
  return request(method, params as never)
}) as typeof store.transport.request
const route = framePageRoute(query, framePageIds(snapshot))
const page = query.get('frame-plugin-page')
if (route) store.openDestination(page === 'failed'
  ? { kind: 'plugins', section: 'installed', id: failed.instanceId }
  : stoppedFrame ? { kind: 'plugins', section: 'installed', id: stopped.instanceId }
  : secretsPage ? { kind: 'plugins', section: 'installed', id: release.instanceId }
  : updates && page === 'detail' ? { kind: 'plugins', section: 'installed', id: releaseNotes.instanceId } : route)
return store
}
