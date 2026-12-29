import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  runtimeId,
  sessionId,
  sessionKey,
  type HostMethodName,
  type RuntimeInfo,
  type Session,
  type SessionSummary,
  type WireNotification,
} from '@harnessdesk/protocol'

import type { TransportEvents } from '../lib/transport'
import { panes } from './layout'
import { AppStore } from './store'
import { rejectionFor } from '../lib/transport'
import { activeView, dockViews, rightPanelDrawn } from './workbench'

/**
 * Choosing the agent new sessions run as.
 *
 * A preference, not a navigation. `selectRuntime` used to blank the session
 * list and replace whatever conversation was on screen with an empty draft,
 * so the whole window blinked for a pick that changes what ⌘N does next.
 * Pinned here: the conversation stays, the list stays and keeps paging along
 * the agent it was paged from, what the window already knows about the new
 * agent lands in the same frame, and the pick is remembered.
 */

const CODEX = runtimeId('codex')
const CLAUDE = runtimeId('claude-code')
const ID = sessionId('s-1')
const KEY = sessionKey(CODEX, ID)

const info = (id: string, name: string): RuntimeInfo =>
  ({
    id,
    name,
    capabilities: { listHistory: true },
    presentation: { name },
  }) as unknown as RuntimeInfo

const conversation = (): Session => ({
  id: ID,
  runtime: CODEX,
  cwd: '/w',
  status: { type: 'idle' },
  createdAt: 0,
  updatedAt: 0,
  turns: [],
  itemsLoaded: true,
})

const summary = (id: string, runtime: string): SessionSummary =>
  ({
    id,
    runtime,
    title: id,
    preview: '',
    cwd: '/w',
    status: { type: 'notLoaded' },
    createdAt: 1,
    updatedAt: 2,
  }) as unknown as SessionSummary

let store: AppStore
/**
 * What the host answers, per method, for this test. A function answers by
 * params — `session/index` has to give each agent its own rows, or a reset
 * that lists every agent merges one row once per agent.
 */
let answers: Partial<Record<HostMethodName, unknown | ((params: unknown) => unknown)>>
/** Every request the store made, in order. */
let calls: { method: HostMethodName; params: unknown }[]

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  answers = {}
  calls = []
  vi.spyOn(store.transport, 'request').mockImplementation((async (
    method: HostMethodName,
    params: unknown,
  ) => {
    calls.push({ method, params })
    const answer = answers[method]
    return (typeof answer === 'function' ? answer(params) : answer) ?? null
  }) as never)
})

/** The host index is one page across every agent. */
const page = (rows: readonly SessionSummary[], nextCursor: string | null = null) =>
  () => ({ data: rows, nextCursor })

/** A notification, as the host pushes it. Never connected; nothing reaches a wire. */
const push = (notification: WireNotification): void => {
  const transport = store.transport as unknown as {
    handlers: { onNotification(notification: WireNotification): void }
  }
  transport.handlers.onNotification(notification)
}

/**
 * Two agents on the desk, each with its health and its account, and Codex
 * chosen. Both are ready on the wire, so a refresh after the switch has every
 * reason it ever had to re-page the list — which is what makes the "list
 * stays" assertion worth anything.
 */
const seat = async (): Promise<void> => {
  answers['runtime/account'] = {
    accounts: [{ kind: 'chatgpt', label: 'olivia@acme.dev' }],
    signInMethods: [],
  }
  answers['runtime/health'] = { state: 'ready' }
  answers['runtime/models'] = []
  answers['runtime/options'] = []
  answers['runtime/skills'] = []
  answers['runtime/sessionDefaults'] = []
  answers['routes/list'] = []
  push({ method: 'runtime/added', params: { info: info(CODEX, 'Codex') } })
  push({ method: 'runtime/added', params: { info: info(CLAUDE, 'Claude Code') } })
  push({ method: 'runtime/healthChanged', params: { runtime: CODEX, health: { state: 'ready' } } })
  push({
    method: 'runtime/healthChanged',
    params: { runtime: CLAUDE, health: { state: 'starting' } },
  })
  await store.loadAccounts()
  await store.selectRuntime(CODEX)
}

const listed = (): string[] => store.getSnapshot().history.map((entry) => entry.id)

