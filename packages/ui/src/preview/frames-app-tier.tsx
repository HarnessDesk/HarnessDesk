import { useEffect, useMemo, useRef, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NO_PERMISSIONS, pluginInstanceId, type CommandAsk, type PluginInstance, type PluginState } from '@harnessdesk/protocol'

import { CameraIcon } from '../components/Icons'
import { InstallPlugin } from '../components/InstallPlugin'
import { UninstallPlugin } from '../components/UninstallPlugin'
import type { AppPageEvent, DesktopBridge } from '../lib/desktop'
import type { AppSnapshot } from '../state/store'
import { useTheme } from '../state/theme'
import { Mount, previewStore, store } from './harness'
import { Frame } from './main'
import { PagePreview } from './page-preview'

/**
 * A plugin's own screen, framed (`preview.html?app-tier`, `&theme=dark`).
 *
 * The desk's whole window, on a public synthetic store, with two apps
 * installed: the sidebar's Apps group under the desk's own rows, the app's
 * top bar, and each state the desk draws in the page's place. A plain browser
 * has no sandbox to give a page, so this module stands in a shell bridge
 * with only the app-page channel; the states below are the desk's, not a page's.
 */

const params = new URLSearchParams(window.location.search)
const theme: AppSnapshot['theme'] = params.get('theme') === 'dark' ? 'dark' : 'light'

/**
 * A plugin's manifest icon, as the host reads it: a data: image the desk tints.
 * Any shape will do for a frame, so it borrows one of the desk's own glyphs.
 */
const camera = `data:image/svg+xml;base64,${btoa(renderToStaticMarkup(<CameraIcon size={24} />))}`

const app = (id: string, name: string, patch: Partial<PluginInstance> = {}): PluginInstance => ({
  instanceId: pluginInstanceId(id),
  identity: { id, name, version: '1.2.0', source: { kind: 'npm', specifier: `@acme.dev/${id}@1.2.0` } },
  state: { type: 'active' },
  revision: 1,
  permissions: { ...NO_PERMISSIONS, app: true, workspace: { read: true, write: true } },
  injects: [],
  provides: [],
  contributions: [],
  enabled: true,
  app: { icon: camera },
  ...patch,
}) as PluginInstance

const changed: PluginState = { type: 'failed', message: 'Its manifest has changed since it was installed. Install it again to review what it asks for; it stays off until then.' }
const stopped = { at: new Date(2026, 11, 19, 14, 31).getTime(), code: 1, signal: null }

const SCENES = {
  running: [app('video-studio', 'Video Studio'), app('field-notes', 'Field Notes', { app: { icon: null } })],
  refused: [app('video-studio', 'Video Studio', { state: changed }), app('field-notes', 'Field Notes', { app: { icon: null } })],
  crashed: [app('video-studio', 'Video Studio', { state: { type: 'failed', message: 'crashed repeatedly' }, app: { icon: camera, stopped } }), app('field-notes', 'Field Notes', { app: { icon: null } })],
  stuck: [app('video-studio', 'Video Studio', { state: { type: 'failed', message: 'Video Studio was stopped because calls from its page would not stop.' }, app: { icon: camera, stopped: { ...stopped, code: null, signal: 'SIGKILL', cause: 'would-not-stop' } } }), app('field-notes', 'Field Notes', { app: { icon: null } })],
} satisfies Record<string, PluginInstance[]>

/**
 * The desktop shell's bridge, as far as these frames need one: pages exist,
 * and none of them has said it is ready, so the desk's own waiting states show.
 * Its other required members do nothing; the optional ones are left out.
 */
const listeners = new Set<(event: AppPageEvent) => void>()
const shellStandIn: DesktopBridge = {
  platform: 'darwin',
  openExternal: () => {},
  setTitle: () => {},
  onShortcut: () => () => {},
  appPages: { prepare: async () => true, setDesk: () => {}, onEvent: (handler: (event: AppPageEvent) => void) => { listeners.add(handler); return () => { listeners.delete(handler) } } },
}
if (params.has('app-tier') && !params.has('plain')) (window as { harnessdesk?: unknown }).harnessdesk = shellStandIn

