import type { MachinesBridge } from './machines'
import { browserProfileStorageName, isBrowserProfile, type BrowserPageSize } from '@harnessdesk/protocol'

interface BrowserViewportRequest extends Partial<BrowserPageSize> {
  readonly request: number
  readonly expiresAt: number
  readonly profile: string | null
  readonly webContentsId: number
  readonly reset?: boolean
}

type BrowserViewportReply = Pick<BrowserViewportRequest, 'request' | 'webContentsId'> &
  ((BrowserPageSize & { readonly scale: number }) | { readonly error: string })
/**
 * The Electron bridge, as the renderer sees it.
 *
 * Everything here is optional: HarnessDesk also runs in a plain browser against
 * the standalone host, so each call degrades to a no-op rather than assuming the
 * shell is present.
 */

/** One agent, as the menu bar's status item lists it. */
export interface TrayAgent {
  /** The runtime id, so a row can act on the agent it names. */
  readonly id: string
  readonly name: string
  /** What it has left, said the way the header strip says it. */
  readonly detail: string
  readonly needsSignIn: boolean
  /**
   * The agent the next Send goes to — the one whose figure the menu bar shows.
   */
  readonly current: boolean
  /**
   * Whose mark to draw beside the name — a lobe-icons key, the same one
   * `brandForRuntime` (`@harnessdesk/protocol`) gives every other surface. The shell keeps a rendered
   * image per key, because a menu item's image is a raster and the shell has
   * no build step of its own. Null when the agent has no mark of ours.
   */
  readonly brand: string | null
  /**
   * Percent left on the binding lane, for the meter drawn beside the mark.
   * Null when the agent reports nothing to draw — no account, no lane, or a
   * figure the source did not give. A row with no reading gets no bar; a
   * permanent empty track teaches people to stop looking.
   */
  readonly left: number | null
}

export interface TraySummary {
  /**
   * The current agent's figure — what it has left, or when it is back if it is
   * out. Empty when there is no current agent, no reading, or a sign-in to do.
   */
  readonly title: string
  /** Whose figure the title is, in the menu's own words. */
  readonly tooltip: string
  readonly agents: readonly TrayAgent[]
}

/** A prompt link as the shell parsed it. Untrusted text, for a draft only. */
export interface PromptLink {
  readonly repo: string
  readonly prompt: string
  readonly pr: number | null
  readonly flow: string | null
}

export type UpdateLine = 'stable' | 'beta'
export interface AppUpdateFact {
  readonly label: string
  readonly enabled: boolean
  /** The running version, the releases this install follows, and when a check last found nothing newer. */
  readonly version?: string
  readonly line?: UpdateLine
  readonly checkedAt?: number | null
  /** The last check on this line could not be made. */
  readonly couldNotCheck?: boolean
  /** A version already downloaded, which installs at the next quit. */
  readonly ready?: string | null
}

/**
 * A plugin's page, as the shell saw it: ready once its page said so,
 * page-gone when only the page failed, closed when the desk closed it, and
 * why. `guestId` is the page's web contents, so a note about a page already
 * replaced is not taken for the one now drawn.
 */
export interface AppPageNote {
  readonly pluginId: string
  readonly state: 'ready' | 'page-gone' | 'closed'
  readonly guestId?: number
  readonly cause?: 'not-text' | 'too-large' | 'flood' | 'stale' | 'lost'
}

/** A page asks the person to run one of its plugin's commands, and waits to hear how that ended (`answerAppPage`). */
export interface AppPageAsk {
  readonly pluginId: string
  readonly state: 'run'
  readonly guestId: number
  readonly id: number
  readonly name: string
  readonly argument: string
}

/** The page that asked is gone, and its question with it. */
export interface AppPageAskWithdrawn {
  readonly pluginId: string
  readonly state: 'run-withdrawn'
  readonly guestId: number
  readonly id: number
}

export type AppPageEvent = AppPageNote | AppPageAsk | AppPageAskWithdrawn

/** The desk's own state, lent to every open page: whether it is online, its look, and whether that is light or dark. */
export interface AppDeskState {
  readonly online?: boolean
  readonly tokens?: Readonly<Record<string, string>>
  readonly scheme?: 'light' | 'dark'
}