describe('choosing the agent new sessions run as', () => {
  it('leaves the conversation on screen', async () => {
    await seat()
    answers['session/read'] = conversation()
    answers['session/resume'] = conversation()
    await store.openSession(ID, { runtime: CODEX })
    expect(store.getSnapshot().activeSessionKey).toBe(KEY)

    await store.selectRuntime(CLAUDE)

    const after = store.getSnapshot()
    expect(after.activeRuntime).toBe(CLAUDE)
    expect(after.activeSessionKey).toBe(KEY)
    expect(panes(after.layout.root).map((pane) => pane.view.kind)).toEqual(['conversation'])
  })

  it('leaves the list where it was, and keeps paging it from the agent it was paged from', async () => {
    await seat()
    answers['session/index'] = page([summary('a', CODEX)], 'page-2')
    await store.loadHistory({ reset: true })
    expect(listed()).toEqual(['a'])

    calls.length = 0
    await store.selectRuntime(CLAUDE)
    expect(calls.map((call) => call.method)).not.toContain('session/index')
    expect(listed()).toEqual(['a'])
    expect(store.getSnapshot().historyCursor).toBe('page-2')

    // The shared cursor survives a change of default agent.
    answers['session/index'] = page([summary('b', CODEX)])
    await store.loadHistory()
    const paged = calls.find(
      (call) => call.method === 'session/index' && (call.params as { cursor?: string }).cursor === 'page-2',
    )
    expect(paged?.params).toEqual({ pageSize: 50, cursor: 'page-2' })
    expect(listed()).toEqual(['a', 'b'])
  })

  it('rebuilds the shared index only on a real reset', async () => {
    await seat()
    answers['session/index'] = page([summary('a', CODEX)], 'page-2')
    await store.loadHistory({ reset: true })
    await store.selectRuntime(CLAUDE)

    calls.length = 0
    answers['session/index'] = page([summary('c', CLAUDE)])
    await store.loadHistory({ reset: true })
    const first = calls.find((call) => call.method === 'session/index')
    expect(first?.params).toEqual({ pageSize: 50 })
    expect(first?.params).not.toHaveProperty('cursor')
    expect(listed()).toContain('c')
  })

  it('takes what the window already knows about the agent in the same frame', async () => {
    await seat()
    // Not awaited: the assertion is about the frame the pick lands in, before
    // the agent has answered anything.
    void store.selectRuntime(CLAUDE)
    const now = store.getSnapshot()
    expect(now.activeRuntime).toBe(CLAUDE)
    expect(now.health).toEqual({ state: 'starting' })
    expect(now.account?.accounts[0]?.label).toBe('olivia@acme.dev')
  })

  it('is remembered across launches', async () => {
    await seat()
    await store.selectRuntime(CLAUDE)
    expect(calls).toContainEqual({
      method: 'app/state/set',
      params: { patch: { activeRuntime: CLAUDE } },
    })
  })

  it('removes an agent’s rows while keeping the shared index cursor', async () => {
    await seat()
    answers['session/index'] = page([summary('a', CODEX)], 'page-2')
    await store.loadHistory({ reset: true })

    push({ method: 'runtime/removed', params: { runtime: CODEX } })

    const after = store.getSnapshot()
    expect(after.activeRuntime).toBe(CLAUDE)
    expect(listed()).toEqual([])
    expect(after.historyCursor).toBe('page-2')
  })

  it('returns to the former default when it is added again unless the fallback was chosen', async () => {
    await seat()
    const info = store.getSnapshot().runtimes.find(one => one.id === CLAUDE)!
    await store.selectRuntime(CLAUDE)
    push({ method: 'runtime/removed', params: { runtime: CLAUDE } })
    expect(store.getSnapshot().defaultRuntime).toBe(CODEX)
    push({ method: 'runtime/added', params: { info } })
    expect(store.getSnapshot().defaultRuntime).toBe(CLAUDE)
    push({ method: 'runtime/removed', params: { runtime: CLAUDE } })
    await store.chooseDefaultRuntime(CODEX)
    push({ method: 'runtime/added', params: { info } })
    expect(store.getSnapshot().defaultRuntime).toBe(CODEX)
  })

  it('keeps the transcript and suppresses a resume refusal arriving before the removal notification', async () => {
    await seat()
    const refusal = 'No runtime is registered for this conversation'
    answers['session/read'] = conversation()
    answers['session/resume'] = () => {
      throw Object.assign(new Error(refusal), { code: 'runtimeNotRegistered' })
    }
    await expect(store.openSession(ID, { runtime: CODEX })).resolves.toBe(true)
    push({ method: 'runtime/removed', params: { runtime: CODEX } })
    expect(store.getSnapshot().sessions.get(KEY)?.itemsLoaded).toBe(true)
    expect(store.getSnapshot().notices.some(notice => notice.message === refusal)).toBe(false)
  })
})

describe('answers that arrive after the default has moved on', () => {
  it('a slow agent’s draft defaults and skills do not land on the next agent', async () => {
    await seat()
    // Codex answers its defaults and skills only after the switch to Claude.
    let releaseCodex: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      releaseCodex = resolve
    })
    const codexOption = { id: 'model', kind: 'select', label: 'Model', value: 'gpt', choices: [] }
    answers['runtime/sessionDefaults'] = (params: unknown) =>
      (params as { runtime: string }).runtime === CODEX ? gate.then(() => [codexOption]) : []
    answers['runtime/skills'] = (params: unknown) =>
      (params as { runtime: string }).runtime === CODEX ? gate.then(() => [{ name: 'codex-only' }]) : []

    const codexRefresh = store.refreshRuntime()
    await store.selectRuntime(CLAUDE)
    releaseCodex()
    await codexRefresh
    await new Promise((resolve) => setTimeout(resolve, 0))

    const now = store.getSnapshot()
    expect(now.activeRuntime).toBe(CLAUDE)
    expect(now.draftOptions).toBeNull()
    expect(now.skills).toEqual([])
  })
})

