import {
  browserAddressRefusal,
  browserProfileStorageName,
  browserSiteOf,
  isBrowserPageDimension,
  MAX_BROWSER_PAGE_DIMENSION,
  readBrowserPageSize,
  type BrowserCallKind,
  type BrowserPageSize,
  type BrowserViewport,
} from '@harnessdesk/protocol'
import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, type Dirent } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { Service, type Context } from '@deepseek-ai/cordis'

import { HeldInput, interruptible, milliseconds, pause, type Motion, type MotionOptions, type SmallPicture } from './browser-input.js'
import { prepareSignIn, type PreparedSignIn } from './browser-sign-in.js'
import { HeldDownloads } from './browser-downloads.js'
import { PAGE_HELPERS, callHelper } from './browser-page.js'
import {
  BrowserScopes,
  currentBrowserIdentity,
  currentInvocationSignal,
  drainBrowserInvocations,
  type BrowserIdentity,
} from './browser-scopes.js'
import { currentActor } from './provenance.js'
import type { HostRuntime } from './runtime.js'

/**
 * `ctx.browser` — a visible browser the plugin can drive, in as much of the
 * DevTools protocol as a page is worth asking.
 *
 * The engine is the user's own Chrome over CDP, or the desktop shell's own
 * pane: no bundled browser, no new dependency (Node's global WebSocket
 * carries CDP). The window is deliberately headed — the person watches the
 * agent work, which is the honest version of "view the results". It runs in
 * its own profile directory so the agent never touches the user's cookies
 * or sessions.
 *
 * This service began as six calls — navigate, screenshot, click, key,
 * evaluate, close — which is enough to *use* a page and not enough to
 * *debug* one. An agent that builds a web app and cannot read the console
 * it just filled with errors, or see the request that 500'd, is doing the
 * work with one eye shut. So the surface is now the protocol's own shape:
 * input, the DOM, console, network, emulation, and a passthrough for
 * everything not worth a method of its own.
 *
 * Two conventions are load-bearing:
 *
 * - **Screenshot pixels for coordinates, CSS pixels for references.** A
 *   screenshot comes back in *device* pixels and `Input.dispatchMouseEvent`
 *   takes *CSS* pixels, which on a Retina screen differ by two. A model
 *   clicking what it saw would land at half the distance, so `click` divides
 *   by the page's own ratio. A `ref_3` from `readPage` is resolved by the
 *   page itself and is already in CSS pixels — it must not be divided again.
 * - **Events are pulled, never pushed.** CDP pushes console and network
 *   events, but a plugin runs in a child process reached by request and
 *   reply. Rather than open a reverse notification lane and buffer at both
 *   ends, the engine keeps a ring and the service drains it on demand. One
 *   direction, one buffer, and a plugin that never asks costs nothing.
 *
 * Gated by the manifest permission `browser: true`, shown at install like
 * every other grant. Every operation carries a timeout: a hung page must
 * never hang an agent's turn.
 */

/**
 * The browsers that can be driven, in the order they are preferred.
 *
 * All Chromium: the DevTools protocol is the whole mechanism, so Safari and
 * Firefox are not candidates however popular they are — an option that
 * cannot be driven would be an option that fails after you choose it.
 */