const AppDesk = ({ plugins, offline = false, ready = false, closed = false }: { readonly plugins: readonly PluginInstance[]; readonly offline?: boolean; readonly ready?: boolean; readonly closed?: boolean }) => {
  const fixture = useMemo(() => previewStore({ ...store.getSnapshot(), plugins: [...store.getSnapshot().plugins, ...plugins], theme }), [plugins])
  useEffect(() => {
    if (!offline) return
    const real = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine')
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    window.dispatchEvent(new Event('offline'))
    return () => { if (real) Object.defineProperty(navigator, 'onLine', real) }
  }, [offline])
  useEffect(() => {
    if (!ready && !closed) return
    const event: AppPageEvent = closed ? { pluginId: 'video-studio', state: 'closed', cause: 'flood' } : { pluginId: 'video-studio', state: 'ready' }
    const timer = window.setTimeout(() => listeners.forEach(one => one(event)), 50)
    return () => window.clearTimeout(timer)
  }, [ready, closed])
  return <div className="relative h-[560px]" style={{ transform: 'translateZ(0)' }}><PagePreview fixture={fixture} page={{ kind: 'app', id: 'video-studio' }} /></div>
}

/** What its page asked to run: the desk's own question, over the page, with the whole argument. */
const PUBLISH_ASK: CommandAsk = { ask: 'publish-ask', plugin: 'video-studio', name: 'Video Studio', sentence: 'Publish the finished video', undoable: false, expiresAt: 0 }
const AppAsk = () => {
  const box = useRef<HTMLDivElement>(null)
  const fixture = useMemo(() => {
    const seeded = previewStore({ ...store.getSnapshot(), plugins: [...store.getSnapshot().plugins, ...SCENES.running], theme })
    const transport = seeded.transport as unknown as { request: (method: string, params: unknown) => Promise<unknown> }
    const request = transport.request.bind(transport)
    transport.request = async (method, params) => method === 'command/run' ? { handled: true, ask: PUBLISH_ASK } : method === 'command/answer' ? { handled: true } : method === 'jobs/list' ? [] : request(method, params)
    return seeded
  }, [])
  useEffect(() => {
    // The page's view is there once its session is sealed.
    const timer = window.setInterval(() => {
      const guest = box.current?.querySelector('webview')
      if (!guest) return
      window.clearInterval(timer)
      Object.assign(guest, { getWebContentsId: () => 1 })
      guest.dispatchEvent(new Event('did-attach'))
      for (const event of [
        { pluginId: 'video-studio', state: 'ready', guestId: 1 },
        { pluginId: 'video-studio', state: 'run', guestId: 1, id: 1, name: 'publish', argument: 'launch-cut.mp4 --title "Spring launch" --audience everyone\nThe first minute, with captions in English and Spanish.' },
      ] satisfies AppPageEvent[]) listeners.forEach(one => one(event))
    }, 50)
    return () => window.clearInterval(timer)
  }, [])
  return <div ref={box} className="relative h-[560px]" style={{ transform: 'translateZ(0)' }}><PagePreview fixture={fixture} page={{ kind: 'app', id: 'video-studio' }} /></div>
}

const installStore = previewStore({ ...store.getSnapshot(), theme, plugins: [app('video-studio', 'Video Studio', { permissions: { ...NO_PERMISSIONS, workspace: { read: true, write: true } }, app: undefined })] })
;(installStore as unknown as { transport: { request: (method: string) => Promise<unknown> } }).transport = {
  request: async (method: string) => method === 'plugin/inspect'
    ? { id: 'video-studio', name: 'Video Studio', description: 'Cut, caption and render short videos.', version: '1.3.0', permissions: ['Read files in the open project', 'Change files in the open project', 'Show its own screen', 'Ask you, from its own screen, to run /publish'], alreadyInstalled: true, manifestDigest: 'd'.repeat(64) }
    : undefined,
}