describe('picking the agent already picked', () => {
  it('keeps the idle catalog and reads saved routes when discovery reports idle again', async () => {
    await seat()
    const idle = { state: 'idle' } as const
    push({ method: 'runtime/healthChanged', params: { runtime: CLAUDE, health: idle } })
    const model = { id: 'cached', displayName: 'Cached', reasoningLevels: [], supportsImages: false }
    const option = { id: 'fast', label: 'Fast', type: 'boolean', currentValue: true }
    const account = { accounts: [{ kind: 'apiKey', label: 'dev@example.com' }], signInMethods: [] }
    const limits = { balance: 4 }
    const route = { id: 'saved', name: 'Saved', endpoint: 'https://example.invalid', wireProtocol: 'openai', credentialRef: 'ref' }
    let finish!: (models: typeof model[]) => void
    answers['runtime/health'] = idle
    answers['runtime/models'] = new Promise(resolve => { finish = resolve })
    answers['runtime/options'] = [option]
    answers['runtime/account'] = account
    answers['runtime/limits'] = limits
    answers['routes/list'] = [route]
    calls.length = 0
    const selection = store.selectRuntime(CLAUDE)
    await vi.waitFor(() => expect(calls).toContainEqual({ method: 'runtime/models', params: { runtime: CLAUDE } }))
    push({ method: 'runtime/healthChanged', params: { runtime: CLAUDE, health: { state: 'idle' } } })
    finish([model])
    await selection
    expect(store.getSnapshot()).toMatchObject({
      health: idle, models: [model], runtimeOptions: [option], account, limits, routes: [route],
    })
    expect(calls.filter(call => call.method === 'routes/list')).toEqual([{ method: 'routes/list', params: { runtime: CLAUDE } }])
    // Skills wait for a running agent; the draft controls are asked for, since no ready event will ask.
    expect(calls.some(call => call.method === 'runtime/skills')).toBe(false)
    expect(calls.filter(call => call.method === 'runtime/sessionDefaults')).toHaveLength(1)
  })

  it('keeps a pushed ready over the starting health a slower catalog read sampled first (#2439)', async () => {
    await seat()
    let finish!: (models: never[]) => void
    answers['runtime/health'] = { state: 'starting' }
    answers['runtime/models'] = new Promise(resolve => { finish = resolve })
    const selection = store.selectRuntime(CLAUDE)
    await vi.waitFor(() => expect(calls).toContainEqual({ method: 'runtime/models', params: { runtime: CLAUDE } }))
    answers['runtime/health'] = { state: 'ready' }
    answers['runtime/models'] = []
    push({ method: 'runtime/healthChanged', params: { runtime: CLAUDE, health: { state: 'ready' } } })
    finish([])
    await selection
    await vi.waitFor(() => expect(store.getSnapshot().health).toEqual({ state: 'ready' }))
    expect(store.getSnapshot().healthByRuntime[CLAUDE]).toEqual({ state: 'ready' })
  })

  it('keeps a pushed failure and lets the person reselect after a slower catalog read completes', async () => {
    await seat()
    let finish!: (models: never[]) => void
    answers['runtime/health'] = { state: 'starting' }
    answers['runtime/models'] = new Promise(resolve => { finish = resolve })
    const selection = store.selectRuntime(CLAUDE)
    await vi.waitFor(() => expect(calls).toContainEqual({ method: 'runtime/models', params: { runtime: CLAUDE } }))
    const failure = { state: 'unavailable', reason: 'crashed', message: 'Startup timed out.' } as const
    push({ method: 'runtime/healthChanged', params: { runtime: CLAUDE, health: failure } })
    finish([])
    await selection
    expect(store.getSnapshot().health).toEqual(failure)
    expect(store.getSnapshot().healthByRuntime[CLAUDE]).toEqual(failure)
    calls.length = 0
    await store.selectRuntime(CLAUDE)
    expect(calls.map(call => call.method)).toEqual(['runtime/refreshCatalog'])
  })

  it('keeps a retained account unverified when its earlier read lands with the catalog', async () => {
    await seat()
    const slot = { agent: CLAUDE, home: null, removable: true, canAdd: true, forgetUnknown: true } as const
    push({ method: 'runtime/infoChanged', params: { runtime: CLAUDE, info: { ...info(CLAUDE, 'Agent'), slot } } })
    await store.selectRuntime(CLAUDE)
    expect(store.getSnapshot().account?.accounts).toHaveLength(1)
    let finish!: () => void
    const model = { id: 'cached', displayName: 'Cached', reasoningLevels: [], supportsImages: false }
    answers['runtime/models'] = new Promise(resolve => { finish = () => resolve([model]) })
    const refresh = store.refreshRuntime()
    push({ method: 'runtime/healthChanged', params: { runtime: CLAUDE, health: { state: 'idle' } } })
    const unverified = { accounts: [], signInMethods: [], unchecked: true }
    expect(store.getSnapshot().account).toEqual(unverified)
    finish()
    await refresh
    expect(store.getSnapshot()).toMatchObject({
      health: { state: 'idle' }, account: unverified, accountsByRuntime: { [CLAUDE]: unverified }, models: [model],
    })
  })

  it('a later refresh owns the catalog and routes when an older refresh finishes last', async () => {
    await seat()
    let finish!: () => void
    const stale = { id: 'older', displayName: 'Older', reasoningLevels: [], supportsImages: false }
    const fresh = { ...stale, id: 'newer', displayName: 'Newer' }
    answers['runtime/models'] = new Promise(resolve => { finish = () => resolve([stale]) })
    const older = store.refreshRuntime()
    calls.length = 0
    answers['runtime/models'] = [fresh]
    answers['runtime/health'] = { state: 'idle' }
    await store.refreshRuntime()
    finish()
    await older
    expect(store.getSnapshot()).toMatchObject({ models: [fresh], health: { state: 'idle' } })
    expect(calls.filter(call => call.method === 'routes/list')).toHaveLength(1)
  })

  it('is a no-op for an agent that is up', async () => {
    await seat()
    answers['runtime/sessionDefaults'] = [{ id: 'fast', label: 'Fast', type: 'boolean', currentValue: true }]
    await store.loadDraftOptions()
    calls.length = 0
    await store.selectRuntime(CODEX)
    expect(calls).toEqual([])
  })

  it('restarts an agent that is down, as its own remediation promises', async () => {
    await seat()
    push({
      method: 'runtime/healthChanged',
      params: {
        runtime: CODEX,
        health: { state: 'unavailable', reason: 'crashed', message: 'Codex exited.', remediation: 'Select the runtime again to restart it.' },
      },
    })
    answers['runtime/refreshCatalog'] = { installation: null }
    calls.length = 0
    await store.selectRuntime(CODEX)
    expect(calls.map((call) => call.method)).toContain('runtime/refreshCatalog')
    expect(store.getSnapshot().activeRuntime).toBe(CODEX)
  })

  it('choosing a down agent as the default restarts it too', async () => {
    await seat()
    push({
      method: 'runtime/healthChanged',
      params: {
        runtime: CLAUDE,
        health: { state: 'unavailable', reason: 'crashed', message: 'Claude Code exited.', remediation: 'Select the runtime again to restart it.' },
      },
    })
    answers['runtime/refreshCatalog'] = { installation: null }
    calls.length = 0
    await store.selectRuntime(CLAUDE)
    expect(store.getSnapshot().activeRuntime).toBe(CLAUDE)
    expect(calls.map((call) => call.method)).toContain('runtime/refreshCatalog')
  })
})

