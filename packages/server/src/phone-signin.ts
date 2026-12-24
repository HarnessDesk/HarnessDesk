import { randomBytes } from 'node:crypto'
import type {
  AccountStatus, AgentEvent, AuthMethod, LoginStart, PhoneSignInAgent, PhoneSignInAnswer, PhoneSignInAttempt,
  PhoneSignInList, PhoneSignInProblem, PhoneSignInState, PhoneSignInStep, PhoneTier, RuntimeId,
} from '@harnessdesk/protocol'
import { scrub } from './phone-redact.js'

/**
 * Signing this computer's agents in from a paired phone (`docs/phone-sign-in.md`).
 *
 * The agent's own sign-in runs here, through the same `runtime/login` the window uses, and what it makes stays where
 * the agent keeps it. This service stands between that flow and one phone: it hands the page and the code to the phone
 * that asked, carries a pasted code back, and says how it ended. Nothing it holds is written down.
 *
 * What it decides itself:
 *
 * - **Whose it is.** Only the phone that started a sign-in is given its page and code, and only it may continue or
 *   cancel it. Another phone hears that the agent is busy.
 * - **Whether that phone still may.** The link checks the tier when a request arrives; a sign-in outlives its request,
 *   so the grant is asked for again whenever this service comes back from the agent, and on every change of a phone.
 * - **Whether there is still something to sign in.** An agent is asked right before, and again whenever it says that its
 *   account moved, for as long as the sign-in is open: finishing one over an account it holds would replace that account.
 * - **When it is over.** A sign-in nobody finishes is stopped after `SIGN_IN_WAIT_MS`. A phone that drops off the
 *   network does not end it: opening the vendor's page is what sends the phone's app to the background.
 */

/** How long a sign-in stays open for the person. Vendors' own codes last about as long. */
export const SIGN_IN_WAIT_MS = 15 * 60_000
/** How long the phone that started it can still read how it ended. */
export const SIGN_IN_KEPT_MS = 10 * 60_000
/** `start` answers with the page when it is known by then, and with `starting` otherwise. */
const START_ANSWER_MS = 8_000
/** A phone waits on the list, so one silent agent may not hold up the others. */
const READ_DEADLINE_MS = 6_000
/** Starting an agent to ask it takes longer than asking one that runs. */
const CHECK_DEADLINE_MS = 20_000
/**
 * How often it is asked before it counts as unable to say. A refused conversation is answered before the agent is asked,
 * so the next read is its own; and an answer from before the account moved is no answer.
 */
const CHECK_READS = 3
/** How often an agent is asked again during one sign-in because its account moved. One that never rests cannot say. */
const ASKED_AGAIN_LIMIT = 10
/** How long an agent's answer serves the code that was sent back while it was given. */
const ANSWER_HOLDS_MS = 30_000
const CODE_SHOWN_LIMIT = 64
const FLOWS_KEPT = 64
const URL_LIMIT = 8_192

/** One agent as the host knows it, in the words the desk already shows. */
export interface PhoneSignInRuntime {
  readonly runtime: RuntimeId
  readonly name: string
  readonly brand?: string
  /** False when the agent keeps its sign-in to itself (`capabilities.account`). */
  readonly tracked: boolean
  /** False when its adapter drives no sign-in, or cannot end one it started. */
  readonly drivable: boolean
  /** Its program is missing or will not run. */
  readonly unavailable: boolean
  /** It has not run since the host started, so its account may not be known. */
  readonly resting: boolean
  /** The command that signs it in from a terminal. */
  readonly command?: string
}

/** A flow the agent started, and the way to end that one: whatever became of the agent since, or took its place. */
export interface PhoneLogin {
  readonly start: LoginStart
  readonly stop: () => Promise<unknown>
}