const KNOWN_BROWSERS: readonly { name: string; path: string }[] = [
  { name: 'Google Chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
  { name: 'Google Chrome Canary', path: '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary' },
  { name: 'Chromium', path: '/Applications/Chromium.app/Contents/MacOS/Chromium' },
  { name: 'Brave', path: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser' },
  { name: 'Microsoft Edge', path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
  { name: 'Arc', path: '/Applications/Arc.app/Contents/MacOS/Arc' },
  { name: 'Google Chrome', path: '/usr/bin/google-chrome' },
  { name: 'Chromium', path: '/usr/bin/chromium' },
  { name: 'Chromium', path: '/usr/bin/chromium-browser' },
  { name: 'Brave', path: '/usr/bin/brave-browser' },
  { name: 'Microsoft Edge', path: '/usr/bin/microsoft-edge' },
]

const CHROME_PATHS = KNOWN_BROWSERS.map((entry) => entry.path)

/** Which of them are actually here, for the setting that picks one. */
export const installedBrowsers = (): readonly { name: string; path: string }[] =>
  KNOWN_BROWSERS.filter((entry) => existsSync(entry.path))

const VIEWPORT = { width: 1024, height: 768 }
const CDP_TIMEOUT_MS = 15_000
/** How many raw events the service keeps. Enough for a page load, capped so a chatty page cannot grow without bound. */
const EVENT_CAP = 3_000
/** How many requests the network view remembers, oldest evicted first. */
const REQUEST_CAP = 500

interface CdpConnection {
  readonly tab: AbortController
  mainFrame?: string
  document: AbortController
  readonly socket: WebSocket
  readonly pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>
  readonly events: CdpEvent[]
  nextId: number
}

export interface BrowserPage {
  readonly url: string
  readonly title: string
  /**
   * The page went to the default browser, which this cannot see into: there
   * is no title to report and no screenshot to take, and a tool that tried
   * would be refused by the setting it has just obeyed.
   */
  readonly handedOff?: true
}

/** One protocol event, exactly as the browser sent it. */
export interface CdpEvent {
  readonly method: string
  readonly params: Record<string, unknown>
}

/**
 * Where the page the tools drive lives.
 *
 * The service only ever speaks DevTools Protocol — navigate, screenshot,
 * dispatch a mouse event, evaluate — and does not care who answers. The
 * headless host answers with the user's Chrome over a WebSocket (below);
 * the desktop app answers with the browser pane inside its own window,
 * through Electron's `webContents.debugger`, so the same tools drive the
 * page the person is looking at. An engine says how to reach the page and
 * how to let it go; everything else is shared.
 */
export interface CdpSendOptions {
  readonly signal?: AbortSignal
  readonly expectedFrame?: { id: string; loaderId: string }
  /** An engine that queues input can defer arming its release until dispatch. */
  readonly input?: { dispatched: boolean }
}

export interface CdpSender {
  readonly tabSignal?: AbortSignal
  readonly actionSignal?: AbortSignal
  documentSignal?(): AbortSignal
  /** A release stays bound to the original tab even if it is no longer selected. */
  release?(method: string, params: Record<string, unknown>, options?: Pick<CdpSendOptions, 'expectedFrame'>): Promise<unknown>
  send(method: string, params?: Record<string, unknown>, options?: CdpSendOptions): Promise<unknown>
  /** Embedded guests size the element that hosts the page. */
  paneViewport?(options: ViewportOptions): Promise<BrowserViewport>
  /**
   * The events buffered since the last drain, emptied by the reading.
   *
   * Optional because it is the one thing an engine may honestly not have:
   * a sender that can only round-trip a command cannot subscribe. Console
   * and network reads say so by name rather than returning an empty list,
   * which would read as "the page logged nothing".
   */
  drain?(): Promise<readonly CdpEvent[]>
}

export interface BrowserEngine {
  /** The page to drive, started or shown if need be, with `Page` and `Runtime` domains enabled. */
  ensure(identity?: BrowserIdentity, options?: { readonly inPlace?: boolean }): Promise<CdpSender>
  close(identity?: BrowserIdentity): Promise<void>
}

/**
 * Where the pages an agent opens are shown.
 *
 * - `pane` — inside HarnessDesk, in the Browser pane, which is also the
 *   page the person is watching. The desktop shell supplies that engine;
 *   with no window there is none, and this falls back to `window`.
 * - `window` — a separate Chrome, in a profile of HarnessDesk's own. The
 *   agent never sees the person's cookies, logins or extensions.
 * - `system` — the person's default browser, by handing the URL to the OS.
 *   Nothing is driven: no screenshot, no click, no reading the page. It is
 *   a hand-off, offered because sometimes that is all you want.
 *
 * There is deliberately no fourth option for "drive my own Chrome, with my
 * logins". Chrome has refused `--remote-debugging-port` on the default
 * profile since 136 precisely so that a local program cannot do this, and
 * an option that quietly did something else would be a lie.
 */
export type BrowserPlacement = 'pane' | 'window' | 'system'

export interface BrowserSettings {
  readonly placement: BrowserPlacement
  /** Which Chrome to start for `window`. Absent: the first one found. */
  readonly binary?: string | undefined
  /** Whether that profile survives a restart — its cookies and logins with it. */
  readonly keepProfile?: boolean
  /**
   * Where a kept profile lives. The host names a directory inside its own
   * state directory; absent, the default `~/.harnessdesk/browser-profile` —
   * which is the wrong desk whenever `HARNESSDESK_HOME` points elsewhere.
   */
  readonly profileDir?: string | undefined
}

const DEFAULT_SETTINGS: BrowserSettings = { placement: 'pane', keepProfile: true }

/**
 * One driven browser per plugin host. Module state rather than instance
 * fields for two reasons: cordis hands plugins a proxy of the service, which
 * native #private fields refuse — and two plugins each spawning a Chrome
 * against the same profile would fight anyway. The permission gate still
 * runs per calling plugin.
 */
interface BrowserState {
  readonly profile: string
  child: ChildProcess | null
  connection: CdpConnection | null
  profileDir: string | null
  disposableDir: string | null
  events: CdpEvent[]
  starting: Promise<void> | null
}

let installedEngine: BrowserEngine | null = null
let settings: BrowserSettings = DEFAULT_SETTINGS
const scopes = new BrowserScopes<BrowserState>(
  (profile) => ({
    profile,
    child: null,
    connection: null,
    profileDir: null,
    disposableDir: null,
    events: [],
    starting: null,
  }),
  (identity) => currentBrowserIdentity()?.invocation === identity.invocation,
)

/**
 * Whether the installed engine serves every placement, not only the pane. A
 * plugin's confined process cannot start Chrome or hand a URL to the OS
 * itself, so its parent does both, by the same settings.
 */
let everyPlacement = false

/**
 * Replaces the Chrome engine — the desktop shell does, with its own pane. A
 * confined plugin process installs its parent's engine for every placement.
 */
export const setBrowserEngine = (engine: BrowserEngine | null, options: { readonly everyPlacement?: boolean } = {}): void => {
  installedEngine = engine
  everyPlacement = engine !== null && options.everyPlacement === true
  for (const [, state] of scopes.entries()) state.events = []
}

/** How a URL reaches the person's default browser: the OS here, the parent in a confined process. */
let systemHandOff = (url: string): Promise<void> => handToSystem(url)

export const setSystemHandOff = (handOff: ((url: string) => Promise<void>) | null): void => {
  systemHandOff = handOff ?? ((url) => handToSystem(url))
}

/**
 * The files a page's work touches, when another process owns them. A
 * confined process can write no file and read none of the workspace, so the
 * parent writes its saved PDFs and looks for the files it uploads.
 */
export interface BrowserFiles {
  /** Writes a saved PDF (base64) under `name`, where it lives as long as the plugin's process; resolves to its path. */
  savePdf(data: string, name: string): Promise<string>
  /** The paths among these that name no file. */
  missing(paths: readonly string[]): Promise<readonly string[]>
}

let hostFiles: BrowserFiles | null = null

export const setBrowserFiles = (files: BrowserFiles | null): void => {
  hostFiles = files
}

/**
 * The user's answer to "where should pages open". Changing it does not
 * disturb a browser already open: the next call lands wherever the setting
 * now says, and whatever was running is left for its own owner to close.
 */
export const setBrowserSettings = (next: Partial<BrowserSettings>): void => {
  settings = { ...settings, ...next }
}

export const browserSettings = (): BrowserSettings => settings

/**
 * The person's say over the sites an agent's browser calls reach.
 *
 * The Browser permission says an agent may drive the browser at all; this is
 * asked per site. The host installs it, because only the host can ask the
 * person and knows which conversation a call belongs to. Without one every
 * call goes through, as it did before. Only an agent's calls are held to it:
 * a command the person runs, and a context read, are not.
 * `docs/browser-control.md`.
 */
export interface BrowserAccess {
  signIn?(page: PreparedSignIn, username: string | undefined, identity: BrowserIdentity, signal?: AbortSignal):
    Promise<{ site: string; username: string; filled: readonly string[] }>
  redactor?(identity: BrowserIdentity): (text: string) => string
  actionSignal?(identity: BrowserIdentity): AbortSignal | undefined
  /**
   * Resolves when the call may go on; rejects with a sentence the agent can
   * read when it may not. `browser` is the whole browser, and its `url` is
   * not read.
   */
  admit(request: BrowserAccessRequest, identity: BrowserIdentity, signal?: AbortSignal): Promise<void>
  /**
   * Gives the browser to the person until they hand it back. Resolves with
   * what the agent is told when they return it; rejects when they cancel or
   * the turn ends first.
   */
  handoff(reason: string, identity: BrowserIdentity, signal?: AbortSignal): Promise<string>
  /**
   * Whether the conversation has full access to its browser now, without
   * asking: a raw read of the event stream then carries the whole stream.
   */
  holdsBrowser?(identity: BrowserIdentity): boolean
  /**
   * A download in a browser the desk drives over DevTools — a separate
   * window — named by the profile it runs in. Null when nobody is asked;
   * otherwise whether the file may be kept. `signal` is the download going
   * away first.
   */
  download?(profile: string, url: string, signal?: AbortSignal): Promise<boolean> | null
}

/** One thing the person's say covers: a kind of access to an address, or the whole browser. */
export interface BrowserAccessRequest {
  readonly kind: BrowserCallKind
  /**
   * The address the call acts on. For `browser`, the address it opens or the
   * page it acts on, read only to name it on the person's card: the whole
   * browser's grant is no site's (`browserWholeAddress`).
   */
  readonly url: string
  /** For `browser`: the protocol method the call sends, named on the card the same way. */
  readonly method?: string
  readonly expression?: string
  /** Requested page size, for the decision card only. */
  readonly viewport?: BrowserPageSize
}

let access: BrowserAccess | null = null

export const setBrowserAccess = (next: BrowserAccess | null): void => {
  access = next
}

/** The gate this process installed: how a plugin host's parent answers for a confined call. */
export const browserAccess = (): BrowserAccess | null => access

/** The engine the setting asks for, or the nearest thing this process has. */
export const browserSettingsForProfile = (settings: BrowserSettings, profile: string): BrowserSettings =>
  profile === 'default'
    ? settings
    : {
        ...settings,
        placement: settings.placement === 'system' ? 'window' : settings.placement,
        keepProfile: profile.startsWith('lane-') || settings.keepProfile !== false,
        profileDir: join(
          dirname(settings.profileDir ?? join(homedir(), '.harnessdesk', 'browser-profile')),
          'browser-profiles',
          browserProfileStorageName(profile),
        ),
      }

const settingsFor = (state: BrowserState): BrowserSettings => browserSettingsForProfile(settings, state.profile)

const engine = (state = scopes.current()): BrowserEngine => {
  if (everyPlacement && installedEngine) return installedEngine
  switch (settingsFor(state).placement) {
    case 'window':
      return chromeFor(state)
    case 'system':
      return systemEngine
    default:
      // No pane in a headless host or the web build; a window is the
      // closest thing to "in HarnessDesk" that such a process can offer.
      return installedEngine ?? chromeFor(state)
  }
}

/**
 * The page a call is about to act in: the committed entry, so a navigation
 * still on its way does not count as arrived. Read from the browser's own
 * history, not by running code in the page, so knowing where the page is
 * needs no developer access. A page that will not say where it is is not
 * acted in.
 */
const committedPage = async (cdp: CdpSender): Promise<BrowserPage> => {
  try {
    const history = (await cdp.send('Page.getNavigationHistory')) as
      | { currentIndex?: number; entries?: readonly { url?: unknown; title?: unknown }[] }
      | undefined
    const entry = history?.entries?.[history.currentIndex ?? -1]
    if (typeof entry?.url === 'string') return { url: entry.url, title: typeof entry.title === 'string' ? entry.title : '' }
  } catch (error) {
    // Only an engine without the method is asked another way. Any other
    // failure — the person's answer above all — is final: the page is not
    // then read by running code in it.
    if (!(error instanceof Error && /wasn't found|not found|not supported|unknown method/i.test(error.message))) throw error
  }
  const result = (await cdp
    .send('Runtime.evaluate', { expression: 'JSON.stringify({ url: location.href, title: document.title })', returnByValue: true })
    .catch(() => null)) as { result?: { value?: unknown } } | null
  const value = result?.result?.value
  if (typeof value === 'string') {
    try {
      const page = JSON.parse(value) as { url?: unknown; title?: unknown }
      if (typeof page.url === 'string') return { url: page.url, title: typeof page.title === 'string' ? page.title : '' }
    } catch {
      /* Said below. */
    }
  }
  throw new Error('Could not tell which site the page is on, so nothing was done. Try again once it has loaded.')
}

/** The address of the page a call is about to act in; see `committedPage`. */
export const browserPageAddress = async (cdp: CdpSender): Promise<string> => (await committedPage(cdp)).url

/**
 * What a raw protocol call that takes the whole browser is about, for the
 * person's card: the address its own params open (a new tab's, a
 * navigation's), else the page in front, read from the tab's history and
 * never by running code in it before the person has answered. Never decides
 * the grant, and a page that cannot be read names nothing rather than
 * failing the call.
 */
export const browserWholeAddress = async (cdp: CdpSender, params: Readonly<Record<string, unknown>> | undefined): Promise<string> => {
  if (typeof params?.['url'] === 'string') return params['url']
  try {
    const history = (await cdp.send('Page.getNavigationHistory')) as
      | { currentIndex?: number; entries?: readonly { url?: unknown }[] }
      | undefined
    const url = history?.entries?.[history.currentIndex ?? -1]?.url
    return typeof url === 'string' ? url : ''
  } catch {
    return ''
  }
}

/**
 * Where a history entry goes, read from the browser's own history: going back
 * or forward opens that page, so it is asked about by the site it loads, not
 * the one it leaves. An entry the history does not hold goes nowhere.
 */
export const browserHistoryAddress = async (cdp: CdpSender, entryId: number): Promise<string> => {
  const history = (await cdp.send('Page.getNavigationHistory')) as { entries?: readonly { id?: unknown; url?: unknown }[] } | undefined
  const entry = history?.entries?.find((candidate) => candidate.id === entryId)
  if (typeof entry?.url !== 'string') throw new Error("That page is not in this tab's history.")
  return entry.url
}

/**
 * What one raw protocol call reaches, for a plugin process whose calls the
 * parent cannot see the meaning of: the person's say is asked by what the
 * method can do, not by which tool sent it. It is an allowlist, so a method
 * nobody has read is never waved through as using a page.
 *
 * - `Page.navigate` is using the site it goes to, and so is going back or
 *   forward to a history entry.
 * - Reading and operating the page — input, screenshots, the accessibility
 *   tree, reading the DOM, the page's own history — is using its site.
 * - `DOM.setFileInputFiles`, and a drag that carries files, is an upload to
 *   the page's site.
 * - Running code in the page, or rewriting its DOM (which can run code
 *   through a handler), is developer access on its site.
 * - Everything else — other tabs, the browser itself, storage and cookies,
 *   the network and its headers, request interception, scripts that outlive
 *   the page, the debugger, streams and where downloads go — is full
 *   developer access to the browser.
 *
 * `frames` marks a call that reaches the page's documents rather than the
 * page as it shows: code, files, and reading the DOM, the accessibility tree
 * or the frame tree. Sent to the page, such a call is not held to its top
 * document — an isolated world can be made in any frame, and a node or an
 * object from a frame's document is that frame's — so each site framed in
 * the page is asked about too (`browserFramedRequests`). Input and
 * screenshots are the page as the person sees it, frames and all.
 *
 * `url` is the address the call names; without one it is the current page's.
 */
export const browserCdpAccess = (
  method: string,
  params: Readonly<Record<string, unknown>> | undefined,
): { readonly kinds: readonly BrowserCallKind[]; readonly url?: string; readonly historyEntry?: number; readonly frames?: true } => {
  if (method === 'Page.navigate') return { kinds: ['site'], url: typeof params?.['url'] === 'string' ? params['url'] : '' }
  // Going back or forward opens the page the entry holds: its own site is asked
  // about, read from the history by `browserHistoryAddress` before it loads.
  if (method === 'Page.navigateToHistoryEntry') return { kinds: ['site'], historyEntry: typeof params?.['entryId'] === 'number' ? params['entryId'] : -1 }
  if (method === 'DOM.setFileInputFiles') return { kinds: ['site', 'upload'], frames: true }
  if (method === 'Input.dispatchDragEvent') {
    // Files dropped land in whichever frame is under the pointer.
    const files = (params?.['data'] as { readonly files?: unknown } | undefined)?.files
    return Array.isArray(files) && files.length > 0 ? { kinds: ['site', 'upload'], frames: true } : { kinds: ['site'] }
  }
  // A reload is using the page, unless it brings a script, which runs in every frame.
  if (method === 'Page.reload') return params?.['scriptToEvaluateOnLoad'] === undefined ? { kinds: ['site'] } : { kinds: ['devtools'], frames: true }
  if (PAGE_USE_METHODS.has(method)) return READS_DOCUMENTS(method) ? { kinds: ['site'], frames: true } : { kinds: ['site'] }
  if (PAGE_CODE_METHODS.has(method)) return { kinds: ['devtools'], frames: true }
  return { kinds: ['browser'] }
}

/** Reads that can return a framed document's nodes, or where its frames are. */
const READS_DOCUMENTS = (method: string): boolean =>
  method.startsWith('DOM.') || method.startsWith('Accessibility.') || method === 'Page.getFrameTree'

interface FrameTreeNode {
  readonly frame?: { readonly url?: unknown }
  readonly childFrames?: readonly FrameTreeNode[]
}

/**
 * The sites framed in the page, as the questions a call that reaches its
 * documents (`browserCdpAccess` `frames`) adds to the page's own: the same
 * kinds, once for each site other than the page's. A frame with no document
 * yet, or on about:, data: or a blob: no site made, is the page's own or
 * nobody's. A frame on any other address — one of the browser's own pages —
 * takes the whole browser, and so does a frame tree that cannot be read.
 */
export const browserFramedRequests = async (
  cdp: CdpSender,
  kinds: readonly BrowserCallKind[],
  page: string,
): Promise<readonly BrowserAccessRequest[]> => {
  let tree: FrameTreeNode | undefined
  try {
    tree = ((await cdp.send('Page.getFrameTree')) as { frameTree?: FrameTreeNode } | undefined)?.frameTree
  } catch {
    return [{ kind: 'browser', url: '' }]
  }
  const seen = new Set<string>([browserSiteOf(page)?.key ?? ''])
  const requests: BrowserAccessRequest[] = []
  let whole = false
  const walk = (node: FrameTreeNode | undefined): void => {
    for (const child of node?.childFrames ?? []) {
      const url = typeof child.frame?.url === 'string' ? child.frame.url : ''
      const site = browserSiteOf(url)
      if (site) {
        if (!seen.has(site.key)) {
          seen.add(site.key)
          requests.push(...kinds.map((kind) => ({ kind, url })))
        }
      } else if (url && !/^(?:about|data|blob):/i.test(url)) {
        whole = true
      }
      walk(child)
    }
  }
  walk(tree)
  return whole ? [...requests, { kind: 'browser', url: '' }] : requests
}

/** How many times a call asks again for a page that moved while it was asked about, before it gives up. */
const ADMIT_ROUNDS = 3

export const PAGE_KEPT_MOVING =
  'The page kept moving to other sites while the person was asked, so nothing was done. Call the tool again once it has settled.'

/** One question per kind of access and site: a page that moves within a site needs nothing new. */
const requestKey = (request: BrowserAccessRequest): string =>
  `${request.kind}\n${request.kind === 'browser' ? '' : browserSiteOf(request.url)?.key ?? request.url}`

/**
 * Admits what a call needs for the page as it is once the admission ends,
 * not as it was when the call began. Waiting on the person can take minutes,
 * and the page can go to another site meanwhile — the person using the pane,
 * a redirect, a timer — so `read` is asked again after every round of
 * questions, and whatever it names that was not admitted yet is asked about
 * before the call goes on. Once every one is admitted and there was more than
 * one, each is put to the gate again: the first may have been refused while the
 * next was asked about. That covers only what the page had then: a frame that
 * was gone for that round and is back is put to it once more. A page that keeps
 * moving is refused, not chased.
 * What is left is the moment between the last read and the act
 * (docs/browser-control.md, "What this does not cover").
 */
export const admitBrowserRequests = async (
  read: () => Promise<readonly BrowserAccessRequest[]>,
  admit: (request: BrowserAccessRequest) => Promise<void>,
): Promise<void> => {
  const admitted = new Set<string>()
  /** What the round before this one put to the gate again. */
  let confirmed: ReadonlySet<string> = new Set()
  for (let rounds = 0, confirmations = 0; ;) {
    const requests = await read()
    const fresh = requests.filter((request) => !admitted.has(requestKey(request)))
    if (!fresh.length && (admitted.size < 2 || requests.every((request) => confirmed.has(requestKey(request))))) return
    if ((fresh.length ? rounds++ : confirmations++) === ADMIT_ROUNDS) throw new Error(PAGE_KEPT_MOVING)
    for (const request of fresh.length ? fresh : requests) {
      await admit(request)
      admitted.add(requestKey(request))
    }
    confirmed = new Set(fresh.length ? [] : requests.map(requestKey))
  }
}

/** Methods that read or operate the page in front, and reach nothing past it. */
const PAGE_USE_METHODS: ReadonlySet<string> = new Set([
  'Page.enable',
  'Page.disable',
  'Page.stopLoading',
  'Page.captureScreenshot',
  'Page.printToPDF',
  'Page.getNavigationHistory',
  'Page.getLayoutMetrics',
  'Page.getFrameTree',
  'Page.bringToFront',
  'Page.setLifecycleEventsEnabled',
  'Page.handleJavaScriptDialog',
  'Page.startScreencast',
  'Page.stopScreencast',
  'Page.screencastFrameAck',
  'Input.dispatchMouseEvent',
  'Input.dispatchKeyEvent',
  'Input.dispatchTouchEvent',
  'Input.insertText',
  'Input.imeSetComposition',
  'Input.synthesizeScrollGesture',
  'Input.synthesizeTapGesture',
  'Input.synthesizePinchGesture',
  'DOM.enable',
  'DOM.disable',
  'DOM.getDocument',
  'DOM.getFlattenedDocument',
  'DOM.requestChildNodes',
  'DOM.querySelector',
  'DOM.querySelectorAll',
  'DOM.describeNode',
  'DOM.getAttributes',
  'DOM.getOuterHTML',
  'DOM.getBoxModel',
  'DOM.getContentQuads',
  'DOM.getNodeForLocation',
  'DOM.getFrameOwner',
  'DOM.resolveNode',
  'DOM.requestNode',
  'DOM.pushNodesByBackendIdsToFrontend',
  'DOM.scrollIntoViewIfNeeded',
  'DOM.focus',
  'Accessibility.enable',
  'Accessibility.disable',
  'Accessibility.getFullAXTree',
  'Accessibility.getPartialAXTree',
  'Accessibility.queryAXTree',
  'Accessibility.getRootAXNode',
  'Accessibility.getChildAXNodes',
  'Accessibility.getAXNodeAndAncestors',
  'Emulation.setDeviceMetricsOverride',
  'Emulation.clearDeviceMetricsOverride',
  'Emulation.setEmulatedMedia',
  'Emulation.setTouchEmulationEnabled',
  'Emulation.setFocusEmulationEnabled',
  'Runtime.enable',
  'Runtime.disable',
  'Runtime.releaseObject',
  'Runtime.releaseObjectGroup',
  'Log.enable',
  'Log.disable',
  'Log.clear',
  // What the in-host tools treat as using the page: going back or forward,
  // throttling and the user agent. A response body is not here: a raw read
  // names a request by id alone, with nothing to say which document made it,
  // so it takes the whole browser.
  'Page.navigateToHistoryEntry',
  'Network.emulateNetworkConditions',
  'Emulation.setUserAgentOverride',
])

/**
 * The events an agent's call may collect from a page on the strength of
 * using its site: what the page logged, and its requests without their
 * headers — what the console and network reads show — and the bare fact that
 * the page in front committed a new document, which is where those reads
 * start. Headers carry cookies and tokens, and the rest of the stream is the
 * whole browser's.
 */
export const browserSiteEvents = (events: readonly CdpEvent[]): readonly CdpEvent[] =>
  events.flatMap((event): CdpEvent[] => {
    const params = event.params ?? {}
    const pick = (value: unknown, keys: readonly string[]): Record<string, unknown> | undefined => {
      if (!value || typeof value !== 'object') return undefined
      const source = value as Record<string, unknown>
      return Object.fromEntries(
        keys.filter((key) => key in source).map((key) => [key, key === 'url' && typeof source[key] === 'string' ? scrubUrl(source[key]) : source[key]]),
      )
    }
    switch (event.method) {
      case 'Runtime.consoleAPICalled':
      case 'Runtime.exceptionThrown':
      case 'Log.entryAdded':
        return [event]
      case 'Network.requestWillBeSent':
        return [{ method: event.method, params: { ...pick(params, ['requestId', 'loaderId', 'type', 'timestamp']), request: pick(params['request'], ['method', 'url']) } }]
      case 'Page.frameNavigated': {
        // Only that the page in front became a new document, and its loader:
        // never where it went, nor anything about a frame inside it.
        const frame = params['frame'] as { parentId?: unknown; loaderId?: unknown } | undefined
        if (!frame || frame.parentId !== undefined) return []
        return [{ method: event.method, params: { frame: typeof frame.loaderId === 'string' ? { loaderId: frame.loaderId } : {} } }]
      }
      case 'Network.responseReceived':
        return [{ method: event.method, params: { ...pick(params, ['requestId', 'type', 'timestamp']), response: pick(params['response'], ['url', 'status', 'statusText', 'mimeType']) } }]
      case 'Network.loadingFinished':
        return [{ method: event.method, params: pick(params, ['requestId', 'timestamp', 'encodedDataLength']) ?? {} }]
      case 'Network.loadingFailed':
        return [{ method: event.method, params: pick(params, ['requestId', 'timestamp', 'type', 'errorText', 'canceled']) ?? {} }]
      default:
        return []
    }
  })
/** Methods that run code in the page in front, or rewrite its DOM. */
const PAGE_CODE_METHODS: ReadonlySet<string> = new Set([
  'Runtime.evaluate',
  'Runtime.callFunctionOn',
  'Runtime.compileScript',
  'Runtime.runScript',
  'Runtime.awaitPromise',
  'Runtime.getProperties',
  'Runtime.globalLexicalScopeNames',
  'Page.createIsolatedWorld',
  'DOM.setAttributeValue',
  'DOM.setAttributesAsText',
  'DOM.removeAttribute',
  'DOM.setOuterHTML',
  'DOM.setNodeValue',
  'DOM.setNodeName',
  'DOM.removeNode',
  'DOM.moveTo',
  'DOM.copyTo',
])

const closeAllBrowsers = async (): Promise<void> => {
  await drainBrowserInvocations()
  // The installed pane engine exists before any tool allocates browser state.
  // Keep a default entry so shutdown still closes that engine on an idle desk.
  scopes.forProfile('default')
  await Promise.all(
    scopes.entries().map(async ([profile, state]) => {
      state.events = []
      if (state.starting) await state.starting.catch(() => {})
      await chromeFor(state).close()
      await installedEngine?.close({ invocation: 'host-shutdown', profile })
    }),
  )
}

// ------------------------------------------------------------------ options

const sequence = new AsyncLocalStorage<CdpSender>()
const signals = (...items: (AbortSignal | undefined)[]) => AbortSignal.any(items.filter((s): s is AbortSignal => !!s))

export interface ScreenshotOptions {
  /** The whole scrollable document rather than the viewport. */
  readonly fullPage?: boolean
  /** Just this element, from a `readPage` reference. */
  readonly ref?: string
}

export interface PointerOptions {
  readonly button?: 'left' | 'right' | 'middle'
  readonly count?: number
  readonly modifiers?: readonly string[]
}

/** Where a pointer goes: measured off a screenshot, or named by the page. */
export type PointerTarget = { readonly x: number; readonly y: number } | { readonly ref: string }

export interface ReadPageOptions {
  /** `tree` is the accessibility-shaped outline; `text` is what a person reads. */
  readonly format?: 'tree' | 'text'
  /** Keep only lines containing this, so a big page answers a small question. */
  readonly query?: string
  /** Every element, not only the ones worth acting on. */
  readonly filter?: 'interactive' | 'all'
  readonly maxChars?: number
}

export interface WaitOptions {
  readonly ms?: number
  readonly selector?: string
  readonly text?: string
  /** A selector that must *stop* matching — a spinner going away. */
  readonly gone?: string
  readonly timeoutMs?: number
}

export interface EmulateOptions {
  readonly width?: number
  readonly height?: number
  readonly deviceScaleFactor?: number
  readonly mobile?: boolean
  readonly userAgent?: string
  readonly colorScheme?: 'light' | 'dark'
  readonly offline?: boolean
  readonly touch?: boolean
  readonly screenshot?: boolean | 'small'
  /** Drop every override and let the page be itself again. */
  readonly reset?: boolean
}

export interface EmulateResult extends BrowserViewport {
  readonly screenshot?: string
  readonly factor?: number
}

type ViewportOptions = Pick<EmulateOptions, 'width' | 'height' | 'mobile' | 'deviceScaleFactor' | 'reset'>

const pageDimension = (axis: 'Width' | 'Height', value: unknown): number | undefined => {
  if (value === undefined) return
  if (!isBrowserPageDimension(value)) {
    throw new Error(`${axis} must be a whole number from 1 to ${MAX_BROWSER_PAGE_DIMENSION} pixels.`)
  }
  return value
}

const RAW_PANE_METRICS = new Set(['width', 'height', 'mobile', 'deviceScaleFactor'])
const pageScaleFactor = (value: unknown): number | undefined => {
  if (value === undefined) return
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error('Device scale factor must be a nonnegative number.')
  }
  return value
}

const rawPaneMetrics = (params: Readonly<Record<string, unknown>>): ViewportOptions => {
  if (Object.keys(params).some(key => !RAW_PANE_METRICS.has(key))) {
    throw new Error('The Browser pane supports width, height, mobile and deviceScaleFactor for device metrics.')
  }
  // Zero has a special meaning for the raw protocol. Keep that axis at
  // its current size, as for an omitted dimension.
  const width = pageDimension('Width', params['width'] === 0 ? undefined : params['width'])
  const height = pageDimension('Height', params['height'] === 0 ? undefined : params['height'])
  const mobile = params['mobile']
  const deviceScaleFactor = pageScaleFactor(params['deviceScaleFactor'])
  if (mobile !== undefined && typeof mobile !== 'boolean') throw new Error('Mobile must be true or false.')
  return {
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(mobile !== undefined ? { mobile } : {}),
    ...(deviceScaleFactor !== undefined ? { deviceScaleFactor } : {}),
  }
}

const readViewport = async (cdp: CdpSender): Promise<BrowserViewport> => {
  const response = await cdp.send('Runtime.evaluate', {
    expression: '({ width: innerWidth, height: innerHeight })',
    returnByValue: true,
  }) as { result?: { value?: BrowserViewport } } | undefined
  const value = response?.result?.value
  if (!value || !Number.isInteger(value.width) || !Number.isInteger(value.height) || value.width < 1 || value.height < 1) {
    throw new Error('Could not read the size of the page.')
  }
  return { width: value.width, height: value.height }
}

const captureScreenshot = async (cdp: CdpSender, params: Record<string, unknown>): Promise<string> => {
  const result = (await cdp.send('Page.captureScreenshot', params)) as { data?: string }
  if (!result.data) throw new Error('The browser returned no screenshot data.')
  return `data:image/png;base64,${result.data}`
}

export interface ConsoleEntry {
  readonly level: string
  readonly text: string
  readonly url?: string
  readonly line?: number
}

/** A body asked for by an id the page in front never used. */
export const REQUEST_NOT_ON_PAGE =
  'That request is not one the page open now made. List the requests again and use one of those ids.'

export interface NetworkEntry {
  readonly requestId: string
  readonly method: string
  readonly url: string
  readonly resourceType?: string
  readonly status?: number
  readonly statusText?: string
  readonly mimeType?: string
  readonly bytes?: number
  readonly error?: string
}

// ------------------------------------------------------------------ service

/**
 * A page title made safe as a file name. Separators and control characters,
 * NUL and line breaks among them, become dashes (a colon is a separator to the
 * Finder), and a title that already ends in `.pdf` doesn't get a second one.
 * It's cut at 80 characters, counted as characters rather than UTF-16 units,
 * so an emoji at the cut isn't split into half of one, which the filesystem
 * stores as U+FFFD (review of #187, round 2). Then dots and spaces at either
 * end go: a leading dot hid the file, and the cut could end the name on a
 * space (round 1). A name with nothing left is `page`. What Windows forbids
 * besides is left alone: the desktop app ships for macOS only.
 */
export const pdfName = (title: string | undefined): string => {
  const whole = String(title ?? '')
    .replace(/[\x00-\x1f/\\:]/g, '-')
    .trim()
    .replace(/\.pdf$/i, '')
  const clean = Array.from(whole)
    .slice(0, 80)
    .join('')
    .replace(/^[\s.]+|[\s.]+$/g, '')
  return clean === '' ? 'page' : clean
}

/** The `hd-pdf-` folders this build can name an owner for. */
const PDF_OWNER = /^hd-pdf-(\d+)-/

/**
 * Whether a pid is a process right now.
 *
 * Signal 0 sends nothing; it asks. `ESRCH` is "no such process", and `EPERM`
 * is a process owned by somebody else — which is still a process, and the
 * answer that matters here is existence, not reachability.
 */
const running = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { code?: unknown }).code === 'EPERM'
  }
}

/**
 * The saved-PDF folders of desks that are no longer running.
 *
 * A folder lives as long as the plugin that asked for it, so it goes when that
 * plugin stops or the desk quits. A crash, a force quit, and a supervised
 * plugin child that is killed rather than shut down all run no disposer, and
 * the folder then stays until the OS clears its temp directory (#234).
 *
 * Sweeping every `hd-pdf-*` folder at start would be the wrong fix: several
 * desks run on one machine at once — the review desks do — and it would take a
 * live one's files while it was using them. So each folder is named for the
 * process that made it, and only the folders whose process is gone are
 * removed. A name no owner can be read out of is left alone: it belongs to a
 * build that named them differently, and guessing is the mistake this exists
 * to avoid.
 *
 * Returns what it removed, which is what a test can assert on.
 */
export const sweepAbandonedPdfFolders = (): string[] => {
  const swept: string[] = []
  const root = tmpdir()
  let entries: Dirent[]
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return swept
  }
  for (const entry of entries) {
    // A directory, and not a link to one: `isDirectory()` is false for a
    // symlink, so a link planted in the temp directory is never followed.
    if (!entry.isDirectory()) continue
    const owner = Number(PDF_OWNER.exec(entry.name)?.[1])
    if (!Number.isSafeInteger(owner) || owner <= 0 || running(owner)) continue
    try {
      rmSync(join(root, entry.name), { recursive: true, force: true })
      swept.push(entry.name)
    } catch {
      // Another desk quitting at this moment is removing its own folder.
    }
  }
  return swept
}

