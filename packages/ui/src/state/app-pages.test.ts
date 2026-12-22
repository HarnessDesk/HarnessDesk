import { describe, expect, it } from 'vitest'
import { NO_PERMISSIONS, type PluginInstance, type PluginJob, type PluginState } from '@harnessdesk/protocol'

import {
  APP_TOKENS, appActivity, appPageState, appRowState, appSourceLabel, appSourceTitle, crashSentence, deskTokens, installedApps, pageClosedSentence, QUIET, stoppedSentence,
  readHiddenApps, runningTitle, sidebarApps,
} from './app-pages'
import { readDestination } from './destinations'

const app = (id: string, name: string, patch: Partial<PluginInstance> = {}): PluginInstance => ({
  instanceId: id,
  identity: { id, name, source: { kind: 'local', path: `/plugins/${id}` } },
  state: { type: 'active' },
  revision: 1,
  permissions: { ...NO_PERMISSIONS, app: true },
  injects: [],
  provides: [],
  contributions: [],
  enabled: true,
  app: { icon: null },
  ...patch,
}) as unknown as PluginInstance

const failed = (message: string): PluginState => ({ type: 'failed', message }) as PluginState

describe('the Apps group', () => {
  it('lists only plugins with a screen, turned on and not hidden, by name', () => {
    const plain = { ...app('plain', 'Plain'), app: undefined } as PluginInstance
    const plugins = [app('zeta', 'Zeta notes'), plain, app('video', 'Video Studio'), app('off', 'Archive', { enabled: false }), app('alpha', 'alpha board')]
    expect(sidebarApps(plugins, []).map(one => one.id)).toEqual(['alpha', 'video', 'zeta'])
    expect(sidebarApps(plugins, ['video']).map(one => one.id)).toEqual(['alpha', 'zeta'])
    expect(sidebarApps([plain], [])).toEqual([])
  })

  it('finds a hidden app by name anyway', () => {
    expect(installedApps([app('video', 'Video Studio')]).map(one => one.name)).toEqual(['Video Studio'])
  })

  it('reads the hidden list as ids, each once', () => {
    expect(readHiddenApps(['video', 'video', 3, '', 'notes'])).toEqual(['video', 'notes'])
    expect(readHiddenApps('video')).toEqual([])
  })
})

describe('a row’s mark', () => {
  const running = { title: 'Rendering Launch cut', progress: 0.42, left: 'about 3 min left' }
  const failure = { title: 'Export', reason: 'the disk is full' }

  it('puts Needs you first, then a failure, then a job running', () => {
    const plugin = app('video', 'Video Studio')
    expect(appRowState(plugin, { asks: 1, failed: failure, running }, false).kind).toBe('needs-you')
    expect(appRowState(plugin, { asks: 0, failed: failure, running }, false)).toEqual({ kind: 'failed', title: 'Export failed: the disk is full' })
    expect(appRowState(plugin, { asks: 0, failed: null, running }, false)).toEqual({ kind: 'running', title: 'Rendering Launch cut · 42% · about 3 min left' })
  })

  it('says stopped for a refused or crashed plugin, then open or idle', () => {
    expect(appRowState(app('video', 'Video Studio', { state: failed('Its manifest has changed since it was installed.') }), QUIET, false).kind).toBe('stopped')
    expect(appRowState(app('video', 'Video Studio', { app: { icon: null, stopped: { at: 0, code: 1, signal: null } } }), QUIET, true).kind).toBe('stopped')
    expect(appRowState(app('video', 'Video Studio'), QUIET, true)).toEqual({ kind: 'open' })
    expect(appRowState(app('video', 'Video Studio'), QUIET, false)).toEqual({ kind: 'idle' })
  })

  it('writes a job’s hover with what it knows', () => {
    expect(runningTitle({ title: 'Uploading', progress: null, left: null })).toBe('Uploading')
    expect(runningTitle({ title: 'Rendering', progress: 1.4, left: null })).toBe('Rendering · 100%')
  })
})

