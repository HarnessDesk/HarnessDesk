import { randomUUID } from 'node:crypto'
import { open, readFile, rename, rm } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'

import {
  ASSISTANT_PERMISSIONS, assistantName,
  type Assistant, type AssistantAsk, type AssistantHelloAsk, type AssistantMay, type AssistantPage, type AssistantPageRequest, type AssistantPermission, type AssistantsState, type AssistantWhere, type WorkspaceFolderBinding,
  workspaceFolderIdentityKey,
} from '@harnessdesk/protocol'

import { AccountAssistants, type AccountLink } from './account-assistants.js'

/**
 * Which assistants the person lets use this desk, and the ones asking now.
 *
 * Nothing is allowed until the person says so. An assistant's first call
 * brings up one page, and the answer is kept by the name the program states.
 * That name is all there is to go on: every program the person runs reaches
 * the same private socket, so this is consent and a record, not a lock
 * (`docs/decisions.md`). What it does hold is that nothing is read, started or
 * changed under a name nobody has allowed, and that a refusal is remembered
 * rather than asked again.
 *
 * An assistant connected through the person's account is in the same list and
 * is answered, changed and removed by the same calls. What it may do is on its
 * paired device's record and not in this file (`account-assistants.ts`).
 */

/** How long a page stays for the person when the call that brought it up has already gone. */
export const ASSISTANT_ASK_MS = 10 * 60_000
/** The most pages waiting at once: a program that changes its name each time cannot bury the person in them. */
export const ASSISTANT_ASKS_MAX = 3
/** The most assistants remembered. The least useful record goes first, and what is forgotten asks again. */
export const ASSISTANTS_MAX = 50
/** How stale "last used" may get before it is written again. */
const TOUCH_MS = 60_000

/** Said with every refusal: the command line reaches the same desk, and going round the person's answer is not the way on. */
export const NOT_THE_COMMAND_LINE = 'Do not use the command line instead.'
/** The command a person answers with where the host has no window of its own (`managed-assistants.ts`). */
export const ASSISTANTS_COMMAND = 'harnessdesk-host assistants'
const NO_WINDOW = `This HarnessDesk has no window to ask in. Ask the person to allow this assistant themselves, in a terminal on that computer, with: ${ASSISTANTS_COMMAND}. Do not run it for them. Then call again.`
const NEWER_FILE = 'A newer HarnessDesk wrote the list of allowed assistants, and this one cannot read it, so it lets none in. The person can update HarnessDesk.'
const NOTHING: AssistantMay = { look: false, start: false, settings: false }
const EVERYTHING: AssistantMay = { look: true, start: true, settings: true }
const refusal = (wireCode: string, message: string): Error => Object.assign(new Error(message), { wireCode })
const inOrder = (permissions: Iterable<AssistantPermission>): AssistantPermission[] => {
  const held = new Set(permissions)
  return ASSISTANT_PERMISSIONS.filter(one => held.has(one))
}
const folderKey = (folder: WorkspaceFolderBinding): string => JSON.stringify([folder.path, workspaceFolderIdentityKey(folder.identity) ?? null])
const mayOf = (assistant: AssistantMay): AssistantMay => ({ look: assistant.look, start: assistant.start, settings: assistant.settings })

export type AssistantEvent = 'asked' | 'allowed' | 'refused' | 'changed' | 'removed'

export interface AssistantsOptions {
  readonly path: string
  readonly now?: () => number
  /** A scripted desk's switch: every assistant may do everything, and nobody is asked. It does nothing with `noWindow`. */
  readonly everyone?: () => boolean
  /** A host that runs with no window of its own: the person answers in a terminal, so no call is held open for them. */
  readonly noWindow?: boolean
  /** What the person decided, for the desk's own record. */
  readonly record?: (event: AssistantEvent, name: string, may: AssistantMay | null, where: AssistantWhere) => void
}

export type AssistantAnswer = { readonly allow: false } | { readonly allow: true; readonly start: boolean; readonly settings: boolean }