export interface PhoneSignInPorts {
  runtimes(): readonly PhoneSignInRuntime[]
  account(runtime: RuntimeId): Promise<AccountStatus>
  /** What the host has learned since: a turn refused for want of a sign-in, a usage read that asked for one. */
  needsSignIn(runtime: RuntimeId): boolean
  ensureStarted(runtime: RuntimeId): Promise<void>
  /** Starts the agent's own sign-in. `check` runs last before the agent is told, and throws when it may no longer be. */
  login(runtime: RuntimeId, method: string, check: () => void): Promise<PhoneLogin>
  /** Hands the agent a pasted code. `check` runs last before it, and throws when it may no longer be handed over. */
  submitCode(runtime: RuntimeId, loginId: string, code: string, check: () => void): Promise<unknown>
  /** Never the page, the code or what a person typed. */
  log(message: string, fields: Record<string, unknown>): void
  readonly now?: () => number
  readonly startAnswerMs?: number
  readonly waitMs?: number
}

/** What the phone link gives this service while it runs. */
export interface PhoneSignInLink {
  device(id: string): { readonly id: string; readonly tiers: readonly PhoneTier[] } | null
  onDevicesChanged(listener: () => void): () => void
  /** Tells phones with `signIn` that the list reads differently now. It carries nothing else. */
  publish(): void
}

type LoginEnd = Extract<AgentEvent, { type: 'account/loginCompleted' }>

interface Attempt {
  readonly id: string
  readonly runtime: RuntimeId
  readonly phone: string
  readonly way: string
  readonly expiresAt: number
  step: PhoneSignInStep
  loginId: string | null
  /** Ends the agent's flow, once there is one. It holds what the agent answered, so it goes when the sign-in is over. */
  stop: (() => Promise<unknown>) | null
  url?: string
  code?: string
  takesCode: boolean
  codeRefused: boolean
  error?: string
  endedAt: number | null
  /** What the agent said of its flows since it was told, before `login` had answered with this one's id. */
  readonly early: Map<string | null, LoginEnd | 'code'>
  /** Who the agent is signed in as moved since it was last asked, so its answer no longer counts. */
  moved: boolean
  /** While the agent is asked again because of that. No code goes in meanwhile. */
  asking: Promise<void> | null
  /** How often it was asked again. */
  askedAgain: number
  /** The last code was sent back because the agent had not answered yet. The next one goes by that answer, while it is new. */
  sentBack: boolean
  /** When the agent last answered such a question. */
  answeredAt: number
  timer: ReturnType<typeof setTimeout> | null
  /** Why it was refused before it began; `start` answers with this instead of an attempt. */
  refused?: Refused
  /** Settles when the page is known or the attempt is over. */
  readonly settled: Promise<void>
  readonly settle: () => void
}

class Refused extends Error {
  constructor(readonly code: PhoneSignInProblem, message: string) { super(message) }
}

const badCaller = (): Error => Object.assign(new Error('Only a paired phone can ask this.'), { wireCode: 'badInput' })
const notAllowed = (): Error => Object.assign(new Error('This phone was not allowed to do that.'), { wireCode: 'tierNotGranted' })

/** A way a phone can finish: the code is typed on any device, or the adapter says its page may be opened on another. */
export const finishesOnPhone = (method: AuthMethod): boolean =>
  method.flow === 'deviceCode' || (method.flow === 'browser' && method.anyDevice === true)

/** An agent that has not said whether it is signed in, and was not refused for want of it either. */
const saysNeither = (status: AccountStatus): boolean => status.unchecked === true || (status.unasked === true && !status.refusal)

/** The vendor's page as a phone may open it: https, with nothing in it that signs in by itself. */
const pageOf = (url: string | undefined): string | null => {
  if (!url || url.length > URL_LIMIT) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : null
  } catch { return null }
}

const within = async <T>(work: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('It did not answer in time.')), ms)
      timer.unref?.()
    })])
  } finally { clearTimeout(timer) }
}