/* Once per process rather than once per service: the sweep reads the whole
   temp directory, and a host installs this service once but a test suite
   builds many kernels. */
let swept = false

export class BrowserService extends Service {
  static [Service.tracker] = { associate: 'browser', property: 'ctx' }

  constructor(
    ctx: Context,
    private readonly runtime: HostRuntime,
  ) {
    super(ctx, 'browser')
    /* The disposer's promise is handed back rather than discarded. Cordis
       awaits what a disposer returns, so `void` here left `kernel.dispose()`
       nothing to wait for: both engines' `close()` happen to be synchronous
       today, and the first one that yields would outlive the quit — #212
       again, latent (round 3 of #244). */
    ctx.effect(() => () => closeAllBrowsers(), 'browser-shutdown')
    /* And the folders left by a desk that never got to run that disposer.
       Here rather than at kernel start because this is the service that makes
       them, so the sweep cannot outlive the reason for it (#234). */
    if (!swept) {
      swept = true
      sweepAbandonedPdfFolders()
    }
  }

  async signIn(username?: string) {
    this.runtime.owner(this.ctx).gate.assertBrowser()
    if (currentActor() !== 'agent' || !access?.signIn || !installedEngine || settingsFor(scopes.current()).placement !== 'pane') {
      throw new Error('Use a saved sign-in in the built-in browser.')
    }
    const identity = currentBrowserIdentity(true)!
    const cdp = await this.reach({ inPlace: true })
    const page = await prepareSignIn(cdp)
    const result = await access.signIn(page, username, identity, cdp.actionSignal)
    if (result.filled.length) await pause(250, cdp.actionSignal)
    return result
  }