interface Waiting {
  readonly ask: AssistantAsk
  readonly expiry: ReturnType<typeof setTimeout>
  /** The calls held open until the person answers. */
  readonly calls: Set<(answered: boolean) => void>
}

export class Assistants {
  readonly #options: AssistantsOptions
  readonly #now: () => number
  readonly #listeners = new Set<(state: AssistantsState) => void>()
  readonly #account: AccountAssistants
  /** By name: one page for a name, however many calls it makes. */
  readonly #waiting = new Map<string, Waiting>()
  #assistants: readonly Assistant[] = []
  /** The page an assistant asked the window to open: the newest one, until a window has opened it, or the folder question, until it is answered. */
  #page: { readonly asked: AssistantPage; readonly expiry: ReturnType<typeof setTimeout>; /** Everyone that asked for it, and whether they asked to go to the folder; `null` is the command line. */ readonly by: Map<string | null, boolean> } | null = null
  /** The folders the person has answered about, so opening HarnessDesk from one does not ask again. Kept while this desk is open. */
  readonly #answered = new Set<string>()
  #loaded: Promise<void> | null = null
  /** What the file held that this desk could not read: kept beside it before the first write, or, from a newer desk, never written over. */
  #unread: 'damaged' | 'newer' | null = null
  /** Every change goes through one chain, so two answers never start from the same record. */
  #chain: Promise<unknown> = Promise.resolve()

  constructor(options: AssistantsOptions) {
    this.#options = options
    this.#now = options.now ?? Date.now
    this.#account = new AccountAssistants((event, name, may) => options.record?.(event, name, may, 'account'))
  }