export interface DesktopBridge {
  readonly machines?: MachinesBridge
  readAppUpdate?(): Promise<AppUpdateFact | null>
  onAppUpdate?(handler: (fact: AppUpdateFact | null) => void): () => void
  appUpdateAction?(): void
  /** Follows the finished releases, or the betas as well. Answers with the facts as they are then. */
  setUpdateLine?(line: UpdateLine): Promise<AppUpdateFact | null>
  readonly platform: string
  openExternal(url: string): void
  setTitle(title: string): void
  /** The selected global profile picture, applied to the macOS Dock when available. */
  setDockIcon?(avatar: string | null): void
  /**
   * The appearance choice, handed to the shell's native theme. Only the
   * desktop build has one; it is what the browser pane's page reads as
   * `prefers-color-scheme`, so an explicit Light or Dark reaches sites too.
   */
  setTheme?(theme: 'light' | 'dark' | 'system'): void
  /** Settings › Appearance › Text size: the window's zoom, as Chromium's own ⌘+ sets it. */
  setZoomFactor?(factor: number): void
  /**
   * What the menu bar's status item says. The renderer already decides what
   * every plan has left; handing over the finished sentence is what keeps the
   * status item and the header strip from disagreeing.
   */
  setTraySummary?(summary: TraySummary): void
  onShortcut(handler: (name: string) => void): () => void
  /**
   * A clicked macOS notification, naming the conversation it was about. The
   * shell has already brought the window forward; the renderer's job is to
   * open that conversation.
   */
  onOpenSession?(handler: (request: { runtime: string; sessionId: string }) => void): () => void
  onOpenGoal?(handler: (request: { goal: string }) => void): () => void
  /**
   * A prompt link the OS opened (`harnessdesk://new`), already parsed and
   * bounded by the shell. Subscribing takes any link that is waiting; each
   * link reaches one handler once. It fills a draft and nothing else.
   */
  onPromptLink?(handler: (link: PromptLink) => void): () => void
  /**
   * The browser pane's side of the agent-driven browser. The pane reports
   * its `<webview>` by id once the page can be driven, and says when it
   * goes; the shell asks for the pane to be shown or closed when a tool
   * needs it. Absent in the browser build, where tools drive Chrome instead.
   */
  browserReady?(request: { profile: string | null; webContentsId: number }): void
  /**
   * Plugins' own screens (`desktop/electron/app-pages.mjs`). The desk
   * prepares a page's sealed session before drawing it, lends its pages its
   * look and its online state, hears when one is ready, gone, or closed, and
   * puts a page's question to the person.
   * Absent in a plain browser, where no app page is shown.
   */
  readonly appPages?: {
    prepare?(pluginId: string): Promise<boolean>
    setDesk(state: AppDeskState): void
    onEvent(handler: (event: AppPageEvent) => void): () => void
    /** What the desk last knew of one guest, for a window that may have missed it saying so. */
    state?(guestId: number): Promise<AppPageNote | null>
    /** How a page's question ended: whether its command ran, or why it could not. */
    ran?(guestId: number, id: number, outcome: boolean | { readonly error: string }): void
  }
  browserGone?(request: { profile: string | null; webContentsId: number | null }): void
  browserFocused?(request: number): void
  onBrowserViewport?(handler: (request: BrowserViewportRequest) => void): () => void
  browserViewportReady?(reply: BrowserViewportReply): void
  /**
   * The shell asking for one tab to be laid out where it can draw, around a
   * screenshot (`on`), and to be put back after it. `browserPainting` answers
   * once it has been painted there, and says whether the tab had to move.
   */
  onBrowserPaint?(handler: (request: { request: number; webContentsId: number; on: boolean }) => void): () => void
  browserPainting?(request: number, moved: boolean): void
  onBrowserShow?(handler: (request: { profile: string | null; url: string }) => void): () => void
  onBrowserClose?(handler: (request: { profile: string | null }) => void): () => void
  /**
   * The shell asking for the driven tab to be brought forward, which it does
   * before every tool command: Chromium freezes a `<webview>` nobody is
   * looking at, so a backgrounded tab screenshots stale.
   */
  onBrowserFocus?(handler: (request: { profile: string | null; request: number }) => void): () => void
  /**
   * Photographs one of the pane's tabs — named by `webContents` id, which
   * the shell checks against the tabs the pane itself reported — and writes
   * it where the save dialog says. Resolves to the path, or null if the
   * person cancelled.
   */
  saveBrowserScreenshot?(webContentsId: number, name: string): Promise<string | null>
  /** Empties the browser pane's persistent partition. */
  clearAllBrowserData?(): Promise<void>
  clearBrowserData?(profile?: string | null): Promise<void>
  /**
   * Runs the annotation overlay's code in an *isolated world* of one of the
   * pane's tabs, named by `webContents` id and checked in the shell to be a
   * guest of this window. Isolated, so the page can neither see the
   * overlay's state nor answer in its place — `executeJavaScript` on the
   * `<webview>` itself runs in the page's own world, where a hostile page
   * could pre-plant `__hdAnnotate` and feed fabricated marks to the
   * composer.
   */
  annotateInPage?(webContentsId: number, code: string): Promise<unknown>
  /**
   * Where a guest's `target=_blank` goes. The handler runs in the shell, so
   * the preference has to be mirrored there on every change.
   */
  setBrowserLinksInPane?(inPane: boolean): void
  /** A link a page tried to open in a window of its own, to be shown as a tab. */
  onBrowserOpenTab?(handler: (request: { url: string; profile: string | null }) => void): () => void
  /**
   * A download a page in the pane started has ended. The shell put it in the
   * Downloads folder under the server's name; this is where, and whether it
   * finished, for a notice to say.
   */
  onBrowserDownload?(handler: (outcome: { name: string; path: string; ok: boolean; message: string; profile: string | null }) => void): () => void
  /** Shows a downloaded file in the Finder; the shell reveals only files it saved itself. */
  revealDownload?(path: string): void
}