describe('what round one of the review found', () => {
  it('a late failure from the previous agent does not clear the next agent’s skills', async () => {
    /* Against `loadSkills` directly rather than through `refreshRuntime`.
       Driven through `refreshRuntime`, this test could not fail: that method
       captures the runtime, awaits its own `Promise.all`, and returns at its
       own guard before calling either loader — so a switch made while it was
       in flight left `runtime/skills` unsent and the guard below unreached.
       Deleting that guard kept all 2513 tests in this package green (#298).
       `loadRoutes`' sibling below was written this way from the start. */
    await seat()
    let failCodex: () => void = () => {}
    const gate = new Promise<never>((_, reject) => {
      failCodex = () => reject(new Error('codex went away'))
    })
    // Observed here so the rejection is never "unhandled" between the switch
    // and the moment `loadSkills` catches it.
    gate.catch(() => undefined)
    answers['runtime/skills'] = (params: unknown) =>
      (params as { runtime: string }).runtime === CODEX ? gate : [{ name: 'claude-only' }]

    const codexSkills = store.loadSkills()
    await store.selectRuntime(CLAUDE)
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The control: the switch really did read the next agent's skills, so the
    // assertion after the failure cannot be green for a list never written.
    expect(store.getSnapshot().skills).toEqual([{ name: 'claude-only' }])
    failCodex()
    await codexSkills
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.getSnapshot().skills).toEqual([{ name: 'claude-only' }])
  })

  it('the skills guard is reachable from the settings toggle, not only from a direct call', async () => {
    /* What the test above cannot say on its own. `refreshRuntime` returns
       before reaching `loadSkills`, so that route can never exercise the
       guard — which leaves the question of whether the guard is defence in
       depth or does a job nothing else does. It does a job: `setSkillEnabled`
       calls `loadSkills` directly once the toggle lands, and the skill switch
       on the settings page calls that. Flip a skill, make the other agent the
       default while the re-read is still in flight, and the rejection arrives
       to find the default already moved on. */
    await seat()
    let allowToggle: () => void = () => {}
    const toggled = new Promise<void>((resolve) => {
      allowToggle = () => resolve()
    })
    let failCodex: () => void = () => {}
    const gate = new Promise<never>((_, reject) => {
      failCodex = () => reject(new Error('codex went away'))
    })
    gate.catch(() => undefined)
    answers['runtime/skills/setEnabled'] = () => toggled
    answers['runtime/skills'] = (params: unknown) =>
      (params as { runtime: string }).runtime === CODEX ? gate : [{ name: 'claude-only' }]

    calls.length = 0
    const toggling = store.setSkillEnabled({ name: 'review' }, false)
    allowToggle()
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The control, and the ordering this test rests on, asserted rather than
    // timed: the toggle landed, and the re-read it starts was really sent for
    // the agent about to be switched away from. A tick that stopped being
    // enough would fail here, where the reason is legible, instead of leaving
    // the guard below unreached and the test green for the wrong reason.
    expect(calls.map((call) => call.method)).toContain('runtime/skills/setEnabled')
    expect(
      calls.filter((call) => call.method === 'runtime/skills' && (call.params as { runtime: string }).runtime === CODEX),
    ).toHaveLength(1)
    await store.selectRuntime(CLAUDE)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.getSnapshot().skills).toEqual([{ name: 'claude-only' }])
    failCodex()
    await toggling
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.getSnapshot().skills).toEqual([{ name: 'claude-only' }])
  })

  it('a late failure from the previous agent does not clear the next agent’s routes', async () => {
    /* `loadRoutes` guards its catch path exactly as `loadSkills` does, and
       only the skills guard had a test (#131). Written against `loadRoutes`
       directly rather than through `refreshRuntime`: `refreshRuntime` returns
       at its own guard before it ever reaches `loadRoutes`, so a switch made
       while it is in flight would leave this request unsent and the test
       green for the wrong reason. */
    await seat()
    let failCodex: () => void = () => {}
    const gate = new Promise<never>((_, reject) => {
      failCodex = () => reject(new Error('codex went away'))
    })
    // Observed here so the rejection is never “unhandled” between the switch
    // and the moment `loadRoutes` catches it.
    gate.catch(() => undefined)
    const claudeRoute = {
      id: 'r-claude',
      name: 'claude-only',
      endpoint: 'https://example.invalid',
      wireProtocol: 'openai',
      credentialRef: 'ref',
    }
    answers['routes/list'] = (params: unknown) =>
      (params as { runtime: string }).runtime === CODEX ? gate : [claudeRoute]

    const codexRoutes = store.loadRoutes()
    await store.selectRuntime(CLAUDE)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.getSnapshot().routes).toEqual([claudeRoute])
    failCodex()
    await codexRoutes
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.getSnapshot().routes).toEqual([claudeRoute])
  })

  it.each([
    ['returning to an agent', 'success'],
    ['returning to an agent', 'failure'],
    ['staying on the same agent', 'success'],
    ['staying on the same agent', 'failure'],
  ])('keeps the newest route list and draft choice when %s and an older %s arrives', async (scope, outcome) => {
    await seat()
    const current = { id: 'current', name: 'Current endpoint', endpoint: 'https://example.com/v1', wireProtocol: 'responses', credentialRef: 'ref', usable: true }
    const blocked = { ...current, id: 'other', name: 'Other endpoint', usable: false, reason: 'Protocol unavailable' }
    let settle!: () => void
    answers['routes/list'] = () => new Promise((resolve, reject) => {
      settle = () => outcome === 'success' ? resolve([{ ...blocked, usable: true }]) : reject(new Error('Earlier read failed'))
    })
    const older = store.loadRoutes()
    answers['routes/list'] = [current, blocked]
    if (scope === 'returning to an agent') {
      await store.selectRuntime(CLAUDE)
      await store.selectRuntime(CODEX)
    } else {
      await store.saveRoute(current)
    }
    await vi.waitFor(() => expect(store.getSnapshot().routes).toEqual([current, blocked]))
    store.setDraftRoute(current.id)
    settle()
    await older
    expect(store.getSnapshot()).toMatchObject({ routes: [current, blocked], draftRouteId: current.id })

    answers['routes/list'] = [blocked]
    await store.deleteRoute(current.id)
    expect(store.getSnapshot()).toMatchObject({ routes: [blocked], draftRouteId: null })
  })

  it('invalidates a route reply as soon as the agent is switched, before the next route read starts', async () => {
    await seat()
    let releaseRoutes!: (rows: unknown[]) => void
    answers['routes/list'] = () => new Promise(resolve => { releaseRoutes = resolve })
    const older = store.loadRoutes()
    let releaseModels!: (models: unknown[]) => void
    answers['runtime/models'] = () => new Promise(resolve => { releaseModels = resolve })
    const b = store.selectRuntime(CLAUDE)
    const releaseB = releaseModels
    const a = store.selectRuntime(CODEX)
    const releaseA = releaseModels

    releaseRoutes([{ id: 'departed' }])
    await older
    expect(store.getSnapshot()).toMatchObject({ activeRuntime: CODEX, routes: [], draftRouteId: null })
    answers['routes/list'] = [{ id: 'returned' }]
    releaseB([])
    releaseA([])
    await Promise.all([a, b])
    await vi.waitFor(() => expect(store.getSnapshot().routes).toEqual([{ id: 'returned' }]))
  })

  it('releases the current agent’s routes when the host removes it and preserves them when a different agent leaves', async () => {
    await seat()
    answers['routes/list'] = [{ id: 'current' }]
    await store.loadRoutes()
    store.setDraftRoute('current')
    push({ method: 'runtime/removed', params: { runtime: CLAUDE } })
    expect(store.getSnapshot()).toMatchObject({ activeRuntime: CODEX, routes: [{ id: 'current' }], draftRouteId: 'current' })
    push({ method: 'runtime/added', params: { info: info(CLAUDE, 'Claude Code') } })
    answers['routes/list'] = [{ id: 'replacement', usable: false }]
    push({ method: 'runtime/removed', params: { runtime: CODEX } })
    expect(store.getSnapshot()).toMatchObject({ activeRuntime: CLAUDE, routes: [], draftRouteId: null })
    await vi.waitFor(() => expect(store.getSnapshot().routes).toEqual([{ id: 'replacement', usable: false }]))
  })

  it('a refresh’s health and account land in the per-runtime maps, not only the singular slots', async () => {
    await seat()
    answers['runtime/health'] = { state: 'unavailable', reason: 'crashed', message: 'Codex exited.' }
    answers['runtime/account'] = { accounts: [], signInMethods: [] }
    await store.refreshRuntime()
    const now = store.getSnapshot()
    expect(now.healthByRuntime[CODEX]?.state).toBe('unavailable')
    expect(now.accountsByRuntime[CODEX]?.accounts).toEqual([])
    // and the seat can now restart what only the poll had seen crash
    answers['runtime/refreshCatalog'] = { installation: null }
    calls.length = 0
    await store.selectRuntime(CODEX)
    expect(calls.map((call) => call.method)).toContain('runtime/refreshCatalog')
  })

  it('only a crash is restartable: another kind of unavailable is not asked to refresh', async () => {
    await seat()
    push({
      method: 'runtime/healthChanged',
      params: { runtime: CODEX, health: { state: 'unavailable', reason: 'unknown', message: 'stopped while starting' } },
    })
    calls.length = 0
    await store.selectRuntime(CODEX)
    expect(calls).toEqual([])
  })

  it('a hand-off with a conversation open lands its chip on exactly one draft, on the target', async () => {
    await seat()
    answers['session/read'] = conversation()
    answers['session/resume'] = conversation()
    await store.openSession(ID, { runtime: CODEX })
    await store.handOff(CLAUDE)
    const now = store.getSnapshot()
    expect(now.activeRuntime).toBe(CLAUDE)
    expect(now.activeSessionKey).toBeNull()
    expect(now.draftHandoff?.runtime).toBe(CODEX)
    expect(now.draftHandoff?.sessionId).toBe(ID)
    // One pane, a conversation pane with no conversation yet: the draft.
    expect(panes(now.layout.root).map((pane) => pane.view)).toEqual([{ kind: 'conversation', session: null }])
  })
})