export class PhoneSignIns {
  #link: PhoneSignInLink | null = null
  #detach: (() => void) | null = null
  /** Every sign-in started from a phone: open ones, and ended ones while their phone may still ask. */
  readonly #attempts = new Map<string, Attempt>()
  /** Attempts the agent was asked to start and has not named yet, over or not. */
  readonly #unnamed = new Set<Attempt>()
  /** Flows started from a phone, by the agent's name for them, until the agent says how each ended. */
  readonly #flows = new Set<string>()

  constructor(private readonly ports: PhoneSignInPorts) {}

  #now(): number { return (this.ports.now ?? Date.now)() }

  /** The link is up. The returned function is for when it goes: Mobile off, or the host closing. */
  attach(link: PhoneSignInLink): () => void {
    this.#detach?.()
    this.#link = link
    const off = link.onDevicesChanged(() => this.#devicesChanged())
    const detach = () => {
      off()
      if (this.#link !== link) return
      this.#link = null
      this.#detach = null
      this.close()
    }
    this.#detach = detach
    return detach
  }

  /** Ends every open sign-in and forgets the rest. */
  close(): void {
    for (const attempt of [...this.#attempts.values()]) this.#drop(attempt, 'link')
  }

  /** The agent is being taken off this computer: a sign-in open on it is stopped with it. */
  agentRemoved(runtime: RuntimeId): void {
    const attempt = this.#openOn(runtime)
    if (attempt) void this.#end(attempt, 'failed', 'This agent was removed from the computer.', true)
  }

  /** Whether a phone's sign-in on this agent is open, so that the agent is not put to rest under it. */
  holds(runtime: RuntimeId): boolean { return this.#openOn(runtime) !== null }

  /**
   * How a sign-in ended, as the rest of the desk may hear it. In the agent's words the end of a phone's own may repeat
   * its code, so those words go to that phone alone, and nobody else was waiting for them. Nor is anybody for the words
   * of an end that names no sign-in: a window cannot tell that it is its own.
   */
  forOthers(runtime: RuntimeId, event: LoginEnd): LoginEnd {
    const own = event.loginId !== null && !this.#flows.delete(event.loginId) && ![...this.#unnamed].some(attempt => attempt.runtime === runtime)
    if (own) return event
    const { error: _said, ...rest } = event
    return rest
  }

  /** What the agents say of their sign-ins, from the host's event stream. */
  observe(runtime: RuntimeId, event: AgentEvent): void {
    if (event.type === 'account/loginCompleted') {
      const attempt = this.#openOn(runtime)
      if (!attempt) return
      if (attempt.loginId === null) {
        // Some agents finish before `login` has answered with the flow's name.
        if (event.loginId !== null || event.success) attempt.early.set(event.loginId, event)
        if (event.success) attempt.moved = true
        return
      }
      if (event.loginId === attempt.loginId) this.#completed(attempt, event)
      // It is signed in by another sign-in, or cannot say by which: this one has nothing left to do, and would replace it.
      else if (event.success) void this.#end(attempt, 'done', undefined, true)
      return
    }
    if (event.type === 'account/loginAwaitsCode') {
      const attempt = this.#openOn(runtime)
      if (!attempt) return
      if (attempt.loginId === null) {
        if (!attempt.early.has(event.loginId)) attempt.early.set(event.loginId, 'code')
        return
      }
      if (event.loginId !== attempt.loginId) return
      attempt.takesCode = true
      attempt.codeRefused = event.refused === true
      // Its page may still be held back.
      if (attempt.step !== 'starting') attempt.step = 'open'
      this.#publish()
      return
    }
    // Who an agent is signed in as moved, whoever moved it.
    if (event.type === 'account/changed') {
      const attempt = this.#openOn(runtime)
      if (attempt) {
        attempt.moved = true
        // One without a name yet is asked about when it has one.
        if (attempt.loginId !== null) void this.#askAgain(attempt)
      }
      if (!event.background) this.#publish()
    }
  }

  async list(params: { readonly agent?: string; readonly phone?: string }): Promise<PhoneSignInList> {
    const phone = this.#caller(params.phone)
    const runtimes = this.ports.runtimes().filter(one => params.agent === undefined || String(one.runtime) === params.agent)
    const agents = await Promise.all(runtimes.map(async one => {
      const read = await this.#read(one, params.agent !== undefined)
      return this.#row(one, read, phone)
    }))
    // Reading can take seconds, and the phone may have been removed in them.
    this.#caller(params.phone)
    return { agents }
  }

  async start(params: { readonly agent: string; readonly way: string; readonly phone?: string }): Promise<PhoneSignInAnswer> {
    const phone = this.#caller(params.phone)
    const known = this.ports.runtimes().find(one => String(one.runtime) === params.agent)
    if (!known) return { problem: 'This computer has no such agent now.', code: 'agentUnavailable' }
    const open = this.#openOn(known.runtime)
    if (open && open.phone !== phone) return { problem: `Another phone is signing ${this.#name(known)} in.`, code: 'busy' }
    if (open && open.way === params.way) return this.#answerWhenKnown(open)
    // A second way replaces the first: the agent holds one sign-in at a time.
    const stopped = open ? this.#end(open, 'failed', 'You started another sign-in.', true) : undefined
    // Taken before anything is awaited, so two requests cannot both start one.
    const attempt = this.#begin(known.runtime, phone, params.way)
    void this.#run(attempt, known, stopped).catch((error: unknown) => {
      if (attempt.endedAt !== null) return
      const said = this.#said(attempt, error instanceof Error ? error.message : String(error))
      if (error instanceof Refused) attempt.refused = error
      void this.#end(attempt, 'failed', said || 'The sign-in could not be started.', true)
    })
    return this.#answerWhenKnown(attempt)
  }

  async code(params: { readonly id: string; readonly code: string; readonly phone?: string }): Promise<PhoneSignInAnswer> {
    const phone = this.#caller(params.phone)
    const attempt = this.#own(params.id, phone)
    // Not every agent says that its account moved: one signed in at a terminal meanwhile may not. So it is asked before
    // every code. A code sent back while a slow one was answering goes by that answer, or it would be sent back for ever,
    // but not by one from minutes ago.
    const answered = attempt?.sentBack === true && this.#now() - attempt.answeredAt < ANSWER_HOLDS_MS
    if (attempt?.takesCode && attempt.endedAt === null && attempt.step === 'open' && !answered) void this.#askAgain(attempt, false)
    if (attempt?.asking) {
      await within(attempt.asking, this.ports.startAnswerMs ?? START_ANSWER_MS).catch(() => {})
      this.#caller(params.phone)
    }
    if (!attempt || attempt.endedAt !== null) return this.#over(attempt)
    attempt.sentBack = attempt.asking !== null
    if (attempt.asking) return { problem: 'The computer is checking whether this agent is signed in by now. Send the code once more.', code: 'codeNotTaken' }
    if (!attempt.takesCode || attempt.step !== 'open' || attempt.loginId === null) {
      return { problem: 'This sign-in is not waiting for a code now.', code: 'codeNotTaken' }
    }
    attempt.step = 'checking'
    attempt.codeRefused = false
    this.#publish()
    try {
      await this.ports.submitCode(attempt.runtime, attempt.loginId, params.code.trim(), () => {
        if (!this.#stillOpen(attempt) || attempt.asking) throw new Error('This code may not go in now.')
      })
    } catch {
      // The agent's own words are not passed on: they are about what was typed.
      if (attempt.endedAt !== null) return this.#over(attempt)
      if ((attempt.step as PhoneSignInStep) === 'checking') {
        attempt.step = 'open'
        this.#publish()
      }
      return { problem: 'The agent could not take that code. Copy it again and send it once more.', code: 'codeNotTaken' }
    }
    this.#caller(params.phone)
    return { attempt: this.#view(attempt) }
  }

  async cancel(params: { readonly id: string; readonly phone?: string }): Promise<PhoneSignInAnswer> {
    const phone = this.#caller(params.phone)
    const attempt = this.#own(params.id, phone)
    if (!attempt) return this.#over(attempt)
    if (attempt.endedAt === null) void this.#end(attempt, 'failed', 'You cancelled this sign-in.', true)
    return { attempt: this.#view(attempt) }
  }

  // -- the flow

  async #run(attempt: Attempt, known: PhoneSignInRuntime, stopped: Promise<void> | undefined): Promise<void> {
    const name = this.#name(known)
    if (known.unavailable) throw new Refused('agentUnavailable', `${name} is not available on this computer.`)
    if (!known.tracked || !known.drivable) throw new Refused('notFromPhone', `${name} cannot be signed in from a phone.`)
    await stopped
    let flow: PhoneLogin | null = null
    for (let asked = 0; !flow; asked++) {
      const status = asked < CHECK_READS ? await within(this.#check(attempt), CHECK_DEADLINE_MS).catch(() => null) : null
      if (!this.#stillOpen(attempt)) return
      // An agent that cannot say may hold a sign-in that works, and a new one would replace it.
      if (!status || status.unchecked) throw new Refused('agentUnavailable', this.#unsaid(attempt.runtime))
      if (status.accounts.length > 0) throw new Refused('signedIn', `${name} is signed in already.`)
      const way = status.signInMethods.find(method => method.id === attempt.way)
      if (!way || !finishesOnPhone(way)) throw new Refused('notFromPhone', `${name} cannot be signed in this way from a phone.`)
      flow = await this.#tell(attempt)
    }
    const login = flow.start
    attempt.loginId = login.loginId
    attempt.stop = flow.stop
    const early = attempt.early.get(login.loginId)
    const signedInElsewhere = [...attempt.early.values()].some(said => said !== early && said !== 'code' && said.success)
    attempt.early.clear()
    if (!early || early === 'code') this.#flows.add(login.loginId)
    // An agent that went away never says how its flow ended.
    if (this.#flows.size > FLOWS_KEPT) this.#flows.delete([...this.#flows][0]!)
    // Cancelled, timed out or no longer allowed while the agent was starting: it is stopped now that it has a name.
    if (!this.#stillOpen(attempt)) return this.#stop(attempt)
    const code = login.type === 'deviceCode' ? login.code.trim() : null
    // Known from here on, so that no way of ending keeps it.
    if (code) attempt.code = code
    if (early && early !== 'code') return this.#completed(attempt, early)
    if (signedInElsewhere) return this.#end(attempt, 'done', undefined, true)
    const page = pageOf(login.url)
    if (!page) throw new Error(`${name} gave no page a phone can open.`)
    if (code !== null) {
      if (!code || code.length > CODE_SHOWN_LIMIT || /[\u0000-\u001f\u007f-\u009f]/.test(code)) throw new Error(`${name} gave no code a phone can show.`)
    } else if ((login.type === 'browser' && login.pasteCode) || early === 'code') attempt.takesCode = true
    // Its account moved while the agent was starting this: the page waits until the agent has said that it is still wanted.
    if (attempt.moved) await this.#askAgain(attempt)
    if (!this.#stillOpen(attempt)) return
    attempt.url = page
    attempt.step = 'open'
    attempt.settle()
    this.#publish()
  }

  /**
   * What the agent itself says it holds now, or null when it never settled on an answer. A resting one answers from
   * memory, and may have been signed in at a terminal since.
   */
  async #check(attempt: Attempt): Promise<AccountStatus | null> {
    await this.ports.ensureStarted(attempt.runtime)
    for (let reads = 0; reads < CHECK_READS; reads++) {
      attempt.moved = false
      const status = await this.ports.account(attempt.runtime)
      if (!status.unasked && !attempt.moved) return status
    }
    return null
  }

  /**
   * Asks an agent whether an open sign-in is still wanted, and ends one that is not. `moved`: because its account moved,
   * which is counted, since an account that never rests would have it asked for ever.
   */
  #askAgain(attempt: Attempt, moved = true): Promise<void> {
    if (attempt.asking) return attempt.asking
    const ask = async (): Promise<void> => {
      const status = await (!moved || attempt.askedAgain++ < ASKED_AGAIN_LIMIT ? within(this.#check(attempt), CHECK_DEADLINE_MS).catch(() => null) : null)
      attempt.asking = null
      attempt.answeredAt = this.#now()
      if (!this.#stillOpen(attempt)) return
      if (!status || status.unchecked) return this.#end(attempt, 'failed', this.#unsaid(attempt.runtime), true)
      if (status.accounts.length > 0) return this.#end(attempt, 'done', undefined, true)
      // It moved again between that answer and here.
      if (attempt.moved) return this.#askAgain(attempt)
    }
    return attempt.asking = ask()
  }

  /** An agent that cannot say may hold a sign-in that works, and finishing another would replace it. */
  #unsaid(runtime: RuntimeId): string {
    const known = this.ports.runtimes().find(one => one.runtime === runtime)
    return `${known ? this.#name(known) : 'The agent'} did not say whether it is signed in. Try again.`
  }

  /** Has the agent start its flow. Null when its account moved while the computer prepared, and nothing was started. */
  async #tell(attempt: Attempt): Promise<PhoneLogin | null> {
    let told = false
    let moved = false
    try {
      const flow = await this.ports.login(attempt.runtime, attempt.way, () => {
        if (!this.#stillOpen(attempt)) throw new Error('This sign-in is over.')
        moved = attempt.moved
        if (moved) throw new Error('Its account moved.')
        // From here on, what the agent says may be about this flow.
        told = true
        attempt.early.clear()
        this.#unnamed.add(attempt)
        this.ports.log('phone sign-in started', { id: attempt.id, device: attempt.phone, runtime: attempt.runtime, way: attempt.way })
      })
      if (told) return flow
      // Its adapter did not ask, so nothing stood between this flow and a right that had ended. Stopped here, because an
      // attempt that is over by now is not ended a second time.
      attempt.stop = flow.stop
      await this.#stop(attempt)
      throw new Error('This agent cannot be signed in from a phone.')
    } catch (error) {
      if (moved) return null
      throw error
    } finally { this.#unnamed.delete(attempt) }
  }

  #begin(runtime: RuntimeId, phone: string, way: string): Attempt {
    // One outcome per agent is kept for a phone: the latest.
    for (const past of [...this.#attempts.values()]) if (past.runtime === runtime && past.phone === phone) this.#forget(past)
    const waitMs = this.ports.waitMs ?? SIGN_IN_WAIT_MS
    let settle = () => {}
    const settled = new Promise<void>(resolve => { settle = resolve })
    const attempt: Attempt = {
      id: randomBytes(16).toString('hex'), runtime, phone, way, expiresAt: this.#now() + waitMs, step: 'starting', loginId: null, stop: null,
      takesCode: false, codeRefused: false, endedAt: null, early: new Map(), moved: false, asking: null, askedAgain: 0, sentBack: false, answeredAt: 0, timer: null, settled, settle,
    }
    attempt.timer = setTimeout(() => void this.#end(attempt, 'failed', 'This sign-in ran out of time.', true), waitMs)
    attempt.timer.unref?.()
    this.#attempts.set(attempt.id, attempt)
    return attempt
  }

  #completed(attempt: Attempt, event: LoginEnd): void {
    if (event.success) return void this.#end(attempt, 'done', undefined, false)
    const said = event.reason === 'wait-expired' ? 'This sign-in ran out of time.' : this.#said(attempt, event.error ?? '')
    void this.#end(attempt, 'failed', said || 'The agent did not finish this sign-in.', false)
  }

  /**
   * An agent's words for the phone that asked: without paths, addresses or keys, and none at all when they repeat the
   * code it gave, however they write it. An ended sign-in keeps no code.
   */
  #said(attempt: Attempt, words: string): string {
    const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
    return attempt.code && plain(words).includes(plain(attempt.code)) ? '' : scrub(words, 300)
  }

  /** Over: the page and the code go at once, and how it ended stays a while for the phone that asked. */
  #end(attempt: Attempt, step: 'done' | 'failed', error: string | undefined, stop: boolean): Promise<void> {
    if (attempt.endedAt !== null) return Promise.resolve()
    attempt.step = step
    attempt.endedAt = this.#now()
    if (error) attempt.error = error
    attempt.early.clear()
    delete attempt.url
    delete attempt.code
    attempt.takesCode = false
    attempt.codeRefused = false
    if (attempt.timer) clearTimeout(attempt.timer)
    attempt.timer = setTimeout(() => this.#attempts.delete(attempt.id), SIGN_IN_KEPT_MS)
    attempt.timer.unref?.()
    this.ports.log('phone sign-in ended', { id: attempt.id, device: attempt.phone, runtime: attempt.runtime, outcome: step })
    attempt.settle()
    this.#publish()
    if (stop) return this.#stop(attempt)
    attempt.stop = null
    return Promise.resolve()
  }

  #forget(attempt: Attempt): void {
    if (attempt.timer) clearTimeout(attempt.timer)
    this.#attempts.delete(attempt.id)
  }

  /** Tells the agent to stop its flow. One still starting has no name yet; `#run` stops it when it has. */
  async #stop(attempt: Attempt): Promise<void> {
    const { stop } = attempt
    attempt.stop = null
    if (!stop) return
    try { await stop() } catch {
      this.ports.log('phone sign-in could not be stopped', { id: attempt.id, runtime: attempt.runtime })
    }
  }

  /** Ended because its phone or the link is gone, so nobody is left to read how. */
  #drop(attempt: Attempt, why: 'link' | 'phone'): void {
    void this.#end(attempt, 'failed', why === 'phone' ? 'This phone may no longer sign agents in.' : 'Mobile was turned off.', true)
    this.#forget(attempt)
  }

  #devicesChanged(): void {
    for (const attempt of [...this.#attempts.values()]) if (!this.#holds(attempt.phone)) this.#drop(attempt, 'phone')
  }

  #stillOpen(attempt: Attempt): boolean {
    if (attempt.endedAt !== null) return false
    if (this.#holds(attempt.phone)) return true
    this.#drop(attempt, 'phone')
    return false
  }

  // -- who may ask

  #holds(phone: string): boolean { return this.#link?.device(phone)?.tiers.includes('signIn') === true }

  /** The phone the link named, if it still may. The link checked when the request came; this answers for later. */
  #caller(phone: string | undefined): string {
    if (!phone || !this.#link) throw badCaller()
    if (!this.#holds(phone)) throw notAllowed()
    return phone
  }

  #own(id: string, phone: string): Attempt | null {
    const attempt = this.#attempts.get(id)
    return attempt?.phone === phone ? attempt : null
  }

  #openOn(runtime: RuntimeId): Attempt | null {
    for (const attempt of this.#attempts.values()) if (attempt.runtime === runtime && attempt.endedAt === null) return attempt
    return null
  }

  // -- what a phone reads

  #publish(): void { this.#link?.publish() }

  #name(known: PhoneSignInRuntime): string { return scrub(known.name, 60) }

  /** Which account the agent says it holds. `ask` starts one that rests, when only running tells. */
  async #status(known: PhoneSignInRuntime, ask: boolean): Promise<AccountStatus | null> {
    if (!known.tracked || known.unavailable) return null
    const read = async (): Promise<AccountStatus | null> => {
      const first = await this.ports.account(known.runtime).catch((error: unknown) => {
        if (!ask || !known.resting) throw error
        return null
      })
      if (first && !saysNeither(first)) return first
      if (!ask || !known.resting) return first
      await this.ports.ensureStarted(known.runtime)
      return this.ports.account(known.runtime)
    }
    return within(read(), ask ? CHECK_DEADLINE_MS : READ_DEADLINE_MS)
  }

  async #read(known: PhoneSignInRuntime, ask: boolean): Promise<AccountStatus | null> {
    return this.#status(known, ask).catch(() => null)
  }

  #state(known: PhoneSignInRuntime, status: AccountStatus | null): PhoneSignInState {
    if (known.unavailable) return 'unavailable'
    if (!known.tracked) return 'untracked'
    if (this.ports.needsSignIn(known.runtime)) return 'needed'
    if (!status || saysNeither(status)) return 'unknown'
    if (status.accounts.length > 0) return 'signedIn'
    return status.signInMethods.length > 0 || status.refusal ? 'needed' : 'unknown'
  }

  #row(known: PhoneSignInRuntime, status: AccountStatus | null, phone: string): PhoneSignInAgent {
    const state = this.#state(known, status)
    const methods = known.drivable ? status?.signInMethods ?? [] : []
    const ways = methods.filter(finishesOnPhone).map(method => ({ id: method.id, label: scrub(method.label, 80) }))
    const open = this.#openOn(known.runtime)
    const attempt = open?.phone === phone ? open : this.#lastOf(known.runtime, phone)
    // Said only of an agent the computer has heard from: before that, asking it is what tells.
    const elsewhere = ways.length === 0 && state !== 'unavailable' && state !== 'signedIn' && (state !== 'unknown' || !known.drivable)
    return {
      agent: String(known.runtime),
      name: this.#name(known),
      ...(known.brand ? { brand: known.brand } : {}),
      state,
      ways,
      ...(elsewhere ? { note: 'This agent cannot be signed in from a phone. Sign it in on that computer.', ...(known.command ? { command: scrub(known.command, 200) } : {}) } : {}),
      ...(attempt ? { attempt: this.#view(attempt) } : {}),
      ...(open && open.phone !== phone ? { busy: true as const } : {}),
    }
  }

  /** The latest sign-in this phone made on this agent, while its outcome is kept. */
  #lastOf(runtime: RuntimeId, phone: string): Attempt | null {
    let last: Attempt | null = null
    for (const attempt of this.#attempts.values()) {
      if (attempt.runtime === runtime && attempt.phone === phone && (!last || attempt.expiresAt >= last.expiresAt)) last = attempt
    }
    return last
  }

  #view(attempt: Attempt): PhoneSignInAttempt {
    return {
      id: attempt.id, agent: String(attempt.runtime), step: attempt.step,
      ...(attempt.url ? { url: attempt.url, ...(attempt.code ? { code: attempt.code } : {}) } : {}),
      ...(attempt.takesCode ? { takesCode: true as const } : {}), ...(attempt.codeRefused ? { codeRefused: true as const } : {}),
      expiresAt: attempt.expiresAt, ...(attempt.error ? { error: attempt.error } : {}),
    }
  }

  #over(attempt: Attempt | null): PhoneSignInAnswer {
    return attempt ? { attempt: this.#view(attempt) } : { problem: 'That sign-in is over. Start it again.', code: 'ended' }
  }

  async #answerWhenKnown(attempt: Attempt): Promise<PhoneSignInAnswer> {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([attempt.settled, new Promise<void>(resolve => {
      timer = setTimeout(resolve, this.ports.startAnswerMs ?? START_ANSWER_MS)
      timer.unref?.()
    })])
    clearTimeout(timer)
    this.#caller(attempt.phone)
    if (attempt.refused) {
      // It never began, so it leaves no outcome behind.
      this.#forget(attempt)
      return { problem: attempt.refused.message, code: attempt.refused.code }
    }
    return { attempt: this.#view(attempt) }
  }
}
