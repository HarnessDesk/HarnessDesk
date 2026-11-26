import { randomUUID } from 'node:crypto'
import { open, readFile, rename, rm } from 'node:fs/promises'

import {
  BROWSER_ACCESS_KINDS,
  BROWSER_ALLOW_ALWAYS,
  BROWSER_ALLOW_CONVERSATION,
  BROWSER_ALLOW_TURN,
  BROWSER_CANCELLED,
  BROWSER_REFUSE,
  BROWSER_RETURNED,
  browserSiteFromInput,
  browserSiteOf,
  type BrowserAccessKind,
  type BrowserSite,
  type BrowserSiteRule,
  type BrowserSitesChange,
  type BrowserSitesView,
  type ApprovalOption,
} from '@harnessdesk/protocol'

/**
 * Which sites an agent's browser tools may act on, as the person answered.
 *
 * The first time a conversation's browser call acts on a site, the person is
 * asked once. The answer lasts as long as they said: this turn, this
 * conversation, or always (a rule kept on disk). A refusal lasts the rest of
 * the turn, so an agent that is told no is not asked about again until the
 * person speaks. Local sites and files are allowed without asking, unless the
 * person turned that off. Downloads, file uploads and full developer access
 * are asked apart, because each reaches further than using a page.
 *
 * The browser handed to the person lives here too: while it is with them,
 * every other browser call of that conversation is refused, and the end of
 * the turn hands it back as cancelled.
 *
 * The gate belongs to the host, not to an agent: it is HarnessDesk's policy
 * for HarnessDesk's own tools, and no setting of the agent's is touched.
 * `docs/browser-control.md`.
 */

export interface BrowserCaller {
  readonly runtime: string
  readonly sessionId: string
}

/** What the person is asked. */
export type BrowserQuestion =
  | { readonly kind: BrowserAccessKind; readonly site: BrowserSite }
  | { readonly kind: 'handoff'; readonly reason: string }

/**
 * Puts a question to the person for a conversation. Resolves to the option
 * id they chose, or null when nobody answered: the wait ran out, the signal
 * was aborted, or the conversation closed.
 */
export type BrowserAsker = (caller: BrowserCaller, question: BrowserQuestion, signal: AbortSignal, waitMs: number) => Promise<string | null>

export interface BrowserAccessOptions {
  /** Where the standing rules are kept. */
  readonly path: string
  readonly ask: BrowserAsker
  /**
   * How long one tool call of this conversation's agent may be held open, in
   * milliseconds, when its own client gives up sooner than the person might
   * answer. Undefined is no limit of the client's.
   */
  readonly callCeilingMs?: (caller: BrowserCaller) => number | undefined
  /** How long a question about a site waits for the person. */
  readonly askWaitMs?: number
  /** How long the browser stays with the person before the hand-off lapses. */
  readonly handoffWaitMs?: number
  readonly now?: () => number
}

/** A refusal the agent reads as its tool result. */
export class BrowserRefusal extends Error {
  override readonly name = 'BrowserRefusal'
}

interface StoredRules {
  readonly version: 1
  readonly allowLocal: boolean
  readonly rules: readonly BrowserSiteRule[]
}

interface Pending<T> {
  readonly promise: Promise<T>
  readonly controller: AbortController
}

interface Conversation {
  /** Grants and refusals that end with the turn, by grant key. */
  readonly turn: Map<string, 'allow' | 'refuse'>
  /** Grants that last the conversation, by grant key. */
  readonly allowed: Set<string>
  /** Questions on their way to the person, by grant key: a second call waits on the first's answer. */
  readonly asking: Map<string, Pending<string | null>>
  /** The browser with the person, while it is. */
  handoff: (Pending<string | null> & { readonly reason: string }) | null
  /** When an agent's browser call of this conversation last acted, for downloads. */
  lastActed: number
}

const SITE_ASK_WAIT_MS = 10 * 60_000
const HANDOFF_WAIT_MS = 30 * 60_000
/** A download this soon after an agent's call is taken to be the agent's. */
const DOWNLOAD_WINDOW_MS = 15_000
const RULES_CAP = 500