  /**
   * Gives the browser to the person: a sign-in, a CAPTCHA, a code or a
   * payment is theirs to do. Resolves when they hand it back.
   */
  async handoff(reason: string): Promise<string> {
    this.runtime.owner(this.ctx).gate.assertBrowser()
    if (currentActor() !== 'agent') throw new Error('Only an agent hands the browser to the person.')
    const identity = currentBrowserIdentity(true)!
    if (!access) throw new Error('This desk cannot hand the browser to the person.')
    // The page is up before the person is asked to use it.
    if (settingsFor(scopes.current()).placement !== 'system') await this.reach()
    return access.handoff(reason, identity, currentInvocationSignal())
  }

  /** The person's say over one kind of access to an address, for an agent's call. */
  private async admit(kind: BrowserCallKind, url: string, details?: Pick<BrowserAccessRequest, 'method' | 'expression' | 'viewport'>): Promise<void> {
    if (!access || currentActor() !== 'agent') return
    await access.admit({ kind, url, ...details }, currentBrowserIdentity(true)!, currentInvocationSignal())
  }

  /** Keep the tab, never the permission. Every step still calls admitted. */
  async sequence<T>(run: () => Promise<T>): Promise<T> {
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(new Error('Browser steps reached the 45 second limit.')), 45_000)
    try {
      const cdp = await interruptible(this.reach({ inPlace: true }, deadline.signal), deadline.signal)
      return await sequence.run(cdp, run)
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * The page, for a call that acts in it: an agent's call is admitted for the
   * site the page is on before anything is sent to it — the site it is on
   * once the person has answered, since it can move while they are asked.
   * The whole browser is admitted without reading where the page is.
   */
  private async acting(...kinds: readonly BrowserCallKind[]): Promise<CdpSender> {
    return this.admitted(sequence.getStore() ?? await this.reach(), kinds)
  }

  private async inPlace(kind: BrowserCallKind = 'site'): Promise<CdpSender> {
    return this.admitted(sequence.getStore() ?? await this.reach({ inPlace: true }), [kind])
  }

  private async admitted(cdp: CdpSender, kinds: readonly BrowserCallKind[]): Promise<CdpSender> {
    cdp.actionSignal?.throwIfAborted()
    if (!access || currentActor() !== 'agent') return cdp
    const site = kinds.some((kind) => kind !== 'browser')
    await admitBrowserRequests(
      async () => {
        const url = site ? await browserPageAddress(cdp) : ''
        return kinds.map((kind) => ({ kind, url }))
      },
      request => {
        const work = this.admit(request.kind, request.url)
        return cdp.actionSignal ? interruptible(work, cdp.actionSignal) : work
      },
    )
    // `reach` collected the engine's events before the page was read, and a
    // navigation that committed in between is admitted for the new site with
    // the old document's console and requests still in the ring. Collecting
    // again brings in that commit, which cuts them (`currentDocumentEvents`).
    if (site) await pump(cdp)
    return cdp
  }

  /** The gate, then the page — the two lines every call below starts with. */
  private async reach(options?: { readonly inPlace?: boolean }, deadline?: AbortSignal): Promise<CdpSender> {
    this.runtime.owner(this.ctx).gate.assertBrowser()
    const identity = currentBrowserIdentity(currentActor() === 'agent')
    const state = scopes.current()
    const turn = options?.inPlace && identity && currentActor() === 'agent' ? access?.actionSignal?.(identity) : undefined
    const sender = await engine(state).ensure(identity, options)
    const actionSignal = signals(turn, currentInvocationSignal(), sender.tabSignal, deadline)
    actionSignal.throwIfAborted()
    const cdp: CdpSender = {
      actionSignal,
      ...(sender.documentSignal ? { documentSignal: () => sender.documentSignal!() } : {}),
      release: (method, params, options) => sender.release?.(method, params, options) ?? sender.send(method, params, options),
      send: (method, params, options) => {
        currentBrowserIdentity(currentActor() === 'agent')
        const signal = options?.signal ? signals(actionSignal, options.signal) : actionSignal
        signal.throwIfAborted()
        return interruptible(sender.send(method, params, { ...options, signal }), signal)
      },
      ...(sender.paneViewport
        ? {
            paneViewport: (viewport: ViewportOptions) => {
              currentBrowserIdentity(currentActor() === 'agent')
              return sender.paneViewport!(viewport)
            },
          }
        : {}),
      ...(sender.drain
        ? {
            drain: () => {
              currentBrowserIdentity(currentActor() === 'agent')
              return sender.drain!()
            },
          }
        : {}),
    }
    await pump(cdp, state)
    return cdp
  }

  /** Opens (starting the browser if needed) and waits for the load to settle. */
  async open(url: string): Promise<BrowserPage> {
    this.runtime.owner(this.ctx).gate.assertBrowser()
    // The system browser is a hand-off, not a session: there is nothing to
    // wait for and nothing to ask afterwards, so say so plainly.
    currentBrowserIdentity(currentActor() === 'agent')
    // Only addresses that are pages: a javascript: address would act on
    // whatever site is open without that site being asked about, and the
    // browser's own pages (view-source:, chrome:, devtools:) are not the
    // agent's. Decided on the parsed scheme, whoever asks.
    const refused = browserAddressRefusal(url)
    if (refused) throw new Error(refused)
    await this.admit('site', url)
    const state = scopes.current()
    if (settingsFor(state).placement === 'system') {
      await systemHandOff(url)
      return { url, title: '', handedOff: true }
    }
    const cdp = await this.reach()
    // A fresh document is a fresh console and a fresh set of requests. Keeping
    // the previous page's would make "what did this page log" a question with
    // two pages in the answer.
    state.events = []
    await pump(cdp)
    state.events = []
    await cdp.send('Page.navigate', { url })
    await settle(1_500)
    return this.page()
  }

  /**
   * Where the page is and what it is called. Reading them is using the page,
   * so an agent's read is asked about the site it ended up on (a redirect
   * can land somewhere else) and refused while the person has the browser.
   */
  async page(): Promise<BrowserPage> {
    return committedPage(await this.inPlace())
  }

  /** A PNG of the viewport — or the document, or one element — as a data: URL. */
  async screenshot(options: ScreenshotOptions = {}): Promise<string> {
    return (await this.picture(await this.inPlace(), options, false)).url
  }

  async smallPicture(options: ScreenshotOptions = {}): Promise<SmallPicture> {
    return this.picture(await this.inPlace(), options, true)
  }

  private async picture(cdp: CdpSender, options: ScreenshotOptions, small: boolean): Promise<SmallPicture> {
    const params: Record<string, unknown> = { format: 'png' }
    if (options.ref) {
      const box = await this.locate(cdp, options.ref)
      // captureBeyondViewport lets a clip reach past the fold without
      // scrolling the page under the person watching it.
      params['clip'] = {
        x: box.x - box.width / 2,
        y: box.y - box.height / 2,
        width: box.width,
        height: box.height,
        scale: 1,
      }
      params['captureBeyondViewport'] = true
    } else if (options.fullPage) {
      const metrics = (await cdp.send('Page.getLayoutMetrics')) as {
        cssContentSize?: { width: number; height: number }
        contentSize?: { width: number; height: number }
      }
      const size = metrics.cssContentSize ?? metrics.contentSize
      if (size) {
        params['clip'] = { x: 0, y: 0, width: size.width, height: size.height, scale: 1 }
        params['captureBeyondViewport'] = true
      }
    }
    let factor = 1
    if (small) {
      if (!params['clip']) {
        const metrics = await cdp.send('Page.getLayoutMetrics') as {
          cssVisualViewport?: { pageX: number; pageY: number; clientWidth: number; clientHeight: number }
        }
        const view = metrics.cssVisualViewport
        if (!view) throw new Error('Could not measure the page for a small screenshot.')
        params['clip'] = { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight }
        params['captureBeyondViewport'] = false
      }
      const clip = params['clip'] as { width: number; height: number; scale: number }
      factor = Math.max(1, Math.max(clip.width, clip.height) * await deviceRatio(cdp) / 640)
      clip.scale = 1 / factor
    }
    return { url: await captureScreenshot(cdp, params), factor }
  }

  /**
   * The page as a PDF, which is `Page.printToPDF` and nothing more — except
   * that headed Chromium does not implement it (the pane answers it itself;
   * a separate Chrome window cannot), and the refusal has to say that
   * rather than "wasn't found".
   */
  async pdf(options: { landscape?: boolean; printBackground?: boolean } = {}): Promise<string> {
    const cdp = await this.acting('site')
    const result = (await cdp
      .send('Page.printToPDF', {
        printBackground: options.printBackground ?? true,
        landscape: options.landscape ?? false,
        transferMode: 'ReturnAsBase64',
      })
      .catch((error: unknown) => {
        const said = error instanceof Error ? error.message : String(error)
        if (/wasn't found|not implemented|not supported/i.test(said)) {
          throw new Error(
            'This browser cannot print to PDF — a separate Chrome window does not implement it. ' +
              'The Browser pane can: set Settings → Browser → Pages open to “In HarnessDesk”.',
          )
        }
        throw error
      })) as { data?: string }
    if (!result.data) throw new Error('The browser returned no PDF data.')
    return `data:application/pdf;base64,${result.data}`
  }

  /**
   * The page as a PDF file, in a folder of its own under the system's temp
   * directory, named for the page: the path, and the size. What an agent does
   * with a PDF is name it, open it or hand it on, and each of those takes a
   * path. As a data URL it went to the model as an image, which no model
   * reads (#51).
   */
  async savePdf(
    options: { landscape?: boolean; printBackground?: boolean; name?: string } = {},
  ): Promise<{ path: string; bytes: number }> {
    const url = await this.pdf(options)
    const encoded = url.slice(url.indexOf(',') + 1)
    const data = Buffer.from(encoded, 'base64')
    if (hostFiles) return { path: await hostFiles.savePdf(encoded, pdfName(options.name)), bytes: data.length }
    /* The folder lives as long as the plugin that asked for it, which for a
       built-in is the desk: nothing else would remove it (review of #187,
       round 1). `this.ctx` is the caller's scope, the one the gate reads. The
       root's own effects don't run when the kernel stops its plugins. It's
       made inside the effect, so a scope that is already stopping refuses
       before anything is on disk rather than after, and says so (round 2). */
    let folder = ''
    try {
      this.ctx.effect(() => {
        /* Named for this process, so a folder a crash left behind can be told
           from a folder another live desk is still using (#234). */
        folder = mkdtempSync(join(tmpdir(), `hd-pdf-${process.pid}-`))
        return () => rmSync(folder, { recursive: true, force: true })
      }, 'pdf-folder')
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'INACTIVE_EFFECT') throw error
      throw new Error('The PDF was not saved: the plugin that asked for it is stopping.')
    }
    const path = join(folder, `${pdfName(options.name)}.pdf`)
    writeFileSync(path, data)
    return { path, bytes: data.length }
  }