describe('switching the agent in an open conversation', () => {
  const nextId = sessionId('s-2')
  const nextKey = sessionKey(CLAUDE, nextId)
  const lineage = { conversationId: 'chat', segments: [{ runtime: CODEX, sessionId: ID }, { runtime: CLAUDE, sessionId: nextId }] }
  const answerSessions = () => {
    const read = ({ runtime }: { runtime: string }) => runtime === CODEX ? conversation() : { ...conversation(), id: nextId, runtime: CLAUDE }
    answers['session/read'] = read
    answers['session/resume'] = read
  }

  it('keeps the pane and navigation entry, then sends to the new native session', async () => {
    await seat()
    answerSessions()
    await store.openSession(ID, { runtime: CODEX })
    const before = store.getSnapshot().workbench
    answers['session/switchAgent'] = lineage
    calls.length = 0
    await store.switchConversationAgent(KEY, CLAUDE)
    const after = store.getSnapshot()
    expect(after.activeSessionKey).toBe(nextKey)
    expect(after.workbench.main.focused).toBe(before.main.focused)
    expect(after.workbench.navigation.back).toEqual(before.navigation.back)
    expect(after.conversationLineages.get(nextKey)).toEqual(lineage)
    expect(calls).not.toContainEqual(expect.objectContaining({ method: 'turn/send' }))
    await store.send([{ type: 'text', text: 'Continue here' }])
    expect(calls).toContainEqual({ method: 'turn/send', params: { runtime: CLAUDE, sessionId: nextId, input: [{ type: 'text', text: 'Continue here' }] } })
  })

  it('keeps the open Browser and its pages when the conversation switches agents', async () => {
    await seat()
    answerSessions()
    await store.openSession(ID, { runtime: CODEX })
    store.openBrowser('http://localhost:5173/cart')
    const before = store.getSnapshot().workbench
    const browser = activeView(before.right)!
    expect(browser.view).toMatchObject({ kind: 'browser', tabs: [expect.objectContaining({ url: 'http://localhost:5173/cart' })] })
    expect(rightPanelDrawn(before)).toBe(true)

    answers['session/switchAgent'] = lineage
    await store.switchConversationAgent(KEY, CLAUDE)

    const after = store.getSnapshot().workbench
    expect(rightPanelDrawn(after)).toBe(true)
    expect(activeView(after.right)).toBe(browser)
    expect(after.toolOwners[browser.id]).toBe(`session:${nextKey}`)

    store.toggleWorkPanel()
    expect(rightPanelDrawn(store.getSnapshot().workbench)).toBe(false)
    store.openBrowser()
    const reopened = store.getSnapshot().workbench
    expect(rightPanelDrawn(reopened)).toBe(true)
    expect(dockViews(reopened.right)).toEqual([browser])
  })

  it('accepts a runtime that reports the current folder as its sole workspace root', async () => {
    await seat()
    answerSessions()
    answers['session/resume'] = { ...conversation(), settings: { cwd: '/w', model: '', workspaceRoots: ['/w'] } }
    await store.openSession(ID, { runtime: CODEX })
    answers['session/switchAgent'] = lineage
    await store.switchConversationAgent(KEY, CLAUDE)
    expect(calls.some(call => call.method === 'session/switchAgent')).toBe(true)
  })

  it('renames the root entry from the active header and keeps the name across a native resume', async () => {
    await seat()
    answerSessions()
    answers['session/read'] = ({ runtime }: { runtime: string }) => runtime === CODEX
      ? { ...conversation(), conversation: lineage, title: 'One conversation' }
      : { ...conversation(), id: nextId, runtime: CLAUDE, conversation: lineage, title: 'One conversation' }
    answers['session/resume'] = { ...conversation(), id: nextId, runtime: CLAUDE, title: 'Native continuation name' }
    await store.openSession(ID, { runtime: CODEX })
    expect(store.getSnapshot().sessions.get(nextKey)?.title).toBe('One conversation')
    await store.renameSession('Name chosen here', nextKey)
    expect(calls).toContainEqual({ method: 'session/setTitle', params: { runtime: CODEX, sessionId: ID, title: 'Name chosen here' } })
    expect(store.getSnapshot().sessions.get(nextKey)?.title).toBe('Name chosen here')
    const events = (store.transport as unknown as { handlers: TransportEvents }).handlers
    events.onEvent(CLAUDE, { type: 'session/title', sessionId: nextId, title: 'Automatic segment title' })
    expect(store.getSnapshot().sessions.get(nextKey)?.title).toBe('Name chosen here')
  })

  it('resolves an old link even when its former agent no longer serves the transcript', async () => {
    await seat()
    answerSessions()
    answers['session/read'] = ({ runtime }: { runtime: string }) => {
      if (runtime === CODEX) throw new Error('Session no longer available')
      return { ...conversation(), runtime: CLAUDE, id: nextId }
    }
    answers['session/conversation'] = lineage
    expect(await store.openSession(ID, { runtime: CODEX })).toBe(true)
    expect(store.getSnapshot().activeSessionKey).toBe(nextKey)
    expect(calls.filter(call => call.method === 'session/resume')).toEqual([{ method: 'session/resume', params: { runtime: CLAUDE, sessionId: nextId, reading: true } }])
  })

  it('lets the refusal of a switch go once the change has worked', async () => {
    await seat()
    answerSessions()
    await store.openSession(ID, { runtime: CODEX })
    const said = 'Mode is Auto. Set it to Manual before switching agents.'
    answers['session/switchAgent'] = () => { throw Object.assign(new Error(said), { code: 'internal' }) }
    await store.switchConversationAgent(KEY, CLAUDE)
    expect(store.getSnapshot().notices.map(notice => notice.message)).toContain(said)
    answers['session/switchAgent'] = lineage
    await store.switchConversationAgent(KEY, CLAUDE)
    expect(store.getSnapshot().notices.map(notice => notice.message)).not.toContain(said)
  })

  it('holds sends and duplicate clicks while switching, and reuses the attempt after a lost reply', async () => {
    await seat()
    answerSessions()
    await store.openSession(ID, { runtime: CODEX })
    let loseReply!: (reason: Error) => void
    answers['session/switchAgent'] = new Promise((_, reject) => { loseReply = reject })
    const pending = store.switchConversationAgent(KEY, CLAUDE)
    await store.switchConversationAgent(KEY, CLAUDE)
    expect(await store.queue([{ type: 'text', text: 'Wait' }], KEY)).toBe(false)
    expect(calls.filter(call => call.method === 'session/switchAgent')).toHaveLength(1)
    loseReply(new Error('Lost reply'))
    await pending
    expect(store.getSnapshot().activeSessionKey).toBe(KEY)
    answers['session/switchAgent'] = lineage
    await store.switchConversationAgent(KEY, CLAUDE)
    const switches = calls.filter(call => call.method === 'session/switchAgent')
    expect(switches).toHaveLength(2)
    expect(switches[0]?.params).toEqual(switches[1]?.params)
    expect(await store.queue([{ type: 'text', text: 'Late send' }], KEY)).toBe(false)
    expect(calls.map(call => call.method)).not.toContain('turn/queue')
  })

  it('delivers a palette destination only after a cold read resolves the active segment', async () => {
    await seat()
    answerSessions()
    let finish!: (result: Session) => void
    const coldRead = new Promise<Session>(resolve => { finish = resolve })
    answers['session/read'] = ({ runtime }: { runtime: string }) => runtime === CODEX
      ? coldRead : { ...conversation(), runtime: CLAUDE, id: nextId }
    const onTranscriptReady = vi.fn()
    const opening = store.openSession(ID, { runtime: CODEX, onTranscriptReady })
    expect(store.getSnapshot().activeSessionKey).toBe(KEY)
    expect(onTranscriptReady).not.toHaveBeenCalled()
    finish({ ...conversation(), conversation: lineage })
    expect(await opening).toBe(true)
    expect(onTranscriptReady.mock.calls).toEqual([[nextKey]])
  })

  it('reopens a bookmarked former session on the active segment after restart', async () => {
    await seat()
    answerSessions()
    answers['session/read'] = ({ runtime }: { runtime: string }) => runtime === CODEX
      ? { ...conversation(), conversation: lineage }
      : { ...conversation(), runtime: CLAUDE, id: nextId, conversation: lineage }
    await store.openSession(ID, { runtime: CODEX })
    expect(store.getSnapshot().activeSessionKey).toBe(nextKey)
    expect(calls.filter(call => call.method === 'session/resume')).toEqual([{ method: 'session/resume', params: { runtime: CLAUDE, sessionId: nextId, reading: true } }])
  })

  it('clears only the unconfirmed allocation the person chooses to abandon', async () => {
    await seat()
    answerSessions()
    await store.openSession(ID, { runtime: CODEX })
    const notice = vi.spyOn(store, 'resultNotice')
    answers['session/switchAgent'] = () => { throw rejectionFor({
      code: 'switchUnconfirmed', message: 'Unknown allocation', data: { attemptId: 'previous-allocation', targetRuntime: CLAUDE },
    }) }
    await store.switchConversationAgent(KEY, CLAUDE)
    expect(calls.some(call => call.method === 'session/switchRecovery')).toBe(false)
    notice.mock.lastCall?.[2]?.run()
    await Promise.resolve()
    expect(calls.filter(call => call.method === 'session/switchRecovery')).toEqual([{
      method: 'session/switchRecovery', params: { runtime: CODEX, sessionId: ID, action: 'releaseAllocation', attemptId: 'previous-allocation' },
    }])
    expect(calls.filter(call => call.method === 'session/switchAgent')).toHaveLength(1)
  })

  it('starts a new attempt only when the person retries after a host refusal', async () => {
    await seat()
    answerSessions()
    await store.openSession(ID, { runtime: CODEX })
    answers['session/switchAgent'] = () => { throw rejectionFor({ code: 'methodFailed', message: 'The target session was created but was not linked.' }) }
    await store.switchConversationAgent(KEY, CLAUDE)
    expect(calls.filter(call => call.method === 'session/switchAgent')).toHaveLength(1)
    expect(store.getSnapshot().activeSessionKey).toBe(KEY)
    answers['session/switchAgent'] = lineage
    await store.switchConversationAgent(KEY, CLAUDE)
    const attempts = calls.filter(call => call.method === 'session/switchAgent').map(call => (call.params as { attemptId: string }).attemptId)
    expect(attempts).toHaveLength(2)
    expect(attempts[1]).not.toBe(attempts[0])
    expect(store.getSnapshot().activeSessionKey).toBe(nextKey)
  })
})