const grantKey = (kind: BrowserAccessKind, site: string): string => `${kind}\n${site}`
const conversationKey = (caller: BrowserCaller): string => `${caller.runtime}\n${caller.sessionId}`

/** What a kind of access on a site reads as, in a refusal. */
const accessWords = (kind: BrowserAccessKind, site: BrowserSite): string => {
  switch (kind) {
    case 'site':
      return site.label
    case 'download':
      return `downloads from ${site.label}`
    case 'upload':
      return `file uploads to ${site.label}`
    case 'devtools':
      return `full developer access on ${site.label}`
  }
}

const ASK_IN_CHAT = 'If the task needs it, ask them in chat; do not look for another way in.'

const SITE_OPTIONS: readonly ApprovalOption[] = [
  { id: BROWSER_ALLOW_TURN, label: 'Allow once', intent: 'approve', once: true },
  { id: BROWSER_ALLOW_CONVERSATION, label: 'Allow in this conversation', intent: 'approveAlways' },
  { id: BROWSER_ALLOW_ALWAYS, label: 'Always allow this site', intent: 'approveAlways', grant: 'permanent' },
  { id: BROWSER_REFUSE, label: "Don't allow", intent: 'deny' },
]

const HANDOFF_OPTIONS: readonly ApprovalOption[] = [
  { id: BROWSER_RETURNED, label: 'Return control', intent: 'approve' },
  { id: BROWSER_CANCELLED, label: 'Cancel', intent: 'cancel' },
]

/**
 * How a browser question reads to the person: the question itself, the one
 * line under it, and the answers. `agent` is what the conversation's agent is
 * called; a hand-off's reason is the agent's own words, shown as untrusted text.
 */
export const browserQuestionWords = (
  agent: string,
  question: BrowserQuestion,
): { readonly summary: string; readonly reason: string; readonly options: readonly ApprovalOption[] } => {
  if (question.kind === 'handoff') return { summary: `${agent} needs you`, reason: question.reason, options: HANDOFF_OPTIONS }
  const { site } = question
  const files = site.key === 'file:'
  switch (question.kind) {
    case 'site':
      return {
        summary: files ? `Allow ${agent} to open files on this computer?` : `Allow ${agent} to use ${site.label}?`,
        reason: files ? 'It will be able to open and read files in the browser.' : 'It will be able to open, read and act in pages on this site.',
        options: SITE_OPTIONS,
      }
    case 'download':
      return { summary: `Allow ${agent} to download files from ${site.label}?`, reason: 'Files are saved to your Downloads folder.', options: SITE_OPTIONS }
    case 'upload':
      return { summary: `Allow ${agent} to upload files to ${site.label}?`, reason: 'It will be able to send files from this computer to the site.', options: SITE_OPTIONS }
    case 'devtools':
      return {
        summary: `Allow ${agent} full developer access on ${site.label}?`,
        reason: 'It will be able to run its own code in the page and read what the site keeps, including a signed-in session.',
        options: SITE_OPTIONS,
      }
  }
}

export class BrowserAccessGate {
  readonly #options: BrowserAccessOptions
  readonly #conversations = new Map<string, Conversation>()
  #stored: StoredRules | null = null
  /** Every read and change of the stored rules goes through one chain. */
  #chain: Promise<unknown> = Promise.resolve()

  constructor(options: BrowserAccessOptions) {
    this.#options = options
  }

  // ------------------------------------------------------------- settings

  view(): Promise<BrowserSitesView> {
    return this.#transact((state) => ({ next: null, value: viewOf(state) }))
  }

  change(change: BrowserSitesChange): Promise<BrowserSitesView> {
    return this.#transact((state) => {
      if ('allowLocal' in change) {
        const next = { ...state, allowLocal: change.allowLocal }
        return { next, value: viewOf(next) }
      }
      if ('add' in change) {
        const site = browserSiteFromInput(change.add.site)
        if (!site) throw Object.assign(new Error(`${change.add.site} is not a site.`), { wireCode: 'badRequest' })
        const next = withRule(state, { site: site.key, label: site.label, kind: change.add.kind, decision: change.add.decision, at: this.#now() })
        return { next, value: viewOf(next) }
      }
      const rules = state.rules.filter((rule) => !(rule.site === change.remove.site && rule.kind === change.remove.kind))
      if (rules.length === state.rules.length) return { next: null, value: viewOf(state) }
      const next = { ...state, rules }
      return { next, value: viewOf(next) }
    })
  }

