import { isNoticeTurn, type AgentError, type LeadChatIncident, type RateLimits, type Turn } from '@harnessdesk/protocol'
import { scrub } from '../phone-redact.js'
import { leadLimitIn } from './limits.js'
import { BACKOFF_MS, INCIDENT_LIMIT, IncidentLedger, RETRY_ATTEMPTS, accountOk, afterReset, isTimestamp as timestamp, scheduleTimer as schedule, type CarryOnAccount } from '../carry-on/incidents.js'
import { UNTOLD, accountNow, isTold, mayLeave, type AskWho } from '../carry-on/same-account.js'

export const LEAD_CHAT_RETRY_ATTEMPTS = RETRY_ATTEMPTS
export const LEAD_CHAT_LIMIT = INCIDENT_LIMIT
interface StoredIncident extends LeadChatIncident {
  readonly turnId: string
  readonly nextAt: number | null
  readonly blocked?: number
  readonly personRevision?: number
  /** It failed while somebody's stop held: nothing waits for it and nobody was asked, until they are back (`release`). */
  readonly held?: true
  /** The turn an account ran out on. It stays while the chat has not worked since, whatever else goes wrong in it. */
  readonly ranOutAt?: string
  /** The account it goes on with after a limit, as carry-on keeps one (`CarryOnRecord.account`). */
  readonly account?: CarryOnAccount
  /** The person's last word on this chat: the revision of their message, and who was signed in as it came in. */
  readonly said?: { readonly revision: number; readonly account?: CarryOnAccount }
}
interface Ports {
  readonly file: string
  readonly project: string
  readonly now: () => number
  readonly schedule?: (run: () => void, delay: number) => () => void
  /** Includes holder, project, watch and lifecycle admission; rechecked at dispatch. */
  readonly allowed: (id: string) => Promise<boolean>
  /** The mutation gate may be briefly closed while observations remain readable. */
  readonly admit?: (id: string) => Promise<boolean>
  /** Whether the desk may go on with this chat by itself. When it may not, the time comes and the person is asked. */
  readonly mayContinue?: (id: string, kind: LeadChatIncident['kind']) => Promise<boolean>
  /** Who is signed in to this chat's agent, as carry-on asks it. */
  readonly signedInAs: (id: string) => Promise<CarryOnAccount | null>
  /** The chat's turns as the desk has them, whoever held it. None when the desk does not have the chat open, and then it has not worked. */
  readonly turns: (id: string) => readonly Turn[]
  readonly busy?: (id: string) => boolean
  readonly personRevision?: () => number
  readonly goalStartedSeq?: () => number
  /** Whether somebody's stop holds: what fails then is kept for their return. */
  readonly held?: () => boolean
  readonly problem?: (reason: string) => void
  readonly retry: (id: string, current: () => boolean, started: () => void) => Promise<void | 'not-started' | 'busy'>
  readonly publish: (incident: LeadChatIncident) => Promise<void>
}
const kinds = ['quota', 'credits', 'transient', 'failed']
const limited = (error: { readonly code?: string } | null | undefined): boolean => error?.code === 'rateLimit' || error?.code === 'credits'
const wentWell = (turn: Turn): boolean => turn.status === 'completed' && !turn.error && !isNoticeTurn(turn)
/** Whether an account ran out in this chat, so that a message into it is about who is signed in. An older version kept only the kind. */
const ranOut = (record: Pick<StoredIncident, 'kind' | 'ranOutAt'>): boolean => record.ranOutAt !== undefined || record.kind === 'quota' || record.kind === 'credits'
/** Kept for the person's return, and neither cleared, stopped nor moved since. */
const keptBack = (record: StoredIncident | undefined): boolean => record?.held === true && (record.state === 'waiting-reset' || record.state === 'asked')
const accountIsNow = 'The account signed in may not be the one that ran out. Nothing was sent.'
/** What this record's digests are made with: the turn the account ran out on, which stays while they are compared. */
const saltOf = (record: Pick<StoredIncident, 'chatId' | 'turnId' | 'ranOutAt'>): string => `${record.chatId}\0${record.ranOutAt ?? record.turnId}`
const states = ['waiting-reset', 'retrying', 'asked', 'moved', 'stopped', 'cleared']
const codes = ['auth', 'credits', 'rateLimit', 'versionGate', 'sandboxDenied', 'network', 'interrupted', 'runtimeUnavailable', 'modelUnavailable', 'protocol', 'unknown']
const valid = (v: any): v is StoredIncident => !! v && typeof v === 'object' && typeof v.chatId === 'string' && v.chatId.length <= 300 &&
  v.chatId.indexOf(':') > 0 && kinds.includes(v.kind) && states.includes(v.state) && Number.isInteger(v.attempts) && v.attempts >= 0 && v.attempts <= LEAD_CHAT_RETRY_ATTEMPTS &&
  timestamp(v.firstAt) && timestamp(v.lastAt) && (v.resetsAt === null || timestamp(v.resetsAt)) && (v.nextAt === null || timestamp(v.nextAt)) &&
  typeof v.turnId === 'string' && v.turnId.length > 0 && v.turnId.length <= 300 && codes.includes(v.lastError?.code) && typeof v.lastError?.message === 'string' && v.lastError.message.length <= 300 &&
  (v.blocked === undefined || Number.isInteger(v.blocked) && v.blocked >= 0 && v.blocked <= LEAD_CHAT_RETRY_ATTEMPTS) &&
  (v.ranOutAt === undefined || typeof v.ranOutAt === 'string' && v.ranOutAt.length > 0 && v.ranOutAt.length <= 300) &&
  (v.personRevision === undefined || timestamp(v.personRevision)) && (v.account === undefined || accountOk(v.account)) &&
  (v.said === undefined || !!v.said && timestamp(v.said.revision) && (v.said.account === undefined || accountOk(v.said.account))) &&
  (v.held === undefined || v.held === true) && (v.movedTo === undefined || typeof v.movedTo === 'string' && v.movedTo.length <= 300)