  /** A full click — move, press, release — at the screenshot's own pixels. */
  async click(x: number, y: number, options: PointerOptions = {}): Promise<void> {
    const cdp = await this.inPlace()
    const ratio = await deviceRatio(cdp)
    await this.pointerAt(cdp, x / ratio, y / ratio, options)
  }

  /** The same click, aimed by a reference the page handed out — already CSS pixels. */
  async clickRef(ref: string, options: PointerOptions = {}): Promise<void> {
    const cdp = await this.inPlace()
    const box = await this.locate(cdp, ref)
    await this.pointerAt(cdp, box.x, box.y, options)
  }

  /** Moves the pointer without pressing — menus and tooltips open on this alone. */
  async hover(target: PointerTarget): Promise<void> {
    const cdp = await this.inPlace()
    const point = await this.aim(cdp, target)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none' })
    await pause(200, cdp.actionSignal)
  }

  /**
   * A wheel scroll at a point. Wheel rather than `scrollTo`, because a page
   * that virtualises its list is listening for the wheel, not for a changed
   * `scrollTop`.
   */
  async scroll(deltaX: number, deltaY: number, target?: PointerTarget): Promise<void> {
    const cdp = await this.inPlace()
    const point = target ? await this.aim(cdp, target) : await this.centre(cdp)
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: point.x,
      y: point.y,
      deltaX,
      deltaY,
    })
    await pause(300, cdp.actionSignal)
  }

  private input(cdp: CdpSender, options: MotionOptions): HeldInput {
    return new HeldInput(cdp, options, async () => {
      await this.admitted(cdp, ['site'])
      return this.picture(cdp, {}, true)
    })
  }

  async press(target: PointerTarget, options: MotionOptions = {}): Promise<Motion> {
    const cdp = await this.inPlace()
    const input = this.input(cdp, options)
    const point = await this.aim(cdp, target)
    return input.gesture(point, point, options, 0)
  }

  async drag(from: PointerTarget, to: PointerTarget, options: MotionOptions = {}): Promise<Motion> {
    const cdp = await this.inPlace()
    const input = this.input(cdp, options)
    const start = await this.aim(cdp, from)
    const end = await this.aim(cdp, to)
    const result = await input.gesture(start, end, options, options.durationMs ?? 128)
    if (!sequence.getStore()) await pause(300, cdp.actionSignal)
    return result
  }

  async pinch(target: PointerTarget, options: MotionOptions & { scale: number }): Promise<Motion> {
    if (!Number.isFinite(options.scale) || options.scale <= 0) throw new Error('Give pinch a positive scale.')
    const cdp = await this.inPlace()
    const input = this.input(cdp, options)
    const point = await this.aim(cdp, target)
    return input.gesture(point, point, options, options.durationMs ?? 300, options.scale)
  }

  async key(key: string | readonly string[], count = 1, modifiers: readonly string[] = [], options: MotionOptions = {}): Promise<Motion> {
    const keys = typeof key === 'string' ? [key] : key
    if (!keys.length || keys.length > 20) throw new Error('Give a key or a list of 1 to 20 keys.')
    if (!Number.isInteger(count) || count < 1 || count > 50) throw new Error('Press a key from 1 to 50 times.')
    const hold = milliseconds(options.holdMs ?? 0)
    milliseconds(hold * count)
    if (options.frames && count > 1) throw new Error('Capture frames during a single hold.')
    const mask = modifierMask(modifiers)
    const specs = keys.map(name => {
      const named = namedKey(name)
      if (!named && name.length !== 1) throw new Error(unknownKeyMessage(name))
      const physical = named ?? characterKey(name)
      const key = named?.key ?? name
      return {
        named, key, physical,
        common: { key, ...(physical ? { code: physical.code, windowsVirtualKeyCode: physical.keyCode, nativeVirtualKeyCode: physical.keyCode } : {}),
          ...(mask ? { modifiers: mask } : {}) },
      }
    })
    if (new Set(specs.map(s => s.physical?.code ?? s.key)).size !== keys.length) throw new Error('List each key only once.')
    const cdp = await this.inPlace()
    const method = 'Input.dispatchKeyEvent'
    const input = this.input(cdp, options)
    const result = await input.run(async () => {
      if (hold || keys.length > 1) {
        let active = 0
        for (const [key, bit, code] of [['Alt', 1, 18], ['Control', 2, 17], ['Meta', 4, 91], ['Shift', 8, 16]] as const) {
          if (!(mask & bit)) continue
          const before = active
          active |= bit
          const common = { key, code: key + 'Left', windowsVirtualKeyCode: code, nativeVirtualKeyCode: code }
          await input.send(method, { ...common, type: 'rawKeyDown', modifiers: active },
            () => ({ ...common, type: 'keyUp', modifiers: before }))
        }
      }
      for (let i = 0; i < count; i++) {
        const chord = count === 1 ? input : this.input(cdp, options)
        const press = async () => {
          for (const { key, named, physical, common } of specs) {
            if (!physical && !mask && !hold && keys.length === 1) {
              await chord.send(method, { type: 'char', key, text: key, unmodifiedText: key })
              continue
            }
            const down = named || mask ? { type: 'rawKeyDown' } : { type: 'keyDown', text: key, unmodifiedText: key }
            await chord.send(method, { ...common, ...down }, () => ({ ...common, type: 'keyUp' }))
            if (!mask && (key === ' ' || key === 'Enter')) {
              await chord.send(method, { ...common, type: 'char', text: key === 'Enter' ? '\r' : ' ' })
            }
          }
          chord.record()
          await chord.wait(hold)
        }
        if (count === 1) await press()
        else await chord.run(press)
        if (i + 1 < count) await input.wait(60)
      }
    })
    if (!sequence.getStore()) await pause(260, cdp.actionSignal)
    return result
  }

  /**
   * Types a whole string. `Input.insertText` rather than a key event per
   * character: it is one round trip instead of three per letter, and it is
   * what an IME does, so a field that only listens for `input` still fills.
   */
  async type(text: string, options: { ref?: string; submit?: boolean } = {}): Promise<void> {
    if (options.ref) {
      // A click, not `element.focus()`. `Input.insertText` goes to the
      // *frame's* focused element, and a page-side focus() sets
      // `document.activeElement` without focusing the frame — so on a guest
      // nobody has clicked yet, typing lands nowhere and reports success.
      // Observed in the Browser pane on 2026-08-24: a fresh pane took the
      // text silently and the field stayed empty. Clicking is what a person
      // does, and it is what makes the caret real.
      await this.clickRef(options.ref)
      await this.evaluateHelper(await this.inPlace(), `__hd.focus(${JSON.stringify(options.ref)})`)
    }
    const cdp = await this.inPlace()
    await cdp.send('Input.insertText', { text })
    await pause(120, cdp.actionSignal)
    if (options.submit) await this.key('Enter')
  }

  /** Sets a form control's value the way the page's own framework expects. */
  async fill(ref: string, value: string | boolean): Promise<unknown> {
    const cdp = await this.acting('site')
    return this.evaluateHelper(cdp, `__hd.fill(${JSON.stringify(ref)}, ${JSON.stringify(value)})`)
  }

  /** Hands a file input real files, which only the browser can do. */
  async upload(ref: string, files: readonly string[]): Promise<void> {
    const cdp = await this.acting('site', 'upload')
    const missing = hostFiles ? await hostFiles.missing(files) : files.filter((file) => !existsSync(file))
    if (missing.length) throw new Error(`No file at ${missing.join(', ')}.`)
    await cdp.send('DOM.enable')
    const handle = (await cdp.send('Runtime.evaluate', {
      expression: `${PAGE_HELPERS} __hd.lookup(${JSON.stringify(ref)})`,
      returnByValue: false,
    })) as { result?: { objectId?: string }; exceptionDetails?: { text?: string } }
    if (!handle.result?.objectId) {
      throw new Error(handle.exceptionDetails?.text ?? `${ref} is not a file input on this page.`)
    }
    await cdp.send('DOM.setFileInputFiles', { files: [...files], objectId: handle.result.objectId })
    await settle(200)
  }

  /** Evaluates an expression in the page; the JSON value comes back. */
  async evaluate(expression: string): Promise<unknown> {
    const cdp = await this.inPlace('devtools')
    return evaluateValue(cdp, expression)
  }

  /**
   * What is on the page and what can be acted on, as indented lines with
   * `ref_N` handles — the question a model asks before every other one.
   */
  async readPage(options: ReadPageOptions = {}): Promise<string> {
    const cdp = await this.acting('site')
    const call =
      options.format === 'text'
        ? `__hd.text(${JSON.stringify({ maxChars: options.maxChars })})`
        : `__hd.tree(${JSON.stringify({
            filter: options.filter ?? 'interactive',
            query: options.query,
            maxChars: options.maxChars,
          })})`
    return String(await this.evaluateHelper(cdp, call))
  }

  /** Back, forward, or reload — the three buttons a browser has. */
  async history(direction: 'back' | 'forward' | 'reload'): Promise<BrowserPage> {
    const cdp = await this.acting('site')
    if (direction === 'reload') {
      await cdp.send('Page.reload')
    } else {
      const history = (await cdp.send('Page.getNavigationHistory')) as {
        currentIndex?: number
        entries?: { id: number; url?: string }[]
      }
      const entries = history.entries ?? []
      const index = (history.currentIndex ?? 0) + (direction === 'back' ? -1 : 1)
      const entry = entries[index]
      if (!entry) throw new Error(`There is no page to go ${direction} to.`)
      // The page it goes to is a site of its own, asked about before it loads
      // and runs; the one it leaves was asked about above.
      await this.admit('site', typeof entry.url === 'string' ? entry.url : '')
      await cdp.send('Page.navigateToHistoryEntry', { entryId: entry.id })
    }
    await settle(1_200)
    return this.page()
  }

  /**
   * Waits for the page to reach a state, by asking it rather than sleeping.
   * A poll, not a lifecycle subscription: it is the same question in either
   * engine and it cannot miss an event that fired before the wait began.
   */
  async waitFor(options: WaitOptions = {}): Promise<boolean> {
    const cdp = await this.inPlace()
    if (options.ms !== undefined) {
      await pause(milliseconds(options.ms, 45_000), cdp.actionSignal)
      return true
    }
    const deadline = Date.now() + (options.timeoutMs ?? 10_000)
    const call = `__hd.settled(${JSON.stringify({
      selector: options.selector,
      text: options.text,
      gone: options.gone,
    })})`
    for (;;) {
      if ((await this.evaluateHelper(cdp, call)) === true) return true
      if (Date.now() > deadline) return false
      await pause(250, cdp.actionSignal)
      await this.admitted(cdp, ['site'])
    }
  }

  /** Device metrics, user agent, colour scheme, and being offline. */
  async emulate(options: EmulateOptions = {}): Promise<EmulateResult> {
    if (!options.reset) {
      pageDimension('Width', options.width)
      pageDimension('Height', options.height)
      pageScaleFactor(options.deviceScaleFactor)
    }
    const cdp = await this.admitted(await this.reach({ inPlace: true }), ['site'])
    const finish = async (viewport: BrowserViewport): Promise<EmulateResult> => {
      if (!options.screenshot) return viewport
      try {
        await this.admitted(cdp, ['site'])
        const shot = await this.picture(cdp, {}, options.screenshot === 'small')
        return { ...viewport, screenshot: shot.url, ...(options.screenshot === 'small' ? { factor: shot.factor } : {}) }
      } catch {
        // The device settings have already been applied.
        return viewport
      }
    }
    if (options.reset) {
      await cdp.send('Emulation.setUserAgentOverride', { userAgent: '' })
      await cdp.send('Emulation.setEmulatedMedia', { features: [] })
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false })
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      })
      if (cdp.paneViewport) return finish(await cdp.paneViewport({ reset: true }))
      await cdp.send('Emulation.clearDeviceMetricsOverride')
      await settle(200)
      return finish(await readViewport(cdp))
    }
    if (!cdp.paneViewport && (options.width !== undefined || options.height !== undefined ||
        options.mobile !== undefined || options.deviceScaleFactor !== undefined)) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: options.width ?? 0,
        height: options.height ?? 0,
        deviceScaleFactor: options.deviceScaleFactor ?? 0,
        mobile: options.mobile ?? false,
      })
    }
    if (options.userAgent) await cdp.send('Emulation.setUserAgentOverride', { userAgent: options.userAgent })
    if (options.colorScheme) {
      await cdp.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: options.colorScheme }],
      })
    }
    if (options.touch !== undefined) {
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: options.touch })
    }
    if (options.offline !== undefined) {
      await cdp.send('Network.emulateNetworkConditions', {
        offline: options.offline,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      })
    }
    if (cdp.paneViewport) return finish(await cdp.paneViewport(options))
    await settle(200)
    return finish(await readViewport(cdp))
  }

  /** What the page has logged, including what the browser logged about it. */
  async console(options: { limit?: number; onlyErrors?: boolean; pattern?: string; capturedOnly?: boolean } = {}): Promise<readonly ConsoleEntry[]> {
    if (options.capturedOnly) {
      this.runtime.owner(this.ctx).gate.assertBrowser()
      if (!currentBrowserIdentity() || !scopes.current().events.length) return []
    }
    const cdp = await this.acting('site')
    this.assertSubscribable(cdp, 'console messages')
    const state = scopes.current()
    let entries = consoleFrom(state.events)
    if (options.onlyErrors) entries = entries.filter((entry) => entry.level === 'error' || entry.level === 'warning')
    if (options.pattern) {
      const needle = options.pattern.toLowerCase()
      entries = entries.filter((entry) => entry.text.toLowerCase().includes(needle))
    }
    const limit = options.limit && options.limit > 0 ? options.limit : 100
    return entries.slice(-limit)
  }

  /** What the page asked for, and one answer in full when asked by id. */
  async network(
    options: { limit?: number; urlPattern?: string; requestId?: string } = {},
  ): Promise<readonly NetworkEntry[] | { body: string; base64: boolean }> {
    const cdp = await this.acting('site')
    this.assertSubscribable(cdp, 'network requests')
    if (options.requestId) {
      // A body is read only for a request the document in front made: an id
      // learned on an earlier page, whose site this call was never admitted
      // for, names nothing here (the read starts at the page's own document).
      const requestId = options.requestId
      const ours = scopes.current().events.some(
        (event) => event.method === 'Network.requestWillBeSent' && event.params?.['requestId'] === requestId,
      )
      if (!ours) throw new Error(REQUEST_NOT_ON_PAGE)
      const body = (await cdp.send('Network.getResponseBody', { requestId })) as {
        body?: string
        base64Encoded?: boolean
      }
      return { body: body.body ?? '', base64: body.base64Encoded === true }
    }
    const state = scopes.current()
    let entries = networkFrom(state.events)
    if (options.urlPattern) {
      const needle = options.urlPattern.toLowerCase()
      entries = entries.filter((entry) => entry.url.toLowerCase().includes(needle))
    }
    const limit = options.limit && options.limit > 0 ? options.limit : 100
    return entries.slice(-limit)
  }

  /**
   * Any DevTools method, with its own parameters — the escape hatch that
   * makes the rest of this file a convenience rather than a ceiling.
   *
   * This is not a hole in the permission model: everything above is the same
   * protocol, and a plugin that may click a page may already read it. What
   * it does mean is that `browser: true` grants the *browser*, which the
   * consent string says in those words.
   */
  async cdp(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    // A raw protocol call can reach every tab, cookie and download in this
    // browser, so it is asked about as the whole browser — naming the method
    // and the page it opens or acts on, so the person reads what that is.
    const clearMetrics = method === 'Emulation.clearDeviceMetricsOverride'
    const setMetrics = method === 'Emulation.setDeviceMetricsOverride'
    const cdp = await this.reach(clearMetrics || setMetrics ? { inPlace: true } : undefined)
    if (access && currentActor() === 'agent') {
      const expression = method === 'Runtime.evaluate' && typeof params.expression === 'string' ? params.expression : undefined
      const viewport = setMetrics ? readBrowserPageSize(params) : undefined
      await this.admit('browser', await browserWholeAddress(cdp, params), {
        method,
        ...(expression !== undefined ? { expression } : {}),
        ...(viewport ? { viewport } : {}),
      })
    }
    let result: unknown
    if ((clearMetrics || setMetrics) && cdp.paneViewport) {
      await cdp.paneViewport(clearMetrics ? { reset: true } : rawPaneMetrics(params))
      result = {}
    } else {
      result = await cdp.send(method, params)
    }
    await pump(cdp)
    return result ?? null
  }

  /** The raw event stream, for a domain the methods above do not model. */
  async events(options: { method?: string; limit?: number } = {}): Promise<readonly CdpEvent[]> {
    const cdp = await this.acting('browser')
    this.assertSubscribable(cdp, 'protocol events')
    // What arrived since the last call, collected under the access just given.
    await pump(cdp)
    const state = scopes.current()
    let kept = state.events
    if (options.method) {
      const prefix = options.method
      kept = kept.filter((event) => event.method === prefix || event.method.startsWith(`${prefix}.`))
    }
    const limit = options.limit && options.limit > 0 ? options.limit : 200
    return kept.slice(-limit)
  }

  async close(): Promise<void> {
    this.runtime.owner(this.ctx).gate.assertBrowser()
    const identity = currentBrowserIdentity(currentActor() === 'agent')
    // Closing reaches no site, but the browser is not the agent's to close
    // while the person has it.
    await this.admit('site', 'about:blank')
    const state = scopes.current()
    state.events = []
    await chromeFor(state).close()
    await installedEngine?.close(identity)
  }

  // ---------------------------------------------------------------- private

  /** An engine that cannot subscribe says so; an empty list would be a lie. */
  private assertSubscribable(cdp: CdpSender, what: string): void {
    if (!cdp.drain) {
      throw new Error(
        `This browser engine cannot report ${what} — it answers commands but does not deliver events. ` +
          'The Browser pane and a separate Chrome window both can.',
      )
    }
  }

  /** A helper call in the page, with its JSON parsed and its throw preserved. */
  private async evaluateHelper(cdp: CdpSender, call: string): Promise<unknown> {
    const raw = await evaluateValue(cdp, callHelper(call))
    if (typeof raw !== 'string') return raw
    try {
      return JSON.parse(raw) as unknown
    } catch {
      return raw
    }
  }

  private async locate(
    cdp: CdpSender,
    ref: string,
  ): Promise<{ x: number; y: number; width: number; height: number }> {
    const box = (await this.evaluateHelper(cdp, `__hd.rect(${JSON.stringify(ref)})`)) as {
      x?: number
      y?: number
      width?: number
      height?: number
    } | null
    if (!box || typeof box.x !== 'number' || typeof box.y !== 'number') {
      throw new Error(`${ref} could not be located on this page.`)
    }
    return { x: box.x, y: box.y, width: box.width ?? 0, height: box.height ?? 0 }
  }

  /** A target becomes a point: a ref through the page, pixels through the ratio. */
  private async aim(cdp: CdpSender, target: PointerTarget): Promise<{ x: number; y: number }> {
    if ('ref' in target) {
      const box = await this.locate(cdp, target.ref)
      return { x: box.x, y: box.y }
    }
    const ratio = await deviceRatio(cdp)
    return { x: target.x / ratio, y: target.y / ratio }
  }

  private async centre(cdp: CdpSender): Promise<{ x: number; y: number }> {
    const size = (await evaluateValue(
      cdp,
      'JSON.stringify({ x: Math.round(innerWidth / 2), y: Math.round(innerHeight / 2) })',
    )) as string
    try {
      return JSON.parse(size) as { x: number; y: number }
    } catch {
      return { x: 200, y: 200 }
    }
  }

  private async pointerAt(cdp: CdpSender, x: number, y: number, options: PointerOptions): Promise<void> {
    const button = options.button ?? 'left'
    const clickCount = Math.min(Math.max(options.count ?? 1, 1), 3)
    const mask = modifierMask(options.modifiers ?? [])
    const base = { x, y, button, clickCount, ...(mask ? { modifiers: mask } : {}) }
    await cdp.send('Input.dispatchMouseEvent', { ...base, type: 'mouseMoved', button: 'none', clickCount: 0 })
    // A double click is two full press/release pairs with a rising count,
    // not one event that says "2" — the page counts the pairs.
    for (let press = 1; press <= clickCount; press += 1) {
      const input = this.input(cdp, {})
      await input.run(() => input.send('Input.dispatchMouseEvent', { ...base, type: 'mousePressed', clickCount: press },
        () => ({ ...base, type: 'mouseReleased', clickCount: press })))
    }
    await pause(300, cdp.actionSignal)
  }
}

