import { createHash, randomUUID } from 'node:crypto'
import { open, readFile, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'

import {
  PHONE_DAILY_STARTS_DEFAULT, PHONE_DAILY_STARTS_MAX, PHONE_START_KEY, PHONE_START_REFUSALS,
  type PhoneStartRefusal, type PhoneStartsView,
} from '@harnessdesk/protocol'

import { syncDirectory } from './directory-sync.js'
import { localDay, type McpStartsClock } from './mcp-starts.js'

/**
 * Whether a paired phone may start a saved Flow on this desk, how many starts
 * phones have had today, and what became of each start key a phone sent.
 *
 * The switch is the person's, off until they turn it on in Settings › Mobile,
 * and kept here beside the feature's other choices in the state directory. A
 * desk launched with `HARNESSDESK_PHONE_STARTS=1` starts with it on, as a rig
 * needs: that is a default for a desk with no saved choice, as the launch
 * defaults of Mobile and the Lead are, and a choice saved in Settings stands
 * over it either way. The
 * count is starts per local day, as the MCP door counts: exact at admission,
 * the one moment a gate can act. It is the phone door's own count and shares
 * nothing with the MCP door's.
 *
 * A key is one request. The record of an admitted start is written before the
 * start begins and survives a restart, so the same key sent again finds its
 * first answer, and a desk that stopped mid-start can still say which it was.
 */

/** How long a key is remembered. A phone that was away for a day still gets its answer. */
export const PHONE_KEY_TTL_MS = 48 * 60 * 60 * 1000
/**
 * The most keys of each kind one device may hold inside the two days a key is remembered. A key in its two days is
 * never forgotten to make room for another: a stop sent again after its key was gone would find the Team's newest Run
 * and stop that, and a start sent again would start a second time. So past these numbers the new request is refused,
 * and said to be the desk's to do. A start that failed gives its place in the day back and keeps its key, which is
 * why the day's count alone does not bound them.
 */
export const PHONE_STOPS_HELD = 200
export const PHONE_STARTS_HELD = 400

/** The keys still in their time. One past it is not there, for a lookup as for a write, whatever was written since. */
const live = (keys: readonly PhoneKeyRecord[], now: number): readonly PhoneKeyRecord[] =>
  keys.some(record => now - record.at >= PHONE_KEY_TTL_MS) ? keys.filter(record => now - record.at < PHONE_KEY_TTL_MS) : keys

export type PhoneKeyRecord =
  | {
      readonly kind: 'start'
      readonly device: string
      readonly key: string
      readonly at: number
      readonly state: 'starting' | 'started' | 'failed'
      /** The catalogue id the start named, for the record only. */
      readonly flow: string
      /**
       * `starting`: the day whose count this start was taken from. Not read off `at`: the count and this record are
       * two moments, and midnight may fall between them. Absent in a record written before it was kept.
       */
      readonly day?: string
      /** `started`: the Team's id and the Run's. */
      readonly id?: string
      readonly run?: string
      /** `failed`: the sentence and the code the phone was answered with. */
      readonly problem?: string
      readonly code?: PhoneStartRefusal
    }
  | {
      readonly kind: 'stop'
      readonly device: string
      readonly key: string
      readonly at: number
      readonly team: string
      /** The Run this key stops: the one the Team was on when the stop was claimed, and never a later one. */
      readonly run: string
      /** Set when the Run had stopped already as the key was taken: this key did not stop it, however often it asks. */
      readonly late?: true
      /** What the stop came to. Absent while it is claimed and not yet answered. */
      readonly result?: 'stopped' | 'not-running'
    }

interface PhoneStartsState {
  readonly version: 1
  readonly revision: number
  /** The person's saved choice; read only where `chosen` is true. */
  readonly mayStart: boolean
  /** Whether the person has saved a choice. Until then the launch default decides. */
  readonly chosen: boolean
  readonly dailyStarts: number
  /** The local day `started` counts, `YYYY-MM-DD`. It never moves backward. */
  readonly day: string
  readonly started: number
  readonly keys: readonly PhoneKeyRecord[]
}

/** What an admission hands back, for a refund if the start then fails. */
export interface PhoneStartTicket { readonly day: string }

export type PhoneStartClaim =
  /** The key is new and today has room: it is recorded as starting and counted. */
  | { readonly state: 'claimed'; readonly ticket: PhoneStartTicket; readonly at: number }
  /** The key was already used; nothing was counted. */
  | { readonly state: 'used'; readonly record: PhoneKeyRecord }
  | { readonly state: 'refused'; readonly code: 'off' | 'limitReached'; readonly problem: string }

/** What a change answers with: a value it already has, or one read from the record once that was saved. */
type Change<T> =
  | { readonly next: PhoneStartsState | null; readonly value: T }
  | { readonly next: PhoneStartsState; readonly saved: (state: PhoneStartsState) => T }

/** Puts the new text in the file's place in one step: written beside it and renamed over it, so there is always a file. */
const replaceFile = async (path: string, text: string): Promise<void> => {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    const handle = await open(temporary, 'wx', 0o600)
    try {
      await handle.writeFile(text)
      await handle.sync()
    } finally { await handle.close() }
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}

export type PhoneStopClaim = { readonly state: 'claimed' } | { readonly state: 'used'; readonly record: PhoneKeyRecord } | { readonly state: 'full' }

export const PHONE_STARTS_OFF = 'Starting a Flow from a phone is off on this computer. Turn it on in Settings › Mobile.'
/** What a change is refused with while the desk's record of the door could not be read. */
export const PHONE_STARTS_DAMAGED = 'This computer’s record of work started from phones could not be read, so nothing is taken from a phone here. Set “Let paired phones start a saved Flow” again in Settings › Mobile, or do this on the desk.'

const systemClock: McpStartsClock = { now: () => Date.now(), localDay }
const coded = (message: string, code: string): Error => Object.assign(new Error(message), { code })
const sameKey = (record: PhoneKeyRecord, device: string, key: string): boolean => record.device === device && record.key === key

const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max
const moment = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

/** One kept key as it was written, or null for a line this build cannot read: an unreadable key is no answer. */
const recordOf = (raw: unknown): PhoneKeyRecord | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  if (!text(value['device'], 256) || !text(value['key'], 64) || !PHONE_START_KEY.test(value['key']) || !moment(value['at'])) return null
  const base = { device: value['device'], key: value['key'], at: value['at'] }
  if (value['kind'] === 'stop') {
    const result = value['result'], run = value['run']
    if (!text(value['team'], 128) || (result !== undefined && result !== 'stopped' && result !== 'not-running')) return null
    // A stop written before its Run was kept with it names none, and was written only once it had its answer.
    if (run === undefined) return result === undefined ? null : { kind: 'stop', ...base, team: value['team'], run: '', result }
    if (!text(run, 128)) return null
    return { kind: 'stop', ...base, team: value['team'], run, ...(value['late'] === true ? { late: true } : {}), ...(result === undefined ? {} : { result }) }
  }
  if (value['kind'] !== 'start' || !text(value['flow'], 128)) return null
  const flow = value['flow']
  if (value['state'] === 'starting') {
    const day = value['day']
    return { kind: 'start', ...base, state: 'starting', flow, ...(typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? { day } : {}) }
  }
  if (value['state'] === 'started') {
    return text(value['id'], 128) && text(value['run'], 128) ? { kind: 'start', ...base, state: 'started', flow, id: value['id'], run: value['run'] } : null
  }
  if (value['state'] === 'failed') {
    const code = (PHONE_START_REFUSALS as readonly unknown[]).includes(value['code']) ? value['code'] as PhoneStartRefusal : null
    return code && text(value['problem'], 400) ? { kind: 'start', ...base, state: 'failed', flow, problem: value['problem'], code } : null
  }
  return null
}

