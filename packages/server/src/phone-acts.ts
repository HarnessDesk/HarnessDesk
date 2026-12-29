import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import type { PhoneActProblem } from '@harnessdesk/protocol'

/**
 * The keys a phone sent with an action that must happen once (docs/phone-actions.md): words added to a turn, a check
 * run again, words for the Lead's worker.
 *
 * The relay keeps no buffer, so a phone that hears no answer asks again with the same key. The desk writes the key
 * down before the action begins and the answer after it, and answers every later call from that record: the action
 * is done once, across a restart too. A key whose action began and never recorded an answer is not settled, and the
 * phone is told to look before sending again, never that it failed. The same holds for an action whose outcome is not
 * known (`PhoneActUnsettled`): it may have happened. Only a refusal that is known to have done nothing frees its key.
 *
 * The file holds keys, what each was for and the small answer. It never holds the words a phone sent. Only a file that
 * is not there is an empty one: while it cannot be read no key is used and nothing is written over it, and one that is
 * damaged is set aside under another name, never deleted.
 */

const KEPT_MS = 48 * 60 * 60 * 1000
/**
 * How long an answered key is kept whatever came after it. A phone whose answer was lost asks again when it is back,
 * and by then a busy one may have sent many more: a key forgotten by their number would have its action done twice.
 */
const ALWAYS_MS = 2 * 60 * 60 * 1000
/** Of the answered keys older than that, the newest this many of one phone are kept as well. */
const KEPT_PER_DEVICE = 40
/**
 * The most keys one phone may hold. No person sends this many in two hours; a phone that never stops asking would fill
 * the file. At this number its next new request is refused and nothing is done. No key is forgotten to make room.
 */
const HELD_PER_DEVICE = 500

export const NOT_SETTLED = 'This may already have been done. Look before sending it again.'

/**
 * Thrown by an action that cannot say whether it happened: the request left, and what came back does not say it was
 * refused. Its key stays taken and reads as not settled, so the same words are never sent a second time on a guess.
 */
export class PhoneActUnsettled extends Error {
  constructor() { super(NOT_SETTLED) }
}
const NOT_READ = 'The computer cannot read what it keeps of earlier requests, so nothing was sent. Try again in a moment.'
const TOO_MANY = 'Too many requests came from this device. Nothing was done. Try again later.'
class TooManyKeys extends Error {}
const NOT_WRITTEN = 'The computer could not write this request down, so nothing was sent. Try again in a moment.'
export const KEY_USED_ELSEWHERE = 'That key was already used for something else. Send this again as a new request.'

/**
 * What a rejected join-only steer says about the words: `ended`, the turn was over before it could take them;
 * `refused`, the agent answered the request with an error of its own; or null, it does not say whether they went.
 *
 * Known not to have gone, in an agent's own words: it had no turn running when asked, or the turn ended before it
 * could take the message. An error the agent returned for the request (a JSON-RPC error: a number for its code) is its
 * refusal. A process that exited carries its exit code and is neither; nor is an agent that answered without
 * confirming, a request that timed out, or a link that dropped. Those may have taken the words.
 */
export const steerRejection = (error: unknown): 'ended' | { readonly refused: string } | null => {
  const why = error instanceof Error ? error.message : ''
  if (/ended before it could take|no (running|active) turn|no turn is currently running/i.test(why)) return 'ended'
  return agentRefused(error) ? { refused: why } : null
}

/** What the desk says for the agent when the turn that words were for is over before they are handed on. */
export const turnOver = (): Error => new Error('The turn ended before it could take the message.')

/** Whether an error is the agent's own answer to the request, so that it did not do it (see `steerRejection`). */
export const agentRefused = (error: unknown): boolean => {
  const answered = error as { readonly code?: unknown; readonly rpcCode?: unknown; readonly exitCode?: unknown } | null
  return !!answered && typeof answered === 'object' && answered.exitCode === undefined && (typeof answered.rpcCode === 'number' || typeof answered.code === 'number')
}

interface Act {
  readonly device: string
  readonly key: string
  readonly kind: string
  readonly target: string
  readonly at: number
  readonly state: 'pending' | 'done'
  readonly answer?: Record<string, unknown>
}

/** How long `kept` waits for an action under way. Each look holds one of the places a connection has for its requests. */
const LOOK_WAITS_MS = 3_000

const problem = (text: string): PhoneActProblem => ({ problem: text, code: 'keyUsed' })
const isProblem = (answer: unknown): answer is PhoneActProblem =>
  typeof answer === 'object' && answer !== null && typeof (answer as { code?: unknown }).code === 'string' && typeof (answer as { problem?: unknown }).problem === 'string'