  // ---------------------------------------------------------------- calls

  /**
   * Resolves when a conversation's agent may act on this address in this
   * way; rejects with a sentence it can read when it may not.
   */
  async admit(caller: BrowserCaller, kind: BrowserAccessKind, url: string, signal?: AbortSignal): Promise<void> {
    const conversation = this.#conversation(caller)
    if (conversation.handoff) {
      throw new BrowserRefusal(
        'The person has the browser right now. Wait for browser_handoff to return before using the browser again.',
      )
    }
    conversation.lastActed = this.#now()
    const site = browserSiteOf(url)
    if (!site) return
    const stored = await this.#read()
    const standing = ruleFor(stored, site.key, kind)
    if (standing === 'block') throw new BrowserRefusal(`The person does not allow ${accessWords(kind, site)}. ${ASK_IN_CHAT}`)
    if (site.local && stored.allowLocal) return
    if (standing === 'allow') return
    if (granted(conversation, kind, site.key)) return
    const key = grantKey(kind, site.key)
    if (conversation.turn.get(key) === 'refuse') throw new BrowserRefusal(`The person did not allow ${accessWords(kind, site)}. ${ASK_IN_CHAT}`)
    let pending = conversation.asking.get(key)
    if (!pending) {
      const controller = new AbortController()
      const asked = this.#options.ask(caller, { kind, site }, controller.signal, this.#options.askWaitMs ?? SITE_ASK_WAIT_MS)
      const settled: Pending<string | null> = {
        controller,
        promise: asked.then(
          async (answer) => {
            await this.#remember(conversation, caller, kind, site, answer)
            return answer
          },
          () => null,
        ),
      }
      pending = settled
      conversation.asking.set(key, settled)
      void settled.promise.finally(() => {
        if (conversation.asking.get(key) === settled) conversation.asking.delete(key)
      })
    }
    const answer = await this.#within(caller, pending, signal)
    if (answer === undefined) {
      throw new BrowserRefusal(
        `Still waiting for the person to say whether you may use ${accessWords(kind, site)}. Call the tool again to keep waiting.`,
      )
    }
    if (answer === BROWSER_ALLOW_TURN || answer === BROWSER_ALLOW_CONVERSATION || answer === BROWSER_ALLOW_ALWAYS) return
    if (answer === BROWSER_REFUSE) throw new BrowserRefusal(`The person did not allow ${accessWords(kind, site)}. ${ASK_IN_CHAT}`)
    throw new BrowserRefusal(
      pending.controller.signal.aborted
        ? `The turn ended before the person answered about ${accessWords(kind, site)}.`
        : `Nobody answered whether you may use ${accessWords(kind, site)}, so it was not used.`,
    )
  }

  /**
   * Gives the browser to the person. Resolves with what the agent is told
   * when they hand it back, or that they still have it when the agent's own
   * client would give up first; rejects when they cancel or the turn ends.
   * A second call while they have it waits on the same hand-off.
   */
  async handoff(caller: BrowserCaller, reason: string, signal?: AbortSignal): Promise<string> {
    const conversation = this.#conversation(caller)
    let pending = conversation.handoff
    if (!pending) {
      const controller = new AbortController()
      const settled = {
        reason,
        controller,
        promise: this.#options.ask(caller, { kind: 'handoff', reason }, controller.signal, this.#options.handoffWaitMs ?? HANDOFF_WAIT_MS).catch(() => null),
      }
      pending = settled
      conversation.handoff = settled
      void settled.promise.finally(() => {
        if (conversation.handoff === settled) conversation.handoff = null
      })
    }
    const answer = await this.#within(caller, pending, signal)
    if (answer === undefined) {
      return 'The person still has the browser. Call browser_handoff again to keep waiting, and use no other browser tool until it returns.'
    }
    if (answer === BROWSER_RETURNED) return 'The person returned control.'
    if (answer === BROWSER_CANCELLED) throw new BrowserRefusal('The person cancelled.')
    throw new BrowserRefusal(
      pending.controller.signal.aborted
        ? 'The turn ended before the person returned control.'
        : 'The person did not return control in time.',
    )
  }

