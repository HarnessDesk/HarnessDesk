import type { PluginCallNow, PreparedSignIn } from '@harnessdesk/cordis-host'
import type { CredentialBroker } from './credentials.js'
import { BrowserSecrets } from './browser-secrets.js'
import { timeCode } from './time-code.js'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, open, readFile, rename, rm } from 'node:fs/promises'
import { basename, isAbsolute, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  askedByLine,
  BROWSER_ACCESS_KINDS,
  BROWSER_ALLOW_ALWAYS,
  BROWSER_ALLOW_CONVERSATION,
  BROWSER_ALLOW_TURN,
  BROWSER_CANCELLED,
  BROWSER_REFUSE,
  BROWSER_RETURNED,
  browserAddressRefusal,
  browserSiteFromInput,
  browserSiteOf,
  signInSite,
  type BrowserAccessKind,
  type BrowserCallKind,
  type BrowserPageSize,
  type BrowserSite,
  type BrowserSiteRule,
  type BrowserSitesChange,
  type BrowserSitesView,
  type ApprovalOption,
  type PermissionApproval,
  BROWSER_DECLINED,
} from '@harnessdesk/protocol'

/**
 * Which sites an agent's browser tools may act on, as the person answered.
 *
 * The first time a conversation's browser call acts on a site, the person is
 * asked once. The answer lasts as long as they said: this turn, this
 * conversation, or always (a rule kept on disk). A refusal lasts the rest of
 * the turn, so an agent that is told no is not asked about again until the
 * person speaks. Local sites are used without asking, unless the person turned
 * that off. Downloads, file uploads and developer access on a page are asked
 * apart, because each reaches further than using a page, and none of them is
 * allowed on a page that reaches no site. Full developer access to the whole
 * browser is asked apart again, for the conversation at most, and never kept.
 *
 * A call one plugin makes to another's tool is asked about as its own: the
 * card names both plugins, what was allowed before does not answer it, and
 * its yes lasts for that call. What the person refused still holds for it.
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
  /** Set while one plugin's tool runs for another: that call, which no earlier yes covers. */
  readonly behind?: PluginCallNow
}

/** A question about one kind of access on one site. */
export interface BrowserSiteQuestion {
  readonly signedIn?: boolean
  readonly kind: BrowserAccessKind
  readonly site: BrowserSite
  /**
   * The address the call that asks acts on, for the card only: the grant is
   * the site's, but a person deciding reads the page or the file they are
   * letting it reach, not just its host (blind test S22).
   */
  readonly address?: string
}

/**
 * Full developer access to the whole browser, with the protocol method the
 * call that asks would send and the address it opens or acts on. Neither
 * decides the grant, which is the browser's; both name what is being let in
 * (blind test K13).
 */
export interface BrowserWholeQuestion {
  readonly signedIn?: boolean
  readonly kind: 'browser'
  readonly address?: string
  readonly method?: string
  readonly expression?: string
  readonly viewport?: BrowserPageSize
}

/**
 * The most of a page script the card shows. The question is recorded in the audit log and sent to paired phones, so
 * an agent's whole script never travels with it: a person reads the start, and a longer one says it was cut.
 */
export const EXPRESSION_SHOWN = 4000
export const shownExpression = (expression: string): string =>
  expression.length <= EXPRESSION_SHOWN ? expression : `${expression.slice(0, EXPRESSION_SHOWN)}… (${expression.length - EXPRESSION_SHOWN} more characters not shown)`

/** What the person is asked. */
export type BrowserQuestion =
  | { readonly kind: 'signIn'; readonly site: BrowserSite; readonly username: string }
  | BrowserSiteQuestion
  | BrowserWholeQuestion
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
  readonly credentials?: CredentialBroker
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
  /**
   * Whether a turn of this conversation is running. A download is asked
   * about only then: one that starts while the agent is not working is the
   * person's own.
   */
  readonly turnRunning?: (caller: BrowserCaller) => boolean
  /** Where a rules file that could not be read is reported. */
  readonly log?: (message: string, details: Readonly<Record<string, unknown>>) => void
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
  /** Set when an unreadable file was set aside, until the person dismisses it. */
  readonly reset?: { readonly at: number; readonly file: string }
}

interface Pending<T> {
  readonly promise: Promise<T>
  readonly controller: AbortController
}

/** What the person allowed for one call a plugin makes to another, and what they are being asked for it. Gone with the call. */
interface CallGrants {
  readonly allowed: Set<string>
  readonly asking: Map<string, Pending<string | null>>
}

interface Conversation {
  readonly secrets: BrowserSecrets
  readonly signedIn: Set<string>
  /**
   * Sites whose pages the agent ran its own code in (the empty key for the whole
   * browser). Code can outlive the grant that let it run, in a listener the
   * page still holds, so a sign-in there is refused for the conversation.
   */
  readonly ranCode: Set<string>
  signingIn: boolean
  actions: AbortController
  /** Grants and refusals that end with the turn, by grant key. */
  readonly turn: Map<string, 'allow' | 'refuse'>
  /** Grants that last the conversation, by grant key. */
  readonly allowed: Set<string>
  /** Questions on their way to the person, by grant key: a second call waits on the first's answer. */
  readonly asking: Map<string, Pending<string | null>>
  /** The calls between plugins using the browser now, each with its own grants. */
  readonly calls: Map<PluginCallNow, CallGrants>
  /** The last of them to end, for the download its click started: see `DOWNLOAD_FOLLOWS_MS`. */
  lastCall: { readonly behind: PluginCallNow; readonly endedAt: number } | null
  /**
   * Downloads those calls started. A file is on its way after the call that
   * asked for it is done, so its question lasts as an agent's does, until the
   * turn ends. Its answer is for the one file it names, and is kept for
   * nothing (`downloadKey`).
   */
  readonly downloads: CallGrants
  /** What was refused to one of those calls: refused to all of them until the turn ends. */
  readonly refusedCalls: Set<string>
  /** The browser with the person, while it is. */
  handoff: (Pending<string | null> & { readonly reason: string; readonly behind: PluginCallNow | undefined }) | null
  /**
   * Bumped by every withdrawal (a turn that ends or is stopped), with why. A
   * question still being prepared when it moves belongs to a turn that is
   * gone, so it is never put to the person.
   */
  epoch: number
  withdrawn: symbol | null
}

