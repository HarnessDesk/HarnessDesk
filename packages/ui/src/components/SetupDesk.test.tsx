import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { RuntimeHealth, RuntimeInfo } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { SetupDesk } from './SetupDesk'

/**
 * The whole-desk survey. What it owes: a dead agent carries its real error
 * and remediation instead of sitting there looking normal, a signed-out one
 * gets its sign-in button, a healthy one is offered as the way to keep
 * working, and the add-agent door is always on the page.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

const runtime = (id: string, name: string, account = true, brand = name): RuntimeInfo =>
  ({
    id,
    name,
    capabilities: { account },
    presentation: { name: brand, tagline: `${brand}'s tagline.` },
  }) as unknown as RuntimeInfo

const mount = async (
  runtimes: readonly RuntimeInfo[],
  healthByRuntime: Record<string, RuntimeHealth>,
  accounts: Record<string, { accounts: { kind: string; label: string }[]; signInMethods: [] }>,
  active: string | null = null,
  extra: Partial<AppSnapshot> = {},
  verbs: object = {},
) => {
  const onSignIn = vi.fn()
  const onOpenRuntimes = vi.fn()
  const selectRuntime = vi.fn(async () => {})
  const snapshot: AppSnapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [...runtimes],
    healthByRuntime,
    accountsByRuntime: accounts,
    activeRuntime: active,
    ...extra,
  } as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    loadAccounts: vi.fn(async () => {}),
    selectRuntime,
    ...verbs,
  } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <SetupDesk onSignIn={onSignIn} onOpenRuntimes={onOpenRuntimes} />
      </StoreProvider>,
    )
  })
  return { onSignIn, onOpenRuntimes, selectRuntime }
}

const button = (label: string): HTMLButtonElement | undefined =>
  [...container.querySelectorAll('button')].find((node) => node.textContent?.includes(label))

const signedIn = { accounts: [{ kind: 'chatgpt', label: 'user@example.com' }], signInMethods: [] as [] }
const signedOut = { accounts: [], signInMethods: [] as [] }

it('an agent that has not answered yet says so plainly and offers nothing', async () => {
  // Absent from accountsByRuntime altogether: still loading, or a read that
  // failed silently — not the same fact as a confirmed sign-out or a ready
  // agent, and not a claim the tagline or "Ready." would make either.
  await mount([runtime('codex', 'OpenAI Codex')], { codex: { state: 'ready' } }, {})

  expect(container.textContent).toContain('Has not answered yet whether it needs a sign-in.')
  expect(container.textContent).not.toContain("OpenAI Codex's tagline.")
  expect(container.textContent).not.toContain('Ready')
  expect(button('Sign in')).toBeUndefined()
  expect(button('Use this runtime')).toBeUndefined()
})

it('a dead agent carries its real error and the fix', async () => {
  await mount(
    [runtime('dead', 'Dead Agent')],
    {
      dead: {
        state: 'unavailable',
        reason: 'spawnFailed',
        message: 'Dead Agent did not answer the ACP handshake: spawn EACCES.',
        remediation: 'Install it with `npm i -g dead-agent`.',
      },
    },
    { dead: signedOut },
  )

  expect(container.textContent).toContain('spawn EACCES')
  expect(container.textContent).toContain('Install it with npm i -g dead-agent')
  expect(container.textContent).not.toContain('`')
  expect(container.querySelector('[data-state="broken"]')?.textContent).toBe('Not working')
  // A dead agent is not offered a sign-in: signing in would not revive it.
  expect(button('Sign in')).toBeUndefined()
})

it('one that is not installed says so neutrally, below the one that needs nothing installed', async () => {
  const addAgent = vi.fn(async () => 'beta')
  await mount(
    [runtime('gone', 'Gone')],
    { gone: { state: 'unavailable', reason: 'notInstalled', message: 'Gone is not installed on this machine.', remediation: 'Install it with `npm i -g gone`.' } },
    {},
    'gone',
    {},
    {
      agentCatalog: async () => [{ key: 'beta', name: 'Beta', available: true, registered: false, requires: { command: 'beta', found: false, carried: true } }],
      addAgent, checkRuntime: async () => {},
    },
  )

  expect(container.querySelector('[data-state="missing"]')?.textContent).toBe('Not installed')
  expect(container.querySelector('[data-state="broken"]')).toBeNull()
  // The chip said it; the line under the name is the command, with its Copy.
  expect(container.textContent).not.toContain('Gone is not installed on this machine.')
  expect(container.querySelector('button[aria-label="Copy npm i -g gone"]')).not.toBeNull()
  expect(container.textContent!.indexOf('Nothing to install')).toBeLessThan(container.textContent!.indexOf('Gone'))
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Add Beta"]')!.click())
  expect(addAgent).toHaveBeenCalledWith({ template: 'beta' })
})

it('a signed-out agent gets its sign-in, a healthy one the offer to work', async () => {
  const { onSignIn, selectRuntime } = await mount(
    [runtime('out', 'Signed Out'), runtime('fine', 'Healthy')],
    { out: { state: 'ready' }, fine: { state: 'ready' } },
    { out: signedOut, fine: signedIn },
    'out',
  )

  expect(container.textContent).toContain('Signed out. Sign in to start a session.')
  expect(container.textContent).toContain("Healthy's tagline.")
  button('Sign in')?.click()
  expect(onSignIn).toHaveBeenCalledWith('out')

  await act(async () => {
    button('Use this runtime')?.click()
  })
  expect(selectRuntime).toHaveBeenCalledWith('fine')
})

it('the active agent is not offered to itself, and the add door is always there', async () => {
  const { onOpenRuntimes } = await mount(
    [runtime('fine', 'Healthy')],
    { fine: { state: 'ready' } },
    { fine: signedIn },
    'fine',
  )

  expect(button('Use this runtime')).toBeUndefined()
  button('Add a runtime…')?.click()
  expect(onOpenRuntimes).toHaveBeenCalled()
})

it('two entries sharing a brand remain distinguishable while account data loads', async () => {
  await mount(
    [runtime('codex', 'Codex'), runtime('codex-work', 'codex-work', true, 'Codex')],
    { codex: { state: 'ready' }, 'codex-work': { state: 'ready' } },
    { codex: signedIn, 'codex-work': signedIn },
    'codex',
  )

  expect(container.textContent).toContain('codex-work')
  expect(container.querySelectorAll('[data-tone="neutral"][data-size="sm"]')).toHaveLength(1)
})

it('a lone agent is not made to wear its registry name', async () => {
  await mount(
    [runtime('codex-work', 'codex-work', true, 'Codex')],
    { 'codex-work': { state: 'ready' } },
    { 'codex-work': signedIn },
    'codex-work',
  )

  expect(container.querySelectorAll('[data-tone="neutral"][data-size="sm"]')).toHaveLength(0)
  expect(container.textContent).not.toContain('codex-work')
})

it('composes the shared card and list-row roles', async () => {
  await mount(
    [runtime('fine', 'Healthy')],
    { fine: { state: 'ready' } },
    { fine: signedIn },
    'fine',
  )

  expect(container.querySelector('[data-slot="card"]')).not.toBeNull()
  expect(container.querySelector('[data-slot="list-rows"]')).not.toBeNull()
  expect(container.querySelector('[data-slot="list-row"]')).not.toBeNull()
  expect(container.querySelector('[data-slot="icon-tile"]')).not.toBeNull()
})

it('a ready runtime without a tagline has no empty subtitle', async () => {
  const info = runtime('custom', 'Custom runtime')
  const { tagline: _tagline, ...presentation } = info.presentation
  await mount([{ ...info, presentation }], { custom: { state: 'ready' } }, { custom: signedIn })
  expect(container.querySelector('[data-slot="list-row-subtitle"]')).toBeNull()
  expect(container.textContent).toContain('Custom runtime')
})

it('does not say a runtime that has completed a turn has not answered (#2336)', async () => {
  const sessions = new Map([['alpha:s1', { id: 's1', runtime: 'alpha', turns: [{ id: 't1', items: [], status: 'completed' }] }]]) as unknown as AppSnapshot['sessions']
  await mount([runtime('alpha', 'alpha')], { alpha: { state: 'ready' } }, {}, null, { sessions })
  expect(container.textContent).not.toContain('Has not answered yet')
})

it('still says a runtime with no turn and no answer has not answered', async () => {
  await mount([runtime('alpha', 'alpha')], { alpha: { state: 'ready' } }, {})
  expect(container.textContent).toContain('Has not answered yet')
})

it('clears a stated limit at its reset without a snapshot update', async () => {
  vi.useFakeTimers()
  const now = Date.now()
  const sessions = new Map([['alpha:s1', { runtime: 'alpha', turns: [{ id: 't1', status: 'failed', completedAt: now,
    error: { code: 'credits', message: 'Usage limit reached.', resetsAt: now + 1000 }, items: [] }] }]]) as unknown as AppSnapshot['sessions']
  await mount([runtime('alpha', 'Alpha', false)], { alpha: { state: 'ready' } }, {}, null, { sessions })
  expect(container.textContent).toContain('Its plan window is spent')
  await act(async () => { vi.advanceTimersByTime(1000) })
  expect(container.textContent).not.toContain('Its plan window is spent')
  expect(button('Use this runtime')).toBeDefined()
})