describe('the page’s place', () => {
  it('names why a plugin did not start', () => {
    expect(appPageState(app('a', 'A', { state: failed('Its manifest has changed since it was installed. Install it again to review what it asks for; it stays off until then.') }))).toMatchObject({ kind: 'refused', reason: 'changed' })
    expect(appPageState(app('a', 'A', { state: failed('Plugin "a" is a link that leads outside the plugin directory') }))).toMatchObject({ kind: 'refused', reason: 'link' })
    expect(appPageState(app('a', 'A', { state: failed('this plugin needs plugin API ^9') }))).toMatchObject({ kind: 'refused', reason: 'version' })
    expect(appPageState(app('a', 'A', { state: failed('Its app file is missing.') }))).toMatchObject({ kind: 'refused', reason: 'missing' })
  })

  it('refuses a screen that was never agreed to', () => {
    expect(appPageState(app('a', 'A', { permissions: NO_PERMISSIONS }))).toMatchObject({ kind: 'refused' })
  })

  it('tells a crash from a refusal, starting from running, and off from both', () => {
    expect(appPageState(app('a', 'A', { app: { icon: null, stopped: { at: 1, code: 1, signal: null } } }))).toEqual({ kind: 'crashed', at: 1, code: 1, signal: null })
    expect(appPageState(app('a', 'A', { app: { icon: null, stopped: { at: 1, code: null, signal: 'SIGKILL', cause: 'would-not-stop' } } }))).toEqual({ kind: 'crashed', at: 1, code: null, signal: 'SIGKILL', cause: 'would-not-stop' })
    expect(appPageState(app('a', 'A', { state: { type: 'loading' } as PluginState }))).toEqual({ kind: 'starting' })
    expect(appPageState(app('a', 'A'))).toEqual({ kind: 'running' })
    expect(appPageState(app('a', 'A', { enabled: false }))).toEqual({ kind: 'off' })
  })

  it('says when and how the process quit', () => {
    const at = new Date(2026, 11, 19, 14, 31).getTime()
    expect(crashSentence({ kind: 'crashed', at, code: 1, signal: null }, 'en-US')).toBe('Its process quit at 2:31 PM (exit code 1).')
    expect(crashSentence({ kind: 'crashed', at, code: null, signal: 'SIGKILL' }, 'en-US')).toBe('Its process quit at 2:31 PM (SIGKILL).')
    expect(stoppedSentence({ kind: 'crashed', at, code: 1, signal: null }, 'en-US')).toMatch(/^Its process quit at 2:31 PM \(exit code 1\)\. It was started again once/)
    expect(stoppedSentence({ kind: 'crashed', at, code: null, signal: 'SIGKILL', cause: 'would-not-stop' }, 'en-US'))
      .toBe('Calls from its page kept running after they were stopped, again and again, so HarnessDesk stopped it at 2:31 PM. It waits for you.')
  })

  it('says which limit stopped it, in the desk’s own sentence', () => {
    const reason = 'Video Studio used 1.2 GB of memory, more than its limit of 1 GB, so HarnessDesk stopped it.'
    const state = appPageState(app('a', 'A', { app: { icon: null, stopped: { at: 1, code: null, signal: 'SIGKILL', cause: 'memory', reason } } }))
    expect(state).toEqual({ kind: 'crashed', at: 1, code: null, signal: 'SIGKILL', cause: 'memory', reason })
    expect(stoppedSentence(state as Extract<typeof state, { kind: 'crashed' }>, 'en-US'))
      .toBe(`${reason} It was started again once and stopped again, so it waits for you.`)
  })

  it('names where a plugin was installed from, never a publisher it claims', () => {
    expect(appSourceLabel(app('a', 'A'))).toBe('From a folder')
    expect(appSourceTitle(app('a', 'A'))).toBe('Installed from /plugins/a')
    const npm = app('a', 'A', { identity: { id: 'a', name: 'A', source: { kind: 'npm', specifier: '@acme.dev/video-studio@1.2.0' } } as PluginInstance['identity'] })
    expect(appSourceLabel(npm)).toBe('From npm')
    expect(appSourceTitle(npm)).toBe('Installed from the npm package @acme.dev/video-studio@1.2.0')
    const builtin = app('a', 'A', { identity: { id: 'a', name: 'A', source: { kind: 'builtin' } } as PluginInstance['identity'] })
    expect(appSourceLabel(builtin)).toBe('Built in')
  })

  it('says why the desk closed a page', () => {
    expect(pageClosedSentence('too-large')).toMatch(/over 1 MB.*still running/)
    expect(pageClosedSentence('flood')).toMatch(/more messages, or more text, in a second/)
    expect(pageClosedSentence('lost')).toMatch(/could no longer read what it sent/)
    expect(pageClosedSentence('not-text')).toMatch(/other than text/)
    expect(pageClosedSentence('stale')).toMatch(/installed again/)
    expect(pageClosedSentence(undefined)).toBe('HarnessDesk closed it.')
  })

  it('is a destination that survives a restart only under a plugin id', () => {
    expect(readDestination({ kind: 'app', id: 'video-studio' })).toEqual({ kind: 'app', id: 'video-studio' })
    expect(readDestination({ kind: 'app', id: '../desk' })).toBeNull()
    expect(readDestination({ kind: 'app' })).toBeNull()
  })
})

it('lends pages only the listed tokens, resolved', () => {
  const values: Record<string, string> = { '--hd-foreground': ' #111 ', '--hd-secret': 'x', '--hd-background': '' }
  const tokens = deskTokens({ getPropertyValue: name => values[name] ?? '' })
  expect(tokens).toEqual({ '--hd-foreground': '#111' })
  expect(APP_TOKENS.every(name => name.startsWith('--hd-'))).toBe(true)
})

it('reads an app\'s activity from the desk\'s job and ask records', () => {
  const job = (plugin: string, state: string, createdAt: number, fraction: number | null = null) =>
    ({ plugin, state, createdAt, title: `${plugin} ${createdAt}`, progress: { fraction } }) as unknown as PluginJob
  expect(appActivity('video', null, null)).toEqual(QUIET)
  expect(appActivity('video', [job('video', 'running', 1, 0.1), job('video', 'running', 2, 0.42), job('other', 'running', 3)], [{ plugin: 'other' }]))
    .toEqual({ asks: 0, failed: null, running: { title: 'video 2', progress: 0.42, left: null } })
  expect(appActivity('video', [job('video', 'failed', 1)], [{ plugin: 'video' }])).toEqual({ asks: 1, failed: null, running: null })
})
