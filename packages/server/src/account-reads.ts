import { createHash } from 'node:crypto'
import type { AccountStatus, AgentRuntime, RuntimeId } from '@harnessdesk/protocol'

import type { Logger } from './log.js'
import { saysNeither } from './runtime-cache.js'

export const ACCOUNT_READ_DEADLINE_MS = 10_000
export const readRuntimeAccount = (runtime: AgentRuntime, background: boolean): Promise<AccountStatus> =>
  background && runtime.getAccountForPolling ? runtime.getAccountForPolling() : runtime.getAccount()

/** One read per account generation, including after callers stop waiting. */
export class AccountReads {
  #pending: Promise<AccountStatus> | null = null
  #background = false
  /** How the read in flight is ended early: its callers handed on, or refused. */
  #ending: { readonly handOver: (read?: () => Promise<AccountStatus>, background?: boolean) => void; readonly refuse: (error: Error) => void } | null = null
  #closed = false
  #revision = 0
  #changedAt = 0
  // An anonymous account has a null digest. An unchecked answer has no digest.
  #lastAccount: { readonly digest: string | null | undefined; readonly revision: number } | undefined

  constructor(private readonly runtime: RuntimeId, private readonly logger: Logger) {}

  /** Notice order is also used to retry reads whose answers may come from different sides of a notice. */
  get revision(): number { return this.#revision }

  /** An account notice carries no identity. Its fresh read can confirm a change at this revision. */
  notice(pendingReadsCurrent = false): void {
    this.#revision++
    if (!pendingReadsCurrent) this.invalidate()
  }

  authCompleted(): void {
    this.#changedAt = ++this.#revision
    if (this.#lastAccount) this.#lastAccount = { digest: undefined, revision: this.#revision }
    this.invalidate()
  }

  signInFence(): () => boolean {
    const at = this.#revision
    const anonymous = this.#lastAccount?.digest === null
    return () => !this.#closed && this.#changedAt <= at
      && (this.#revision === at || (!anonymous && this.#lastAccount?.digest !== null))
  }

  #remember(status: AccountStatus): void {
    const names = status.accounts.map(account => JSON.stringify([account.kind, account.email ?? account.label])).sort()
    const digest = saysNeither(status) || status.lastKnown ? undefined
      : status.accounts.some(account => account.anonymous) ? null : createHash('sha256').update(JSON.stringify(names)).digest('hex')
    const before = this.#lastAccount
    if (before && before.revision !== this.#revision && digest !== undefined && before.digest !== digest
        && (before.digest !== undefined || names.length > 0)) this.#changedAt = this.#revision
    if (digest !== undefined || !before) this.#lastAccount = { digest, revision: this.#revision }
  }

  /**
   * The account changed. A read that began before the notice may report what
   * the account was before it, so callers waiting on one are handed to a fresh
   * read that begins now: not answered by the older adapter whenever it
   * speaks, and not failed for a change that was never theirs to retry.
   *
   * They used to be failed ("Account changed during a read. Try again."), and
   * every caller reported that as an account that could not be read. A
   * signed-in Codex says `account/updated` on its own about 0.6 s after it is
   * up (`script/probe/account-notice.mjs`), which is exactly when a desk that
   * has just started it first reads the account to resolve a seat: that seat,
   * and each one resolved in the same instant, was refused with nothing wrong
   * with the account.
   *
   * Nothing in flight, nothing started. The older adapter's read is not
   * cancelled, as a deadline does not cancel one: it is only no longer anybody's.
   */
  invalidate(): void {
    const ending = this.#ending
    this.#pending = null
    this.#ending = null
    ending?.handOver()
  }

  dispose(): void {
    this.#closed = true
    const ending = this.#ending
    this.#pending = null
    this.#ending = null
    ending?.refuse(new Error('Account read stopped because its runtime registration closed.'))
  }

  read(read: () => Promise<AccountStatus>, background = false): Promise<AccountStatus> {
    if (this.#closed) return Promise.reject(new Error('Account read stopped because its runtime registration closed.'))
    // A poll may reuse the last local observation. Share a fresh request
    // with its waiters when someone explicitly asks for the current account.
    if (this.#pending && this.#background && !background) this.#ending?.handOver(read, false)
    return this.#pending ?? this.#begin(read, background)
  }

  #begin(read: () => Promise<AccountStatus>, background: boolean): Promise<AccountStatus> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let ended = false
    // Includes lifecycle waits and synchronous adapter failures in the bound.
    const attempt = Promise.resolve().then(read)
    const pending = new Promise<AccountStatus>((resolve, reject) => {
      // One way out, whichever comes first: the adapter, the deadline, a change, a teardown.
      const end = (settle: () => void): void => {
        if (ended) return
        ended = true
        clearTimeout(timer)
        settle()
      }
      timer = setTimeout(() => end(() => {
        this.logger.warn('account read timed out', { runtime: this.runtime, afterMs: ACCOUNT_READ_DEADLINE_MS })
        reject(new Error(`Account read timed out after ${ACCOUNT_READ_DEADLINE_MS}ms.`))
      }), ACCOUNT_READ_DEADLINE_MS)
      this.#ending = {
        handOver: (next = read, nextBackground = background) => end(() => resolve(this.#begin(next, nextBackground))),
        refuse: (error) => end(() => reject(error)),
      }
      void attempt.then((status) => end(() => {
        if (!background) this.#remember(status)
        resolve(status)
      }), (error: unknown) => end(() => reject(error)))
    })
    this.#pending = pending
    this.#background = background
    const release = (): void => {
      // A change can already have started a newer shared read.
      if (this.#pending === pending) {
        this.#pending = null
        this.#ending = null
      }
    }
    // A deadline does not cancel an adapter. Keep the expired result until
    // the actual read settles, so retries neither queue nor start more work.
    // Both handlers consume late settlement; no successful answer is cached.
    void attempt.then(release, release)
    return pending
  }
}