/** The rows that can be read, and whether that is all the file held. */
const parse = (text: string): { readonly acts: Act[]; readonly whole: boolean } => {
  let stored: { version?: unknown; acts?: unknown } | null
  try { stored = JSON.parse(text) as typeof stored } catch { return { acts: [], whole: false } }
  if (stored?.version !== 1 || !Array.isArray(stored.acts)) return { acts: [], whole: false }
  const acts = stored.acts.flatMap((one): Act[] => {
    const act = one as Partial<Act> | null
    if (!act || typeof act.device !== 'string' || typeof act.key !== 'string' || typeof act.kind !== 'string' || typeof act.target !== 'string' ||
      typeof act.at !== 'number' || (act.state !== 'pending' && act.state !== 'done')) return []
    const answer = act.answer && typeof act.answer === 'object' && !Array.isArray(act.answer) ? { answer: act.answer } : {}
    return [{ device: act.device, key: act.key, kind: act.kind, target: act.target, at: act.at, state: act.state, ...answer }]
  })
  return { acts, whole: acts.length === stored.acts.length }
}

export class PhoneActs {
  #acts: Act[] | null = null
  #writes: Promise<void> = Promise.resolve()
  readonly #running = new Map<string, { readonly kind: string; readonly target: string; readonly done: Promise<unknown> }>()

  #loading: Promise<void> | null = null
  /** Whether a read has failed since the last that did not: said once in the log, not at every use. */
  #unread = false

  constructor(private readonly path: string, private readonly now: () => number = Date.now, private readonly warn: (line: string) => void = () => {}) {}

  /** Reads the file once. A read that fails leaves nothing in hand and throws, so the next use reads it again. */
  #setAside = false
  #load(): Promise<void> {
    if (this.#acts) return Promise.resolve()
    return this.#loading ??= (async () => {
      let text: string
      try { text = await readFile(this.path, 'utf8') } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code
        if (code !== 'ENOENT') {
          if (!this.#unread) this.warn(`the record of keyed requests could not be read (${code ?? 'error'}); none is taken until it can be`)
          this.#unread = true
          throw error
        }
        this.#acts = []
        return
      }
      this.#unread = false
      const { acts, whole } = parse(text)
      // What of a damaged file can be read still holds, on the disk as here: the next start of the desk reads it there.
      // A file that cannot be set aside is not written over either.
      if (!whole) {
        // Once: a disk that takes the copy and not the new file would collect one for every request.
        if (!this.#setAside) await copyFile(this.path, `${this.path}.damaged-${this.now()}-${randomUUID().slice(0, 8)}`)
        this.#setAside = true
        await this.#put(acts)
        this.warn('the record of keyed requests was damaged; it was set aside and a new one begun')
      }
      this.#acts = acts
    })().finally(() => { this.#loading = null })
  }

  #kept(acts: readonly Act[]): Act[] {
    const fresh = acts.filter(act => act.at > this.now() - KEPT_MS)
    const seen = new Map<string, number>()
    // Newest first per phone, so what is dropped is the oldest answered one, and only once it is two hours old. A key
    // that is not settled is never dropped inside its two days: forgetting it would let its action happen twice.
    return fresh.slice().reverse().filter(act => {
      if (act.state === 'pending') return true
      const count = (seen.get(act.device) ?? 0) + 1
      seen.set(act.device, count)
      return count <= KEPT_PER_DEVICE || act.at > this.now() - ALWAYS_MS
    }).reverse()
  }