/** An update a check found: only what it changes in the grants, and the guide for the major plugin API step it takes. */
const updateStore = previewStore({ ...store.getSnapshot(), theme, plugins: [app('word-count', 'Word count', { app: undefined })] })
;(updateStore as unknown as { transport: { request: (method: string) => Promise<unknown> } }).transport = {
  request: async (method: string) => method === 'plugin/inspect'
    ? {
        id: 'word-count', name: 'Word count', version: '0.4.0', permissions: ['Read files in the open project', 'Reach api.example.com'],
        alreadyInstalled: true, manifestDigest: 'e'.repeat(64), source: { kind: 'npm', specifier: '@acme/word-count@0.4.0', version: '0.4.0' },
        update: {
          from: { version: '0.3.1' },
          changes: [
            { area: 'permission', change: 'added', line: 'Reach api.example.com' },
            { area: 'action', change: 'changed', line: 'Post the count to the pull request', was: 'Post the count as a comment', note: 'It can no longer be undone', step: { id: 'post', was: 'ask', now: 'ask' } },
            { area: 'action', change: 'changed', line: 'Update the badge', note: 'It now offers From now on', step: { id: 'badge', was: 'ask', now: 'act' } },
            { area: 'proposal', change: 'removed', line: 'Uses the proposed API jobs' },
            { area: 'requirement', change: 'added', line: 'Needs pandoc on this computer' },
          ],
          apiStep: { from: 1, to: 2, guide: 'https://github.com/HarnessDesk/HarnessDesk/blob/main/docs/plugin-api/upgrades/2.0.0.md' },
        },
        steps: [
          { action: { id: 'post', sentence: 'Post the count to the pull request', undoable: false, audience: 'public', defaultMode: 'ask', fromNowOn: false }, mode: 'ask', chosen: [] },
          { action: { id: 'badge', sentence: 'Update the badge', undoable: true, audience: 'public', defaultMode: 'act', fromNowOn: true }, mode: 'act', chosen: [] },
          { action: { id: 'comment', sentence: 'Answer a comment', undoable: true, audience: 'public', defaultMode: 'ask', fromNowOn: true }, mode: 'ask', chosen: [{ project: '/work/acme-app', mode: 'ask', was: 'act', lapsed: 'act' }] },
        ],
      }
    : undefined,
}

/** A package that has the installed plugin's id and comes from somewhere else: both places first, then what it changes. */
const elsewhereStore = previewStore({ ...store.getSnapshot(), theme, plugins: [app('word-count', 'Word count', { app: undefined })] })
;(elsewhereStore as unknown as { transport: { request: (method: string) => Promise<unknown> } }).transport = {
  request: async (method: string) => method === 'plugin/inspect'
    ? {
        id: 'word-count', name: 'Word count', version: '0.3.2', permissions: ['Read files in the open project'],
        alreadyInstalled: true, manifestDigest: 'e'.repeat(64), source: { kind: 'git', url: 'https://example.com/widgets/word-count.git', ref: 'v0.3.2', commit: 'a'.repeat(40) },
        replaces: { source: { kind: 'npm', specifier: '@acme/word-count@0.3.1', version: '0.3.1' } },
        update: { from: { version: '0.3.1' }, changes: [] },
      }
    : undefined,
}

