import { isNoticeTurn, type RuntimeId } from '@harnessdesk/protocol'

import type { AppSnapshot, AppStore } from '../state/store'
import { accountsOnRuntime, hasCompletedTurn } from './readiness'

type Proof = { identity: string; proven: boolean; running: Set<string>; retired: Set<string> }
const stores = new WeakMap<AppStore, Map<RuntimeId, Proof>>()
const snapshots = new WeakMap<AppSnapshot, ReadonlyMap<RuntimeId, boolean>>()
const previous = new WeakMap<AppStore, AppSnapshot>()

/** Observe at the provider, including while Settings is closed. A retained
 * conversation carries no account identity, so a changed sign-in retires its
 * proof. Only a new turn observed running under that sign-in can prove it. */
export const rememberAccountTurnProof = (store: AppStore): void => {
  // StoreProvider also wraps isolated controls with only their required ports.
  if (typeof store.getSnapshot !== 'function') return
  const snapshot = store.getSnapshot()
  if (!snapshot?.runtimes || !snapshot.sessions || !snapshot.accountsByRuntime || !snapshot.usage) return
  if (snapshots.has(snapshot)) return
  const before = previous.get(store)
  previous.set(store, snapshot)
  if (before && before.runtimes === snapshot.runtimes && before.sessions === snapshot.sessions && before.accountsByRuntime === snapshot.accountsByRuntime && before.usage === snapshot.usage) {
    snapshots.set(snapshot, snapshots.get(before)!)
    return
  }
  let proofs = stores.get(store)
  if (!proofs) { proofs = new Map(); stores.set(store, proofs) }
  const result = new Map<RuntimeId, boolean>()
  const runtimes = new Set([...proofs.keys(), ...snapshot.runtimes.map(runtime => runtime.id)])
  for (const runtime of runtimes) {
    const status = snapshot.accountsByRuntime[runtime]
    let proof = proofs.get(runtime)
    // An unavailable runtime may temporarily forget its account. Only a
    // confirmed account read can replace the last known sign-in identity.
    const identity = status && !status.unchecked
      ? JSON.stringify(status.accounts.map(account => [account.kind, account.label]).sort())
      : proof?.identity ?? '?'
    // This runs while the provider renders: a summary without its turns
    // loaded must be skipped, never allowed to take the render down.
    const turns = [...snapshot.sessions.entries()].flatMap(([sessionKey, session]) => session.runtime === runtime && Array.isArray(session.turns)
      ? session.turns.filter(turn => !isNoticeTurn(turn)).map(turn => ({ turn, key: JSON.stringify([sessionKey, turn.id]) })) : [])
    if (!proof) {
      proof = { identity, proven: turns.some(({ turn }) => turn.status === 'completed') && accountsOnRuntime(status, snapshot.usage, runtime) <= 1, running: new Set(), retired: new Set() }
      proofs.set(runtime, proof)
    } else if (proof.identity === '?') {
      // The first confirmed read discovers the account the turns already ran
      // under; it binds what was observed rather than replacing anybody.
      proof.identity = identity
    } else if (identity !== proof.identity) {
      proof = { identity, proven: false, running: new Set(), retired: new Set(turns.map(({ key }) => key)) }
      proofs.set(runtime, proof)
    }
    for (const { turn, key } of turns) {
      if (proof.retired.has(key)) continue
      if (turn.status === 'inProgress') proof.running.add(key)
      if (turn.status === 'completed' && proof.running.has(key)) proof.proven = true
    }
    result.set(runtime, proof.proven && accountsOnRuntime(status, snapshot.usage, runtime) <= 1)
  }
  snapshots.set(snapshot, result)
}

export const followAccountTurnProof = (store: AppStore): (() => void) => {
  rememberAccountTurnProof(store)
  return typeof store.subscribe === 'function' ? store.subscribe(() => rememberAccountTurnProof(store)) : () => {}
}

/** Pure helpers may be called without a provider; real screens use its
 * observed generation rather than borrowing a previous sign-in's turns. */
export const accountHasCompletedTurn = (snapshot: Pick<AppSnapshot, 'accountsByRuntime' | 'usage'> & Partial<Pick<AppSnapshot, 'sessions'>>, runtime: RuntimeId): boolean =>
  snapshots.get(snapshot as AppSnapshot)?.get(runtime) ?? hasCompletedTurn(snapshot.sessions, runtime, accountsOnRuntime(snapshot.accountsByRuntime[runtime], snapshot.usage, runtime))