// ------------------------------------------------------------------- events

/** Drains whatever the engine has buffered into the service's own ring. */
async function pump(cdp: CdpSender, state = scopes.current()): Promise<void> {
  if (!cdp.drain) return
  let fresh: readonly CdpEvent[] = []
  try {
    fresh = await cdp.drain()
  } catch {
    return // A drain that fails must not fail the call that triggered it.
  }
  if (!fresh.length) return
  state.events.push(...fresh)
  if (fresh.some((event) => event.method === 'Page.frameNavigated')) state.events = [...currentDocumentEvents(state.events)]
  if (state.events.length > EVENT_CAP) state.events.splice(0, state.events.length - EVENT_CAP)
}

/**
 * The events of the document in front. What a page logged and fetched belongs
 * to the document that did it: a fresh document is a fresh console and a fresh
 * set of requests, whoever navigated, so a site the conversation may no longer
 * use is never read back through the next one's console. The cut is the main
 * frame's last commit; the new document's own requests, which start before it
 * commits, are kept by their loader, and the old document's are not.
 */
export const currentDocumentEvents = (events: readonly CdpEvent[]): readonly CdpEvent[] => {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!
    if (event.method !== 'Page.frameNavigated') continue
    const frame = (event.params?.['frame'] ?? {}) as { parentId?: unknown; loaderId?: unknown }
    if (frame.parentId !== undefined) continue
    const loader = typeof frame.loaderId === 'string' ? frame.loaderId : null
    const requests = new Set<unknown>()
    const started = loader === null ? [] : events.slice(0, index).filter((earlier) => {
      if (earlier.method === 'Network.requestWillBeSent' && earlier.params?.['loaderId'] === loader) {
        requests.add(earlier.params['requestId'])
        return true
      }
      return earlier.method.startsWith('Network.') && requests.has(earlier.params?.['requestId'])
    })
    return [...started, ...events.slice(index)]
  }
  return events
}

/** One `Runtime.consoleAPICalled` argument, as the text a person would read. */
const argumentText = (argument: Record<string, unknown>): string => {
  if ('value' in argument) return typeof argument['value'] === 'string' ? argument['value'] : JSON.stringify(argument['value'])
  const preview = argument['preview'] as { properties?: { name: string; value?: string }[] } | undefined
  if (preview?.properties) {
    return `{ ${preview.properties.map((property) => `${property.name}: ${property.value ?? '…'}`).join(', ')} }`
  }
  return String(argument['description'] ?? argument['type'] ?? '')
}

/**
 * The shell's own voice, which is not the page's.
 *
 * A guest inside the desktop pane is an Electron `<webview>`, and Electron
 * logs its security advice into that guest's console. Reporting it as
 * something the page said would send an agent looking for a Content-Security
 * -Policy bug in code that has none. Observed 2026-08-24 in the pane; the
 * source URL is the only thing that distinguishes it, and it is enough.
 */
const isShellNoise = (url: string | undefined): boolean => url?.startsWith('node:electron/') === true