  /**
   * A download in a conversation's browser: asked about only when that
   * conversation's agent acted in the last few seconds, because a download
   * the person starts in the pane is theirs. Null when nothing is asked;
   * otherwise whether it may go on.
   */
  download(caller: BrowserCaller, url: string): Promise<boolean> | null {
    const conversation = this.#conversations.get(conversationKey(caller))
    if (!conversation || conversation.handoff || this.#now() - conversation.lastActed > DOWNLOAD_WINDOW_MS) return null
    return this.admit(caller, 'download', url).then(() => true, () => false)
  }

  /**
   * The end of a turn, finished or stopped: questions still open are
   * withdrawn, the browser comes back from the person as cancelled, and what
   * was allowed or refused for the turn lapses.
   */
  endTurn(caller: BrowserCaller): void {
    const conversation = this.#conversations.get(conversationKey(caller))
    if (!conversation) return
    conversation.turn.clear()
    for (const pending of conversation.asking.values()) pending.controller.abort()
    conversation.handoff?.controller.abort()
    conversation.lastActed = 0
  }

  /** A conversation that closed: nothing it was allowed outlives it but the standing rules. */
  endConversation(caller: BrowserCaller): void {
    this.endTurn(caller)
    this.#conversations.delete(conversationKey(caller))
  }

  /** Whether the browser is with the person for this conversation. */
  handedOff(caller: BrowserCaller): boolean {
    return this.#conversations.get(conversationKey(caller))?.handoff != null
  }

  // ------------------------------------------------------------- private

  #now(): number {
    return (this.#options.now ?? Date.now)()
  }

  #conversation(caller: BrowserCaller): Conversation {
    const key = conversationKey(caller)
    let conversation = this.#conversations.get(key)
    if (!conversation) {
      conversation = { turn: new Map(), allowed: new Set(), asking: new Map(), handoff: null, lastActed: 0 }
      this.#conversations.set(key, conversation)
    }
    return conversation
  }