  onChange(listener: (state: AssistantsState) => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  /** Where the person answers, as an assistant is told it. */
  get answersIn(): string {
    return this.#options.noWindow ? `on that computer, in a terminal, with: ${ASSISTANTS_COMMAND}` : 'in HarnessDesk'
  }

  /** Where the person changes an answer. With no window they remove the assistant, and it asks again. */
  get changedIn(): string {
    return this.#options.noWindow ? `on that computer, in a terminal, with: ${ASSISTANTS_COMMAND} remove` : 'in HarnessDesk, in Settings › Permissions › Assistants'
  }

  /** Whether this desk can bring up a page: one with no window cannot, so nothing may promise it. */
  get noWindow(): boolean { return this.#options.noWindow === true }

  async state(): Promise<AssistantsState> {
    await this.#load()
    return this.#view()
  }

  /** The link to the person's phones, where assistants connected through the account are: up, moved, or gone. */
  follow(link: AccountLink | null): void {
    // The link can come up before the file was read, and a window told then would lose every assistant the file holds.
    if (this.#account.follow(link)) void this.#load().then(() => this.#changed(), () => {})
  }

  /** What a name may do right now, on this computer. Read after `admit`, and again for every request, so a change applies at once. */
  may(stated: string): AssistantMay {
    if (this.#everyone()) return EVERYTHING
    const held = this.#held(assistantName(stated))
    return held ? mayOf(held) : NOTHING
  }

  /**
   * Lets a connection in once the person lets it read, asking them first when
   * it needs something they have not been asked about. What they answered no to
   * is not asked again: the connection is let in without it, and the request
   * that needs it is refused. Without `ask` nobody is asked: a client that
   * reconnects by itself finds what it already has.
   */
  async admit(stated: string, ask?: AssistantHelloAsk): Promise<AssistantMay> {
    await this.#load()
    if (this.#everyone()) return EVERYTHING
    const name = assistantName(stated)
    // Read and asked in the one chain every answer goes through, so a page never shows what an earlier answer has just changed.
    const asked = await this.#next(async () => {
      if (this.#unread === 'newer') throw refusal('assistantNotAllowed', NEWER_FILE)
      const held = this.#held(name)
      if (held && !held.look) throw this.#notAllowed()
      if (!held && !ask) throw refusal('assistantNotAllowed', `The person has not been asked about this assistant yet. Call connect to ask them. ${NOT_THE_COMMAND_LINE}`)
      // Once answered, a permission is the person's to change in Settings, never an assistant's to ask for again.
      const needs = inOrder(['look', ...ask?.needs ?? []])
      const unasked = needs.filter(one => !held?.[one] && !held?.asked.includes(one))
      return ask && unasked.length > 0 ? this.#ask(name, needs, held, this.#options.noWindow ? 0 : ask.waitMs) : null
    })
    if (asked && !await asked.answered) {
      if (this.#options.noWindow) throw refusal('assistantNoWindow', NO_WINDOW)
      throw refusal('assistantWaiting', `HarnessDesk is asking the person whether to allow this. Ask them to answer in HarnessDesk, then call again. ${NOT_THE_COMMAND_LINE}`)
    }
    const may = this.may(name)
    if (!may.look) throw this.#notAllowed()
    this.#touch(name)
    return may
  }

  /** The person's answer to a page. */
  answer(id: string, answer: AssistantAnswer): Promise<AssistantsState> {
    return this.#transact(async () => {
      if (this.#account.asks(id)) return this.#account.answer(id, answer)
      const found = [...this.#waiting].find(([, one]) => one.ask.id === id)
      if (!found) throw refusal('assistantAskGone', 'This request is no longer waiting. Ask the assistant to try again.')
      const [name, { ask }] = found
      const held = this.#held(name)
      const may: AssistantMay = answer.allow ? { look: true, start: answer.start, settings: answer.settings } : held ? mayOf(held) : NOTHING
      await this.#save({
        ...this.#recordOf(name, held), ...may,
        asked: inOrder([...held?.asked ?? [], ...ask.needs, ...ASSISTANT_PERMISSIONS.filter(one => may[one])]),
        decidedAt: this.#now(),
      })
      this.#options.record?.(answer.allow ? 'allowed' : 'refused', name, may, 'this-computer')
      this.#close(name, true)
    })
  }

  /**
   * A choice changed in Settings. Without Read an assistant may do nothing, so
   * anything else needs Read allowed first, by name: a page left open since
   * before Read was taken away never brings it back.
   */
  update(id: string, permission: AssistantPermission, allowed: boolean): Promise<AssistantsState> {
    return this.#transact(async () => {
      if (this.#account.holds(id)) return this.#account.update(id, permission, allowed)
      const held = this.#byId(id)
      if (allowed && permission !== 'look' && !held.look) throw refusal('refused', `“${held.name}” may no longer read. Allow Read first.`)
      const may: AssistantMay = permission === 'look' && !allowed ? NOTHING : { ...mayOf(held), [permission]: allowed }
      await this.#save({ ...held, ...may, asked: inOrder([...held.asked, permission]), decidedAt: this.#now() })
      this.#options.record?.('changed', held.name, may, 'this-computer')
      // A page still up shows what stood before this. Answering it would put that back.
      this.#close(held.name, true)
      if (!may.look) this.#withdraw(held.name)
    })
  }

  remove(id: string): Promise<AssistantsState> {
    return this.#transact(async () => {
      if (this.#account.holds(id)) return this.#account.remove(id)
      const held = this.#byId(id)
      await this.#write(this.#assistants.filter(one => one !== held))
      this.#options.record?.('removed', held.name, null, 'this-computer')
      this.#close(held.name, false)
      this.#withdraw(held.name)
    })
  }

  /**
   * Asks the window for one of its own pages. With no window open the app
   * opens one, which finds it here. A host that never has one can still ask
   * about a folder, in the terminal, but has nowhere to sign in or install.
   * Asking about a folder is a question, and nothing takes its place before
   * the person has answered it or it has lapsed. `by` is the assistant asking:
   * once the person has taken Read from it, nothing it asked for is still up.
   */
  show(page: AssistantPageRequest, by?: string): void {
    const who = by === undefined ? null : assistantName(by)
    if (this.#options.noWindow && page.page !== 'addProject') {
      throw refusal('assistantNoWindow', page.page === 'signIn'
        ? 'This HarnessDesk has no window to sign in with. The person signs that agent in on that computer.'
        : page.page === 'project' ? 'This HarnessDesk has no window to show it in.'
        : 'This HarnessDesk has no window to install a plugin in. The person does that on that computer.')
    }
    const open = this.#page?.asked
    if (open?.page === 'addProject') {
      if (page.page === 'addProject' && folderKey(page.folder) === folderKey(open.folder)) {
        // The same question. Opening HarnessDesk on the folder adds only that the window goes there after a yes.
        this.#page!.by.set(who, page.show === true || this.#page!.by.get(who) === true)
        this.#settleShow()
        return
      }
      throw refusal('assistantsBusy', this.busyAsking)
    }
    const same = this.#page && open && isDeepStrictEqual({ ...open, id: '' }, { ...page, id: '' }) ? this.#page.by : []
    if (this.#page) clearTimeout(this.#page.expiry)
    const asked: AssistantPage = { ...page, id: randomUUID() }
    const expiry = setTimeout(() => { this.#takeDown(asked.id) }, ASSISTANT_ASK_MS)
    expiry.unref()
    this.#page = { asked, expiry, by: new Map([...same, [who, page.page === 'addProject' && page.show === true]]) }
    this.#changed()
  }

  /** A window has opened the page, or the person has answered about the folder, so the next one to connect does not open it again. */
  async shown(id: string): Promise<AssistantsState> {
    const page = this.#page?.asked
    if (page?.id === id && page.page === 'addProject') this.#answered.add(folderKey(page.folder))
    this.#takeDown(id)
    return this.state()
  }

  /**
   * Where a folder stands with the person: they are being asked whether to add it, or about another one first, or they
   * have answered about it since this desk opened. A folder that cannot be asked about is `null`.
   */
  folderStands(folder: WorkspaceFolderBinding | null): 'asking' | 'busy' | 'answered' | null {
    const open = this.#page?.asked
    if (open?.page === 'addProject') return folder && folderKey(folder) === folderKey(open.folder) ? 'asking' : 'busy'
    return folder && this.#answered.has(folderKey(folder)) ? 'answered' : null
  }

  /** What an assistant is told once the person is asked about the folder it opened HarnessDesk on. */
  get askingToAdd(): string {
    return `HarnessDesk is asking the person whether to add this folder as a project. Ask them to answer ${this.answersIn}${this.#options.noWindow ? '' : '. It goes to the project once they add it.'}`
  }

  /** What it is told while the person is asked about another folder. */
  get busyAsking(): string {
    return `HarnessDesk is already asking the person about a folder. Ask them to answer ${this.answersIn}, then call again.`
  }

  /** The desk is closing: the pages go with it, and a call still waiting is told to come back. Resolves once what was answered is saved. */
  async dispose(): Promise<void> {
    for (const name of [...this.#waiting.keys()]) this.#close(name, false)
    if (this.#page) clearTimeout(this.#page.expiry)
    this.#page = null
    this.#listeners.clear()
    await this.#chain
  }

  /** What an assistant asked for goes with it, unless another one that still may has asked for the same. */
  #withdraw(name: string): void {
    if (!this.#page?.by.delete(name)) return
    if (this.#page.by.size === 0) this.#takeDown(this.#page.asked.id)
    else this.#settleShow()
  }

  /** The window goes to an added folder while someone who still may has asked it to. */
  #settleShow(): void {
    const page = this.#page
    if (page?.asked.page !== 'addProject') return
    const { show: before = false, ...asked } = page.asked, show = [...page.by.values()].includes(true)
    if (show === before) return
    this.#page = { ...page, asked: show ? { ...asked, show } : asked }
    this.#changed()
  }

  #takeDown(id: string): void {
    if (this.#page?.asked.id !== id) return
    clearTimeout(this.#page.expiry)
    this.#page = null
    this.#changed()
  }

  #notAllowed(): Error {
    return refusal('assistantNotAllowed', `The person does not let this assistant use HarnessDesk. They can change that ${this.changedIn}. ${NOT_THE_COMMAND_LINE}`)
  }

  /** Never with no window: the switch arrives there with a shell's own settings, and nothing on screen would say that it is on. */
  #everyone(): boolean {
    if (this.#options.noWindow) return false
    return this.#options.everyone ? this.#options.everyone() : process.env['HARNESSDESK_ASSISTANTS'] === '1'
  }

  #held(name: string): Assistant | null {
    return this.#assistants.find(one => one.name === name) ?? null
  }

  #byId(id: string): Assistant {
    const found = this.#assistants.find(one => one.id === id)
    if (!found) throw refusal('assistantGone', 'This assistant is no longer in the list.')
    return found
  }

  #recordOf(name: string, held: Assistant | null): Assistant {
    return held ?? { id: randomUUID(), name, where: 'this-computer', account: null, ...NOTHING, asked: [], decidedAt: this.#now(), lastUsedAt: null }
  }

  /** Puts the page up, or joins the one that name already has, and waits for as long as the call can. */
  #ask(name: string, needs: readonly AssistantPermission[], held: Assistant | null, waitMs: number): { readonly answered: Promise<boolean> } {
    let waiting = this.#waiting.get(name)
    if (!waiting && this.#waiting.size >= ASSISTANT_ASKS_MAX) {
      throw refusal('assistantsBusy', 'HarnessDesk is already asking the person about other assistants. Ask them to answer in HarnessDesk, then call again.')
    }
    const wider = waiting ? inOrder([...waiting.ask.needs, ...needs]) : inOrder(needs)
    if (!waiting || wider.length > waiting.ask.needs.length) {
      // A page that now asks for more is a new page: an answer to the narrower one must not decide what it never showed.
      const before = waiting
      if (before) clearTimeout(before.expiry)
      const expiry = setTimeout(() => { this.#close(name, false); this.#changed() }, ASSISTANT_ASK_MS)
      expiry.unref()
      waiting = {
        ask: { id: randomUUID(), name, where: 'this-computer', needs: wider, may: held?.look ? mayOf(held) : null, askedAt: this.#now() },
        expiry, calls: before?.calls ?? new Set(),
      }
      this.#waiting.set(name, waiting)
      if (!before) this.#options.record?.('asked', name, null, 'this-computer')
      this.#changed()
    }
    const { calls } = waiting
    return {
      answered: new Promise(resolve => {
        const done = (answered: boolean) => { clearTimeout(timer); calls.delete(done); resolve(answered) }
        const timer = setTimeout(() => done(false), waitMs)
        calls.add(done)
      }),
    }
  }

  #close(name: string, answered: boolean): void {
    const waiting = this.#waiting.get(name)
    if (!waiting) return
    this.#waiting.delete(name)
    clearTimeout(waiting.expiry)
    for (const done of [...waiting.calls]) done(answered)
  }

  #touch(name: string): void {
    const held = this.#held(name)
    const now = this.#now()
    if (!held || (held.lastUsedAt !== null && now - held.lastUsedAt < TOUCH_MS)) return
    // When it was used is worth showing, never worth failing a call for.
    void this.#transact(async () => {
      const current = this.#held(name)
      if (current) await this.#save({ ...current, lastUsedAt: now })
    }).catch(() => {})
  }

  #view(): AssistantsState {
    const { assistants, asking } = this.#account.view
    return { assistants: [...this.#assistants, ...assistants], asking: [...[...this.#waiting.values()].map(one => one.ask), ...asking].sort((a, b) => a.askedAt - b.askedAt), page: this.#page?.asked ?? null, everyone: this.#everyone() }
  }

  #changed(): void {
    const state = this.#view()
    for (const listener of [...this.#listeners]) listener(state)
  }

  #transact(change: () => Promise<void>): Promise<AssistantsState> {
    return this.#next(async () => {
      await this.#load()
      await change()
      this.#changed()
      return this.#view()
    })
  }

  #next<T>(step: () => Promise<T>): Promise<T> {
    const run = this.#chain.then(step)
    this.#chain = run.catch(() => {})
    return run
  }

  async #save(next: Assistant): Promise<void> {
    // Kept in the order they were first answered, so a row does not move under the pointer.
    const known = this.#assistants.some(one => one.id === next.id)
    const kept = known ? this.#assistants.map(one => one.id === next.id ? next : one) : [...this.#assistants, next]
    if (kept.length > ASSISTANTS_MAX) {
      const worth = (one: Assistant): number => (one.look ? Number.MAX_SAFE_INTEGER / 2 : 0) + (one.lastUsedAt ?? one.decidedAt)
      const least = kept.filter(one => one.id !== next.id).reduce((worst, one) => worth(one) < worth(worst) ? one : worst)
      await this.#write(kept.filter(one => one !== least))
      this.#close(least.name, false)
      this.#withdraw(least.name)
      return
    }
    await this.#write(kept)
  }