export class PhoneStarts {
  readonly #path: string
  readonly #clock: McpStartsClock
  readonly #launchDefault: () => boolean
  #keysOnly = false
  #state: PhoneStartsState | null = null
  /**
   * The file was there and could not be read whole. It then reads as off, with no key in it, and is left exactly as it
   * was; nothing is written over it until the person sets the switch again, when it is moved aside and kept.
   */
  #damaged = false
  readonly #startedOn: (sameDay: (ms: number) => boolean) => number
  readonly #replace: (path: string, text: string) => Promise<void>
  readonly #flush: (folder: string) => Promise<void>
  /** Every read and change goes through one chain, so two admissions never see the same count or the same free key. */
  #chain: Promise<unknown> = Promise.resolve()

  /**
   * `startedOn` counts the Runs phones started on a day, from the Runs themselves. It is asked once, when a damaged
   * record is replaced: the day's count was lost with the record, and the Runs still say what it was. `replace` puts
   * a new record in the file's place; a test hands one that fails.
   */
  constructor(path: string, clock: McpStartsClock = systemClock, launchDefault: () => boolean = () => process.env['HARNESSDESK_PHONE_STARTS'] === '1',
    startedOn: (sameDay: (ms: number) => boolean) => number = () => 0, replace: (path: string, text: string) => Promise<void> = replaceFile,
    flush: (folder: string) => Promise<void> = syncDirectory) {
    this.#path = path
    this.#clock = clock
    this.#launchDefault = launchDefault
    this.#startedOn = startedOn
    this.#replace = replace
    this.#flush = flush
  }