describe('an agent nobody has started yet', () => {
  it('is asked for its draft controls when it is picked, since no ready event will ask', async () => {
    await seat()
    push({ method: 'runtime/healthChanged', params: { runtime: CLAUDE, health: { state: 'idle' } } })
    const controls = [{ id: 'fast', label: 'Fast', type: 'boolean', currentValue: true }]
    answers['runtime/health'] = { state: 'idle' }
    answers['runtime/sessionDefaults'] = controls

    await store.selectRuntime(CLAUDE)

    await vi.waitFor(() => expect(store.getSnapshot().draftOptions).toEqual(controls))
    expect(calls).toContainEqual({ method: 'runtime/sessionDefaults', params: { runtime: CLAUDE, fresh: true } })
  })

  it('is left alone by a pick the desk made, and asked when the person’s press made the same pick unsaved', async () => {
    await seat()
    push({ method: 'runtime/healthChanged', params: { runtime: CLAUDE, health: { state: 'idle' } } })
    answers['runtime/health'] = { state: 'idle' }
    const asked = () => calls.filter(call => call.method === 'runtime/sessionDefaults' && (call.params as { runtime: string }).runtime === CLAUDE)

    await store.selectRuntime(CLAUDE, { remember: false })
    expect(asked()).toEqual([])

    await store.selectRuntime(CLAUDE, { remember: false, background: false })
    await vi.waitFor(() => expect(asked()).toHaveLength(1))
  })

  it('is still asked for the person’s pick when a background refresh overtakes it', async () => {
    await seat()
    push({ method: 'runtime/healthChanged', params: { runtime: CLAUDE, health: { state: 'idle' } } })
    answers['runtime/health'] = { state: 'idle' }
    let finish!: (models: never[]) => void
    answers['runtime/models'] = new Promise(resolve => { finish = resolve })
    const pick = store.selectRuntime(CLAUDE)
    answers['runtime/models'] = []
    await store.refreshRuntime({ background: true })
    finish([])
    await pick

    expect(calls).toContainEqual({ method: 'runtime/sessionDefaults', params: { runtime: CLAUDE, fresh: true } })
  })

  const asked = () => calls.filter(call => call.method === 'runtime/sessionDefaults' && (call.params as { runtime: string }).runtime === CODEX)
  /** The draft's agent is resting and has shown the window nothing. */
  const rest = async (): Promise<void> => {
    await seat()
    push({ method: 'runtime/healthChanged', params: { runtime: CODEX, health: { state: 'idle' } } })
    answers['runtime/health'] = { state: 'idle' }
    calls.length = 0
  }

  it.each(['account/changed', 'error'])('is not started by %s, which nobody pressed', async (type) => {
    await rest()
    const transport = store.transport as unknown as { handlers: { onEvent(runtime: string, event: unknown): void } }
    transport.handlers.onEvent(CODEX, type === 'error'
      ? { type, sessionId: ID, error: { code: 'auth', message: 'Sign in again.' } }
      : { type, runtime: CODEX })

    await vi.waitFor(() => expect(calls.map(call => call.method)).toContain('routes/list'))
    expect(asked()).toEqual([])
  })

  it('is read without fresh, which starts nothing, by a folder or by defaults changed elsewhere', async () => {
    await rest()
    await store.loadDraftOptions()
    push({ method: 'runtime/defaultsChanged', params: { runtime: CODEX, values: { fast: true } } })
    push({ method: 'runtime/healthChanged', params: { runtime: CLAUDE, health: { state: 'idle' } } })
    push({ method: 'runtime/defaultsChanged', params: { runtime: CLAUDE, values: { fast: true } } })
    await new Promise(resolve => setTimeout(resolve, 0))

    const reads = calls.filter(call => call.method === 'runtime/sessionDefaults')
    expect(reads.length).toBeGreaterThan(0)
    expect(reads.filter(call => (call.params as { fresh?: boolean }).fresh)).toEqual([])
  })

  it('is asked by a pick made while the general refresh is still reading', async () => {
    await rest()
    let finish!: (limits: null) => void
    answers['runtime/limits'] = new Promise(resolve => { finish = resolve })
    const refresh = store.refreshRuntime({ background: true })
    answers['runtime/limits'] = null
    await store.selectRuntime(CODEX)

    await vi.waitFor(() => expect(asked()).toHaveLength(1))
    expect(asked()[0]!.params).toEqual({ runtime: CODEX, fresh: true })
    finish(null)
    await refresh
  })

  it('is asked when the person starts fresh with it, and the default stays', async () => {
    await rest()
    const before = store.getSnapshot().defaultRuntime
    await store.newChatWith(CODEX)

    await vi.waitFor(() => expect(asked()).toHaveLength(1))
    expect(store.getSnapshot().defaultRuntime).toBe(before)
  })

  it('that could not list its options is asked again by the next pick, and is said to be read only meanwhile', async () => {
    await seat()
    let fail = true
    answers['runtime/sessionDefaults'] = () => fail
      ? Promise.reject(new Error('The session could not be opened.'))
      : [{ id: 'fast', label: 'Fast', type: 'boolean', currentValue: true }]
    await store.loadDraftOptions()
    expect(store.getSnapshot().draftOptions).toBeNull()
    // Seating the two agents started refreshes of its own, which are reads too.
    await vi.waitFor(() => expect(store.getSnapshot().draftsBeingRead.has(CODEX)).toBe(false))

    fail = false
    const pick = store.selectRuntime(CODEX)
    expect(store.getSnapshot().draftsBeingRead.has(CODEX)).toBe(true)
    await pick
    await vi.waitFor(() => expect(store.getSnapshot().draftOptions).toHaveLength(1))
    await vi.waitFor(() => expect(store.getSnapshot().draftsBeingRead.has(CODEX)).toBe(false))
  })
})

describe('a new chat with another agent', () => {
  it('opens an empty draft on that agent and leaves the conversation it came from alone', async () => {
    await seat()
    answers['session/read'] = conversation()
    answers['session/resume'] = conversation()
    await store.openSession(ID, { runtime: CODEX })
    expect(store.getSnapshot().activeSessionKey).toBe(KEY)
    calls.length = 0

    await store.newChatWith(CLAUDE)

    const after = store.getSnapshot()
    expect(after.activeRuntime).toBe(CLAUDE)
    expect(after.activeSessionKey).toBeNull()
    expect(after.draftHandoff ?? null).toBeNull()
    // Nothing is carried and nothing is started: no hand-off, no new thread.
    expect(calls.map((call) => call.method)).not.toContain('session/handoff')
    expect(calls.map((call) => call.method)).not.toContain('session/new')
    expect(after.sessions.has(KEY)).toBe(true)
  })
})