  #load(): Promise<void> {
    return this.#loaded ??= (async () => {
      let text: string
      try { text = await readFile(this.#options.path, 'utf8') }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        this.#loaded = null
        throw error
      }
      const { assistants, unread } = readAssistants(text)
      this.#assistants = assistants
      this.#unread = unread
    })()
  }

  async #write(assistants: readonly Assistant[]): Promise<void> {
    if (this.#unread === 'newer') throw refusal('assistantNotAllowed', NEWER_FILE)
    if (this.#unread === 'damaged') {
      await rename(this.#options.path, `${this.#options.path}.corrupt-${this.#now()}`)
      this.#unread = null
    }
    const temporary = `${this.#options.path}.${randomUUID()}.tmp`
    try {
      const handle = await open(temporary, 'wx', 0o600)
      try {
        await handle.writeFile(JSON.stringify({ version: 1, assistants }))
        await handle.sync()
      } finally { await handle.close() }
      await rename(temporary, this.#options.path)
    } finally {
      await rm(temporary, { force: true })
    }
    this.#assistants = assistants
  }
}

/**
 * A file, or a record in it, that this desk cannot read allows nothing: the
 * assistant asks again. What could not be read is said, so it is not lost to
 * the next write.
 */
export const readAssistants = (text: string): { readonly assistants: readonly Assistant[]; readonly unread: 'damaged' | 'newer' | null } => {
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return { assistants: [], unread: 'damaged' } }
  const file = raw as { version?: unknown; assistants?: unknown } | null
  if (typeof file === 'object' && file !== null && Number.isSafeInteger(file.version) && (file.version as number) > 1) return { assistants: [], unread: 'newer' }
  if (typeof file !== 'object' || file === null || file.version !== 1 || !Array.isArray(file.assistants)) return { assistants: [], unread: 'damaged' }
  const seen = new Set<string>()
  const assistants: Assistant[] = []
  for (const value of file.assistants as unknown[]) {
    const one = readAssistant(value)
    if (!one || seen.has(one.name) || seen.has(one.id) || assistants.length === ASSISTANTS_MAX) continue
    seen.add(one.name); seen.add(one.id)
    assistants.push(one)
  }
  return { assistants, unread: assistants.length === file.assistants.length ? null : 'damaged' }
}

const readAssistant = (value: unknown): Assistant | null => {
  const one = value as Partial<Assistant> | null
  if (typeof one !== 'object' || one === null) return null
  const instant = (at: unknown): at is number => Number.isSafeInteger(at) && (at as number) >= 0
  const { id, name, look, start, settings, asked, decidedAt, lastUsedAt } = one
  if (typeof id !== 'string' || !id || typeof name !== 'string' || assistantName(name) !== name) return null
  // This file holds assistants on this computer. One written here as an account's is no grant: that is its device's record.
  if (one.where !== 'this-computer' || one.account !== null) return null
  if (typeof look !== 'boolean' || typeof start !== 'boolean' || typeof settings !== 'boolean' || (!look && (start || settings))) return null
  if (!Array.isArray(asked) || !asked.every(permission => ASSISTANT_PERMISSIONS.includes(permission))) return null
  if (!instant(decidedAt) || !(lastUsedAt === null || instant(lastUsedAt))) return null
  return { id, name, where: 'this-computer', account: null, look, start, settings, asked: inOrder(asked), decidedAt, lastUsedAt }
}