  async #put(acts: readonly Act[]): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true })
    await writeFile(`${this.path}.tmp`, JSON.stringify({ version: 1, acts }), { mode: 0o600 })
    await rename(`${this.path}.tmp`, this.path)
  }

  /**
   * One change to the record, made and written in its turn, so that no write holds a change that was not kept. A change
   * that cannot be written is not made, unless it says what has `happened`: that is true here whatever the disk took,
   * and goes out with the next write.
   */
  #save(change: (acts: readonly Act[]) => Act[], happened: boolean): Promise<void> {
    const write = this.#writes.then(async () => {
      const next = this.#kept(change(this.#acts ?? []))
      try { await this.#put(next) } catch (error) { if (happened) this.#acts = next; throw error }
      this.#acts = next
    })
    this.#writes = write.catch(() => {})
    return write
  }

  /**
   * Does `act` once for this phone's key and answers what it answered; a later call with the key answers the same and
   * does nothing. `kind` and `target` are what the key is for: the same key for anything else is refused. An answer
   * that is a refusal did nothing, so its key is free again. `PhoneActUnsettled` from `act` leaves the key taken and
   * answers that it is not settled. Any other error from `act` is passed on with the key freed: the caller turns what
   * the desk said into a refusal before it gets here, and what is left is a desk that could not begin.
   */
  async once<T extends object>(device: string, key: string, kind: string, target: string, act: () => Promise<T | PhoneActProblem>): Promise<T | PhoneActProblem> {
    const slot = `${device}\u0000${key}`
    const under = this.#running.get(slot)
    if (under) return under.kind === kind && under.target === target ? under.done as Promise<T | PhoneActProblem> : problem(KEY_USED_ELSEWHERE)
    const done = (async (): Promise<T | PhoneActProblem> => {
      // What is past its two days is forgotten here too, not only when the file is next written.
      try { await this.#load() } catch { return { problem: NOT_READ, code: 'failed' } }
      const acts = this.#kept(this.#acts ?? [])
      const mine = (one: Act): boolean => one.device === device && one.key === key
      const held = acts.find(mine)
      if (held) {
        if (held.kind !== kind || held.target !== target) return problem(KEY_USED_ELSEWHERE)
        return held.state === 'done' && held.answer ? held.answer as T : problem(NOT_SETTLED)
      }
      // Written before the action begins: a desk that stops in the middle still knows the key was taken.
      try {
        await this.#save(now => {
          // Counted in the write's own turn, so requests that arrive together do not all pass on the same count.
          if (this.#kept(now).filter(one => one.device === device).length >= HELD_PER_DEVICE) throw new TooManyKeys()
          return [...now, { device, key, kind, target, at: this.now(), state: 'pending' }]
        }, false)
      } catch (error) {
        return { problem: error instanceof TooManyKeys ? TOO_MANY : NOT_WRITTEN, code: 'failed' }
      }
      const freed = (): Promise<void> => this.#save(now => now.filter(one => !mine(one)), true).catch(() => {})
      let answer: T | PhoneActProblem
      try { answer = await act() } catch (error) {
        // It may have happened: the record stays as it is, pending, and every later call is told to look first.
        if (error instanceof PhoneActUnsettled) return problem(NOT_SETTLED)
        await freed()
        throw error
      }
      if (isProblem(answer)) {
        await freed()
        return answer
      }
      // The action is done whether or not this write lands: a record left pending reads as not settled, never as free.
      // It is the newest answer now, however long ago the key came: the page may be asking for it at this moment.
      await this.#save(now => [...now.filter(one => !mine(one)), { device, key, kind, target, at: this.now(), state: 'done', answer: answer as Record<string, unknown> }], true).catch(() => {})
      return answer
    })()
    this.#running.set(slot, { kind, target, done })
    try { return await done } finally { this.#running.delete(slot) }
  }

  /**
   * What this device's key came to for exactly this `kind` and `target`, as `once` would answer it again, or null when
   * that is not written down: another device's key, one used for something else, one a refusal freed, one that was
   * answered before `since`, or a record that cannot be read. It takes no key and does nothing. An action that is still
   * under way is waited for a few seconds, and then it is what was written down of it that counts. One that goes on
   * after that was taken and is not settled, also where the disk has not yet taken its key.
   */
  async kept(device: string, key: string, kind: string, target: string, since: number): Promise<object | null> {
    const under = this.#running.get(`${device}\u0000${key}`)
    if (under && (under.kind !== kind || under.target !== target)) return null
    let goesOn = false
    if (under) {
      let timer: NodeJS.Timeout | undefined
      const waited = new Promise<void>(resolve => { timer = setTimeout(() => { goesOn = true; resolve() }, LOOK_WAITS_MS) })
      await Promise.race([under.done.catch(() => {}), waited])
      clearTimeout(timer)
    }
    // A record that is still being read is not waited for a second time.
    if (!goesOn) try { await this.#load() } catch { return null }
    const held = this.#kept(this.#acts ?? []).find(one => one.device === device && one.key === key)
    if (!held && goesOn) return problem(NOT_SETTLED)
    if (!held || held.kind !== kind || held.target !== target || held.at < since) return null
    return held.state === 'done' && held.answer ? held.answer : problem(NOT_SETTLED)
  }

  /** Waits for what is being written, for a host that is closing. */
  async idle(): Promise<void> { await this.#writes }
}
