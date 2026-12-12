import { expect, test } from 'vitest'
import { runtimeId } from '@harnessdesk/protocol'
import type { AppSnapshot, AppStore } from '../state/store'
import { accountHasCompletedTurn, followAccountTurnProof } from './account-turn-proof'

const runtime = runtimeId('agent')
test('leaves isolated controls with partial provider stores alone', () => {
  expect(() => followAccountTurnProof({} as AppStore)()).not.toThrow()
  expect(() => followAccountTurnProof({ getSnapshot: () => ({}) } as AppStore)()).not.toThrow()
})

const snapshot = (account: string | null, turns: { id: string; status: string }[]): AppSnapshot => ({
  runtimes: [{ id: runtime }],
  accountsByRuntime: { [runtime]: { accounts: account ? [{ kind: 'oauth', label: account }] : [] } },
  usage: [],
  sessions: new Map([['agent:s', { runtime, turns: turns.map(turn => ({ ...turn, items: [] })) }]]),
}) as unknown as AppSnapshot

test('observes account changes while Settings is closed and requires a new running turn (#2496)', () => {
  const old = { id: 'old', status: 'completed' }
  let current = snapshot('dev@example.com', [old])
  const listeners = new Set<() => void>()
  const store = {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
  } as unknown as AppStore
  const stop = followAccountTurnProof(store)
  const update = (next: AppSnapshot) => { current = next; for (const listener of listeners) listener() }
  expect(accountHasCompletedTurn(current, runtime)).toBe(true)
  update(snapshot(null, [old]))
  update(snapshot('work@acme.dev', [old]))
  expect(accountHasCompletedTurn(current, runtime)).toBe(false)
  // A delayed replay of another historical completion has no account proof.
  const replayed = { id: 'replayed', status: 'completed' }
  update(snapshot('work@acme.dev', [old, replayed]))
  expect(accountHasCompletedTurn(current, runtime)).toBe(false)
  update(snapshot('work@acme.dev', [old, replayed, { id: 'new', status: 'inProgress' }]))
  update(snapshot('work@acme.dev', [old, replayed, { id: 'new', status: 'completed' }]))
  expect(accountHasCompletedTurn(current, runtime)).toBe(true)
  update(snapshot('dev@example.com', [old]))
  expect(accountHasCompletedTurn(current, runtime)).toBe(false)
  stop()
  expect(listeners.size).toBe(0)
})

test('a turn begun before the sign-in changes cannot prove the replacement (#2496)', () => {
  let current = snapshot('dev@example.com', [{ id: 'running', status: 'inProgress' }])
  let notify = () => {}
  const store = { getSnapshot: () => current, subscribe: (listener: () => void) => { notify = listener; return () => {} } } as unknown as AppStore
  const stop = followAccountTurnProof(store)
  current = snapshot('work@acme.dev', [{ id: 'running', status: 'inProgress' }]); notify()
  current = snapshot('work@acme.dev', [{ id: 'running', status: 'completed' }]); notify()
  expect(accountHasCompletedTurn(current, runtime)).toBe(false)
  stop()
})

test.each(['dev@example.com', 'work@acme.dev', null])('keeps proof through an unchecked restart, then judges the confirmed account %s (#2569)', (account) => {
  const turns = [{ id: 'answered', status: 'completed' }]
  let current = snapshot('dev@example.com', turns)
  let notify = () => {}
  const store = { getSnapshot: () => current, subscribe: (listener: () => void) => { notify = listener; return () => {} } } as unknown as AppStore
  const stop = followAccountTurnProof(store)
  expect(accountHasCompletedTurn(current, runtime)).toBe(true)

  // forgetUnknown temporarily replaces the known account during an outage.
  const unavailable = snapshot(null, turns)
  current = { ...unavailable, accountsByRuntime: { [runtime]: { accounts: [], signInMethods: [], unchecked: true } } }
  notify()
  expect(accountHasCompletedTurn(current, runtime)).toBe(true)

  current = snapshot(account, turns)
  notify()
  expect(accountHasCompletedTurn(current, runtime)).toBe(account === 'dev@example.com')
  stop()
})

test('a session summary without loaded turns never breaks the provider render (#2569)', () => {
  const partial = { ...snapshot('dev@example.com', []), sessions: new Map([['agent:s', { runtime }]]) } as unknown as AppSnapshot
  const store = { getSnapshot: () => partial, subscribe: () => () => {} } as unknown as AppStore
  expect(() => followAccountTurnProof(store)()).not.toThrow()
  expect(accountHasCompletedTurn(partial, runtime)).toBe(false)
})

test('the first confirmed account read binds a turn proven while the account was unknown (#2569)', () => {
  const unknown = (turns: { id: string; status: string }[]): AppSnapshot =>
    ({ ...snapshot(null, turns), accountsByRuntime: { [runtime]: { accounts: [], signInMethods: [], unchecked: true } } }) as unknown as AppSnapshot
  let current = unknown([])
  let notify = () => {}
  const store = { getSnapshot: () => current, subscribe: (listener: () => void) => { notify = listener; return () => {} } } as unknown as AppStore
  const stop = followAccountTurnProof(store)
  current = unknown([{ id: 'live', status: 'inProgress' }]); notify()
  current = unknown([{ id: 'live', status: 'completed' }]); notify()
  current = snapshot('dev@example.com', [{ id: 'live', status: 'completed' }]); notify()
  expect(accountHasCompletedTurn(current, runtime)).toBe(true)
  // A later confirmed replacement still retires it.
  current = snapshot('work@acme.dev', [{ id: 'live', status: 'completed' }]); notify()
  expect(accountHasCompletedTurn(current, runtime)).toBe(false)
  stop()
})