/** The console view, derived from the raw ring rather than kept beside it. */
const consoleFrom = (events: readonly CdpEvent[]): ConsoleEntry[] => {
  const out: ConsoleEntry[] = []
  for (const event of events) {
    if (event.method === 'Runtime.consoleAPICalled') {
      const args = (event.params['args'] as Record<string, unknown>[] | undefined) ?? []
      const frame = (
        event.params['stackTrace'] as { callFrames?: { url?: string; lineNumber?: number }[] } | undefined
      )?.callFrames?.[0]
      if (isShellNoise(frame?.url)) continue
      out.push({
        level: String(event.params['type'] ?? 'log'),
        text: args.map(argumentText).join(' '),
        ...(frame?.url ? { url: frame.url } : {}),
        ...(frame?.lineNumber !== undefined ? { line: frame.lineNumber + 1 } : {}),
      })
    } else if (event.method === 'Runtime.exceptionThrown') {
      const details = event.params['exceptionDetails'] as
        | { text?: string; url?: string; lineNumber?: number; exception?: { description?: string } }
        | undefined
      out.push({
        level: 'error',
        text: details?.exception?.description ?? details?.text ?? 'an uncaught exception',
        ...(details?.url ? { url: details.url } : {}),
        ...(details?.lineNumber !== undefined ? { line: details.lineNumber + 1 } : {}),
      })
    } else if (event.method === 'Log.entryAdded') {
      const entry = event.params['entry'] as
        | { level?: string; text?: string; url?: string; lineNumber?: number }
        | undefined
      if (isShellNoise(entry?.url)) continue
      // The browser's own log: a blocked mixed-content load, a CSP refusal, a
      // 404 for a stylesheet. None of it reaches `console.log`, and all of it
      // is what the page is actually complaining about.
      out.push({
        level: String(entry?.level ?? 'info'),
        text: String(entry?.text ?? ''),
        ...(entry?.url ? { url: entry.url } : {}),
        ...(entry?.lineNumber !== undefined ? { line: entry.lineNumber + 1 } : {}),
      })
    }
  }
  return out
}

/** The network view: one row per request, folded from its four events. */
/**
 * Parameter names that carry a credential rather than describe a request.
 *
 * A token in a query string is the page's own defect — it is in the address
 * bar, the server's access log and the referer header before this file ever
 * sees it. But `browser_network` is where it would land in a *transcript*,
 * which outlives all three, so the values go and the names stay: an agent
 * debugging a request needs to know the parameter was sent and which one it
 * was, never what it said. `code` is in the list because an OAuth
 * authorization code is one exchange away from a session; a country code
 * redacted by mistake costs a moment's confusion, the other way costs an
 * account.
 */
const SECRET_PARAM = new Set([
  'password', 'passwd', 'pwd', 'pass', 'secret', 'token', 'access_token', 'id_token',
  'refresh_token', 'auth', 'authorization', 'apikey', 'api_key', 'key', 'otp', 'code',
  'credential', 'credentials', 'session', 'sessionid', 'session_id', 'jwt', 'sig', 'signature',
])

const secretParam = (name: string): boolean => {
  const lower = name.toLowerCase()
  return SECRET_PARAM.has(lower) || /[_-](token|secret|key|password|pwd)$/.test(lower)
}

/** The same URL with any credential-shaped query value replaced. */
const scrubUrl = (raw: string): string => {
  if (!raw.includes('?')) return raw
  try {
    const url = new URL(raw)
    let touched = false
    for (const name of [...url.searchParams.keys()]) {
      if (!secretParam(name)) continue
      url.searchParams.set(name, '(hidden)')
      touched = true
    }
    // Only re-serialise when something was actually redacted: searchParams
    // re-encodes the whole query, and a URL that changed shape without
    // changing meaning is a URL an agent cannot match against its own logs.
    return touched ? url.toString() : raw
  } catch {
    // Not a URL this runtime can parse (a data: or blob: with a stray "?").
    return raw
  }
}

const networkFrom = (events: readonly CdpEvent[]): NetworkEntry[] => {
  const rows = new Map<string, NetworkEntry>()
  for (const event of events) {
    const id = String(event.params['requestId'] ?? '')
    if (!id) continue
    const existing = rows.get(id)
    if (event.method === 'Network.requestWillBeSent') {
      const request = event.params['request'] as { method?: string; url?: string } | undefined
      rows.set(id, {
        requestId: id,
        method: String(request?.method ?? 'GET'),
        url: scrubUrl(String(request?.url ?? '')),
        ...(event.params['type'] ? { resourceType: String(event.params['type']) } : {}),
      })
    } else if (event.method === 'Network.responseReceived' && existing) {
      const response = event.params['response'] as
        | { status?: number; statusText?: string; mimeType?: string }
        | undefined
      rows.set(id, {
        ...existing,
        ...(response?.status !== undefined ? { status: response.status } : {}),
        ...(response?.statusText ? { statusText: response.statusText } : {}),
        ...(response?.mimeType ? { mimeType: response.mimeType } : {}),
      })
    } else if (event.method === 'Network.loadingFinished' && existing) {
      rows.set(id, { ...existing, bytes: Number(event.params['encodedDataLength'] ?? 0) })
    } else if (event.method === 'Network.loadingFailed' && existing) {
      rows.set(id, { ...existing, error: String(event.params['errorText'] ?? 'failed') })
    }
  }
  const out = [...rows.values()]
  return out.length > REQUEST_CAP ? out.slice(out.length - REQUEST_CAP) : out
}

/**
 * The keys `key` takes by name, and what each must look like to the page.
 *
 * One list, and the error a wrong name gets is written from it — because
 * the two were written separately once and disagreed. The message told
 * callers to press `space`; the table held only the literal `' '`. An agent
 * that read the message and retried with the word it was handed failed
 * again, and again, with no third thing to try. Observed on 2026-09-07, on
 * a game whose start screen read "PRESS SPACE OR CLICK TO START".
 *
 * `key` is what the DOM sees, which is not always what the caller typed: a
 * page listening for `event.key === ' '` has to receive the space itself,
 * so a name is a spelling of a key and never reaches the page as one.
 */
/**
 * The US-layout key under each character that is not a letter or a digit. A
 * shifted character names the key it is typed on (`?` is `Slash`); whether
 * Shift is held is the caller's to say.
 */
const PUNCTUATION_KEYS: Readonly<Record<string, readonly [code: string, keyCode: number]>> = {
  ',': ['Comma', 188], '<': ['Comma', 188],
  '.': ['Period', 190], '>': ['Period', 190],
  '/': ['Slash', 191], '?': ['Slash', 191],
  ';': ['Semicolon', 186], ':': ['Semicolon', 186],
  "'": ['Quote', 222], '"': ['Quote', 222],
  '[': ['BracketLeft', 219], '{': ['BracketLeft', 219],
  ']': ['BracketRight', 221], '}': ['BracketRight', 221],
  '\\': ['Backslash', 220], '|': ['Backslash', 220],
  '-': ['Minus', 189], '_': ['Minus', 189],
  '=': ['Equal', 187], '+': ['Equal', 187],
  '`': ['Backquote', 192], '~': ['Backquote', 192],
  '!': ['Digit1', 49], '@': ['Digit2', 50], '#': ['Digit3', 51], $: ['Digit4', 52], '%': ['Digit5', 53],
  '^': ['Digit6', 54], '&': ['Digit7', 55], '*': ['Digit8', 56], '(': ['Digit9', 57], ')': ['Digit0', 48],
}

/**
 * The DOM `code` and virtual key code of the key a character is typed on, for
 * a shortcut. `Key${upper}` was right for letters alone: ⌘1 went out as `Key1`
 * and ⌘, as `Key,`, neither of which is a key, so a page reading `event.code`
 * never saw the shortcut (#44). Null for a character off the US layout.
 */
export const characterKey = (character: string): { readonly code: string; readonly keyCode: number } | null => {
  if (/^[a-z]$/i.test(character)) {
    const upper = character.toUpperCase()
    return { code: `Key${upper}`, keyCode: upper.charCodeAt(0) }
  }
  if (/^[0-9]$/.test(character)) return { code: `Digit${character}`, keyCode: character.charCodeAt(0) }
  const known = PUNCTUATION_KEYS[character]
  return known ? { code: known[0], keyCode: known[1] } : null
}

const NAMED_KEYS: Readonly<Record<string, { key: string; keyCode: number; code: string }>> = {
  Enter: { key: 'Enter', keyCode: 13, code: 'Enter' },
  Tab: { key: 'Tab', keyCode: 9, code: 'Tab' },
  Escape: { key: 'Escape', keyCode: 27, code: 'Escape' },
  Backspace: { key: 'Backspace', keyCode: 8, code: 'Backspace' },
  Delete: { key: 'Delete', keyCode: 46, code: 'Delete' },
  Home: { key: 'Home', keyCode: 36, code: 'Home' },
  End: { key: 'End', keyCode: 35, code: 'End' },
  PageUp: { key: 'PageUp', keyCode: 33, code: 'PageUp' },
  PageDown: { key: 'PageDown', keyCode: 34, code: 'PageDown' },
  ArrowLeft: { key: 'ArrowLeft', keyCode: 37, code: 'ArrowLeft' },
  ArrowUp: { key: 'ArrowUp', keyCode: 38, code: 'ArrowUp' },
  ArrowRight: { key: 'ArrowRight', keyCode: 39, code: 'ArrowRight' },
  ArrowDown: { key: 'ArrowDown', keyCode: 40, code: 'ArrowDown' },
  space: { key: ' ', keyCode: 32, code: 'Space' },
}

/** Every name `key` answers to, in the order it offers them. */
export const KEY_NAMES: readonly string[] = Object.keys(NAMED_KEYS)

const KEY_BY_FOLDED_NAME = new Map(
  Object.entries(NAMED_KEYS).map(([name, spec]) => [name.toLowerCase(), spec] as const),
)

/**
 * A caller's name for a key, as the event the page has to receive.
 *
 * Case folds, the way `modifierMask` below already folds `Cmd` and `cmd`: a
 * name that differs from the offer by its case is the same key, and
 * answering it with "unknown" starts the retry loop this exists to end. The
 * space character resolves here rather than falling through to the
 * single-character path, so a page that only listens for keydown hears one.
 */
export const namedKey = (key: string): { key: string; keyCode: number; code: string } | undefined =>
  KEY_BY_FOLDED_NAME.get(key === ' ' ? 'space' : key.toLowerCase())

/** What a name nobody has is answered with: this table, spelled out in full. */
export const unknownKeyMessage = (key: string): string =>
  `Unknown key ${JSON.stringify(key)} — use ${KEY_NAMES.join(', ')}, or a single character.`

/** CDP's modifier bitmask: Alt 1, Ctrl 2, Meta 4, Shift 8. */
const modifierMask = (modifiers: readonly string[]): number => {
  let mask = 0
  for (const modifier of modifiers) {
    switch (modifier.toLowerCase()) {
      case 'alt':
      case 'option':
        mask |= 1
        break
      case 'ctrl':
      case 'control':
        mask |= 2
        break
      case 'meta':
      case 'cmd':
      case 'command':
        mask |= 4
        break
      case 'shift':
        mask |= 8
        break
      default:
        throw new Error(`Unknown modifier ${JSON.stringify(modifier)} — use Alt, Ctrl, Meta or Shift.`)
    }
  }
  return mask
}

/** `Runtime.evaluate`, with the page's own throw turned into ours. */
async function evaluateValue(cdp: CdpSender, expression: string): Promise<unknown> {
  const result = (await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  })) as {
    result?: { value?: unknown; description?: string }
    exceptionDetails?: { text?: string; exception?: { description?: string } }
  }
  if (result.exceptionDetails) {
    throw new Error(
      result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? 'the expression threw',
    )
  }
  return result.result?.value
}

// ------------------------------------------------------------ system browser

/** `open` on macOS, `start` on Windows, `xdg-open` elsewhere. */
const handToSystem = (url: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const [command, args] =
      process.platform === 'darwin'
        ? ['open', [url]]
        : process.platform === 'win32'
          ? ['cmd', ['/c', 'start', '', url]]
          : ['xdg-open', [url]]
    const child = spawn(command, args, { stdio: 'ignore', detached: true })
    child.on('error', (error: Error) => reject(new Error(`The default browser could not be opened: ${error.message}`)))
    child.unref()
    resolve()
  })

/**
 * The default browser, which cannot be driven. Every tool but `browser_open`
 * fails here, and the message says what to change rather than what broke —
 * this is a setting, not a fault.
 */
const systemEngine: BrowserEngine = {
  ensure() {
    return Promise.reject(
      new Error(
        'Pages are set to open in your default browser, which HarnessDesk cannot see into or click. ' +
          'Only opening a page works. For screenshots, clicks and reading the page, ' +
          'set Settings → Browser → Pages open to “In HarnessDesk” or “In a separate window”.',
      ),
    )
  },
  close() {
    return Promise.resolve()
  },
}

// ------------------------------------------------------------ Chrome engine