  /**
   * Waits on a question for as long as this caller's client holds a call
   * open: the answer, or undefined when the call has to go back first and
   * the question stays open for the next one. The caller's own signal ends
   * the wait, not the question.
   */
  async #within<T>(caller: BrowserCaller, pending: Pending<T>, signal?: AbortSignal): Promise<T | undefined> {
    const ceiling = this.#options.callCeilingMs?.(caller)
    if (ceiling === undefined && !signal) return pending.promise
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    try {
      return await Promise.race<T | undefined>([
        pending.promise,
        ...(ceiling === undefined ? [] : [new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ceiling) })]),
        ...(signal
          ? [new Promise<T | undefined>((_resolve, reject) => {
              onAbort = () => reject(new BrowserRefusal('The call ended before the person answered.'))
              if (signal.aborted) onAbort()
              else signal.addEventListener('abort', onAbort, { once: true })
            })]
          : []),
      ])
    } finally {
      if (timer) clearTimeout(timer)
      if (onAbort) signal?.removeEventListener('abort', onAbort)
    }
  }

  async #remember(conversation: Conversation, caller: BrowserCaller, kind: BrowserAccessKind, site: BrowserSite, answer: string | null): Promise<void> {
    const key = grantKey(kind, site.key)
    // A conversation that closed while the person was deciding keeps nothing.
    if (this.#conversations.get(conversationKey(caller)) !== conversation) return
    switch (answer) {
      case BROWSER_ALLOW_TURN:
        conversation.turn.set(key, 'allow')
        return
      case BROWSER_ALLOW_CONVERSATION:
        conversation.allowed.add(key)
        return
      case BROWSER_ALLOW_ALWAYS:
        conversation.allowed.add(key)
        await this.#transact((state) => ({
          next: withRule(state, { site: site.key, label: site.label, kind, decision: 'allow', at: this.#now() }),
          value: undefined,
        })).catch(() => {
          /* Kept for the conversation; the rule is asked again another time. */
        })
        return
      case BROWSER_REFUSE:
        conversation.turn.set(key, 'refuse')
        return
      default:
        return
    }
  }

  #read(): Promise<StoredRules> {
    return this.#transact((state) => ({ next: null, value: state }))
  }

  #transact<T>(change: (state: StoredRules) => { readonly next: StoredRules | null; readonly value: T }): Promise<T> {
    const run = this.#chain.then(async () => {
      const state = this.#stored ?? (await this.#load())
      this.#stored = state
      const { next, value } = change(state)
      if (next) {
        await this.#write(next)
        this.#stored = next
      }
      return value
    })
    this.#chain = run.catch(() => {})
    return run
  }

  async #load(): Promise<StoredRules> {
    const fresh: StoredRules = { version: 1, allowLocal: true, rules: [] }
    let text: string
    try {
      text = await readFile(this.#options.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fresh
      throw error
    }
    try {
      const raw = JSON.parse(text) as Partial<StoredRules>
      if (raw.version !== 1 || typeof raw.allowLocal !== 'boolean' || !Array.isArray(raw.rules)) return fresh
      const rules = raw.rules.filter(isRule).slice(0, RULES_CAP)
      return { version: 1, allowLocal: raw.allowLocal, rules }
    } catch {
      /* A file this desk cannot read holds no standing allow: it reads as the defaults. */
      return fresh
    }
  }

  async #write(state: StoredRules): Promise<void> {
    const temporary = `${this.#options.path}.${randomUUID()}.tmp`
    try {
      const handle = await open(temporary, 'wx', 0o600)
      try {
        await handle.writeFile(JSON.stringify(state))
        await handle.sync()
      } finally {
        await handle.close()
      }
      await rename(temporary, this.#options.path)
    } finally {
      await rm(temporary, { force: true })
    }
  }
}

const isRule = (value: unknown): value is BrowserSiteRule => {
  if (typeof value !== 'object' || value === null) return false
  const rule = value as Record<string, unknown>
  return (
    typeof rule['site'] === 'string' && rule['site'] !== '' && rule['site'].length <= 300 &&
    typeof rule['label'] === 'string' && rule['label'].length <= 300 &&
    BROWSER_ACCESS_KINDS.includes(rule['kind'] as BrowserAccessKind) &&
    (rule['decision'] === 'allow' || rule['decision'] === 'block') &&
    typeof rule['at'] === 'number' && Number.isFinite(rule['at'])
  )
}

/** One rule per site and kind: a new answer replaces the old, newest first. */
const withRule = (state: StoredRules, rule: BrowserSiteRule): StoredRules => ({
  ...state,
  rules: [rule, ...state.rules.filter((entry) => !(entry.site === rule.site && entry.kind === rule.kind))].slice(0, RULES_CAP),
})

const viewOf = (state: StoredRules): BrowserSitesView => ({
  allowLocal: state.allowLocal,
  rules: [...state.rules].sort((a, b) => b.at - a.at),
})

/**
 * What the standing rules say about one kind of access on a site. A blocked
 * site is blocked for every kind; full developer access allowed on a site
 * covers using it.
 */
const ruleFor = (state: StoredRules, site: string, kind: BrowserAccessKind): 'allow' | 'block' | null => {
  const rules = state.rules.filter((rule) => rule.site === site)
  if (rules.some((rule) => rule.decision === 'block' && (rule.kind === kind || rule.kind === 'site'))) return 'block'
  if (rules.some((rule) => rule.decision === 'allow' && (rule.kind === kind || (kind === 'site' && rule.kind === 'devtools')))) return 'allow'
  return null
}

/** Whether this conversation was already allowed this kind of access on the site. */
const granted = (conversation: Conversation, kind: BrowserAccessKind, site: string): boolean => {
  const covers = kind === 'site' ? [grantKey('site', site), grantKey('devtools', site)] : [grantKey(kind, site)]
  return covers.some((key) => conversation.allowed.has(key) || conversation.turn.get(key) === 'allow')
}