/** What can be asked about through `admit`: a kind on a site, or the whole browser. */
type AccessQuestion = BrowserSiteQuestion | BrowserWholeQuestion

const SITE_ASK_WAIT_MS = 10 * 60_000
/** The `asking`, `turn` and `allowed` key for one saved sign-in; no site grant key starts this way. */
const SIGN_IN_GRANT = 'signIn\n'
/** `ranCode` for the whole browser: no site key is empty. */
const ANY_SITE = ''
const askingFor = (conversation: Conversation): string[] =>
  [conversation, conversation.downloads, ...conversation.calls.values()].flatMap(({ asking }) => [...asking.keys()])
const signingIn = (conversation: Conversation): boolean =>
  conversation.signingIn || askingFor(conversation).some(key => key.startsWith(SIGN_IN_GRANT))
const HANDED_OVER = 'The person has the browser right now. Wait for browser_handoff to return before using the browser again.'
const HANDOFF_WAIT_MS = 30 * 60_000
/** How long after one plugin's call to another a download in that browser is still taken for that call's. */
const DOWNLOAD_FOLLOWS_MS = 10_000
/** How many of their downloads are asked about at once in one conversation. Each has its own question, and a page can start any number. */
const OPEN_DOWNLOADS = 5
const RULES_CAP = 500

/**
 * A file a page made — a `data:` download, or a `blob:` with no site behind
 * it — asked about as what it is. Its key is no site a rule can name.
 */
export const PAGE_MADE_FILE: BrowserSite = { key: 'data:', label: 'a file the page made', local: false }

const grantKey = (question: AccessQuestion): string =>
  question.kind === 'browser' ? 'browser\n' : `${question.kind}\n${question.site.key}`
let lastDownload = 0
/**
 * What an open question about a download one of those calls started is kept
 * under. Its yes is for that one file, so no two downloads share a question:
 * one address can answer with another file the second time.
 */
const downloadKey = (key: string): string => `${key}\nfile ${++lastDownload}`
const conversationKey = (caller: BrowserCaller): string => `${caller.runtime}\n${caller.sessionId}`

/** What a kind of access reads as, in a refusal. */
const accessWords = (question: AccessQuestion): string => {
  if (question.kind === 'browser') return "full developer access to this conversation's browser"
  const { site } = question
  switch (question.kind) {
    case 'site':
      return site.label
    case 'download':
      return site === PAGE_MADE_FILE ? 'downloading a file the page made' : `downloads from ${site.label}`
    case 'upload':
      return `file uploads to ${site.label}`
    case 'devtools':
      return `developer access on ${site.label}`
  }
}

const ASK_IN_CHAT = 'If the task needs it, ask them in chat; do not look for another way in.'

/** A page that reaches no site has nobody to answer for anything past using it. */
const NO_SITE = 'Open a site first: developer access, uploads and downloads need a site the person can answer for.'

/** The least a yes gives: what it is asked for, until the turn ends, so the turn's later calls of the kind go through on it. */
const FOR_THE_TURN: ApprovalOption = { id: BROWSER_ALLOW_TURN, label: 'Allow for this turn', intent: 'approve', lasts: 'turn' }
/** The same answer where one use takes it up: a sign-in, and what one plugin's call to another asks for. */
const ONCE: ApprovalOption = { id: BROWSER_ALLOW_TURN, label: 'Allow once', intent: 'approve', once: true }

/** The answers to a question a site can keep: "always" names what it keeps (blind test S22). */
const siteOptions = (site: BrowserSite): readonly ApprovalOption[] => [
  FOR_THE_TURN,
  { id: BROWSER_ALLOW_CONVERSATION, label: 'Allow in this conversation', intent: 'approveAlways' },
  { id: BROWSER_ALLOW_ALWAYS, label: site.key === 'file:' ? 'Always allow files on this computer' : `Always allow ${site.label}`, intent: 'approveAlways', grant: 'permanent' },
  { id: BROWSER_REFUSE, label: "Don't allow", intent: 'deny' },
]

/** No "always": the question has no site to keep the answer for. */
const CONVERSATION_OPTIONS: readonly ApprovalOption[] = [
  FOR_THE_TURN,
  { id: BROWSER_ALLOW_CONVERSATION, label: 'Allow in this conversation', intent: 'approveAlways' },
  { id: BROWSER_REFUSE, label: "Don't allow", intent: 'deny' },
]

/** The longest address a card shows whole; a longer one is cut, since a page can make one any length. */
const ADDRESS_SHOWN_MAX = 2_000

/**
 * A file the question names, by its path: relative to the conversation's
 * folder when it is inside it, since that is how the agent and the person
 * name it, and whole when it is not.
 */
const fileShown = (address: string, cwd: string | undefined): string | null => {
  let path: string
  try {
    path = fileURLToPath(address)
  } catch {
    return null
  }
  if (cwd) {
    const inside = relative(cwd, path)
    if (inside && !inside.startsWith('..') && !isAbsolute(inside)) return inside
  }
  return path
}