/**
 * SIGTERM, then SIGKILL, then give up — resolving when the child is gone.
 *
 * The wait is the point. `close()` used to hang its profile sweep off the
 * child's `exit` event and return before that event, and both quit paths end
 * the process a moment later: `bin.ts` exits after the log flush, and the
 * desktop's `before-quit` calls `app.quit()`. Chrome takes longer to go than a
 * log flush takes, so the event reached a process that was no longer there and
 * the throwaway profile stayed on disk — exactly what "not kept" promises will
 * not happen (#243).
 *
 * Bounded twice, because a quit must not hang on a browser. The escalation to
 * SIGKILL is the one this already had; the second timer is for the case SIGKILL
 * cannot answer — a process wedged in uninterruptible I/O — after which the
 * sweep runs anyway, which is no worse than the old behaviour and no longer
 * the normal path.
 */
const stopped = (child: ChildProcess): Promise<void> =>
  new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve()
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(escalate)
      clearTimeout(abandon)
      resolve()
    }
    child.once('exit', finish)
    const escalate = setTimeout(() => child.kill('SIGKILL'), 3_000)
    const abandon = setTimeout(finish, 5_000)
    escalate.unref()
    abandon.unref()
    child.kill('SIGTERM')
  })

/**
 * Test hook: the Chrome the next `close()` acts on, without starting one.
 *
 * `ensureChrome` fills these in for real. A test that wants to prove what
 * `close()` *waits* for cannot start a browser — a CI runner has none — and the
 * question is about the child's lifetime, which any child process can stand in
 * for.
 */
export const setChromeProcess = (child: ChildProcess | null, disposableDir: string | null): void => {
  const state = scopes.forProfile('default')
  state.child = child
  state.disposableDir = disposableDir
  state.profileDir = disposableDir
}

/** The user's own Chrome, headed, in a profile of its own — the headless host's engine. */
const chromeFor = (state: BrowserState): BrowserEngine => ({
  async ensure() {
    state.starting ??= ensureChrome(state).finally(() => {
      state.starting = null
    })
    await state.starting
    const connection = state.connection
    if (!connection) throw new Error('No browser is open.')
    return {
      tabSignal: connection.tab.signal,
      documentSignal: () => connection.document.signal,
      send: (method, params) => {
        if (connection !== state.connection) throw new Error('The driven browser tab changed.')
        return send(state, method, params ?? {})
      },
      drain: () => Promise.resolve(connection.events.splice(0)),
    }
  },
  async close() {
    const child = state.child
    state.connection?.tab.abort(new Error('The browser closed.'))
    state.connection?.socket.close()
    state.connection = null
    state.child = null
    if (state.profileDir) rmSync(join(state.profileDir, 'DevToolsActivePort'), { force: true })
    // A profile that is not kept goes with the browser: nothing an agent
    // signed into outlives the session, which is what "not kept" promises.
    const disposable = state.disposableDir
    state.disposableDir = null
    /* Awaited, not hung off `exit` and forgotten. A browser that had already
       died resolves at once, which is the case the old code special-cased; the
       one it got wrong was the browser still running, because nothing waited
       for it and the process removing the profile was about to end (#243). */
    if (child) await stopped(child)
    if (disposable) rmSync(disposable, { recursive: true, force: true })
  },
})

/**
 * The browser a confined plugin process drives, run in its parent: the
 * placement the settings name for the identity's profile, as the process
 * would have chosen itself — `pane` when this process has one, a separate
 * Chrome otherwise, and the refusal `system` gives for anything but opening.
 */
export const placedBrowserEngine = (pane: BrowserEngine | null): BrowserEngine => {
  const placed = (identity: BrowserIdentity | undefined): BrowserEngine => {
    const state = scopes.forProfile(identity?.profile ?? 'default')
    switch (settingsFor(state).placement) {
      case 'window':
        return chromeFor(state)
      case 'system':
        return systemEngine
      default:
        return pane ?? chromeFor(state)
    }
  }
  return {
    ensure: (identity, options) => placed(identity).ensure(identity, options),
    close: (identity) => placed(identity).close(identity),
  }
}

/**
 * Hands a page to the person's default browser for a confined plugin
 * process. Only a web address: `open` would start an application or open a
 * file for any other scheme, which is not what "open this page" grants.
 */
export const handPageToSystem = async (url: string): Promise<void> => {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('Only a web address can be opened in the default browser.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only a web address can be opened in the default browser.')
  }
  await handToSystem(parsed.href)
}

export const chromeEngine: BrowserEngine = {
  ensure: () => chromeFor(scopes.forProfile('default')).ensure(),
  close: () => chromeFor(scopes.forProfile('default')).close(),
}

async function ensureChrome(state: BrowserState): Promise<void> {
    const settings = settingsFor(state)
    if (state.connection && state.connection.socket.readyState === WebSocket.OPEN) return
    state.connection = null

    // A browser the user *named* is not a hint. If it is not there, that is
    // the error — falling back to whatever else is installed would start a
    // different browser than the one they asked for and say nothing.
    // The messages name the rows as Settings › Browser draws them — "Which
    // browser", "Pages open" — because a person reads them to find the row.
    const chosen = process.env['HARNESSDESK_BROWSER_BINARY'] ?? settings.binary?.trim()
    if (chosen && !existsSync(chosen)) {
      throw new Error(
        `No browser was found at ${chosen}. Check Settings → Browser → Which browser.`,
      )
    }
    const binary = chosen ?? CHROME_PATHS.find((path) => existsSync(path))
    if (!binary) {
      throw new Error(
        'No Chrome or Chromium was found on this machine. Install Google Chrome, ' +
          'or name one under Settings → Browser → Which browser.',
      )
    }

    // A kept profile is the agent's own standing browser — its logins
    // survive a restart, and none of them are the person's. A profile that
    // is not kept is thrown away with the process, so nothing an agent
    // signs into outlives the session.
    // Kept: the desk's standing profile. Not kept: a directory made for this
    // browser and removed with it — its own, never the kept one, which used
    // to be reused whenever a kept browser had run first in the same host.
    const profile = join(
      (state.profile === 'default' ? process.env['HARNESSDESK_BROWSER_PROFILE'] : undefined) ??
        (settings.keepProfile === false
          ? (state.disposableDir ??= disposableProfile())
          : (settings.profileDir ?? join(homedir(), '.harnessdesk', 'browser-profile'))),
    )
    mkdirSync(profile, { recursive: true })
    rmSync(join(profile, 'DevToolsActivePort'), { force: true })
    state.profileDir = profile
    // Where this window's downloads wait for the person's word. What an
    // earlier connection left there was never kept, so it goes now.
    const staging = join(profile, 'HarnessDesk held downloads')
    rmSync(staging, { recursive: true, force: true })
    mkdirSync(staging, { recursive: true })

    if (!state.child || state.child.exitCode !== null) {
      state.child = spawn(
        binary,
        [
          '--remote-debugging-port=0',
          `--user-data-dir=${profile}`,
          `--window-size=${VIEWPORT.width},${VIEWPORT.height + 88}`,
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-session-crashed-bubble',
          'about:blank',
        ],
        { stdio: ['ignore', 'ignore', 'ignore'], detached: false },
      )
      const child = state.child
      state.child.on('exit', () => {
        if (state.child !== child) return
        state.child = null
        state.connection = null
      })
    }

    // Chrome writes DevToolsActivePort once the debugger is listening.
    const port = await awaitPort(profile)
    const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as {
      type: string
      webSocketDebuggerUrl?: string
    }[]
    const target = list.find((entry) => entry.type === 'page' && entry.webSocketDebuggerUrl)
    if (!target?.webSocketDebuggerUrl) throw new Error('Chrome exposed no page to attach to.')

    const socket = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Chrome did not accept the DevTools connection.')), CDP_TIMEOUT_MS)
      socket.addEventListener('open', () => {
        clearTimeout(timer)
        resolve()
      })
      socket.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new Error('The DevTools connection failed.'))
      })
    })

    const connection: CdpConnection = { tab: new AbortController(), document: new AbortController(), socket, pending: new Map(), events: [], nextId: 0 }
    // No download item here is the desk's to pause, so each file is saved
    // aside and kept on the person's word, as the pane's would be.
    const held = new HeldDownloads({
      staging,
      downloads: join(homedir(), 'Downloads'),
      ask: (url, signal) => access?.download?.(state.profile, url, signal) ?? null,
      cancel: (guid) => send(state, 'Browser.cancelDownload', { guid }),
    })
    socket.addEventListener('message', (event) => {
      let message: { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message?: string } }
      try {
        message = JSON.parse(String(event.data)) as typeof message
      } catch {
        return
      }
      // No id and a method: this is the browser talking, not answering.
      if (message.id === undefined) {
        if (!message.method) return
        if (message.method.startsWith('Browser.download')) held.event(message.method, message.params ?? {})
        const frame = message.params?.frame as { id?: string; parentId?: string } | undefined
        const top = message.method === 'Page.frameNavigated' && !frame?.parentId
        if (top && frame?.id) connection.mainFrame = frame.id
        const within = message.method === 'Page.navigatedWithinDocument' &&
          (!connection.mainFrame || message.params?.frameId === connection.mainFrame)
        if (top || within) {
          connection.document.abort(new Error('The page navigated.'))
          connection.document = new AbortController()
        }
        connection.events.push({ method: message.method, params: message.params ?? {} })
        if (connection.events.length > EVENT_CAP) connection.events.splice(0, connection.events.length - EVENT_CAP)
        return
      }
      const waiter = connection.pending.get(message.id)
      if (!waiter) return
      connection.pending.delete(message.id)
      if (message.error) waiter.reject(new Error(message.error.message ?? 'CDP error'))
      else waiter.resolve(message.result)
    })
    socket.addEventListener('close', () => {
      connection.tab.abort(new Error('The browser tab closed.'))
      for (const waiter of connection.pending.values()) waiter.reject(new Error('Chrome closed the connection.'))
      connection.pending.clear()
      held.dispose()
      if (state.connection === connection) state.connection = null
    })
    state.connection = connection
    await send(state, 'Page.enable', {})
    await send(state, 'Runtime.enable', {})
    // Console and network are what makes this a debugger rather than a
    // remote control. A browser that refuses either still drives.
    await enableQuietly(state, ['Log.enable', 'Network.enable'])
    // Downloads are saved aside, by id, and announced, for `HeldDownloads`.
    // A browser that cannot do that refuses them rather than letting one
    // past the person's question.
    try {
      await send(state, 'Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: staging, eventsEnabled: true })
    } catch {
      try {
        await send(state, 'Page.setDownloadBehavior', { behavior: 'deny' })
      } catch {
        // An engine with neither has no downloads to hold.
      }
    }
  }

/** Domains whose absence is a smaller loss than a failed `browser_open`. */
async function enableQuietly(state: BrowserState, methods: readonly string[]): Promise<void> {
  for (const method of methods) {
    try {
      await send(state, method, {})
    } catch {
      // An engine without this domain reports it at the read, by name.
    }
  }
}

async function awaitPort(profile: string): Promise<number> {
    const file = join(profile, 'DevToolsActivePort')
    const deadline = Date.now() + CDP_TIMEOUT_MS
    for (;;) {
      try {
        const port = Number(readFileSync(file, 'utf8').split('\n')[0])
        if (Number.isFinite(port) && port > 0) return port
      } catch {
        // not written yet
      }
      if (Date.now() > deadline) throw new Error('Chrome did not start its DevTools listener in time.')
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  }

function send(state: BrowserState, method: string, params: Record<string, unknown>): Promise<unknown> {
    const connection = state.connection
    if (!connection) return Promise.reject(new Error('No browser is open.'))
    const id = ++connection.nextId
    connection.socket.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        connection.pending.delete(id)
        reject(new Error(`${method} timed out after ${CDP_TIMEOUT_MS}ms.`))
      }, CDP_TIMEOUT_MS)
      connection.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
    })
  }

/**
 * Device pixels per CSS pixel, asked of the page itself.
 *
 * Not cached: the browser pane's device presets change it under us, and a
 * stale ratio is a click in the wrong place — the failure this exists to
 * prevent. A page that will not answer is treated as 1, which is what every
 * non-Retina display reports anyway.
 */
async function deviceRatio(cdp: CdpSender): Promise<number> {
  try {
    const result = (await cdp.send('Runtime.evaluate', {
      expression: 'window.devicePixelRatio',
      returnByValue: true,
    })) as { result?: { value?: unknown } }
    const ratio = Number(result.result?.value)
    return Number.isFinite(ratio) && ratio > 0 ? ratio : 1
  } catch {
    return 1
  }
}

/** A short breath for the page to react; never a load-event wait that can hang. */
function settle(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Test hook: a throwaway profile under tmp, cleaned by the caller. */
export const disposableProfile = (): string =>
  // `mkdtemp`, not a timestamp: two browsers started in the same millisecond
  // were handed the same directory, and a profile shared by two Chromes is
  // one Chrome refusing to start.
  mkdtempSync(join(tmpdir(), 'hd-browser-'))