/** A durable timer ledger, with no model or allowance port. Claim before sending:
 * a crash after a claim asks the person rather than replaying an uncertain send.
 * The file, its cap, the backoff and the reset jitter are carry-on's (`../carry-on/incidents.ts`);
 * what stays here is the Lead's own: the person's answer, the retry claim and its receipt. */
export class LeadChatIncidents {
  readonly #records: IncidentLedger<StoredIncident>
  #timers = new Map<string, () => void>()
  #tail: Promise<unknown> = Promise.resolve()
  #effects = new Set<Promise<void>>()
  #retryTail: Promise<void> = Promise.resolve()
  #claims = new Map<string, { active: boolean; started: boolean; other?: true }>()
  #revisions = new Map<string, { revoked: number; dispatch: number }>()
  #closed = false
  #generation = 0
  constructor(private readonly ports: Ports) {
    this.#records = new IncidentLedger<StoredIncident>({
      file: ports.file, label: 'Lead incidents', recordLabel: 'Lead incident', keyOf: record => record.chatId, valid,
      header: () => ({ project: ports.project }), accepts: file => file['project'] === ports.project,
      adopt: record => record.personRevision === undefined && ports.personRevision ? { ...record, personRevision: ports.personRevision() } : record,
      evicted: id => { this.#claims.delete(id); this.#revisions.delete(id); this.#timers.get(id)?.(); this.#timers.delete(id) },
      ...(ports.problem ? { problem: ports.problem } : {}),
    })
  }
  /** One kept for the person's return is not told of: nobody was asked about it yet. */
  get(id: string): LeadChatIncident | undefined { const record = this.#records.get(id); return keptBack(record) ? undefined : record }
  /**
   * The last look before a message goes into a chat that stopped on a limit, a retry or the Lead's own: carry-on's rule
   * (`mayLeave`), for the account it is meant for (`#meant`). Only a turn that went well ends it (`#worked`). A record that
   * was stopped still counts: a message refused here stops one, and so does the end of a request, and neither is a word
   * on the account.
   */
  async lastLook(id: string): Promise<void> {
    const record = this.#records.get(id)
    if (!record || !ranOut(record) || this.#worked(record)) return
    if (await mayLeave(this.#meant(record), saltOf(record), () => this.ports.signedInAs(id))) return
    const claim = this.#claims.get(id); if (claim) claim.other = true
    throw new Error(accountIsNow)
  }
  /**
   * The account a message into this chat is for: the one that ran out, or the one signed in as the person said to go on
   * with this chat, when they have said so since it last asked and that one could be told.
   */
  #meant(record: StoredIncident): CarryOnAccount | undefined {
    const { said, account } = record
    return !said || said.revision <= Math.max(record.personRevision ?? 0, this.ports.goalStartedSeq?.() ?? 0) ? account : isTold(said.account) ? said.account : account ?? said.account
  }
  /**
   * Whether a turn has gone well in this chat since the one the record is about. The chat itself is asked, because the
   * record hears of a turn only while the Lead holds the chat and is at work. Running out again is not that.
   */
  #worked(record: StoredIncident): boolean {
    if (record.state === 'cleared') return true
    const turns = this.ports.turns(record.chatId), at = turns.findLastIndex(turn => String(turn.id).slice(0, 300) === record.turnId)
    const last = at < 0 ? undefined : turns.slice(at + 1).findLast(turn => wentWell(turn) || limited(turn.error))
    return !!last && wentWell(last)
  }
  /** The chats that stopped on a limit and have not worked since. One being sent into keeps the word it is sent on. */
  stuck(): readonly string[] {
    return [...this.#records.values()].filter(record => ranOut(record) && record.state !== 'retrying' && !this.#worked(record)).map(record => record.chatId)
  }
  /** The person's message at `revision` is about this chat. Who is signed in is asked now, not when the Lead gets to it. */
  said(id: string, revision: number): Promise<void> {
    const about = this.#records.get(id)
    if (!about) return Promise.resolve()
    const who = accountNow(saltOf(about), () => this.ports.signedInAs(id))
    // The Lead's own calls take their turn behind this, so none of them finds the word still missing.
    return this.#queue(async () => {
      const account = await who, record = this.#records.get(id)
      if (this.#closed || record?.turnId !== about.turnId || !this.stuck().includes(id)) return
      const next: StoredIncident = { ...record, said: { revision, ...(account ? { account } : {}) } }
      await this.#save(next); this.#arm(next)
    })
  }
  waiting(id: string): boolean { return ['waiting-reset', 'retrying'].includes(this.get(id)?.state ?? '') }
  observationRevision(id: string): number { return this.#revisions.get(id)?.dispatch ?? 0 }
  #revision(id: string): { revoked: number; dispatch: number } {
    let revision = this.#revisions.get(id)
    if (!revision) this.#revisions.set(id, revision = { revoked: 0, dispatch: 0 })
    return revision
  }
  /** The receipt belongs to the exact incident and dispatch, not a later turn or retry. */
  unconfirmedReceipt(id: string, current: (() => boolean) | undefined, manual: boolean): () => Promise<void> {
    const record = this.#records.get(id), revision = this.#revision(id), revoked = revision.revoked
    // Turn observations captured before this dispatch belong to the earlier turn.
    if (record?.state === 'retrying' && (!current || current())) revision.dispatch++
    return async () => {
      if (!record || record.state !== 'retrying' || this.#records.get(id) !== record || revision.revoked !== revoked || current && !current()) return
      const asked = await this.#queue(async () => {
        if (this.#closed || this.#records.get(id) !== record || revision.revoked !== revoked || current && !current()) return null
        return this.#ask({ ...record, kind: 'failed', attempts: Math.min(LEAD_CHAT_RETRY_ATTEMPTS, record.attempts + (manual ? 1 : 0)), resetsAt: null,
          lastError: { code: 'unknown', message: 'The retry could not be confirmed. Check the conversation before retrying.' } })
      })
      if (asked && !this.#closed && await this.ports.allowed(id)) await this.ports.publish(asked)
    }
  }
  async idle(): Promise<void> {
    do { await this.#tail; await Promise.allSettled([...this.#effects]) } while (this.#effects.size)
    await this.#tail
  }
  #effect(task: Promise<void>): void {
    this.#effects.add(task)
    void task.catch(() => {}).finally(() => this.#effects.delete(task))
  }
  #queue<T>(run: () => Promise<T>): Promise<T> {
    const task = this.#tail.then(run); this.#tail = task.catch(() => {}); return task
  }
  #load(): Promise<void> { return this.#records.load() }
  async #save(record: StoredIncident): Promise<void> {
    await this.#records.save(record)
    if (record.state !== 'retrying') this.#claims.delete(record.chatId)
  }
  #arm(record: StoredIncident): void {
    this.#timers.get(record.chatId)?.(); this.#timers.delete(record.chatId)
    if (this.#closed || record.state !== 'waiting-reset' || record.nextAt === null) return
    const generation = this.#generation
    this.#timers.set(record.chatId, (this.ports.schedule ?? schedule)(() => {
      this.#timers.delete(record.chatId)
      // Admission can await host lookups. It must not hold the ledger writer needed by Stop.
      const admission = Promise.resolve().then(() => (this.ports.admit ?? this.ports.allowed)(record.chatId)).catch(() => false)
      const claimed = admission.then(async allowed => ({ allowed, alone: !allowed || await (this.ports.mayContinue?.(record.chatId, record.kind) ?? Promise.resolve(true)).catch(() => false) })).then(({ allowed, alone }) => this.#queue(async () => {
        if (this.#closed || generation !== this.#generation || this.#records.get(record.chatId) !== record) return false
        if (this.ports.now() < record.nextAt!) { this.#arm(record); return false }
        if (this.ports.busy?.(record.chatId) || !allowed) {
          return this.#defer(record, !allowed)
        }
        if (!alone) return this.#ask(record)
        const claim: StoredIncident = { ...record, state: 'retrying', nextAt: null, attempts: record.attempts + 1, lastAt: this.ports.now(), personRevision: this.ports.personRevision?.() }
        await this.#save(claim)
        return claim
      }))
      // Release the ledger before taking the ordinary chat mutation tail. Stop
      // and move acquire those in the opposite order. A claim still fences replay.
      const previous = this.#retryTail
      const token: { active: boolean; started: boolean; other?: true } = { active: true, started: false }; this.#claims.set(record.chatId, token)
      const effect = claimed.then(async claim => {
        if (claim && claim.state === 'asked') { if (!this.#closed && generation === this.#generation) await this.ports.publish(claim); return }
        await previous
        const current = () => !!claim && token.active && !this.#closed && generation === this.#generation && this.#claims.get(record.chatId) === token && this.#records.get(record.chatId) === claim
        if (!current()) return
        try {
          const result = await this.ports.retry(record.chatId, current, () => { token.started = true })
          if (result === 'not-started' || result === 'busy') {
            const asked = await this.#queue(async () => !current() ? false
              : token.other ? this.#ask({ ...claim as StoredIncident, attempts: record.attempts, lastError: { ...record.lastError, message: accountIsNow } })
                : this.#defer(claim as StoredIncident, result !== 'busy', true))
            if (asked && !this.#closed && generation === this.#generation) await this.ports.publish(asked)
          }
        } catch {
          const asked = await this.#queue(async () => {
            const current = this.#records.get(record.chatId)
            return current?.state === 'retrying' && current.firstAt === record.firstAt ? this.#ask(current) : null
          })
          if (asked && !this.#closed && generation === this.#generation && await this.ports.allowed(record.chatId)) await this.ports.publish(asked)
        }
      })
      this.#retryTail = effect.catch(() => {})
      this.#effect(effect)
    }, Math.max(0, record.nextAt - this.ports.now())))
  }
  async #defer(record: StoredIncident, admissionFailed: boolean, notStarted = false): Promise<StoredIncident | false> {
    const blocked = (record.blocked ?? 0) + (admissionFailed ? 1 : 0)
    const attempts = record.attempts - (notStarted ? 1 : 0)
    const next = { ...record, blocked, attempts }
    if (blocked >= LEAD_CHAT_RETRY_ATTEMPTS) return this.#ask(next)
    const deferred = { ...next, state: 'waiting-reset' as const, nextAt: this.ports.now() + BACKOFF_MS[Math.min(attempts, 1)]! }
    await this.#save(deferred); this.#arm(deferred); return false
  }
  async #ask(record: StoredIncident): Promise<StoredIncident> {
    const next = { ...record, state: 'asked' as const, nextAt: null, lastAt: this.ports.now(), personRevision: this.ports.personRevision?.() }
    await this.#save(next)
    return next
  }
  restore(): Promise<void> {
    return this.#queue(async () => {
      await this.#load()
      const asked: StoredIncident[] = []
      for (const record of this.#records.values()) {
        if (record.state === 'retrying') asked.push(await this.#ask(record))
        else this.#arm(record)
      }
      return asked
    }).then(async asked => {
      for (const record of asked) if (!this.#closed && await this.ports.allowed(record.chatId)) await this.ports.publish(record)
    }).then(() => this.release())
  }
  /** When a failure's next try goes: just after its reset when that is still to come, else after the backoff. */
  #nextAt(resetsAt: number | null, attempts: number): number {
    const now = this.ports.now()
    return resetsAt !== null && resetsAt > now ? afterReset(resetsAt) : now + BACKOFF_MS[attempts]!
  }
  /**
   * The stop has let go: what failed under it goes on, or is asked about, as if it had failed now. A chat that works, that
   * has had a turn since, or that is no longer the Lead's to go on with is let be.
   */
  release(): Promise<void> {
    if (this.#closed || this.ports.held?.() || ![...this.#records.values()].some(keptBack)) return Promise.resolve()
    const task = this.#queue(async () => {
      const asked: StoredIncident[] = []
      for (const record of [...this.#records.values()].filter(keptBack)) {
        const { held: _held, ...freed } = record
        const turns = this.ports.turns(record.chatId), at = turns.findLastIndex(turn => String(turn.id).slice(0, 300) === record.turnId)
        const movedOn = this.ports.busy?.(record.chatId) || at >= 0 && turns.slice(at + 1).some(turn => !isNoticeTurn(turn))
        const mine = !movedOn && await this.ports.allowed(record.chatId)
        if (this.#closed || this.ports.held?.()) break
        if (!mine) await this.#save({ ...freed, state: 'stopped', nextAt: null })
        else if (record.state === 'asked') asked.push(await this.#ask(freed))
        else { const next = { ...freed, nextAt: this.#nextAt(record.resetsAt, record.attempts) }; await this.#save(next); this.#arm(next) }
      }
      return asked
    }).then(async asked => {
      for (const record of asked) if (!this.#closed && this.#records.get(record.chatId) === record) await this.ports.publish(record)
    })
    this.#effect(task)
    return task
  }
  /** `ranOutOn` is who was signed in as the turn ended, asked by the caller in that moment. */
  ended(chatId: string, turnId: string, error: AgentError | null, limits?: RateLimits | null, current?: () => boolean, ranOutOn: AskWho = async () => UNTOLD): Promise<void> {
    return this.#queue(async () => {
      await this.#load()
      const limit = limited(error)
      const account = limit ? await accountNow(saltOf({ chatId, turnId: turnId.slice(0, 300) }), ranOutOn) : undefined
      if (this.#closed || current && !current() || !await this.ports.allowed(chatId) || current && !current()) return
      const previous = this.#records.get(chatId)
      if (previous?.turnId === turnId) return
      if (error?.retrying && ['rateLimit', 'network', 'interrupted'].includes(error.code)) return
      this.#timers.get(chatId)?.(); this.#timers.delete(chatId)
      if (!error) { if (previous) await this.#save({ ...previous, turnId, state: 'cleared', nextAt: null, lastAt: this.ports.now() }); return }
      if (previous?.state === 'moved') return
      const kind = error.code === 'rateLimit' ? 'quota' : error.code === 'credits' ? 'credits' : ['network', 'interrupted'].includes(error.code) ? 'transient' : 'failed'
      const active = previous && !['cleared', 'stopped'].includes(previous.state) ? previous : undefined
      const reset = kind === 'quota' ? leadLimitIn(limits).resetsAt : null
      const resetsAt = reset != null && timestamp(reset) ? reset : null, now = this.ports.now()
      // A different turn can end while the host is still admitting the claimed retry.
      // Only a retry that crossed the host effect boundary belongs to that successor.
      const pending = this.#claims.get(chatId)
      const undispatched = active?.state === 'retrying' && pending && !pending.started
      if (undispatched) pending.active = false // Revoke before the successor's durable write can yield.
      const attempts = (active?.attempts ?? 0) - (undispatched ? 1 : 0)
      const automatic = previous?.state !== 'asked' && (kind === 'quota' || kind === 'transient') && attempts < LEAD_CHAT_RETRY_ATTEMPTS
      // Another failure on top of a limit says nothing about the account: the chat still belongs to the one that ran out.
      const still = !limit && previous && ranOut(previous) && !this.#worked(previous) ? previous : undefined
      const ranOutAt = limit ? turnId.slice(0, 300) : still && (still.ranOutAt ?? still.turnId), whose = still ? this.#meant(still) : account
      const held = this.ports.held?.() === true
      const record: StoredIncident = { chatId, ...(held ? { held } : {}), ...(ranOutAt ? { ranOutAt } : {}), ...(whose ? { account: whose } : {}), personRevision: this.ports.personRevision?.(), turnId: turnId.slice(0, 300), kind, attempts, firstAt: active?.firstAt ?? now, lastAt: now, resetsAt,
        lastError: { code: error.code, message: scrub(error.message, 300) }, state: automatic ? 'waiting-reset' : 'asked',
        nextAt: automatic && !held ? this.#nextAt(resetsAt, attempts) : null }
      await this.#save(record)
      if (automatic || held) this.#arm(record)
      else return record
      return undefined
    }).then(async record => {
      if (record && !this.#closed && await this.ports.allowed(record.chatId)) await this.ports.publish(record)
      await this.release() // The person may have come back while it was being kept.
    })
  }
  /** The journal revision this chat last asked at: what the person said after it can be an answer. */
  askedSince(id: string): number { return Math.max(this.#records.get(id)?.personRevision ?? 0, this.ports.goalStartedSeq?.() ?? 0) }
  /** A journal revision is a durable happens-after receipt, even within one clock tick. */
  hasPersonAnswer(id: string): boolean {
    const record = this.#records.get(id)
    return record?.personRevision !== undefined && (this.ports.personRevision?.() ?? 0) > Math.max(record.personRevision, this.ports.goalStartedSeq?.() ?? 0)
  }
  beginRetry(id: string, atReset = false): Promise<{ rollback(): Promise<void>; stop(): Promise<void> } | null> {
    return this.#queue(async () => {
      await this.#load(); const record = this.#records.get(id)
      if (!record || record.state !== 'asked' || !this.hasPersonAnswer(id)) return null
      const now = this.ports.now(), account = ranOut(record) ? this.#meant(record) : undefined
      const next: StoredIncident = { ...record, ...(account ? { account } : {}), attempts: 0, blocked: 0, firstAt: now, lastAt: now, personRevision: this.ports.personRevision?.(),
        state: atReset ? 'waiting-reset' : 'retrying', nextAt: atReset ? record.resetsAt !== null && record.resetsAt > now
          ? afterReset(record.resetsAt) : now + BACKOFF_MS[0] : null }
      await this.#save(next); this.#arm(next)
      const settle = (stopped: boolean) => this.#queue(async () => {
        if (this.#records.get(id) !== next) return
        this.invalidateRetry(id)
        await this.#save(stopped ? { ...next, state: 'stopped', nextAt: null } : record)
      })
      return { rollback: () => settle(false), stop: () => settle(true) }
    })
  }
  releaseMove(id: string): Promise<void> {
    return this.#queue(async () => {
      const record = this.#records.get(id)
      if (record?.state === 'moved' && !record.movedTo) await this.#save({ ...record, state: 'asked', lastAt: this.ports.now(), personRevision: this.ports.personRevision?.() })
    })
  }
  /** Reserve the single move before creation, including an uncertain first send. */
  claimMove(id: string): Promise<void> {
    return this.#queue(async () => {
      await this.#load(); const record = this.#records.get(id)
      if (!record || record.state !== 'asked' || record.movedTo) throw new Error('That incident was already moved or stopped.')
      this.#timers.get(id)?.(); this.#timers.delete(id)
      await this.#save({ ...record, state: 'moved', nextAt: null })
    })
  }
  moved(id: string, movedTo: string): Promise<void> {
    return this.#queue(async () => {
      await this.#load(); const record = this.#records.get(id)
      if (!record || !['asked', 'moved'].includes(record.state) || record.movedTo) throw new Error('That incident was moved or is no longer waiting for an answer.')
      await this.#save({ ...record, state: 'moved', movedTo, nextAt: null })
    })
  }
  invalidateRetry(id: string): void {
    if (this.#records.has(id)) this.#revision(id).revoked++
    const claim = this.#claims.get(id); if (claim) claim.active = false
    this.#timers.get(id)?.(); this.#timers.delete(id)
  }
  stop(id: string, current?: () => boolean): Promise<boolean> {
    if (current && !current()) return Promise.resolve(false)
    this.invalidateRetry(id)
    this.#timers.get(id)?.(); this.#timers.delete(id)
    return this.#queue(async () => { await this.#load(); if (current && !current()) return false; const record = this.#records.get(id); if (record) {
      this.#timers.get(id)?.(); this.#timers.delete(id); await this.#save({ ...record, state: 'stopped', nextAt: null })
      return ['waiting-reset', 'retrying', 'asked'].includes(record.state)
    }
    return false })
  }
  /** A stop and a new goal end what was waited for or asked, and leave what is kept for the person's return, unless `heldToo`. */
  cancel(heldToo = false): void {
    this.#generation++; this.#claims.clear()
    for (const cancel of this.#timers.values()) cancel()
    this.#timers.clear()
    void this.#queue(async () => { await this.#load(); for (const record of this.#records.values()) if (['waiting-reset', 'retrying', 'asked'].includes(record.state) && (heldToo || !keptBack(record))) await this.#save({ ...record, state: 'stopped', nextAt: null }) }).catch(() => {})
  }
  close(): void { this.#closed = true; this.#generation++; this.#claims.clear(); for (const cancel of this.#timers.values()) cancel(); this.#timers.clear() }
}