type ApprovalFact = NonNullable<PermissionApproval['facts']>[number]
const addressShown = (address: string): string =>
  address.length > ADDRESS_SHOWN_MAX ? `${address.slice(0, ADDRESS_SHOWN_MAX)}…` : address

/**
 * Name a file by its path and a web page by its address. Full browser access
 * shows the current site's path with a disclosure for the rest of the address.
 * A blob is named by the site that made it, which the question already says.
 */
const addressFacts = (address: string | undefined, cwd: string | undefined, label = 'Address'): ApprovalFact[] => {
  if (!address) return []
  if (address.startsWith('file:')) {
    const file = fileShown(address, cwd)
    return file ? [{ label: 'File', value: file }] : []
  }
  if (!/^https?:/i.test(address)) return []
  if (label !== 'Page') return [{ label, value: addressShown(address) }]
  const page = URL.parse(address)
  if (!page) return []
  page.username = ''
  page.password = ''
  const value = addressShown(page.origin + page.pathname)
  return [{ label, value, ...(page.href !== value ? { full: page.href } : {}) }]
}

const HANDOFF_OPTIONS: readonly ApprovalOption[] = [
  { id: BROWSER_RETURNED, label: 'Return control', intent: 'approve' },
  { id: BROWSER_CANCELLED, label: 'Cancel', intent: 'cancel' },
]

/**
 * How a browser question reads to the person: the question itself, the one
 * line under it, what it names (the page, the file, the protocol method) and
 * the answers. `agent` is what the conversation's agent is called; a
 * hand-off's reason is the agent's own words, shown as untrusted text. `cwd`
 * is the conversation's folder, which a file is named relative to. `behind`
 * is the call between two plugins it is asked for: the line names both first,
 * and the yes it offers is for that call.
 */
export const browserQuestionWords = (
  agent: string,
  question: BrowserQuestion,
  cwd?: string,
  behind?: Pick<PluginCallNow, 'caller' | 'called'>,
): BrowserQuestionWords => {
  const words = agentQuestionWords(agent, question, cwd)
  if (!behind) return words
  return {
    ...words,
    reason: `${askedByLine(behind.caller, behind.called)} ${words.reason}`,
    options: words.options.filter((option) => option.intent !== 'approveAlways').map((option) => option.id === BROWSER_ALLOW_TURN ? ONCE : option),
  }
}

interface BrowserQuestionWords {
  readonly summary: string
  readonly reason: string
  readonly facts: readonly ApprovalFact[]
  readonly options: readonly ApprovalOption[]
}

const agentQuestionWords = (agent: string, question: BrowserQuestion, cwd: string | undefined): BrowserQuestionWords => {
  if (question.kind === 'signIn') return {
    summary: `Sign in to ${question.site.label} as ${question.username}?`,
    reason: 'The browser fills the saved sign-in and submits the form. The site can read what is typed.',
    facts: [],
    options: [
      ONCE,
      { id: BROWSER_ALLOW_CONVERSATION, label: 'Allow for this conversation', intent: 'approveAlways' },
      { id: BROWSER_REFUSE, label: 'Deny', intent: 'deny' },
    ],
  }
  if (question.kind === 'handoff') return { summary: `${agent} needs you`, reason: question.reason, facts: [], options: HANDOFF_OPTIONS }
  if (question.kind === 'browser') {
    const viewport = question.method === 'Emulation.setDeviceMetricsOverride' ? question.viewport : undefined
    const call = viewport
      ? [{ label: 'Requested action', value: `Resize the page to ${viewport.width} × ${viewport.height} px` }]
      : question.method === 'Runtime.evaluate'
        ? [{ label: 'Requested action', value: 'Run JavaScript in the page' },
            ...(question.expression !== undefined ? [{ label: 'Expression', value: question.expression }] : [])]
        : question.method ? [{ label: 'Call', value: question.method }] : []
    return {
      summary: `Allow ${agent} full developer access to this conversation's browser?`,
      reason: question.signedIn
        ? 'A saved sign-in was used in this conversation. The agent could read what the page holds and change any open site.'
        : 'It can read and change every site open in it, including sign-ins.',
      facts: [
        ...addressFacts(question.address, cwd, 'Page'),
        ...call,
      ],
      options: CONVERSATION_OPTIONS,
    }
  }
  const { site } = question
  const files = site.key === 'file:'
  const facts = site === PAGE_MADE_FILE ? [] : addressFacts(question.address, cwd)
  switch (question.kind) {
    case 'site':
      return {
        summary: files ? `Allow ${agent} to open files on this computer?` : `Allow ${agent} to use ${site.label}?`,
        reason: files ? 'It will be able to open and read files in the browser, this one and any other.' : 'It will be able to open, read and act in pages on this site.',
        facts,
        options: siteOptions(site),
      }
    case 'download':
      return site === PAGE_MADE_FILE
        ? { summary: `Allow ${agent} to download a file the page made?`, reason: 'The file is saved to your Downloads folder.', facts, options: CONVERSATION_OPTIONS }
        : { summary: `Allow ${agent} to download files from ${site.label}?`, reason: 'Files are saved to your Downloads folder.', facts, options: siteOptions(site) }
    case 'upload':
      return { summary: `Allow ${agent} to upload files to ${site.label}?`, reason: 'It will be able to send files from this computer to the site.', facts, options: siteOptions(site) }
    case 'devtools':
      return {
        summary: `Allow ${agent} developer access on ${site.label}?`,
        reason: question.signedIn
          ? 'A saved sign-in was used on this site. The agent could run code here and read what the page holds.'
          : "It will be able to run its own code in this site's pages and read what they hold, including a signed-in session.",
        facts,
        options: siteOptions(site),
      }
  }
}