  /**
   * Only the requests are kept here: another door asks whether a start may be made and counts it (`AssistantStarts`).
   * There is no switch in such a record for the person to set again, so a damaged one is moved aside by the next
   * request that is written. What its keys had made is still on the Runs, which the door asks.
   */
  static keysOnly(path: string, clock: McpStartsClock = systemClock): PhoneStarts {
    const starts = new PhoneStarts(path, clock)
    starts.#keysOnly = true
    return starts
  }

  /** Whether the door is on: the person's saved choice, and the launch default only while there is none. */
  #on(state: PhoneStartsState): boolean { return state.chosen ? state.mayStart : this.#launchDefault() }

  view(): Promise<PhoneStartsView> {
    return this.#transact(state => ({ next: null, value: this.#viewOf(state) }))
  }

  set(revision: number, patch: { readonly mayStart?: boolean; readonly dailyStarts?: number }): Promise<PhoneStartsView> {
    return this.#transact(state => {
      // Named on the wire (`phoneStartsStale`): the one refusal a window answers by reading again, never by a sentence.
      if (revision !== state.revision) throw Object.assign(coded('These phone settings changed. Read them again before saving.', 'HD_PHONE_STARTS_STALE'), { wireCode: 'phoneStartsStale' })
      if (patch.dailyStarts !== undefined && (!Number.isSafeInteger(patch.dailyStarts) || patch.dailyStarts < 1 || patch.dailyStarts > PHONE_DAILY_STARTS_MAX)) {
        throw Object.assign(new Error(`Starts a day must be a whole number from 1 to ${PHONE_DAILY_STARTS_MAX}.`), { wireCode: 'badRequest' })
      }
      // Lowering the number below what today has used is allowed: the rest of the day is refused.
      const next: PhoneStartsState = {
        ...state,
        revision: state.revision + 1,
        // Saved from Settings: from here on it is the person's choice, whatever the desk was launched with.
        ...(patch.mayStart !== undefined ? { mayStart: patch.mayStart, chosen: true } : {}),
        ...(patch.dailyStarts !== undefined ? { dailyStarts: patch.dailyStarts } : {}),
      }
      // Answered from the record as it was saved: a repair counts today's Runs into it after this point.
      return { next, saved: saved => this.#viewOf(saved) }
    }, true)
  }

  /** Whether the person's switch is on. Read fresh: turning it off refuses the very next call. */
  enabled(): Promise<boolean> {
    return this.#transact(state => ({ next: null, value: this.#on(state) }))
  }

  /**
   * Whether the switch is on, as this desk last read or wrote it, without waiting: for the last look before a start
   * becomes a Team, which is asked where nothing may wait. Every change of the switch goes through here, so what is
   * held is what is saved. A record never read yet, or one that could not be read, is off.
   */
  onNow(): boolean {
    return this.#state !== null && !this.#damaged && this.#on(this.#state)
  }

  /** What this desk remembers of a key this device sent, or null. */
  record(device: string, key: string): Promise<PhoneKeyRecord | null> {
    return this.#transact(state => ({ next: null, value: state.keys.find(record => sameKey(record, device, key)) ?? null }))
  }

  /**
   * Admits one start for a key, in one step: a key already used answers with its record and counts nothing; a switch
   * that is off or a day that is full refuses and records nothing, so the key is still free; otherwise the key is
   * written as starting and the day's count taken, before anything starts. `counted` is the day of a count that is
   * kept elsewhere (`keysOnly`), taken just before this. `permitted`: this device starts by a permission of its own,
   * already asked (a browser's row), so the phones' switch is not; the count is still the one count.
   */
  claim(device: string, key: string, flow: string, counted?: PhoneStartTicket, permitted = false): Promise<PhoneStartClaim> {
    return this.#transact<PhoneStartClaim>((state, now) => {
      const record = state.keys.find(one => sameKey(one, device, key))
      if (record) return { next: null, value: { state: 'used', record } }
      if (!this.#keysOnly && !permitted && !this.#on(state)) return { next: null, value: { state: 'refused', code: 'off', problem: PHONE_STARTS_OFF } }
      if (state.keys.filter(one => one.kind === 'start' && one.device === device).length >= PHONE_STARTS_HELD) {
        return { next: null, value: { state: 'refused', code: 'limitReached', problem: `This ${this.#keysOnly ? 'assistant' : 'phone'} has sent as many start requests as this computer keeps for two days. Start this at the computer.` } }
      }
      if (!this.#keysOnly && state.started >= state.dailyStarts) {
        return { next: null, value: { state: 'refused', code: 'limitReached', problem: `Today's ${state.dailyStarts} starts from ${permitted ? 'phones and browsers' : 'phones'} are used. They reset at midnight.` } }
      }
      const ticket = counted ?? { day: state.day }
      const starting: PhoneKeyRecord = { kind: 'start', device, key, at: now, state: 'starting', flow, day: ticket.day }
      return { next: { ...state, started: state.started + (this.#keysOnly ? 0 : 1), keys: [...state.keys, starting] }, value: { state: 'claimed', ticket, at: now } }
    })
  }

  /**
   * What an admitted start came to. A failure gives its count back (`refund`): a start that failed costs nothing. One
   * that began and then stopped still counts, and so does yesterday's. `refund` is the claim's own ticket, or
   * `'claimed'` when that ticket is gone (the desk stopped between the claim and its answer): the day is then the one
   * the key's record says the count was taken on. Only an admission that is still there is
   * settled: one whose key has run out (a desk asleep for two days with the start still out) is gone, and nothing is
   * written in its place. Null then.
   */
  settle(device: string, key: string, outcome: { readonly id: string; readonly run: string } | { readonly problem: string; readonly code: PhoneStartRefusal }, refund?: PhoneStartTicket | 'claimed'): Promise<PhoneKeyRecord | null> {
    return this.#transact<PhoneKeyRecord | null>(state => {
      const held = state.keys.find(one => sameKey(one, device, key))
      if (held?.kind !== 'start') return { next: null, value: null }
      // Settled once: whatever a later caller believes, the first recorded answer is the key's answer.
      if (held.state !== 'starting') return { next: null, value: held }
      const base = { kind: 'start' as const, device, key, at: held.at, flow: held.flow }
      const settled: PhoneKeyRecord = 'run' in outcome
        ? { ...base, state: 'started', id: outcome.id, run: outcome.run }
        : { ...base, state: 'failed', problem: outcome.problem.slice(0, 400) || 'The start failed.', code: outcome.code }
      const day = refund === 'claimed' ? held.day ?? this.#clock.localDay(held.at) : refund?.day
      const refunded = day !== undefined && !('run' in outcome) && state.day === day && state.started > 0
      return {
        next: { ...state, ...(refunded ? { started: state.started - 1 } : {}), keys: state.keys.map(one => one === held ? settled : one) },
        value: settled,
      }
    })
  }

  /**
   * Takes a key for stopping one Run, before anything is stopped: written down with the Run's id, so the key stops
   * that Run and no other however often it is sent. A key already used answers with its record. A device that holds
   * as many stop keys as are kept is refused (`full`), never given room by forgetting one.
   */
  claimStop(device: string, key: string, team: string, run: string, late = false): Promise<PhoneStopClaim> {
    return this.#transact<PhoneStopClaim>((state, now) => {
      const record = state.keys.find(one => sameKey(one, device, key))
      if (record) return { next: null, value: { state: 'used' as const, record } }
      if (state.keys.filter(one => one.kind === 'stop' && one.device === device).length >= PHONE_STOPS_HELD) return { next: null, value: { state: 'full' as const } }
      const stopping: PhoneKeyRecord = { kind: 'stop', device, key, at: now, team, run, ...(late ? { late: true } : {}) }
      return { next: { ...state, keys: [...state.keys, stopping] }, value: { state: 'claimed' as const } }
    })
  }

  /** Writes what a claimed stop came to. The first answer stands. */
  stopped(device: string, key: string, result: 'stopped' | 'not-running'): Promise<PhoneKeyRecord | null> {
    return this.#transact(state => {
      const held = state.keys.find(one => sameKey(one, device, key))
      if (!held || held.kind !== 'stop' || held.result !== undefined) return { next: null, value: held ?? null }
      const settled: PhoneKeyRecord = { ...held, result }
      return { next: { ...state, keys: state.keys.map(one => one === held ? settled : one) }, value: settled }
    })
  }

  #viewOf(state: PhoneStartsState): PhoneStartsView {
    return {
      version: 1, revision: state.revision, mayStart: this.#on(state), dailyStarts: state.dailyStarts, day: state.day, started: state.started,
      remaining: Math.max(0, state.dailyStarts - state.started),
    }
  }

  /** `repair`: the person setting the switch, the one change that may write over a damaged record (kept aside first). */
  #transact<T>(change: (state: PhoneStartsState, now: number) => Change<T>, repair = false): Promise<T> {
    const run = this.#chain.then(async () => {
      const at = this.#clock.now()
      const loaded = this.#state ?? await this.#load(at)
      // A new local day starts the count again. A clock set back keeps the stored day and its count, so changing the
      // clock cannot reset the cap.
      const today = this.#clock.localDay(at)
      const dayed = today > loaded.day ? { ...loaded, day: today, started: 0 } : loaded
      // A key past its two days is gone for whoever asks now. The file loses it with the next write.
      const keys = live(dayed.keys, at)
      const current = keys === dayed.keys ? dayed : { ...dayed, keys }
      this.#state = current
      const changed = change(current, at)
      let next = changed.next
      if (!next) return (changed as { readonly value: T }).value
      if (this.#damaged) {
        // Nothing is written over a record that could not be read, except by the person setting the switch, or where
        // there is no switch (`keysOnly`). Its bytes
        // are copied aside first and the file itself stays where it is until the new record replaces it in one step:
        // there is no moment with no file, which a restart would read as a desk that never kept one.
        if (!repair && !this.#keysOnly) throw new Error(PHONE_STARTS_DAMAGED)
        await this.#keepAside()
        // The day's count went with the record. The Runs phones started today are still there to be counted.
        const day = next.day
        let counted = 0
        try { counted = this.#startedOn(ms => this.#clock.localDay(ms) === day) } catch { counted = next.dailyStarts }
        next = { ...next, started: Math.max(next.started, counted) }
      }
      await this.#replace(this.#path, JSON.stringify(next))
      // Only now is the record a good one again. A write that failed leaves it damaged, and the next repair starts over.
      this.#damaged = false
      this.#state = next
      return 'saved' in changed ? changed.saved(next) : changed.value
    })
    this.#chain = run.catch(() => {})
    return run
  }

  /**
   * Copies the damaged record's bytes beside it, under a name made from what they are, so trying a repair again keeps
   * one copy. The copy is written to a file of its own, synced, and only then given its name: a copy that failed part
   * way never stands under that name. One that is already there is compared byte for byte, and written again if it is
   * not the whole record. Then the folder is flushed, which is what makes the copy's name in it last. Only after this
   * may the record be replaced: a folder that cannot be flushed fails the repair, and the door stays closed.
   */
  async #keepAside(): Promise<void> {
    let bytes: Buffer
    try { bytes = await readFile(this.#path) }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error }
    const aside = `${this.#path}.damaged-${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}`
    if (!await readFile(aside).then(kept => kept.equals(bytes), () => false)) {
      const temporary = `${aside}.${randomUUID()}.tmp`
      try {
        const handle = await open(temporary, 'wx', 0o600)
        try {
          await handle.writeFile(bytes)
          await handle.sync()
        } finally { await handle.close() }
        await rename(temporary, aside)
      } finally {
        await rm(temporary, { force: true })
      }
    }
    await this.#flush(dirname(aside))
  }

  async #load(now: number): Promise<PhoneStartsState> {
    const fresh: PhoneStartsState = { version: 1, revision: 0, mayStart: false, chosen: false, dailyStarts: PHONE_DAILY_STARTS_DEFAULT, day: this.#clock.localDay(now), started: 0, keys: [] }
    let raw: string
    try { raw = await readFile(this.#path, 'utf8') }
    catch (error) {
      // No file is a desk that has never kept one. A file that is there and cannot be read is a damaged record.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fresh
      return this.#closed(fresh)
    }
    try {
      const value = JSON.parse(raw) as Partial<Record<keyof PhoneStartsState, unknown>>
      const integer = (input: unknown, minimum: number, maximum = Number.MAX_SAFE_INTEGER): input is number =>
        Number.isSafeInteger(input) && (input as number) >= minimum && (input as number) <= maximum
      if (value.version === 1 && integer(value.revision, 0) && typeof value.mayStart === 'boolean' && integer(value.dailyStarts, 1, PHONE_DAILY_STARTS_MAX) &&
          typeof value.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.day) && integer(value.started, 0) && Array.isArray(value.keys)) {
        const keys = value.keys.map(recordOf)
        // One key that cannot be read is a key the desk no longer knows was used: the whole record is not to be trusted.
        const saidChosen = (value as { chosen?: unknown }).chosen
        // A choice that is there is yes or no. Anything else is a record this desk did not write, not a choice never made.
        if ((saidChosen === undefined || typeof saidChosen === 'boolean') && keys.every((record): record is PhoneKeyRecord => record !== null)) {
          // A file from before `chosen` was kept: a switch saved on was the person's choice; one that reads off may never have been set.
          const chosen = saidChosen === true || (saidChosen === undefined && value.mayStart)
          return { version: 1, revision: value.revision, mayStart: value.mayStart, chosen, dailyStarts: value.dailyStarts, day: value.day, started: value.started, keys }
        }
      }
    } catch { /* not JSON: damaged, as below */ }
    return this.#closed(fresh)
  }

  /**
   * What a damaged record reads as: off, by the person's choice as far as anything else can tell, so no launch default
   * opens the door over a choice the desk can no longer read; and with no key in it, so nothing is admitted on the
   * strength of keys it has lost. The file itself is not touched.
   */
  #closed(fresh: PhoneStartsState): PhoneStartsState {
    this.#damaged = true
    return { ...fresh, mayStart: false, chosen: true }
  }

}
