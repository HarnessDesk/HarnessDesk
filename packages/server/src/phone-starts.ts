import { randomUUID } from 'node:crypto'
import { open, readFile, rename, rm } from 'node:fs/promises'

import {
  PHONE_DAILY_STARTS_DEFAULT, PHONE_DAILY_STARTS_MAX, PHONE_START_KEY, PHONE_START_REFUSALS,
  type PhoneStartRefusal, type PhoneStartsView,
} from '@harnessdesk/protocol'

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
 * The most start keys kept. A day's admitted starts are at most `PHONE_DAILY_STARTS_MAX`, so the keys of Runs that
 * were made always fit; past the number it is the oldest failed ones that go.
 */
const STARTS_KEPT = 400
/** The most stop keys kept for one device. A stop is not counted, so its keys never push out a start's. */
const STOPS_KEPT = 20

/** The keys to keep: none past its time, and a stop's key never in place of a start's. */
const kept = (keys: readonly PhoneKeyRecord[], now: number): PhoneKeyRecord[] => {
  const live = keys.filter(record => now - record.at < PHONE_KEY_TTL_MS)
  const stops = new Map<string, number>()
  // Newest first, so each device keeps its latest stops.
  const stopsKept = new Set(live.filter(record => record.kind === 'stop').reverse().filter(record => {
    const seen = (stops.get(record.device) ?? 0) + 1
    stops.set(record.device, seen)
    return seen <= STOPS_KEPT
  }))
  const starts = live.filter(record => record.kind === 'start')
  const over = Math.max(0, starts.length - STARTS_KEPT)
  // A failed start made nothing; a key that made a Run, or is making one, is the last to be forgotten.
  const dropped = new Set([...starts.filter(record => record.kind === 'start' && record.state === 'failed'), ...starts.filter(record => record.kind === 'start' && record.state !== 'failed')].slice(0, over))
  return live.filter(record => record.kind === 'stop' ? stopsKept.has(record) : !dropped.has(record))
}