/** A plugin's steps in a review, each by how it will really start: its default, or what the person chose for it before an uninstall. */
const STEPS = [
  { action: { id: 'release', sentence: 'Release {build} to everyone', undoable: false, audience: 'public', defaultMode: 'ask', fromNowOn: false }, mode: 'ask', chosen: [] },
  { action: { id: 'upload', sentence: 'Upload {build} for testing', undoable: true, audience: 'private', defaultMode: 'act', fromNowOn: true }, mode: 'act', chosen: [] },
]
const KEPT_STEPS = [
  STEPS[0],
  { action: { id: 'upload', sentence: 'Upload {build} for testing', undoable: true, audience: 'private', defaultMode: 'ask', fromNowOn: true }, mode: 'ask', chosen: [{ project: '/work/acme-app', mode: 'act' }] },
  { action: { id: 'notes', sentence: 'Draft the release notes', undoable: true, audience: 'private', defaultMode: 'observe', fromNowOn: true }, mode: 'observe', chosen: [] },
  { action: { id: 'announce', sentence: 'Tell the team', undoable: true, audience: 'private', defaultMode: 'off', fromNowOn: true }, mode: 'off', chosen: [] },
]
const releaseChecks = (over: object) => ({
  id: 'release-checks', name: 'Release checks', description: 'Checks a release before it goes out.', version: '1.0.0',
  permissions: ['Reach api.example.com', 'Sign requests with the “Deploy token” secret you enter for it'], alreadyInstalled: false, manifestDigest: 'f'.repeat(64), ...over,
})
const inspecting = (answer: () => object, over: object = {}) => {
  const fixture = previewStore({ ...store.getSnapshot(), theme, plugins: [], proposedApi: { packaged: true, saved: false, allowed: false }, ...over })
  ;(fixture as unknown as { transport: { request: (method: string) => Promise<unknown> } }).transport = { request: async (method: string) => method === 'plugin/inspect' ? answer() : undefined }
  return fixture
}

/** A first install: the steps that wait and the one that starts without asking, proposed APIs in a released build with them off, and a secret kept from an earlier install. */
const proposalsStore = inspecting(() => releaseChecks({ steps: STEPS, proposedApi: ['jobs', 'secrets'], keptSecrets: ['Deploy token'] }))
/** A reinstall: a step whose default is to ask goes ahead in the project where the person once said so. */
const keptStore = inspecting(() => releaseChecks({ steps: KEPT_STEPS }))
/** Refused once it was read, for what this computer lacks. */
const refusedStore = inspecting(() => releaseChecks({ steps: STEPS, refused: 'Release checks needs pandoc, which is not on this computer. Nothing was installed.' }))
/** Its steps are in a list the host cannot read, and it was refused at the yes. */
const heldStore = inspecting(() => releaseChecks({ stepsUnread: true, review: 'r' }))
;(heldStore as unknown as { transport: { request: (method: string) => Promise<unknown> } }).transport = { request: async (method: string) => {
  if (method === 'plugin/install') throw new Error('How its steps start changed after this was shown to you, so nothing was installed. Read it again before installing.')
  return method === 'plugin/inspect' ? releaseChecks({ stepsUnread: true, review: 'r' }) : undefined
} }
/** Refused before it could be read. */
const unreadStore = inspecting(() => { throw new Error('The package fetched for release-checks is not the one the index lists: its digest differs, so nothing was installed.') })

/** Uninstall asked first: the saved data and stored secrets it deletes, and the choice to keep the secrets. */
const uninstallStore = previewStore({ ...store.getSnapshot(), theme, plugins: [app('release-checks', 'Release checks', { app: undefined })] })
Object.assign(uninstallStore, {
  pluginDataKept: async () => true,
  listPluginSecrets: async (pluginId: string) => ({
    pluginId, protection: 'macOS Keychain', available: true,
    items: [
      { name: 'deploy', label: 'Deploy token', kind: 'bearer', set: true, owner: 'person' },
      { name: 'ci', label: 'CI login', kind: 'basic', set: true, owner: 'person' },
      { name: 'asc', label: 'App Store Connect', kind: 'asc-jwt', set: false },
    ],
  }),
})

/** The dialog alone has no App to put the theme on the page, so this frame puts it there itself. */
const Themed = () => { useTheme(); return null }