declare global {
  interface Window {
    harnessdesk?: DesktopBridge
  }
}

export const desktop = (): DesktopBridge | null =>
  typeof window !== 'undefined' && window.harnessdesk ? window.harnessdesk : null

export const isDesktop = (): boolean => desktop() !== null

export const openExternal = (url: string): void => {
  const bridge = desktop()
  if (bridge) bridge.openExternal(url)
  else window.open(url, '_blank', 'noopener,noreferrer')
}

export const setNativeTheme = (theme: 'light' | 'dark' | 'system'): void => {
  desktop()?.setTheme?.(theme)
}

/**
 * Draws the whole window at `factor`. The desktop shell zooms the page; the
 * browser build, which has no hand on its own zoom, scales the document.
 */
export const setWindowZoom = (factor: number): void => {
  const bridge = desktop()
  if (bridge?.setZoomFactor) {
    bridge.setZoomFactor(factor)
    return
  }
  document.documentElement.style.zoom = factor === 1 ? '' : String(factor)
}

export const setTraySummary = (summary: TraySummary): void => {
  desktop()?.setTraySummary?.(summary)
}

export const setWindowTitle = (title: string): void => {
  desktop()?.setTitle(title)
  document.title = title === 'HarnessDesk' ? title : `${title} — HarnessDesk`
}

/** Applies the global profile picture to the native Dock icon when supported. */
export const setDockIcon = (avatar: string | null): void => {
  desktop()?.setDockIcon?.(avatar)
}

export const onShortcut = (handler: (name: string) => void): (() => void) =>
  desktop()?.onShortcut(handler) ?? (() => {})

/** A clicked macOS notification, asking for its conversation on screen. */
export const onOpenSession = (
  handler: (request: { runtime: string; sessionId: string }) => void,
): (() => void) => desktop()?.onOpenSession?.(handler) ?? (() => {})

export const onOpenGoal = (handler: (request: { goal: string }) => void): (() => void) =>
  desktop()?.onOpenGoal?.(handler) ?? (() => {})

/** A prompt link from the OS, taken once the renderer can act on it. */
export const onPromptLink = (handler: (link: PromptLink) => void): (() => void) =>
  desktop()?.onPromptLink?.(handler) ?? (() => {})

/**
 * Whether the keyboard in front of this window has a Command key, so that
 * Control is left to whatever has focus. The desktop shell says which system
 * it is on; a plain browser has only its own word for the machine.
 */
export const hasCommandKey = (): boolean => {
  const shell = desktop()
  return shell ? shell.platform === 'darwin' : /^(Mac|iP)/.test(navigator.platform)
}

/**
 * Whether the window's top-left is occupied by macOS traffic lights. The
 * desktop shell uses an inset title bar, so chrome on that row starts after
 * them; the browser build has none and starts at the edge.
 */
export const hasTrafficLights = (): boolean => desktop()?.platform === 'darwin'

/** Whether this shell can render a real browser pane (Electron's `<webview>`). */
export const hasInlineBrowser = (): boolean => typeof desktop()?.browserReady === 'function'

/** Whether this shell can show a plugin's own screen; a plain browser cannot. */
export const hasAppPages = (): boolean => typeof desktop()?.appPages?.onEvent === 'function'
export const onAppPageEvent = (handler: (event: AppPageEvent) => void): (() => void) =>
  desktop()?.appPages?.onEvent(handler) ?? (() => {})
export const askAppPage = async (guestId: number): Promise<AppPageNote | null> => {
  try { return await desktop()?.appPages?.state?.(guestId) ?? null } catch { return null }
}
export const setAppDesk = (state: AppDeskState): void => {
  desktop()?.appPages?.setDesk(state)
}
export const answerAppPage = (guestId: number, id: number, outcome: boolean | { readonly error: string }): void => {
  desktop()?.appPages?.ran?.(guestId, id, outcome)
}
/** Readies a plugin's sandboxed session; false when it could not be sealed, and its page is not drawn. */
export const prepareAppPage = async (pluginId: string): Promise<boolean> => {
  const prepare = desktop()?.appPages?.prepare
  if (typeof prepare !== 'function') return false
  try { return await prepare(pluginId) === true } catch { return false }
}
/** Where a plugin's page lives: its own origin, on its own partition (`app-sandbox.mjs`). */
export const appPageAddress = (pluginId: string): { readonly src: string; readonly partition: string } =>
  ({ src: `harnessdesk-app://${pluginId}/`, partition: `harnessdesk-app-${pluginId}` })

export function browserPartition(profile: string | null, keep: boolean): string {
  if (profile === null) return keep ? 'persist:harnessdesk-browser' : 'harnessdesk-browser-once'
  if (!isBrowserProfile(profile)) {
    throw new Error('The host did not name a browser profile.')
  }
  return `${profile.startsWith('session-') && !keep ? '' : 'persist:'}hd-${browserProfileStorageName(profile)}`
}