export type PhoneKeyRecord =
  | {
      readonly kind: 'start'
      readonly device: string
      readonly key: string
      readonly at: number
      readonly state: 'starting' | 'started' | 'failed'
      /** The catalogue id the start named, for the record only. */
      readonly flow: string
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
      readonly result: 'stopped' | 'not-running'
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
  | { readonly state: 'claimed'; readonly ticket: PhoneStartTicket }
  /** The key was already used; nothing was counted. */
  | { readonly state: 'used'; readonly record: PhoneKeyRecord }
  | { readonly state: 'refused'; readonly code: 'off' | 'limitReached'; readonly problem: string }

export const PHONE_STARTS_OFF = 'Starting a Flow from a phone is off on this computer. Turn it on in Settings › Mobile.'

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
    if (!text(value['team'], 128) || (value['result'] !== 'stopped' && value['result'] !== 'not-running')) return null
    return { kind: 'stop', ...base, team: value['team'], result: value['result'] }
  }
  if (value['kind'] !== 'start' || !text(value['flow'], 128)) return null
  const flow = value['flow']
  if (value['state'] === 'starting') return { kind: 'start', ...base, state: 'starting', flow }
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
  #state: PhoneStartsState | null = null
  /** Every read and change goes through one chain, so two admissions never see the same count or the same free key. */
  #chain: Promise<unknown> = Promise.resolve()

  constructor(path: string, clock: McpStartsClock = systemClock, launchDefault: () => boolean = () => process.env['HARNESSDESK_PHONE_STARTS'] === '1') {
    this.#path = path
    this.#clock = clock
    this.#launchDefault = launchDefault
  }

  /** Whether the door is on: the person's saved choice, and the launch default only while there is none. */
  #on(state: PhoneStartsState): boolean { return state.chosen ? state.mayStart : this.#launchDefault() }

  view(): Promise<PhoneStartsView> {
    return this.#transact(state => ({ next: null, value: this.#viewOf(state) }))
  }

  set(revision: number, patch: { readonly mayStart?: boolean; readonly dailyStarts?: number }): Promise<PhoneStartsView> {
    return this.#transact(state => {
      if (revision !== state.revision) throw coded('These phone settings changed. Read them again before saving.', 'HD_PHONE_STARTS_STALE')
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
      return { next, value: this.#viewOf(next) }
    })
  }

  /** Whether the person's switch is on. Read fresh: turning it off refuses the very next call. */
  enabled(): Promise<boolean> {
    return this.#transact(state => ({ next: null, value: this.#on(state) }))
  }

  /** What this desk remembers of a key this device sent, or null. */
  record(device: string, key: string): Promise<PhoneKeyRecord | null> {
    return this.#transact(state => ({ next: null, value: state.keys.find(record => sameKey(record, device, key)) ?? null }))
  }

  /**
   * Admits one start for a key, in one step: a key already used answers with its record and counts nothing; a switch
   * that is off or a day that is full refuses and records nothing, so the key is still free; otherwise the key is
   * written as starting and the day's count taken, before anything starts.
   */
  claim(device: string, key: string, flow: string): Promise<PhoneStartClaim> {
    return this.#transact<PhoneStartClaim>((state, now) => {
      const record = state.keys.find(one => sameKey(one, device, key))
      if (record) return { next: null, value: { state: 'used', record } }
      if (!this.#on(state)) return { next: null, value: { state: 'refused', code: 'off', problem: PHONE_STARTS_OFF } }
      if (state.started >= state.dailyStarts) {
        return { next: null, value: { state: 'refused', code: 'limitReached', problem: `Today's ${state.dailyStarts} starts from phones are used. They reset at midnight.` } }
      }
      const starting: PhoneKeyRecord = { kind: 'start', device, key, at: now, state: 'starting', flow }
      return { next: { ...state, started: state.started + 1, keys: [...state.keys, starting] }, value: { state: 'claimed', ticket: { day: state.day } } }
    })
  }

  /**
   * What an admitted start came to. A failure gives its count back (`refund`): a start that failed costs nothing. One
   * that began and then stopped still counts, and so does yesterday's. `refund` is the claim's own ticket, or
   * `'claimed'` when that ticket is gone (the desk stopped between the claim and its answer): the day is then the one
   * the key's record was written on, which is the day the count was taken.
   */
  settle(device: string, key: string, outcome: { readonly id: string; readonly run: string } | { readonly problem: string; readonly code: PhoneStartRefusal }, refund?: PhoneStartTicket | 'claimed'): Promise<PhoneKeyRecord> {
    return this.#transact((state, now) => {
      const held = state.keys.find(one => sameKey(one, device, key))
      // Settled once: whatever a later caller believes, the first recorded answer is the key's answer.
      if (held && (held.kind !== 'start' || held.state !== 'starting')) return { next: null, value: held }
      const base = { kind: 'start' as const, device, key, at: held?.at ?? now, flow: held?.kind === 'start' ? held.flow : '' }
      const settled: PhoneKeyRecord = 'run' in outcome
        ? { ...base, state: 'started', id: outcome.id, run: outcome.run }
        : { ...base, state: 'failed', problem: outcome.problem.slice(0, 400) || 'The start failed.', code: outcome.code }
      const day = refund === 'claimed' ? (held ? this.#clock.localDay(held.at) : null) : refund?.day
      const refunded = day !== undefined && day !== null && !('run' in outcome) && state.day === day && state.started > 0
      return {
        next: { ...state, ...(refunded ? { started: state.started - 1 } : {}), keys: [...state.keys.filter(one => !sameKey(one, device, key)), settled] },
        value: settled,
      }
    })
  }

  /** Remembers a stop's answer under its key. The first answer stands. */
  stopped(device: string, key: string, team: string, result: 'stopped' | 'not-running'): Promise<PhoneKeyRecord> {
    return this.#transact((state, now) => {
      const held = state.keys.find(one => sameKey(one, device, key))
      if (held) return { next: null, value: held }
      const record: PhoneKeyRecord = { kind: 'stop', device, key, at: now, team, result }
      return { next: { ...state, keys: [...state.keys, record] }, value: record }
    })
  }

  #viewOf(state: PhoneStartsState): PhoneStartsView {
    return {
      version: 1, revision: state.revision, mayStart: this.#on(state), dailyStarts: state.dailyStarts, day: state.day, started: state.started,
      remaining: Math.max(0, state.dailyStarts - state.started),
    }
  }

  #transact<T>(change: (state: PhoneStartsState, now: number) => { readonly next: PhoneStartsState | null; readonly value: T }): Promise<T> {
    const run = this.#chain.then(async () => {
      const at = this.#clock.now()
      const loaded = this.#state ?? await this.#load(at)
      // A new local day starts the count again. A clock set back keeps the stored day and its count, so changing the
      // clock cannot reset the cap.
      const today = this.#clock.localDay(at)
      const current = today > loaded.day ? { ...loaded, day: today, started: 0 } : loaded
      this.#state = current
      const { next, value } = change(current, at)
      if (next) {
        // Old keys leave as new ones are written, never on a read: a read changes nothing on disk.
        const pruned = { ...next, keys: kept(next.keys, at) }
        await this.#write(pruned)
        this.#state = pruned
      }
      return value
    })
    this.#chain = run.catch(() => {})
    return run
  }

  async #load(now: number): Promise<PhoneStartsState> {
    const fresh: PhoneStartsState = { version: 1, revision: 0, mayStart: false, chosen: false, dailyStarts: PHONE_DAILY_STARTS_DEFAULT, day: this.#clock.localDay(now), started: 0, keys: [] }
    let raw: string
    try { raw = await readFile(this.#path, 'utf8') }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fresh
      throw error
    }
    // A file this desk cannot read is no grant: it reads as off, with no key remembered.
    try {
      const value = JSON.parse(raw) as Partial<Record<keyof PhoneStartsState, unknown>>
      const integer = (input: unknown, minimum: number, maximum = Number.MAX_SAFE_INTEGER): input is number =>
        Number.isSafeInteger(input) && (input as number) >= minimum && (input as number) <= maximum
      if (value.version === 1 && integer(value.revision, 0) && typeof value.mayStart === 'boolean' && integer(value.dailyStarts, 1, PHONE_DAILY_STARTS_MAX) &&
          typeof value.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.day) && integer(value.started, 0) && Array.isArray(value.keys)) {
        const keys = value.keys.flatMap((one: unknown) => { const record = recordOf(one); return record ? [record] : [] })
        // A file from before `chosen` was kept: a switch saved on was the person's choice; one that reads off may never have been set.
        const chosen = (value as { chosen?: unknown }).chosen === true || ((value as { chosen?: unknown }).chosen === undefined && value.mayStart)
        return { version: 1, revision: value.revision, mayStart: value.mayStart, chosen, dailyStarts: value.dailyStarts, day: value.day, started: value.started, keys }
      }
    } catch { /* an unreadable file reads as the defaults */ }
    return fresh
  }

  async #write(state: PhoneStartsState): Promise<void> {
    const temporary = `${this.#path}.${randomUUID()}.tmp`
    try {
      const handle = await open(temporary, 'wx', 0o600)
      try {
        await handle.writeFile(JSON.stringify(state))
        await handle.sync()
      } finally { await handle.close() }
      await rename(temporary, this.#path)
    } finally {
      await rm(temporary, { force: true })
    }
  }
}