export const AppTierFrames = () => {
  const scene = params.get('scene')
  const [install, setInstall] = useState(true)
  const [update, setUpdate] = useState(true)
  const [elsewhere, setElsewhere] = useState(true)
  const [proposals, setProposals] = useState(true)
  const [uninstall, setUninstall] = useState(true)
  const show = (name: string) => !scene || scene === name
  return <div className="grid gap-4 bg-background p-4 text-foreground">
    {show('install') && <Frame id="app-install" title="Update that adds a screen — the new line, marked New">
      <div className="relative h-[700px]" style={{ transform: 'translateZ(0)' }}>
        <Mount with={installStore}><Themed />{install && <InstallPlugin source="@acme.dev/video-studio" onClose={() => setInstall(false)} />}</Mount>
      </div>
    </Frame>}
    {show('update') && <Frame id="app-update" title="An update a check found — only what it changes in the grants">
      <div className="relative h-[700px]" style={{ transform: 'translateZ(0)' }}>
        <Mount with={updateStore}><Themed />{update && <InstallPlugin source="@acme/word-count@0.4.0" purpose="update" onClose={() => setUpdate(false)} />}</Mount>
      </div>
    </Frame>}
    {show('elsewhere') && <Frame id="app-elsewhere" title="A package from another place over the installed one — both places, and what passes on">
      <div className="relative h-[480px]" style={{ transform: 'translateZ(0)' }}>
        <Mount with={elsewhereStore}><Themed />{elsewhere && <InstallPlugin source="https://example.com/widgets/word-count.git#v0.3.2" onClose={() => setElsewhere(false)} />}</Mount>
      </div>
    </Frame>}
    {show('proposals') && <Frame id="app-proposals" title="An install that uses proposed APIs — named, with the switch it waits for">
      <div className="relative h-[700px]" style={{ transform: 'translateZ(0)' }}>
        <Mount with={proposalsStore}><Themed />{proposals && <InstallPlugin source="index:release-checks@1.0.0" purpose="index" onClose={() => setProposals(false)} />}</Mount>
      </div>
    </Frame>}
    {([
      ['kept', 'A reinstall — each step by how it will really start, the choices made before counted in', keptStore, 760],
      ['unmet', 'A package refused once it was read — why, and Try again', refusedStore, 620],
      ['held', 'A step list that cannot be read, and a yes refused because something shown had changed', heldStore, 620],
      ['unread', 'A package that could not be read — why, and Try again', unreadStore, 320],
    ] as const).map(([name, title, fixture, height]) => show(name) && <Frame key={name} id={`app-${name}`} title={title}>
      <div className="relative" style={{ transform: 'translateZ(0)', height }}>
        <Mount with={fixture}><Themed />{proposals && <InstallPlugin source="index:release-checks@1.0.0" purpose="index" onClose={() => setProposals(false)} />}</Mount>
      </div>
    </Frame>)}
    {show('uninstall') && <Frame id="app-uninstall" title="Uninstall, asked first — the saved data and secrets it deletes, and keeping the secrets">
      <div className="relative h-[480px]" style={{ transform: 'translateZ(0)' }}>
        <Mount with={uninstallStore}><Themed />{uninstall && <UninstallPlugin pluginId="release-checks" name="Release checks" onCancel={() => setUninstall(false)} onConfirmed={() => setUninstall(false)} />}</Mount>
      </div>
    </Frame>}
    {show('ready') && <Frame id="app-ready" title={params.has('plain') ? 'In a plain browser — no sandbox, so no page' : "Apps group and the desk's bar (the page itself draws only in the desktop app)"}><AppDesk plugins={SCENES.running} ready /></Frame>}
    {show('ask') && <Frame id="app-ask" title="Its page asks to run a command — the desk's own question, with the whole argument"><AppAsk /></Frame>}
    {show('starting') && <Frame id="app-starting" title="Starting after half a second; not answering after fifteen"><AppDesk plugins={SCENES.running} /></Frame>}
    {show('refused') && <Frame id="app-refused" title="Refused — it changed since it was installed"><AppDesk plugins={SCENES.refused} /></Frame>}
    {show('crashed') && <Frame id="app-crashed" title="Crashed — stopped after the one restart"><AppDesk plugins={SCENES.crashed} /></Frame>}
    {show('stuck') && <Frame id="app-stuck" title="Stopped — calls from its page would not stop"><AppDesk plugins={SCENES.stuck} /></Frame>}
    {show('closed') && <Frame id="app-closed" title="Closed by the desk — its page sent too many messages"><AppDesk plugins={SCENES.running} closed /></Frame>}
    {show('offline') && <Frame id="app-offline" title="Offline — the desk's notice"><AppDesk plugins={SCENES.running} offline ready /></Frame>}
  </div>
}