/** Why an open question was withdrawn: the turn ended, or it was stopped (by the person, a phone, the Lead or a Team). */
const ENDED = Symbol('turn ended')
const STOPPED = Symbol('turn stopped')
/** The call one plugin made to another is over. */
const CALL_OVER = Symbol('call over')
const CALL_GONE = 'This ran for another plugin, whose call is over.'
/** Nobody is asked for a call that is over: what one plugin's call left running would be asked about as the agent's. */
const CALL_ENDED = 'The call ended before the person was asked.'

const unanswered = (reason: unknown, question: AccessQuestion): BrowserRefusal => new BrowserRefusal(reason === STOPPED
  ? `The turn was stopped before the person answered about ${accessWords(question)}.`
  : reason === CALL_OVER ? `The call ended before the person answered about ${accessWords(question)}.`
  : `The turn ended before the person answered about ${accessWords(question)}.`)

export class BrowserAccessGate {
  readonly #options: BrowserAccessOptions
  readonly #conversations = new Map<string, Conversation>()
  #stored: StoredRules | null = null
  /** The copy already kept of a damaged file whose reset has not been written yet. */
  #aside: { readonly text: string; readonly at: number; readonly file: string } | null = null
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
      if ('dismissReset' in change) {
        if (!state.reset) return { next: null, value: viewOf(state) }
        const { reset: _reset, ...next } = state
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

  redactor(caller: BrowserCaller) {
    return this.#conversation(caller).secrets.redact
  }

  async signIn(caller: BrowserCaller, page: PreparedSignIn, username?: string, signal?: AbortSignal) {
    const site = signInSite(page.url)
    if (!site) throw new BrowserRefusal('Saved sign-ins require an HTTPS or local site.')
    const broker = this.#options.credentials
    if (!broker) throw new BrowserRefusal('Saved sign-ins are unavailable.')
    const conversation = this.#conversation(caller)
    const call = caller.behind ? this.#callOf(conversation, caller.behind) : null
    const action = AbortSignal.any([conversation.actions.signal, ...(caller.behind ? [caller.behind.over] : []), ...(signal ? [signal] : [])])
    const accounts = (await broker.signIns()).items.filter(item => item.site === site.key)
    if (!accounts.length) throw new BrowserRefusal(`No saved sign-in for ${site.label}. Ask the person to add one in Settings › Browser › Saved sign-ins, or use browser_handoff.`)
    const account = username === undefined && accounts.length === 1 ? accounts[0] : accounts.find(item => item.username === username)
    if (!account) throw new BrowserRefusal(`Choose a username for ${site.label}: ${accounts.map(item => item.username).join(', ')}.`)
    const dev = { kind: 'devtools', site } as const
    const whole = { kind: 'browser' } as const
    const check = () => {
      action.throwIfAborted()
      if (conversation.handoff) throw new BrowserRefusal(HANDED_OVER)
      const rules = this.#stored!
      if (ruleFor(rules, site.key, 'site') === 'block' || refused(conversation, call, grantKey({ kind: 'site', site }))) {
        throw new BrowserRefusal('The person blocked this site.')
      }
      if (conversation.ranCode.has(site.key) || conversation.ranCode.has(ANY_SITE)) {
        throw new BrowserRefusal(`Sign-in is refused in this conversation because this agent has run code in ${site.label}'s pages. Start a new conversation to sign in.`)
      }
      const standing = ruleFor(rules, site.key, 'devtools')
      // Whoever was allowed to run code there: the conversation, or a call one plugin is making to another.
      const mayRun = (question: AccessQuestion): boolean => granted(conversation, question) || [...conversation.calls.values()].some((one) => grantedTo(one, question))
      const asking = askingFor(conversation)
      if (mayRun(whole) || asking.includes(grantKey(whole)) ||
          asking.includes(grantKey(dev)) || (standing !== 'block' &&
          (mayRun(dev) || standing === 'allow' || (site.local && rules.allowLocal)))) {
        throw new BrowserRefusal(`Sign-in is refused while this agent can run code in ${site.label}'s pages. Check developer access in Settings › Browser › Sites or start a new conversation.`)
      }
    }
    await this.#read()
    check()
    const grant = SIGN_IN_GRANT + account.id
    if (refused(conversation, call, grant)) throw new BrowserRefusal('The person did not allow this sign-in.')
    // One plugin's call to another is always asked about, and its answer is kept for nothing else.
    const asks = (call ?? conversation).asking
    if (call || !conversation.allowed.has(grant) && conversation.turn.get(grant) !== 'allow') {
      // The question outlives one call: a client that gives up on a call
      // before the person answers calls again and finds the same card, and an
      // answer that arrives between calls is kept for the next one.
      let pending = asks.get(grant)
      if (!pending) {
        if (signingIn(conversation)) throw new BrowserRefusal('A sign-in is already in progress.')
        const controller = new AbortController()
        const asked = this.#options.ask(caller, { kind: 'signIn', site, username: account.username },
          AbortSignal.any([conversation.actions.signal, controller.signal]), this.#options.askWaitMs ?? SITE_ASK_WAIT_MS)
        const settled: Pending<string | null> = {
          controller,
          promise: asked.then((answer) => {
            if (!controller.signal.aborted && this.#conversations.get(conversationKey(caller)) === conversation) {
              if (call) { if (answer === BROWSER_REFUSE) conversation.refusedCalls.add(grant) }
              else if (answer === BROWSER_ALLOW_CONVERSATION) conversation.allowed.add(grant)
              else if (answer === BROWSER_ALLOW_TURN) conversation.turn.set(grant, 'allow')
              else if (answer === BROWSER_REFUSE) conversation.turn.set(grant, 'refuse')
            }
            return answer
          }, () => null),
        }
        asks.set(grant, settled)
        void settled.promise.finally(() => {
          if (asks.get(grant) === settled) asks.delete(grant)
        })
        pending = settled
      }
      const answer = await this.#within(caller, pending, signal)
      if (answer === undefined && call) throw new BrowserRefusal('Nobody answered in time, so nothing was signed in.')
      if (answer === undefined) {
        throw new BrowserRefusal(`Still waiting for the person to allow signing in to ${site.label}. Call browser_sign_in again to keep waiting.`)
      }
      if (answer !== BROWSER_ALLOW_CONVERSATION && answer !== BROWSER_ALLOW_TURN) throw new BrowserRefusal('The person did not allow this sign-in.')
    }
    check()
    if (conversation.signingIn) throw new BrowserRefusal('A sign-in is already in progress.')
    // Allow once is used up by the sign-in it allowed.
    if (!call && conversation.turn.get(grant) === 'allow') conversation.turn.delete(grant)
    conversation.signingIn = true
    try {
      const { password, seed } = await broker.resolveSignIn(account.id)
      check()
      const filled = await page.fill({
        username: account.username, password,
        ...(seed ? { code: () => timeCode(seed, this.#now()) } : {}),
        beforeInput: secret => {
          check()
          conversation.signedIn.add(site.key)
          if (secret) conversation.secrets.remember(secret)
        },
      })
      if (filled.length) await broker.usedSignIn(account.id)
      return { site: site.label, username: account.username, filled }
    } finally {
      conversation.signingIn = false
    }
  }

  // ---------------------------------------------------------------- calls

  /**
   * Resolves when a conversation's agent may act on this address in this
   * way; rejects with a sentence it can read when it may not. `browser` is
   * the whole browser: its address, and the `method` the call sends, only
   * name on the card what the person is letting in, and decide nothing.
   */
  async admit(caller: BrowserCaller, kind: BrowserCallKind, url: string, signal?: AbortSignal, details?: Pick<BrowserWholeQuestion, 'method' | 'expression' | 'viewport'>): Promise<void> {
    if (signal?.aborted) throw new BrowserRefusal(CALL_ENDED)
    const conversation = this.#conversation(caller)
    // Known from its first use of the browser, so a download it starts is asked about as its own.
    const call = caller.behind ? this.#callOf(conversation, caller.behind) : null
    if (conversation.handoff) throw new BrowserRefusal(HANDED_OVER)
    if (signingIn(conversation)) throw new BrowserRefusal('A sign-in is in progress. Wait for it to finish.')
    let question: AccessQuestion
    if (kind === 'browser') {
      const { method, expression, viewport } = details ?? {}
      question = { kind, ...(url ? { address: url } : {}), ...(method ? { method } : {}),
        ...(expression !== undefined ? { expression: shownExpression(expression) } : {}), ...(viewport ? { viewport } : {}) }
    } else {
      const refused = browserAddressRefusal(url)
      if (refused) throw new BrowserRefusal(refused)
      const site = browserSiteOf(url)
      if (!site) {
        // about:blank and data: pages are used freely; nothing past using them is.
        if (kind === 'site') return
        throw new BrowserRefusal(NO_SITE)
      }
      question = { kind, site, ...(url ? { address: url } : {}) }
    }
    const pending = await this.#ask(caller, conversation, question, call)
    if (pending) {
      const answer = await this.#within(caller, pending, signal)
      // Its question goes with it, so there is nothing to come back to.
      if (answer === undefined && call) throw new BrowserRefusal(`Nobody answered in time whether you may use ${accessWords(question)}, so it was not used.`)
      if (answer === undefined) {
        throw new BrowserRefusal(
          `Still waiting for the person to say whether you may use ${accessWords(question)}. Call the tool again to keep waiting.`,
        )
      }
      // A question withdrawn from the person settles nothing, whatever arrived.
      if (pending.controller.signal.aborted) throw unanswered(pending.controller.signal.reason, question)
      if (answer === BROWSER_REFUSE) throw new BrowserRefusal(`${BROWSER_DECLINED.now}${accessWords(question)}. ${ASK_IN_CHAT}`)
      if (answer === null || !allows(answer)) throw new BrowserRefusal(`Nobody answered whether you may use ${accessWords(question)}, so it was not used.`)
    }
    // The person may have taken the browser while this call waited, for the
    // rules or for an answer: a parallel call can hand it over meanwhile. An
    // answer still stands for later, but nothing acts while they have it.
    if (this.#conversations.get(conversationKey(caller))?.handoff) throw new BrowserRefusal(HANDED_OVER)
    if (question.kind === 'browser') conversation.ranCode.add(ANY_SITE)
    else if (question.kind === 'devtools') conversation.ranCode.add(question.site.key)
  }

  /**
   * Gives the browser to the person. Resolves with what the agent is told
   * when they hand it back, or that they still have it when the agent's own
   * client would give up first; rejects when they cancel or the turn ends.
   * A second call while they have it waits on the same hand-off.
   */
  async handoff(caller: BrowserCaller, reason: string, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw new BrowserRefusal(CALL_ENDED)
    const conversation = this.#conversation(caller)
    const { behind } = caller
    if (behind?.over.aborted) throw new BrowserRefusal(CALL_GONE)
    let pending = conversation.handoff
    // The card says who asked for it, so it is an answer to nobody else.
    if (pending && pending.behind !== behind) throw new BrowserRefusal(HANDED_OVER)
    if (!pending) {
      const controller = new AbortController()
      this.#interruptActions(conversation, 'The person took over the browser.')
      const settled = {
        reason,
        behind,
        controller,
        promise: this.#options.ask(caller, { kind: 'handoff', reason }, controller.signal, this.#options.handoffWaitMs ?? HANDOFF_WAIT_MS).catch(() => null),
      }
      pending = settled
      conversation.handoff = settled
      // One plugin's call to another takes its question with it, and the agent has its browser back.
      const withdraw = (): void => {
        if (conversation.handoff === settled) conversation.handoff = null
        controller.abort(CALL_OVER)
      }
      behind?.over.addEventListener('abort', withdraw, { once: true })
      void settled.promise.finally(() => {
        behind?.over.removeEventListener('abort', withdraw)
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
        ? pending.controller.signal.reason === STOPPED
          ? 'The turn was stopped before the person returned control.'
          : pending.controller.signal.reason === CALL_OVER
            ? 'The call ended before the person returned control.'
            : 'The turn ended before the person returned control.'
        : 'The person did not return control in time.',
    )
  }

  /**
   * A download in a conversation's browser. Asked about only while a turn of
   * that conversation is running and the browser is not with the person; any
   * other download is the person's own, and null says nothing is asked.
   * Otherwise whether it may go on, settled only by the person's answer, by
   * the question being withdrawn (the turn ended: no), or by `signal` (the
   * download went away first: no). The agent's client giving up on a call
   * has nothing to do with it, so "still waiting" never reads as a no.
   *
   * While one plugin's tool uses the browser for another, a download is asked
   * about as that call's, and so is one that starts right after it: nothing
   * says which click a page's download came from, so it is not let through
   * on an earlier answer.
   *
   * The question names where the file comes from: the download address's
   * site, the site that made a `blob:`, or "a file the page made".
   */
  /**
   * Whether the conversation has full access to its browser now, without
   * asking: what lets a raw read of its events carry the whole stream. Never
   * while the person has the browser.
   */
  holdsBrowser(caller: BrowserCaller): boolean {
    const conversation = this.#conversations.get(conversationKey(caller))
    if (!conversation || conversation.handoff) return false
    if (!caller.behind) return granted(conversation, { kind: 'browser' })
    const call = conversation.calls.get(caller.behind)
    return !!call && grantedTo(call, { kind: 'browser' }) && !refused(conversation, call, grantKey({ kind: 'browser' }))
  }

  download(caller: BrowserCaller, url: string, signal?: AbortSignal): Promise<boolean> | null {
    if (!(this.#options.turnRunning?.(caller) ?? false)) return null
    const conversation = this.#conversation(caller)
    if (conversation.handoff) return null
    const last = conversation.lastCall
    const behind = caller.behind ?? [...conversation.calls.keys()].at(-1)
      ?? (last && this.#now() - last.endedAt < DOWNLOAD_FOLLOWS_MS ? last.behind : undefined)
    return this.#download({ ...caller, ...(behind ? { behind } : {}) }, conversation, url, signal)
  }

  async #download(caller: BrowserCaller, conversation: Conversation, url: string, signal?: AbortSignal): Promise<boolean> {
    if (browserAddressRefusal(url)) return false
    const site = browserSiteOf(url) ?? PAGE_MADE_FILE
    try {
      const pending = await this.#ask(caller, conversation, { kind: 'download', site, address: url }, caller.behind ? conversation.downloads : null)
      if (!pending) return true
      // A question about one file goes with that file.
      const gone = (): void => { if (caller.behind) pending.controller.abort(CALL_OVER) }
      if (signal?.aborted) {
        gone()
        return false
      }
      signal?.addEventListener('abort', gone, { once: true })
      let onAbort: (() => void) | undefined
      const answer = await Promise.race([
        pending.promise,
        ...(signal ? [new Promise<null>((resolve) => { onAbort = () => resolve(null); signal.addEventListener('abort', onAbort, { once: true }) })] : []),
      ]).finally(() => { if (onAbort) signal?.removeEventListener('abort', onAbort) })
      return answer !== null && allows(answer) && !pending.controller.signal.aborted
    } catch {
      return false
    }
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
    conversation.refusedCalls.clear()
    this.#withdraw(conversation, ENDED)
  }

  /**
   * The turn is being stopped, from any door: questions still open are
   * withdrawn and the browser comes back from them as cancelled, so nothing
   * holds the interrupt up. What was allowed or refused for the turn lapses only when the turn
   * really ends, so a stop the agent does not honour leaves it as it was.
   */
  stopTurn(caller: BrowserCaller): void {
    const conversation = this.#conversations.get(conversationKey(caller))
    if (conversation) this.#withdraw(conversation, STOPPED)
  }

  /** Pending input belongs to the turn and ends when the browser changes hands. */
  actionSignal(caller: BrowserCaller): AbortSignal {
    return this.#conversation(caller).actions.signal
  }

  #interruptActions(conversation: Conversation, message: string): void {
    conversation.actions.abort(new BrowserRefusal(message))
    conversation.actions = new AbortController()
  }

  #withdraw(conversation: Conversation, reason: symbol): void {
    this.#interruptActions(conversation, reason === STOPPED ? 'The turn was stopped.' : 'The turn ended.')
    conversation.epoch++
    conversation.withdrawn = reason
    for (const { asking } of [conversation, conversation.downloads, ...conversation.calls.values()]) {
      for (const pending of asking.values()) pending.controller.abort(reason)
      asking.clear()
    }
    conversation.handoff?.controller.abort(reason)
    conversation.handoff = null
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
      conversation = { secrets: new BrowserSecrets(), signedIn: new Set(), ranCode: new Set(), signingIn: false, actions: new AbortController(), turn: new Map(), allowed: new Set(), asking: new Map(), calls: new Map(), lastCall: null, downloads: { allowed: new Set(), asking: new Map() }, refusedCalls: new Set(), handoff: null, epoch: 0, withdrawn: null }
      this.#conversations.set(key, conversation)
    }
    return conversation
  }

  /** What was allowed for a call one plugin makes to another. When the call is over it is gone, and so are its questions. */
  #callOf(conversation: Conversation, behind: PluginCallNow): CallGrants {
    if (behind.over.aborted) throw new BrowserRefusal(CALL_GONE)
    const known = conversation.calls.get(behind)
    if (known) return known
    const call: CallGrants = { allowed: new Set(), asking: new Map() }
    conversation.calls.set(behind, call)
    behind.over.addEventListener('abort', () => {
      conversation.calls.delete(behind)
      conversation.lastCall = { behind, endedAt: this.#now() }
      for (const pending of call.asking.values()) pending.controller.abort(CALL_OVER)
      call.asking.clear()
    }, { once: true })
    return call
  }

  /**
   * What the person already said about this, or the question to them: null
   * when it is allowed without asking, a refusal thrown when it is not, and
   * otherwise the question, shared by every call that needs the same answer.
   * `call` is set for one plugin's call to another: only what was allowed for
   * that call answers it, and only a no from before does too.
   */
  async #ask(caller: BrowserCaller, conversation: Conversation, question: AccessQuestion, call: CallGrants | null): Promise<Pending<string | null> | null> {
    const epoch = conversation.epoch
    if (question.kind !== 'browser') {
      const { kind, site } = question
      const stored = await this.#read()
      // The turn ended or was stopped while the rules were read: nothing is asked for it.
      if (conversation.epoch !== epoch) throw unanswered(conversation.withdrawn, question)
      if (call !== conversation.downloads && caller.behind?.over.aborted) throw unanswered(CALL_OVER, question)
      const standing = ruleFor(stored, site.key, kind)
      if (standing === 'block') throw new BrowserRefusal(`${BROWSER_DECLINED.always}${accessWords(question)}. ${ASK_IN_CHAT}`)
      // The local default is for using a local page and running code in it.
      // An upload or a download moves files, so it is asked about anywhere.
      if (site.local && stored.allowLocal && (kind === 'site' || kind === 'devtools')) return null
      if (standing === 'allow' && !call) return null
    }
    const key = grantKey(question)
    // A site refused this turn is refused for every kind: an agent told it
    // may not use a site is not then asked about uploading to it.
    const siteRefused = question.kind !== 'browser' && refused(conversation, call, grantKey({ kind: 'site', site: question.site }))
    const no = siteRefused || refused(conversation, call, key)
    // A no said to one of a plugin's calls counts for all of them, one that was allowed before it too.
    if (call ? !no && grantedTo(call, question) : granted(conversation, question)) return null
    if (no) {
      throw new BrowserRefusal(`${BROWSER_DECLINED.now}${accessWords(siteRefused ? { kind: 'site', site: (question as BrowserSiteQuestion).site } : question)}. ${ASK_IN_CHAT}`)
    }
    const asks = (call ?? conversation).asking
    const file = call === conversation.downloads
    const slot = file ? downloadKey(key) : key
    const asking = asks.get(slot)
    if (asking) return asking
    if (file && asks.size >= OPEN_DOWNLOADS) throw new BrowserRefusal('Too many downloads are waiting for the person to answer.')
    const controller = new AbortController()
    if (signingIn(conversation)) throw new BrowserRefusal('A sign-in is in progress. Wait for it to finish.')
    const signedIn = question.kind === 'browser' ? conversation.signedIn.size > 0 :
      question.kind === 'devtools' && conversation.signedIn.has(question.site.key)
    const card = {
      ...question,
      ...(signedIn ? { signedIn } : {}),
      ...(question.address ? { address: conversation.secrets.redact(question.address) } : {}),
    }
    const asked = this.#options.ask(caller, card, controller.signal, this.#options.askWaitMs ?? SITE_ASK_WAIT_MS)
    const settled: Pending<string | null> = {
      controller,
      promise: asked.then(
        async (answer) => {
          if (!controller.signal.aborted) await this.#remember(conversation, call, caller, question, answer)
          return answer
        },
        () => null,
      ),
    }
    asks.set(slot, settled)
    void settled.promise.finally(() => {
      if (asks.get(slot) === settled) asks.delete(slot)
    })
    return settled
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

  async #remember(conversation: Conversation, call: CallGrants | null, caller: BrowserCaller, question: AccessQuestion, answer: string | null): Promise<void> {
    const key = grantKey(question)
    // A conversation that closed while the person was deciding keeps nothing.
    if (this.#conversations.get(conversationKey(caller)) !== conversation) return
    if (call) {
      if (answer === BROWSER_REFUSE) {
        conversation.refusedCalls.add(key)
        // It answers for the site, so the other files from there are not asked about any more.
        for (const [slot, pending] of conversation.downloads.asking) {
          if (slot.startsWith(`${key}\nfile `)) pending.controller.abort(CALL_OVER)
        }
      } else if (answer !== null && allows(answer) && call !== conversation.downloads) call.allowed.add(key)
      return
    }
    switch (answer) {
      case BROWSER_ALLOW_TURN:
        conversation.turn.set(key, 'allow')
        return
      case BROWSER_ALLOW_CONVERSATION:
        conversation.allowed.add(key)
        return
      case BROWSER_ALLOW_ALWAYS: {
        // Held for the conversation while the rule is written, so a call in
        // the meantime is not asked again.
        conversation.allowed.add(key)
        // Only a site can be always allowed. The whole browser, and a file a
        // page made, last the conversation at most, whatever was answered.
        if (question.kind === 'browser' || question.site === PAGE_MADE_FILE) return
        const { kind, site } = question
        const saved = await this.#transact((state) => ({
          next: withRule(state, { site: site.key, label: site.label, kind, decision: 'allow', at: this.#now() }),
          value: undefined,
        })).then(() => true, () => false)
        // Once saved, the rule alone answers: removing it in Settings takes it
        // back from this conversation too. Unsaved, it is kept for the
        // conversation and asked again another time.
        if (saved) conversation.allowed.delete(key)
        return
      }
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
    let text: string
    try {
      text = await readFile(this.#options.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, allowLocal: true, rules: [] }
      throw error
    }
    const stored = storedOf(text)
    if (stored) return stored
    // A file this desk cannot read is never taken as the defaults in silence:
    // it is set aside, kept, and said — in the log and in Settings, until the
    // person dismisses it. It holds no standing allow until then, the local
    // default included: the damaged file may have been the one that turned it
    // off, so the person turns it back on.
    //
    // The damaged file stays where it is until the reset replaces it in one
    // rename: were it moved first and the reset then not written (a full
    // disk), the next read would find no file and take a first run's
    // defaults, local sites allowed. Copied aside once, however many reads
    // retry the reset.
    if (this.#aside?.text !== text) {
      const at = this.#now()
      const aside = `${this.#options.path}.corrupt-${at}`
      await copyFile(this.#options.path, aside, constants.COPYFILE_EXCL)
      this.#aside = { text, at, file: basename(aside) }
      this.#options.log?.('browser sites file could not be read; it was set aside and the standing answers were reset', { file: aside })
    }
    const { at, file } = this.#aside
    const reset: StoredRules = { version: 1, allowLocal: false, rules: [], reset: { at, file } }
    await this.#write(reset)
    this.#aside = null
    return reset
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

/** The rules a file holds, or null when any part of it is not what this desk writes. */
const storedOf = (text: string): StoredRules | null => {
  let raw: Partial<StoredRules> & Record<string, unknown>
  try {
    raw = JSON.parse(text) as Partial<StoredRules> & Record<string, unknown>
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null || raw.version !== 1 || typeof raw.allowLocal !== 'boolean' || !Array.isArray(raw.rules)) return null
  if (!raw.rules.every(isRule)) return null
  const reset = raw.reset
  if (reset !== undefined && (typeof reset !== 'object' || reset === null || typeof reset.at !== 'number' || typeof reset.file !== 'string')) return null
  return {
    version: 1,
    allowLocal: raw.allowLocal,
    rules: raw.rules.slice(0, RULES_CAP),
    ...(reset ? { reset: { at: reset.at, file: reset.file.slice(0, 300) } } : {}),
  }
}

/** One rule per site and kind: a new answer replaces the old, newest first. */
const withRule = (state: StoredRules, rule: BrowserSiteRule): StoredRules => ({
  ...state,
  rules: [rule, ...state.rules.filter((entry) => !(entry.site === rule.site && entry.kind === rule.kind))].slice(0, RULES_CAP),
})

const viewOf = (state: StoredRules): BrowserSitesView => ({
  allowLocal: state.allowLocal,
  rules: [...state.rules].sort((a, b) => b.at - a.at),
  ...(state.reset ? { reset: state.reset } : {}),
})

const allows = (answer: string): boolean =>
  answer === BROWSER_ALLOW_TURN || answer === BROWSER_ALLOW_CONVERSATION || answer === BROWSER_ALLOW_ALWAYS

/**
 * What the standing rules say about one kind of access on a site. A blocked
 * site is blocked for every kind; developer access allowed on a site covers
 * using it.
 */
const ruleFor = (state: StoredRules, site: string, kind: BrowserAccessKind): 'allow' | 'block' | null => {
  const rules = state.rules.filter((rule) => rule.site === site)
  if (rules.some((rule) => rule.decision === 'block' && (rule.kind === kind || rule.kind === 'site'))) return 'block'
  if (rules.some((rule) => rule.decision === 'allow' && (rule.kind === kind || (kind === 'site' && rule.kind === 'devtools')))) return 'allow'
  return null
}

/**
 * Whether this conversation was already allowed this. Developer access on a
 * site covers using that site; the whole browser covers nothing but itself.
 */
const granted = (conversation: Conversation, question: AccessQuestion): boolean =>
  coveredBy(question).some((key) => conversation.allowed.has(key) || conversation.turn.get(key) === 'allow')

/** The same, for a call one plugin makes to another: only what was allowed for that call. */
const grantedTo = (call: CallGrants, question: AccessQuestion): boolean => coveredBy(question).some((key) => call.allowed.has(key))

const coveredBy = (question: AccessQuestion): readonly string[] => question.kind === 'site'
  ? [grantKey(question), grantKey({ kind: 'devtools', site: question.site })]
  : [grantKey(question)]

/** Whether this turn's answer to this was no: what the agent was refused, a plugin's call to another is too. */
const refused = (conversation: Conversation, call: CallGrants | null, key: string): boolean =>
  conversation.turn.get(key) === 'refuse' || (call !== null && conversation.refusedCalls.has(key))
