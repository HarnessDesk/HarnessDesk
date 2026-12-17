import { ConversationServers } from './ConversationServers'
import { BrowserRunCommand } from './ProjectCommands'
import { conversationFolder, terminalCwdForSnapshot } from '../lib/terminal-scope'
import { browserProfileKey } from '../lib/browser-tiles'
import { afterPaint } from '../lib/after-paint'
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react'

import {
  BROWSER_CANCELLED,
  BROWSER_RETURNED,
  browserProfileSession,
  currentTurn,
  readBrowserPageSize,
  sessionBrowserProfile,
  sessionKey as makeSessionKey,
  splitSessionKey,
  type Approval,
  type BrowserPageSize,
  type RuntimeInfo,
  type SessionKey,
} from '@harnessdesk/protocol'

import {
  ANNOTATE_ALIVE,
  ANNOTATE_SOURCE,
  ANNOTATION_LABEL,
  annotationChipName,
  annotateCall,
  annotateTheme,
  annotationContext,
  annotationSummary,
  readAnnotations,
} from '../lib/annotate'
import { handOverToComposer, type ComposeRequest } from '../lib/compose'
import { browserLoadFailureMessage } from '../lib/browser-load-error'
import { noteKey, wrapContext } from '../lib/context-envelope'
import { browserPartition, desktop, hasInlineBrowser, openExternal } from '../lib/desktop'
import { bareToolName, toolsOfPlugin, toolWords } from '../lib/tool-names'
import { sanitizeText } from '../lib/sanitize'
import { KeyboardHereContext, useIsFocusedPane, useSessionKey, useSnapshot, useStore } from '../state/context'
import { useShowBrowserHandoff } from '../lib/browser-handoff-shown'
import { useMount } from '../panels/mount'
import { focusedMount } from '../state/workbench'
import {
  BLANK,
  activeBrowserTab,
  browserDevice,
  conversationPane,
  BROWSER_DEVICES,
  type BrowserDevice,
  type BrowserTab,
  type BrowserView,
} from '../state/layout'
import {
  AnnotateIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CameraIcon,
  CopyIcon,
  CrossIcon,
  DesktopIcon,
  DevToolsIcon,
  ExternalIcon,
  GlobeIcon,
  MobileIcon,
  MoreIcon,
  PaperclipIcon,
  PencilIcon,
  PlusIcon,
  ResponsiveIcon,
  RetryIcon,
  SearchIcon,
  TabletIcon,
  TrashIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from './Icons'
import { RuntimeMark } from './BrandIcons'
import {
  Banner,
  BannerAction,
  Bar,
  Button,
  DocumentTabStrip,
  ContextMenu,
  Dot,
  Input,
  Menu,
  MenuItem,
  MenuNote,
  MenuSeparator,
  NoticeHost,
  Popover,
  SortableAnnouncer,
  Spinner,
  Text,
  ToolPane,
  ToolPaneActivity,
  ToolPaneActivityMark,
  ToolPaneBar,
  FindBar,
  ToolPaneBody,
  ToolPaneDocumentTab,
  ToolPaneEmptyState,
  ToolPaneGuest,
  ToolPaneStage,
  ToolPaneTabIcon,
  ToolPaneToolGroup,
  ToolbarGap,
  useContextMenu,
  useSortable,
} from '../design'
import { ToolBodyControls, ToolFooterPublisher } from '../design'
import styles from './ToolPanes.module.css'

/**
 * The browser pane: live pages inside the window.
 *
 * In the desktop shell each tab is an Electron `<webview>` — a real browser
 * in its own process and its own session partition, with no preload and no
 * Node, the one place the app shows pages it did not write. One tab carries
 * the *driven* mark, and the pane names that guest to the shell; the browser
 * tools then drive that very page over the DevTools protocol. The shell
 * fronts it before every command, so what the agent clicks stays what the
 * person sees — and, less obviously, stays rasterised at all: Chromium
 * freezes a `<webview>` nobody is looking at, and a frozen tab screenshots
 * blank. The person can use the pane too: open tabs, type a URL, go back,
 * click around — it is a browser.
 *
 * In the browser build there is no webview; the pane falls back to sandboxed
 * iframes, which show what lets itself be framed, and the tools drive the
 * user's Chrome instead.
 *
 * Design and the reasoning behind the driven mark: `docs/browser-control.md`.
 */

interface WebviewElement extends HTMLElement {
  src: string
  loadURL(url: string): Promise<void>
  getURL(): string
  getTitle(): string
  goBack(): void
  goForward(): void
  reload(): void
  reloadIgnoringCache(): void
  canGoBack(): boolean
  canGoForward(): boolean
  getWebContentsId(): number
  openDevTools(): void
  isDevToolsOpened(): boolean
  stop(): void
  executeJavaScript(code: string): Promise<unknown>
  capturePage(): Promise<{ toDataURL(): string }>
  findInPage(text: string, options?: { forward?: boolean; findNext?: boolean }): number
  stopFindInPage(action: 'clearSelection' | 'keepSelection' | 'activateSelection'): void
  setZoomLevel(level: number): void
  getZoomLevel(): number
  inspectElement(x: number, y: number): void
  copy(): void
}

/** What a right-click inside a page reports, of the parts the menu uses. */
interface PageMenuTarget {
  readonly x: number
  readonly y: number
  readonly linkURL: string
  readonly selectionText: string
  readonly srcURL: string
  readonly mediaType: string
}

/**
 * Zoom, on Chrome's own ladder.
 *
 * Chromium's zoom *level* is logarithmic — each unit is a factor of 1.2 —
 * but the steps a person expects from ⌘+ are the percentages in Chrome's
 * menu, so the ladder is written as factors and converted. A step goes to
 * the next rung past where the page actually is, so ⌘+ from a page sitting
 * at 105% of its own accord gives 110%, not 125%.
 */
const ZOOM_FACTORS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5] as const
const ZOOM_STEPS: readonly number[] = ZOOM_FACTORS.map((factor) => Math.log(factor) / Math.log(1.2))

export const zoomPercent = (level: number): number => Math.round(1.2 ** level * 100)

export const stepZoom = (level: number, by: 1 | -1): number => {
  // A hair of tolerance, so a rung the page is already standing on is not
  // mistaken for one just below it by a rounding error.
  const nudge = 0.001
  const last = ZOOM_STEPS.length - 1
  return by === 1
    ? (ZOOM_STEPS.find((step) => step > level + nudge) ?? ZOOM_STEPS[last]!)
    : (ZOOM_STEPS.filter((step) => step < level - nudge).at(-1) ?? ZOOM_STEPS[0]!)
}

/** A webview call that may throw for being early; undefined then. */
const safely = <T,>(call: () => T): T | undefined => {
  try {
    return call()
  } catch {
    return undefined
  }
}

interface PresetScroll {
  readonly from: WebviewElement
  readonly url: string
  readonly device: BrowserDevice
  readonly x: number
  readonly y: number
}

const READ_PRESET_SCROLL = `(() => {
  const root = document.scrollingElement;
  return root ? [
    window.scrollX / Math.max(1, root.scrollWidth - root.clientWidth),
    window.scrollY / Math.max(1, root.scrollHeight - root.clientHeight)
  ] : [0, 0];
})()`

/** How far the pane shows a page scaled: its drawn width over its own, 1 when it is not, to two places. */
export const shownScale = (element: HTMLElement): number => {
  const own = element.offsetWidth
  const drawn = element.getBoundingClientRect().width
  return own > 0 && drawn > 0 && drawn < own ? Math.round(drawn / own * 100) / 100 : 1
}

/**
 * One annotation-overlay call, run where the page cannot answer for it: the
 * desktop shell executes the code in an isolated world of the guest, named
 * by `webContents` id. `executeJavaScript` on the `<webview>` itself would
 * run in the page's own world, where a hostile page could pre-plant
 * `__hdAnnotate` and feed fabricated marks straight into the composer.
 * Rejects when the shell is absent or the guest is already detached.
 */
const inOverlayWorld = (element: WebviewElement, code: string): Promise<unknown> => {
  const bridge = desktop()
  if (!bridge?.annotateInPage) return Promise.reject(new Error('Annotating needs the desktop app.'))
  try {
    return bridge.annotateInPage(element.getWebContentsId(), code)
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)))
  }
}

/** A URL's site, for telling one page of it from a change of site. */
const originOf = (url: string): string => {
  try {
    return new URL(url).origin
  } catch {
    return url
  }
}

/** What a person typed in the bar, as something a browser can load. */
export const normaliseUrl = (typed: string): string => {
  const text = typed.trim()
  if (!text) return BLANK
  if (/^(https?|file|about):/i.test(text)) return text
  if (/^localhost(:\d+)?(\/|$)/i.test(text) || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(text)) return `http://${text}`
  if (/^[\w-]+(\.[\w-]+)+(\/|$)/.test(text)) return `https://${text}`
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`
}

/** What a tab is called: what the page says, else the host, else "New tab". */
export const tabName = (tab: BrowserTab): string => {
  if (tab.title?.trim()) return tab.title.trim()
  if (tab.url === BLANK) return 'New tab'
  try {
    const parsed = new URL(tab.url)
    return parsed.protocol === 'file:' ? (parsed.pathname.split('/').filter(Boolean).at(-1) ?? 'File') : parsed.host
  } catch {
    return tab.url
  }
}

/** A shared page title gives way to its host, then to a numbered name for duplicates. */
export const browserTabLabels = (tabs: readonly BrowserTab[]) => {
  const names = tabs.map(tabName)
  const repeated = (labels: readonly string[]) => {
    const counts = new Map<string, number>()
    for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1)
    return counts
  }
  const titleCounts = repeated(names)
  const labels = tabs.map((tab, index) => {
    const name = names[index]!
    if (titleCounts.get(name) === 1) return name
    try { return new URL(tab.url).host || name } catch { return name }
  })
  const counts = repeated(labels)
  const order = new Map<string, number>()
  return tabs.map((tab, index) => {
    const label = labels[index]!
    const number = (order.get(label) ?? 0) + 1
    order.set(label, number)
    return {
      id: tab.id,
      label: counts.get(label) === 1 ? label : `${number} · ${label}`,
      title: tab.url === BLANK ? label : `${names[index]}\n${tab.url}`,
    }
  })
}

const DEVICE_ICONS: Record<BrowserDevice, typeof GlobeIcon> = {
  responsive: ResponsiveIcon,
  mobile: MobileIcon,
  tablet: TabletIcon,
  desktop: DesktopIcon,
}

/**
 * How much of the device fits. A preset gives the guest the device's own
 * viewport in CSS pixels — that is what keeps screenshots and click
 * coordinates honest — so when the pane is narrower than the device the
 * whole element is scaled by the compositor rather than reflowed. Hit
 * testing goes through a transform, so the person's clicks still land.
 */
const stageFit = (box: BrowserPageSize, size: BrowserPageSize): number =>
  Math.min(1, box.width / size.width, box.height / size.height)

const viewportAtZoom = (size: BrowserPageSize, zoom: number): BrowserPageSize => {
  const factor = 1.2 ** zoom
  return { width: Math.round(size.width / factor), height: Math.round(size.height / factor) }
}

const tabZoomKey = (id: string, custom: boolean): string => `${custom ? 'custom' : 'preset'}:${id}`

const useStageScale = (size: BrowserPageSize | null) => {
  const stage = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    const node = stage.current
    if (!node || !size) {
      setScale(1)
      return
    }
    const measure = (): void => {
      const box = node.getBoundingClientRect()
      if (box.width < 1 || box.height < 1) return
      setScale(stageFit(box, size))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [size])
  return { stage, scale }
}

/**
 * One tab's page, and everything that happens to it.
 *
 * Every tab stays mounted, including the ones behind: a `<webview>` only
 * attaches once it has been laid out, and a tab that never attached could
 * not be driven, restored, or brought back with its scroll position. Hidden
 * tabs are laid out and made invisible rather than removed from flow.
 */
const BrowserTabPage = ({
  tab,
  active,
  driven = false,
  partition,
  onReady,
  onNavigate,
  onTitle,
  onLoading,
  failure,
  onFailure,
  onCanGo,
  onIcon,
  onFound,
  onPageMenu,
  zoom,
  register,
  presetScroll,
  agentPages = false,
  emptyAction,
  serverSession,
  runProject,
  onOpenServer,
  onScale,
  agent,
}: {
  /** The agent that would drive this browser, by its own presentation name, for the blank page's words. */
  agent?: string | undefined
  serverSession?: SessionKey | null
  /** Loads a running server's address into this tab, from its blank page. */
  onOpenServer?: (tabId: string, url: string) => void
  onScale: (tabId: string, scale: number) => void
  /** Where the project this browser serves lives, for the blank page's run button. */
  runProject?: { readonly cwd: string; readonly session?: SessionKey; readonly paneId: string }
  agentPages?: boolean
  /** What a blank page offers instead of empty space: the one next thing to do. */
  emptyAction?: { readonly label: string; readonly run: () => void }
  tab: BrowserTab
  active: boolean
  /**
   * The tab the agent drives, when it is not the one on screen. It stays
   * painted behind the person's tab — a guest nobody lays out stops
   * rasterising and screenshots blank — so the agent can work in it without
   * taking the selection.
   */
  driven?: boolean
  partition: string
  zoom: number
  onReady: (tabId: string, webContentsId: number) => void
  onNavigate: (tabId: string, url: string) => void
  onTitle: (tabId: string, title: string) => void
  onLoading: (tabId: string, loading: boolean) => void
  failure: { url: string; errorCode: number } | null
  onFailure: (tabId: string, failure: { url: string; errorCode: number } | null) => void
  onCanGo: (tabId: string, canGo: { back: boolean; forward: boolean }) => void
  onIcon: (tabId: string, dataUrl: string) => void
  onFound: (result: { active: number; total: number }) => void
  onPageMenu: (target: PageMenuTarget, at: { x: number; y: number }) => void
  presetScroll: Map<string, PresetScroll>
  register: (tabId: string, element: WebviewElement | null, ready: () => boolean) => void
}) => {
  const inline = hasInlineBrowser()
  /*
    The guest is held in *state*, set by a callback ref, not in a `useRef`.
    Changing the partition or the user agent re-keys the element, and React
    then mounts a different one — a ref would leave every listener bound to
    the guest that has gone, so after one switch to Mobile the tab stopped
    reporting its title, its navigations, its icon and its history, and back
    and forward went dead. State makes the element a dependency, so the
    effects rebind to whichever guest is really there.
  */
  const [element, setElement] = useState<WebviewElement | null>(null)
  // A <webview>'s methods throw until it is attached and `dom-ready` has
  // fired; until then only its `src` attribute may be touched.
  const ready = useRef(false)
  const spec = browserDevice(tab.device)
  const size = tab.pageSize ?? spec.size
  const { stage, scale } = useStageScale(size)
  const deviceAt = useRef(spec.id)
  deviceAt.current = spec.id
  useEffect(() => () => { presetScroll.delete(tab.id) }, [presetScroll, tab.id])
  useLayoutEffect(() => {
    if (active) onScale(tab.id, scale)
  }, [active, onScale, scale, tab.id])
  // Changing the partition or the user agent has to make a new guest — both
  // are read when one is created, and a mobile user agent is only meaningful
  // if the page loads again under it, which is exactly what a device gate
  // needs.
  const guestKey = `${partition}:${spec.userAgent ?? ''}`
  /*
    The address a guest is *born* on, and nothing after it.

    React reflects every change of `tab.url` into the `src` attribute, and a
    `<webview>` treats a changed attribute as a navigation — including to the
    page it is already on, which Electron documents as a reload. So an agent's
    `Page.navigate` was followed by React's reload of the same page, and then
    by this component's own `loadURL` below: every `browser_open` loaded its
    page three times. The network view showed a 200, an `ERR_ABORTED` and a
    200 again, the first document's response body was gone by the time an
    agent asked for it by id, and an address typed in the bar did the same
    dance. The attribute is set once per guest; every later navigation goes
    through `loadURL`, which is one request.
  */
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const bornAt = useMemo(() => tab.url, [guestKey])
  /*
    Chromium keeps zoom per *origin*, and a preview pane is per *tab*: zoom
    a page to 150%, follow a link to another site, and Chromium quietly puts
    it back to 100% while the bar still says 150%. So the tab re-asserts its
    zoom every time the guest is rebuilt or navigates. The ref is what the
    listeners read — they are bound once, and a captured `zoom` would freeze
    at whatever it was when the guest attached.
  */
  const zoomAt = useRef(zoom)
  zoomAt.current = zoom
  const tabUrlAt = useRef(tab.url)
  tabUrlAt.current = tab.url
  /** Where the guest last was, for telling a change of site from a page of the same one. */
  const lastUrl = useRef(tab.url)
  /** The icon last asked for, so the same one reported again is not a change. */
  const lastIcon = useRef('')

  // The view's URL is where the tab was told to go — by the person, by a
  // restored layout, or by an agent through the shell. The element follows
  // it; the element's own navigations flow back through `onNavigate`.
  useEffect(() => {
    if (!element || !inline) return
    if (!ready.current) {
      // Before `dom-ready` the element takes an attribute and nothing else —
      // and only when the tab has moved on since the guest was made, because
      // assigning `src` its own value is a reload.
      if (element.getAttribute('src') !== tab.url) element.src = tab.url
      return
    }
    if (safely(() => element.getURL()) !== tab.url) void element.loadURL(tab.url).catch(() => {})
  }, [element, tab.url, inline])

  useEffect(() => {
    if (!element || !inline) return
    // A fresh guest has not reached `dom-ready` yet, whatever the last one did.
    ready.current = false
    register(tab.id, element, () => ready.current)
    const report = (): void =>
      onCanGo(tab.id, {
        back: safely(() => element.canGoBack()) ?? false,
        forward: safely(() => element.canGoForward()) ?? false,
      })
    const onDomReady = () => {
      ready.current = true
      const id = safely(() => element.getWebContentsId())
      if (id !== undefined) onReady(tab.id, id)
      applyZoom()
      report()
    }
    // Always set it, 100% included. Chromium *remembers* a zoom per origin
    // for the whole session, so a tab opened fresh on a site somebody once
    // zoomed comes up magnified with the bar insisting it is at 100%. The
    // tab's own level is the truth, in both directions.
    const applyZoom = () => safely(() => element.setZoomLevel(zoomAt.current))
    const onStart = () => onLoading(tab.id, true)
    const onStop = () => {
      onLoading(tab.id, false)
      report()
      // The page's title as it stands once it has loaded. `page-title-updated`
      // can come before this tab listens (a page opened from its blank page
      // loads as the guest attaches), and the tab then kept "New tab" beside
      // tabs of the same page wearing its name (UX round 12-15). A page with
      // no title of its own reads as its address, which the tab already
      // falls back to by itself.
      const url = safely(() => element.getURL()) ?? ''
      const restore = presetScroll.get(tab.id)
      if (restore && restore.from !== element && ready.current) {
        presetScroll.delete(tab.id)
        if (restore.url === url && restore.device === deviceAt.current) {
          void element.executeJavaScript(`(() => {
            if (location.href !== ${JSON.stringify(url)}) return;
            const root = document.scrollingElement;
            if (root) window.scrollTo({
              left: ${restore.x} * (root.scrollWidth - root.clientWidth),
              top: ${restore.y} * (root.scrollHeight - root.clientHeight),
              behavior: 'instant'
            });
          })()`).catch(() => {})
        }
      }
      const title = safely(() => element.getTitle())?.trim()
      if (title && url !== BLANK && title !== url && title !== url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')) onTitle(tab.id, title)
    }
    const failed = (event: Event) => {
      const detail = event as Event & { errorCode?: number; validatedURL?: string; isMainFrame?: boolean }
      // Aborts are expected when a guest is redirected or replaced; only the
      // main document's actual navigation failure belongs in the page area.
      if (detail.isMainFrame === false || detail.errorCode === -3) return
      onLoading(tab.id, false)
      onFailure(tab.id, {
        url: detail.validatedURL || tabUrlAt.current,
        errorCode: detail.errorCode ?? -1,
      })
    }
    const navigated = (event: Event) => {
      onNavigate(tab.id, (event as Event & { url: string }).url)
      applyZoom()
      report()
    }
    /*
      A new page in the same tab. The mark goes when the *site* changes,
      and only then: Chromium reports icons only when the candidate list
      changes, so a second page of the same site sends nothing — and clearing
      on every navigation left it wearing a globe (measured 2026-09-06). It
      still has to go on a change of site rather than wait for a replacement,
      because a site with no icon of its own sends nothing either: go from
      Baidu to such a site and the strip would still say Baidu.
    */
    const leftTheSite = (event: Event) => {
      onFailure(tab.id, null)
      const url = (event as Event & { url: string }).url
      if (originOf(url) !== originOf(lastUrl.current)) {
        onIcon(tab.id, '')
        lastIcon.current = ''
      }
      lastUrl.current = url
      navigated(event)
    }
    const titled = (event: Event) => onTitle(tab.id, (event as Event & { title: string }).title)
    /*
      A tab without its site's mark is a row of identical globes, which is
      most of what makes a strip readable. The renderer runs under a CSP that
      forbids fetching anything, so the icon is fetched *by the page itself*
      and handed back as a data URL — which the CSP does allow. Anything that
      fails, or is implausibly large for an icon, simply stays a globe.
    */
    const iconed = (event: Event) => {
      const url = (event as Event & { favicons?: string[] }).favicons?.[0]
      if (!url) return
      // The same icon again — a reload, a navigation within the site — is
      // not a change: taking the mark down to put the same one back was a
      // flash of globe on every page. A *different* candidate replaces it:
      // down now, back when it fetches, so a page of the same site that
      // declares no icon gets the globe rather than the site's mark.
      if (url === lastIcon.current) return
      lastIcon.current = url
      onIcon(tab.id, '')
      void element
        .executeJavaScript(
          `fetch(${JSON.stringify(url)}).then(r => r.blob()).then(b => b.size > 102400 ? '' : new Promise(res => {
             const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => res(''); fr.readAsDataURL(b)
           })).catch(() => '')`,
        )
        .then((data) => {
          if (typeof data === 'string' && data.startsWith('data:image')) onIcon(tab.id, data)
        })
        .catch(() => {})
    }
    const found = (event: Event) => {
      const result = (event as Event & { result?: { activeMatchOrdinal?: number; matches?: number } }).result
      onFound({ active: result?.activeMatchOrdinal ?? 0, total: result?.matches ?? 0 })
    }
    /*
      A right-click in the page. Chromium would otherwise draw its own native
      menu, which knows nothing about tabs or about this app, so the pane
      draws its own instead. Electron reports the point in the *embedder's*
      client coordinates, already through any scaling a device preset
      applies — so it is where the menu goes, with no arithmetic of ours.
    */
    const menued = (event: Event) => {
      const params = (event as Event & { params?: PageMenuTarget }).params
      if (params) onPageMenu(params, { x: params.x, y: params.y })
    }
    element.addEventListener('found-in-page', found)
    element.addEventListener('context-menu', menued)
    element.addEventListener('page-favicon-updated', iconed)
    element.addEventListener('dom-ready', onDomReady)
    element.addEventListener('did-start-loading', onStart)
    element.addEventListener('did-stop-loading', onStop)
    element.addEventListener('did-fail-load', failed)
    element.addEventListener('did-navigate', leftTheSite)
    // A hash change is the same page; its mark stays.
    const mainFrameNavigated = (event: Event) => {
      if ((event as Event & { isMainFrame: boolean }).isMainFrame) navigated(event)
    }
    element.addEventListener('did-navigate-in-page', mainFrameNavigated)
    element.addEventListener('page-title-updated', titled)
    return () => {
      element.removeEventListener('dom-ready', onDomReady)
      element.removeEventListener('did-start-loading', onStart)
      element.removeEventListener('did-stop-loading', onStop)
      element.removeEventListener('did-fail-load', failed)
      element.removeEventListener('did-navigate', leftTheSite)
      element.removeEventListener('did-navigate-in-page', mainFrameNavigated)
      element.removeEventListener('page-title-updated', titled)
      element.removeEventListener('page-favicon-updated', iconed)
      element.removeEventListener('found-in-page', found)
      element.removeEventListener('context-menu', menued)
      ready.current = false
      register(tab.id, null, () => false)
    }
    // `register` and the reporters are stable callbacks from the pane. `zoom`
    // is read at `dom-ready` and applied by the effect below; making it a
    // dependency here would rebuild every listener on each ⌘+.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [element, tab.id, inline, onReady, onNavigate, onTitle, onLoading, onFailure, onCanGo, onIcon, onFound, onPageMenu, register])

  useEffect(() => {
    if (!element || !inline || !ready.current) return
    safely(() => element.setZoomLevel(zoom))
  }, [element, inline, zoom])


  const framed = size
    ? {
        width: size.width,
        height: size.height,
        transform: scale < 1 ? `scale(${scale})` : undefined,
      }
    : undefined

  return (
    <div
      className={styles.tabPage}
      role="tabpanel"
      id={`browser-page-${tab.id}`}
      aria-labelledby={`browser-tab-${tab.id}`}
      aria-hidden={!active}
      {...(active ? { 'data-active': '' } : {})}
      {...(driven && !active ? { 'data-driven': '' } : {})}
    >
      <ToolPaneStage ref={stage} framed={Boolean(size)}>
        {inline
          ? (
              <ToolPaneGuest
                as="webview"
                key={guestKey}
                ref={setElement}
                src={bornAt}
                partition={partition}
                /*
                  Without this a guest may not open windows at all, and the
                  shell's window-open handler — the thing that turns a page's
                  `target=_blank` into a tab here or a page in the OS browser —
                  is never consulted. Every request still ends in that handler,
                  which denies the window and routes the URL; no popup is ever
                  actually made.
                */
                allowpopups="true"
                {...(spec.userAgent ? { useragent: spec.userAgent } : {})}
                framed={Boolean(size)}
                style={framed}
              />
            )
          : tab.url !== BLANK && (
              <ToolPaneGuest
                framed={Boolean(size)}
                style={framed}
                src={tab.url}
                sandbox="allow-scripts allow-forms allow-same-origin"
                title={tabName(tab)}
              />
            )}
      </ToolPaneStage>
      {/*
        A blank page is white whatever the theme is: `about:blank` has no
        styles of its own and Chromium's base colour is white, which no
        setting of ours reaches. So the app draws its own empty state over
        the webview — which stays mounted and attached underneath, because
        a tool may be about to drive it.
      */}
      {tab.url === BLANK && (
        <ToolPaneEmptyState
          over={inline}
          icon={<GlobeIcon size={40} />}
          title="Nothing open yet"
          description={agentPages ? `Pages ${agent ?? 'the agent'} opens appear here.` : inline
            ? blankBrowserWords(agent)
            : 'Type a URL above. In the desktop app this pane is a full browser; here it shows what allows itself to be framed.'}
        >
          {/* A running server opens here; the run button is for when none is. */}
          <ConversationServers
            sessionKey={serverSession ?? null}
            cwd={runProject?.cwd}
            compact
            {...(onOpenServer ? { onOpen: (url: string) => onOpenServer(tab.id, url) } : {})}
            otherwise={inline && !agentPages && runProject
              ? <BrowserRunCommand cwd={runProject.cwd} session={runProject.session} paneId={runProject.paneId} tabId={tab.id} />
              : null}
          />
          {emptyAction && <Button type="button" variant="secondary" onClick={emptyAction.run}>{emptyAction.label}</Button>}
        </ToolPaneEmptyState>
      )}
      {failure && (
        <ToolPaneEmptyState
          over
          icon={<GlobeIcon size={40} />}
          title={browserLoadFailureMessage(failure.url, failure.errorCode)}
          description={failure.url}
        >
          <Button
            type="button"
            variant="secondary"
            onClick={() => safely(() => { void element?.loadURL(failure.url).catch(() => {}) })}
          >
            Try again
          </Button>
        </ToolPaneEmptyState>
      )}
    </div>
  )
}

/**
 * What a blank tab in the desktop browser says, in a newcomer's words: you can
 * browse here yourself, the agent can be asked to open a page (with an ask to
 * copy), and a tab wearing the agent's name is one it is using, which you can
 * watch or take over. The name is the runtime's own presentation name.
 */
export const blankBrowserWords = (agent: string | undefined): string => {
  const who = agent ?? 'the agent'
  return `Type an address above to browse yourself, or ask ${who} to open a page, as in “open the app and check the sign-up form”. A tab marked ${agent ? `“${agent}”` : 'with an agent’s name'} is one ${who} is using: watch it work, and use it yourself any time.`
}

/**
 * What the agent is doing to this pane right now.
 *
 * The pane is not a viewer bolted onto the app — it is the thing an agent
 * drives, and you are watching over its shoulder. So while a turn is touching
 * the page, the pane says what it is touching and offers the one control that
 * matters: stop.
 *
 * The sentence is the plugin's own description of the tool, never the wire
 * name it registered under. `browser_click` is what you need to write a
 * permission rule; it is not what you need to read over an agent's shoulder.
 */
interface Driving {
  readonly what: string
  readonly who: string
  readonly step: number
  /**
   * The conversation Stop would interrupt, or null when more than one is
   * mid-call and none of them is the one on screen.
   *
   * The shell drives a single guest and two agents may be calling into it at
   * once; from here their calls are simply both in flight. Picking one by the
   * order the session map happens to hold them chooses by when a conversation
   * was opened, which is not authority over anything — and it was wired
   * straight to Stop, so the button could interrupt a turn nobody was looking
   * at. When it cannot be said, it is not said.
   */
  readonly key: SessionKey | null
  readonly info: RuntimeInfo | null
  /** How many conversations are working the page right now. */
  readonly count: number
}

const useDriving = (): Driving | null => {
  const snapshot = useSnapshot()
  const active = snapshot.activeSessionKey

  return useMemo(() => {
    // What the browser plugin's own tools are called, as the plugin described
    // them. Agents namespace them differently on the wire, so the lookup is by
    // the registered name rather than by the one that arrived.
    const known = toolsOfPlugin('browser', snapshot.plugins, snapshot.contributions)

    /** The browser tool one conversation has in flight, if it has one. */
    const inFlight = (key: SessionKey): Driving | null => {
      const session = snapshot.sessions.get(key)
      if (!session) return null
      const turn = currentTurn(session)
      if (!turn || turn.status !== 'inProgress') return null
      for (let index = turn.items.length - 1; index >= 0; index -= 1) {
        const item = turn.items[index]
        if (!item || item.type !== 'toolCall' || item.status !== 'inProgress') continue
        const bare = bareToolName(item.tool)
        // A hand-off is the person holding the page, not the agent: the pane
        // says so in its own bar (`useHandoff`), not as a step being driven.
        if (bare === HANDOFF_TOOL) return null
        // The prefix is the fallback, not the rule: a host that has not yet
        // reported its contributions would otherwise leave this pane saying it
        // is idle while an agent has both hands on the page.
        const what = known.get(bare) ?? (bare.startsWith('browser_') ? toolWords(bare) : null)
        if (!what) continue
        const info = snapshot.runtimes.find((entry) => entry.id === session.runtime) ?? null
        return {
          what,
          who: info?.presentation.name ?? 'Runtime',
          step: index + 1,
          key,
          info,
          count: 1,
        }
      }
      return null
    }

    /*
     * The conversation beside the pane first, then every other one.
     *
     * Keying this on the active conversation alone was right while the middle
     * of the window always held one. A Room takes the middle now, and a member
     * of that room drives this pane from a conversation that is not "active" —
     * so the pane sat there saying *Idle* with both of an agent's hands on the
     * page. The tab is driven by whoever called the tool; that is the only
     * thing this can honestly be read from.
     */
    if (active) {
      const here = inFlight(active)
      if (here) return { ...here, count: 1 }
    }

    /*
     * With nothing in the middle, every other conversation is equally a
     * candidate — so they are all collected rather than raced. One is an
     * answer. More than one is a fact the pane can state and an owner it
     * cannot name: their calls are concurrent, the shell drives one guest, and
     * the session map's order records when each was opened. Naming one there
     * would be a guess, and the guess was wired to Stop.
     */
    const others: Driving[] = []
    for (const key of snapshot.sessions.keys()) {
      if (key === active) continue
      const hit = inFlight(key)
      if (hit) others.push({ ...hit, count: 1 })
    }
    if (others.length === 1) return others[0] ?? null
    if (others.length > 1) {
      return {
        what: `${others.length} conversations are working this page`,
        // Said where the one name would have been: the way to stop a
        // particular turn is to stop it where that turn is.
        who: 'Stop it from the conversation you mean to stop',
        step: 0,
        key: null,
        info: null,
        count: others.length,
      }
    }
    return null
  }, [active, snapshot.sessions, snapshot.plugins, snapshot.contributions, snapshot.runtimes])
}

const HANDOFF_TOOL = 'browser_handoff'

interface Handoff {
  readonly key: SessionKey
  readonly approval: Extract<Approval, { type: 'permission' }>
}

/**
 * An agent's `browser_handoff` waiting on the person, for this pane.
 *
 * It is a held approval like any other, so the conversation's row says the
 * conversation is waiting on the person. It is answered here, beside the page
 * the person is to use, when this pane is that conversation's and on screen;
 * otherwise it stays an ordinary card (`browser-handoff-shown.ts`). A named
 * profile is one conversation's; the shared pane takes whoever asked.
 */
const useHandoff = (profile: string | null): Handoff | null => {
  const { approvals } = useSnapshot()
  return useMemo(() => {
    for (const entry of approvals) {
      const approval = entry.approval
      if (approval.type !== 'permission' || approval.browser?.kind !== 'handoff') continue
      const { runtime, id } = splitSessionKey(entry.key)
      if (profile !== null && sessionBrowserProfile(runtime, id) !== profile) continue
      return { key: entry.key, approval }
    }
    return null
  }, [approvals, profile])
}

/**
 * The bar that says the agent has handed the person the browser, and the two
 * ways to give it back. A notice, not a dialog: the page underneath is the
 * thing the person is meant to be using.
 */
export const BrowserHandoffBar = ({ handoff }: { handoff: Handoff }) => {
  const store = useStore()
  const [answering, setAnswering] = useState(false)
  const answer = (optionId: string): void => {
    setAnswering(true)
    void store
      .respondToApproval(handoff.key, handoff.approval.id, { type: 'option', optionId })
      .finally(() => setAnswering(false))
  }
  const reason = handoff.approval.browser?.kind === 'handoff' ? handoff.approval.browser.reason : handoff.approval.reason ?? ''
  return (
    <NoticeHost size="compact" inset>
      <Banner
        tone="info"
        role="status"
        measure="container"
        title={sanitizeText(handoff.approval.summary)}
        actions={
          <>
            <BannerAction disabled={answering} onClick={() => answer(BROWSER_RETURNED)}>
              Return control
            </BannerAction>
            <BannerAction variant="secondary" disabled={answering} onClick={() => answer(BROWSER_CANCELLED)}>
              Cancel
            </BannerAction>
          </>
        }
      >
        {sanitizeText(reason)}
      </Banner>
    </NoticeHost>
  )
}

export const BrowserPane = () => {
  const snapshot = useSnapshot()
  const mount = useMount()
  // A profile has one live surface: a tile takes the panel's place rather
  // than opening a second guest on the same tabs.
  if (mount?.view.kind === 'browser' && !mount.embedded && snapshot.browserTiles.has(browserProfileKey(mount.view.profile ?? null))) return null
  return <BrowserPaneContent />
}

const BrowserPaneContent = () => {
  const store = useStore()
  const snapshot = useSnapshot()
  const mount = useMount()
  const focusedTile = useIsFocusedPane()
  const sessionKey = useSessionKey()
  const view: BrowserView | null = mount?.view.kind === 'browser' ? mount.view : null
  /* The id of whatever is holding this browser — a pane in the split tree or a
     tab in a panel strip. Every verb below takes it, and none of them cares
     which kind it is; that is what let the browser leave the middle. */
  const paneId = mount?.id ?? null
  const profile = view?.profile ?? null
  const inline = hasInlineBrowser()
  const prefs = snapshot.browserPrefs
  const observedDriving = useDriving()
  const handoff = useHandoff(profile)
  // The card in the conversation stands aside only while the page the person
  // is to use is here and on screen: this conversation's own profile, drawn
  // in the app, not hidden behind another view.
  const onScreen = useContext(KeyboardHereContext) !== false
  const handoffHere = handoff !== null && inline && prefs.placement === 'pane' && profile !== null && onScreen &&
    sessionBrowserProfile(splitSessionKey(handoff.key).runtime, splitSessionKey(handoff.key).id) === profile
  useShowBrowserHandoff(handoff?.approval.id ?? null, handoffHere)
  // A named profile belongs to one conversation, so only that conversation
  // driving counts; the shared default pane is driven by whoever calls the tool.
  const drivenKey = observedDriving?.key ?? null
  const driving = profile === null
    ? observedDriving
    : drivenKey !== null && sessionBrowserProfile(splitSessionKey(drivenKey).runtime, splitSessionKey(drivenKey).id) === profile
      ? observedDriving
      : null

  /** The runtime of the conversation beside this pane, for the driven mark. */
  const activeRuntime = useMemo(() => {
    const key = mount?.embedded || mount?.fixed ? sessionKey : snapshot.activeSessionKey
    const session = key ? (snapshot.sessions.get(key) ?? null) : null
    if (!session) return null
    return snapshot.runtimes.find((entry) => entry.id === session.runtime) ?? null
  }, [mount?.embedded, mount?.fixed, sessionKey, snapshot.activeSessionKey, snapshot.sessions, snapshot.runtimes])

  /*
   * Who would receive the browser tools if a turn asked for them now.
   *
   * Three sources, most specific first: whoever is driving the pane right this
   * second, then the conversation beside it, then the backend the desk is set
   * to. Reading only the middle one was wrong wherever the middle is not a
   * conversation — with a Room open there is no active session, so the driven
   * tab lost its mark and both menus refused with "This agent cannot receive
   * browser tools" while an agent was, in fact, driving that very tab.
   *
   * A conversation's own profile names its owner outright — the partition is
   * that conversation's and nobody else's — so its pane answers with the owner
   * between turns, rather than with whichever backend happens to be selected.
   */
  const profileOwner = profile === null ? null : browserProfileSession(profile)
  const profileRuntime = profileOwner
    ? snapshot.runtimes.find((entry) => entry.id === profileOwner.runtime) ?? null
    : null
  /* A profile tab is only ever driven by its owner, so the owner's capability
     is the one that counts, even while another conversation is selected. */
  const drivingRuntime =
    driving?.info ??
    profileRuntime ??
    activeRuntime ??
    snapshot.runtimes.find((entry) => entry.id === snapshot.activeRuntime) ??
    null
  const canDrive = drivingRuntime?.capabilities.pluginTools ?? false
  /*
   * Who the mark is allowed to *name*, which is a narrower question than who
   * could drive. Whoever has the wheel this second, else the conversation
   * beside the pane — a real relationship, since that is the agent whose next
   * turn would drive it. Never the selected backend: in a room of Cursor and
   * Claude Code that put "Codex" on a tab Codex has never touched. A
   * conversation's own profile is named by its owner, for the reason above.
   */
  const namedDriver = driving?.info ?? (profile === null ? activeRuntime : profileRuntime)

  const tab = view ? activeBrowserTab(view) : null
  const spec = browserDevice(tab?.device)
  const customSize = tab?.pageSize
  const DeviceGlyph = DEVICE_ICONS[customSize ? 'responsive' : spec.id]

  const [address, setAddress] = useState(tab?.url ?? BLANK)
  const [typing, setTyping] = useState(false)
  /** Site marks, by tab. Kept out of the layout: they are cheap to fetch again. */
  const [icons, setIcons] = useState<Record<string, string>>({})
  const addressBox = useRef<HTMLInputElement>(null)
  /** The right-click menu, and which tab it was opened on. */
  const menu = useContextMenu()
  const [menuTab, setMenuTab] = useState<BrowserTab | null>(null)
  const tabMenu = {
    at: menu.at,
    tab: menuTab,
    open: (event: ReactMouseEvent, entry: BrowserTab) => {
      setMenuTab(entry)
      menu.open(event)
    },
    close: () => {
      menu.close()
      setMenuTab(null)
    },
  }
  const [loading, setLoading] = useState<Record<string, boolean>>({})
  const [loadFailures, setLoadFailures] = useState<Record<string, { url: string; errorCode: number } | null>>({})
  const [canGo, setCanGo] = useState<Record<string, { back: boolean; forward: boolean }>>({})
  /**
   * Find in page. Open or shut is a property of the pane, not of a tab: ⌘F
   * asks about the page you are looking at, and moving to another tab is
   * how you stop asking. The counts come back from the guest.
   */
  const [find, setFind] = useState<{ query: string; active: number; total: number } | null>(null)
  const findBox = useRef<HTMLInputElement>(null)
  /** What the guest was last asked to look for — it outlives the bar. */
  const searched = useRef('')
  /**
   * Zoom by tab, in Chromium levels. Kept here, not in the layout: it is
   * about this sitting, and a restored session opens at 100% like Chrome.
   * The ref is what stepping reads — two ⌘+ in one frame have to compose,
   * and a state variable read from a closure would give the same answer to
   * both, so a held key would move the page exactly one rung.
   */
  const [zoom, setZoom] = useState<Record<string, number>>({})
  const zoomRef = useRef<Record<string, number>>({})
  const activeZoom = tab ? zoom[tabZoomKey(tab.id, Boolean(customSize))] ?? 0 : 0
  const customViewport = customSize && viewportAtZoom(customSize, activeZoom)
  const customSizeLabel = customViewport ? `${customViewport.width} × ${customViewport.height}` : null
  const setTabZoom = useCallback((key: string, level: number) => {
    if ((zoomRef.current[key] ?? 0) === level) return
    zoomRef.current = { ...zoomRef.current, [key]: level }
    setZoom(zoomRef.current)
  }, [])
  const [previewFit, setPreviewFit] = useState({ tab: '', percent: 100 })
  const onScale = useCallback((tabId: string, scale: number) => {
    const percent = Math.round(scale * 100)
    setPreviewFit(current => current.tab === tabId && current.percent === percent ? current : { tab: tabId, percent })
  }, [])
  /** A right-click inside a page: where, and on what. */
  const [pageMenu, setPageMenu] = useState<{ at: { x: number; y: number }; target: PageMenuTarget } | null>(null)

  /** Each tab's element and its readiness, for the controls to act through. */
  const elements = useRef(new Map<string, { element: WebviewElement; ready: () => boolean }>())
  const presetScroll = useRef(new Map<string, PresetScroll>())
  const presetRequest = useRef(0)
  /**
   * Each tab's `webContents` id, so the driven one can be named to the shell.
   * Entries for closed tabs are left alone: only `view.driven` and
   * `view.active` are ever looked up, and both always name a live tab.
   */
  const guests = useRef(new Map<string, number>())
  /** The id last reported as driven, so it is not reported twice. */
  const reported = useRef<number | null>(null)

  // Sessions are kept or not; either way the guests are the app's own, never
  // the person's Chrome profile.
  const partition = browserPartition(profile, prefs.persistSession)

  const register = useCallback((tabId: string, element: WebviewElement | null, ready: () => boolean) => {
    if (element) elements.current.set(tabId, { element, ready })
    else elements.current.delete(tabId)
  }, [])

  /** The active tab's element, if it can be spoken to yet. */
  const act = useCallback(
    (action: (element: WebviewElement) => void) => {
      const entry = view ? elements.current.get(view.active) : undefined
      if (entry?.ready()) safely(() => action(entry.element))
    },
    [view],
  )

  /** Browser chrome is an explicit person action, unlike page events. */
  const actForPerson = useCallback((action: (element: WebviewElement) => void) => {
    if (paneId) store.claimBrowser(paneId)
    act(action)
  }, [act, paneId, store])

  // Only the tab on screen can be searched or right-clicked, so neither
  // reporter needs to say which tab it speaks for.
  const onFound = useCallback((result: { active: number; total: number }) => {
    setFind((current) => (current ? { ...current, ...result } : current))
  }, [])

  const onPageMenu = useCallback((target: PageMenuTarget, at: { x: number; y: number }) => {
    setPageMenu({ at, target })
  }, [])

  const onReady = useCallback((tabId: string, webContentsId: number) => {
    guests.current.set(tabId, webContentsId)
    // Reported below, by the effect that watches which tab is driven.
    reported.current = null
  }, [])

  const onNavigate = useCallback(
    (tabId: string, url: string) => {
      if (paneId) store.noteBrowserUrl(paneId, tabId, url)
    },
    [paneId, store],
  )
  /** A running server's address, pressed on a blank page: that tab goes there. */
  const openServer = useCallback(
    (tabId: string, url: string) => {
      if (paneId) store.navigateBrowserTab(paneId, tabId, url)
    },
    [paneId, store],
  )

  const onTitle = useCallback(
    (tabId: string, title: string) => {
      if (paneId) store.noteBrowserTitle(paneId, tabId, title)
    },
    [paneId, store],
  )

  const onLoading = useCallback((tabId: string, busy: boolean) => {
    if (busy) setLoadFailures((was) => (was[tabId] ? { ...was, [tabId]: null } : was))
    setLoading((was) => (was[tabId] === busy ? was : { ...was, [tabId]: busy }))
  }, [])

  const onFailure = useCallback((tabId: string, failure: { url: string; errorCode: number } | null) => {
    setLoadFailures((was) => (was[tabId] === failure ? was : { ...was, [tabId]: failure }))
  }, [])

  const onCanGo = useCallback((tabId: string, next: { back: boolean; forward: boolean }) => {
    setCanGo((was) =>
      was[tabId]?.back === next.back && was[tabId]?.forward === next.forward ? was : { ...was, [tabId]: next },
    )
  }, [])

  const onIcon = useCallback((tabId: string, dataUrl: string) => {
    setIcons((was) => {
      // An empty mark means "this tab left the site it had one for".
      if (!dataUrl) {
        if (!(tabId in was)) return was
        const { [tabId]: gone, ...rest } = was
        void gone
        return rest
      }
      return was[tabId] === dataUrl ? was : { ...was, [tabId]: dataUrl }
    })
  }, [])

  /** Puts the caret in the address bar with the URL selected, as ⌘L does. */
  const focusAddress = useCallback(() => {
    const box = addressBox.current
    if (!box) return
    box.focus()
    box.select()
  }, [])

  /**
   * Find in page, driven by the guest rather than by us: Chromium highlights
   * every match, scrolls the active one into view and counts them, and the
   * bar only shows what comes back. Closing clears the highlight — a page
   * left painted yellow after the bar is gone is a bug people report.
   */
  const search = useCallback(
    (query: string, options?: { next?: boolean; forward?: boolean }) => {
      if (!query) {
        act((element) => element.stopFindInPage('clearSelection'))
        setFind((current) => (current ? { ...current, query, active: 0, total: 0 } : current))
        return
      }
      /*
        Chromium answers a find request only when something changed. Ask it
        for the same text twice as a *new* search — close the bar and look
        for the same word again, which is what a person does — and it stays
        silent, leaving the bar reading "No results" over a page full of
        highlighted matches. Telling it the repeat is a follow-up gets the
        count back; that walks the active match on by one, which is what
        pressing Enter would have done anyway.
      */
      const repeat = searched.current === query
      searched.current = query
      /*
        `findNext` is only ever *sent* as true. Chromium answers a request
        that spells out `findNext: false` with silence — no `found-in-page`
        at all, measured on Electron 42 — so the bar read "No results" over
        a page full of highlighted matches until Enter asked again as a
        follow-up. A first request is one with the option left out.
      */
      const next = options?.next ?? repeat
      act((element) =>
        element.findInPage(query, {
          ...(next ? { findNext: true } : {}),
          forward: options?.forward ?? true,
        }),
      )
    },
    [act],
  )

  const closeFind = useCallback(() => {
    act((element) => element.stopFindInPage('clearSelection'))
    setFind(null)
  }, [act])

  const openFind = useCallback(() => {
    setFind((current) => current ?? { query: '', active: 0, total: 0 })
    window.setTimeout(() => findBox.current?.select(), 0)
  }, [])

  /** ⌘+, ⌘− and ⌘0, applied to the tab you are looking at. */
  const changeZoom = useCallback(
    (to: 'in' | 'out' | 'reset') => {
      if (!tab) return
      const key = tabZoomKey(tab.id, Boolean(tab.pageSize))
      const current = zoomRef.current[key] ?? 0
      const next = to === 'reset' ? 0 : stepZoom(current, to === 'in' ? 1 : -1)
      setTabZoom(key, next)
    },
    [setTabZoom, tab],
  )

  // The native View menu receives zoom shortcuts when focus is inside the guest.
  useEffect(() => desktop()?.onShortcut?.(name => {
    const shortcut = /^browser-zoom-(in|out|reset):(\d+)$/.exec(name)
    if (view && shortcut && guests.current.get(view.active) === Number(shortcut[2])) {
      changeZoom(shortcut[1] as 'in' | 'out' | 'reset')
    }
  }), [view, changeZoom])

  // The shell drives one guest. Whenever the driven tab changes — or its
  // webview attaches — it is named again, so `browser_open` and everything
  // after it land on the page wearing the mark.
  const driven = view?.driven ?? null
  useLayoutEffect(() => {
    if (!inline || !paneId || !view || !driven) return
    const bridge = desktop()
    return bridge?.onBrowserViewport?.(({ request, profile: target, webContentsId, width, height, reset, expiresAt }) => {
      if (Date.now() >= expiresAt || target !== profile || guests.current.get(driven) !== webContentsId) return
      const entry = elements.current.get(driven)
      const deviceTab = view.tabs.find(tab => tab.id === driven)
      const stage = entry?.element.parentElement?.getBoundingClientRect()
      if (!entry?.ready() || safely(() => entry.element.getWebContentsId()) !== webContentsId || !deviceTab) return
      const reply = { request, webContentsId }
      if (!stage || stage.width < 1 || stage.height < 1) {
        bridge.browserViewportReady?.({ ...reply, error: 'The browser pane has no room to measure this tab.' })
        return
      }

      const preset = browserDevice(deviceTab.device).size
      const sizing = width !== undefined || height !== undefined
      const next = reset ? undefined : sizing ? readBrowserPageSize({ width, height }) : deviceTab.pageSize
      if (!reset && sizing && !next) {
        bridge.browserViewportReady?.({ ...reply, error: 'Both dimensions must be within the custom size range.' })
        return
      }
      // Exact dimensions are possible at actual size. The person can zoom
      // the custom page afterwards, and the preset keeps its own zoom.
      if (sizing && next) setTabZoom(tabZoomKey(driven, true), 0)
      if (reset || sizing) store.setBrowserPageSize(paneId, driven, next ?? null)
      const box = next ?? preset
      const level = zoomRef.current[tabZoomKey(driven, Boolean(next))] ?? 0
      // Store subscribers wake on the next frame. Let the new box and zoom
      // commit before the shell starts comparing the page against them.
      afterPaint(() => {
        if (Date.now() >= expiresAt) return
        bridge.browserViewportReady?.({ ...reply, ...viewportAtZoom(box ?? stage, level), scale: box ? stageFit(stage, box) : 1 })
      })
    })
  }, [driven, inline, paneId, profile, setTabZoom, store, view])
  // Deliberately every render: the id arrives from a webview event rather
  // than from a prop, so there is nothing to depend on. `reported` keeps it
  // to one call per guest.
  useEffect(() => {
    if (!inline || !driven) return
    const id = guests.current.get(driven)
    if (id === undefined || id === reported.current) return
    reported.current = id
    desktop()?.browserReady?.({ profile, webContentsId: id })
  })

  // An agent closing its browser leaves a pane the person is using standing.
  // The shell has let go of its guest, so it is named again: otherwise the next
  // `browser_open` would wait on a guest this pane never reports twice.
  const [, announceAgain] = useState(0)
  useEffect(() => {
    if (!inline) return
    return desktop()?.onBrowserClose?.((closed) => {
      if (closed.profile !== profile) return
      reported.current = null
      announceAgain((count) => count + 1)
    })
  }, [inline, profile])

  useEffect(() => {
    if (!inline) return
    const bridge = desktop()
    return () => bridge?.browserGone?.({ profile, webContentsId: reported.current })
  }, [inline, profile])

  // A page's `target=_blank` is handled in the shell, which either hands the
  // link back here as a tab or sends it to the OS browser. The preference
  // lives in the renderer, so the shell is told on every change.
  useEffect(() => {
    desktop()?.setBrowserLinksInPane?.(prefs.linksInPane)
  }, [prefs.linksInPane])

  useEffect(() => {
    if (!paneId) return
    return desktop()?.onBrowserOpenTab?.((request) => {
      if (request.profile === profile) store.newBrowserTab(paneId, request.url, { fromPage: true })
    })
  }, [paneId, profile, store])

  // While the person is typing, the bar is theirs; otherwise it follows the
  // tab, including when an agent navigates it under them.
  useEffect(() => {
    if (!typing) setAddress(tab?.url ?? BLANK)
  }, [tab?.url, tab?.id, typing])

  const go = (event: FormEvent) => {
    event.preventDefault()
    if (!paneId || !view) return
    const url = normaliseUrl(address)
    setAddress(url)
    setTyping(false)
    // One path to a navigation: the tab's URL changes and the page's effect
    // loads it. Loading here as well raced that and aborted one of the two.
    if (url === tab?.url) {
      // Submitting the address bar is use, even when it only reloads.
      store.claimBrowser(paneId)
      act((element) => element.reload())
    } else store.navigateBrowserTab(paneId, view.active, url)
  }

  const saveScreenshot = useCallback(async () => {
    if (!view) return
    const id = guests.current.get(view.active)
    const bridge = desktop()
    if (id === undefined || !bridge?.saveBrowserScreenshot) {
      store.notice('warning', 'Screenshots are saved from the desktop app.')
      return
    }
    try {
      const path = await bridge.saveBrowserScreenshot(id, tab ? tabName(tab) : 'screenshot')
      if (path) store.notice('info', `Saved ${path}`)
    } catch (error) {
      store.notice('error', error instanceof Error ? error.message : String(error))
    }
  }, [store, tab, view])

  /**
   * Hands something to the conversation's composer.
   *
   * The composer only listens while its own pane has the focus, and choosing
   * anything from this pane's menu put the focus here. So the conversation
   * gets the focus back first and the hand-over waits a frame for the
   * listener that comes with it — without that the page went nowhere while
   * the notice said it had been sent. With a room in the middle there is no
   * conversation to hand it to, and saying so beats a notice that lies.
   */
  const captureComposer = useCallback(() => {
    const before = store.getSnapshot()
    const conversation = conversationPane(before.layout)
    if (!conversation || conversation.view.kind !== 'conversation' || before.workbench.navigation.current.kind !== 'work') {
      store.notice('warning', 'Open a conversation first — this goes into its message box.')
      return null
    }
    const paneId = conversation.id
    const sessionKey = conversation.view.session ?? null
    const live = () => {
      const current = store.getSnapshot()
      const pane = conversationPane(current.layout)
      return current.workbench.navigation.current.kind === 'work' && pane?.id === paneId &&
        pane.view.kind === 'conversation' && (pane.view.session ?? null) === sessionKey
    }
    return async (request: ComposeRequest): Promise<boolean> => {
      if (live()) {
        store.focusPane(paneId)
        if (await handOverToComposer({ ...request, paneId, sessionKey }, { live })) return true
      }
      store.notice('warning', live()
        ? 'The message box did not take it — click into the conversation and try again.'
        : 'The conversation changed before the page could be added. Try again from its browser.')
      return false
    }
  }, [store])

  const sendPageToChat = useCallback(async () => {
    if (!view) return
    const entry = elements.current.get(view.active)
    if (!entry?.ready()) return
    const compose = captureComposer()
    if (!compose) return
    const element = entry.element
    const title = element.getTitle() || element.getURL()
    const acceptsImages = activeRuntime?.capabilities.imageInput ?? false

    try {
      let sent: boolean
      if (acceptsImages && typeof element.capturePage === 'function') {
        const image = await element.capturePage()
        const dataUrl = image.toDataURL()
        sent = await compose({ text: '', attachments: [{ name: title, path: dataUrl, kind: 'image' }] })
      } else {
        const text = await element.executeJavaScript('document.body.innerText') as string
        const trimmed = typeof text === 'string' ? text.slice(0, 8000) : ''
        sent = await compose({ text: `[Page: ${title}]\n${trimmed}`, replace: false })
      }
      if (sent) store.notice('info', `Page sent to chat.`)
    } catch (error) {
      store.notice('error', error instanceof Error ? error.message : String(error))
    }
  }, [activeRuntime, captureComposer, store, view])

  /*
    Annotating the page: a comment on an element, on a dragged region, or a
    freehand mark. The gesture itself lives inside the guest — a <webview> is
    opaque to the window around it, so nothing out here can know what is
    under the pointer (`lib/annotate`). What this side owns is the mode, the
    count, and what happens when the marks are handed over: the same
    `<context source=…>` envelope every other injected context travels in,
    with the page's own picture of them beside it.
  */
  const [annotate, setAnnotate] = useState<'comment' | 'draw' | null>(null)
  const annotationToggle = useRef<HTMLButtonElement>(null)
  const annotationEscape = useRef(false)
  const [marks, setMarks] = useState(0)
  const annotateMode = useRef<'comment' | 'draw'>('comment')

  const guest = useCallback((): WebviewElement | null => {
    if (!view) return null
    const entry = elements.current.get(view.active)
    return entry?.ready() ? entry.element : null
  }, [view])

  const annotating = annotate !== null
  // The tab the overlay is up in, so that leaving it takes the overlay down
  // in the page it was put up in rather than in whatever is showing now.
  const annotatedTab = view?.active

  useEffect(() => {
    if (!annotating || !annotatedTab) return
    // No shell, no isolated world, no annotating: saying so beats a mode
    // that looks armed and marks nothing.
    if (!desktop()?.annotateInPage) {
      store.notice('warning', 'Annotating needs the desktop app.')
      setAnnotate(null)
      return
    }
    const entry = elements.current.get(annotatedTab)
    let alive = true
    let told: number | null = null
    let toldTheme: string | null = null
    const tick = async (): Promise<void> => {
      if (!entry?.ready()) return
      try {
        // A page that navigated or reloaded took the overlay with it. The
        // mode belongs to the pane, not to the document, so it goes back up
        // rather than quietly ending when a page reloads under it.
        if (!(await inOverlayWorld(entry.element, ANNOTATE_ALIVE))) {
          await inOverlayWorld(entry.element, ANNOTATE_SOURCE)
          await inOverlayWorld(entry.element, annotateCall('setMode', annotateMode.current))
          told = null
          toldTheme = null
        }
        // The card and the marks are drawn in the app's own colours, so a
        // theme or accent change reaches them on the next tick.
        const theme = annotateTheme()
        if (theme !== toldTheme) {
          await inOverlayWorld(entry.element, annotateCall('setTheme', theme))
          toldTheme = theme
        }
        // A page fitted smaller than its size (a device preset) is scaled
        // whole; the overlay keeps its field at the interface's size.
        const scale = shownScale(entry.element)
        if (scale !== told) {
          await inOverlayWorld(entry.element, annotateCall('setScale', String(scale)))
          told = scale
        }
        const list = readAnnotations(await inOverlayWorld(entry.element, annotateCall('list')))
        if (alive) setMarks(list.length)
      } catch {
        // Mid-navigation a guest throws at everything; the next tick finds it.
      }
    }
    void tick()
    const timer = window.setInterval(() => void tick(), 700)
    return () => {
      alive = false
      window.clearInterval(timer)
      // Leaving the mode — or the tab — takes the overlay down where it was
      // put up. A page left dressed for annotating would swallow every click
      // in a pane nobody is annotating in any more.
      //
      // `safely`, because this is exactly where the webview is often already
      // gone: a workspace change rebuilds the layout, and a detached guest
      // can throw at the id lookup itself — a throw escaping a cleanup takes
      // the whole renderer down with it.
      safely(() => {
        if (entry) void inOverlayWorld(entry.element, annotateCall('stop')).catch(() => {})
      })
    }
  }, [annotating, annotatedTab, store])

  // The tool, separately: switching between comment and pen must not tear the
  // overlay down and take the marks already made with it.
  useEffect(() => {
    if (!annotate) return
    annotateMode.current = annotate
    safely(() => {
      const element = guest()
      if (element) void inOverlayWorld(element, annotateCall('setMode', annotate)).catch(() => {})
    })
  }, [annotate, guest])

  const clearAnnotations = useCallback(() => {
    safely(() => {
      const element = guest()
      if (element) void inOverlayWorld(element, annotateCall('clear')).catch(() => {})
    })
    setMarks(0)
  }, [guest])

  const addAnnotations = useCallback(async () => {
    const element = guest()
    if (!element) return
    const compose = captureComposer()
    if (!compose) return
    // Whichever agent this would go to: the conversation's own, or the one
    // the composer is set to when no conversation is open yet. Only an agent
    // that has actually said it takes no images gets the sentence saying so —
    // "no agent yet" is not the same answer, and the picture still travels.
    const target =
      activeRuntime ?? snapshot.runtimes.find((entry) => entry.id === snapshot.activeRuntime) ?? null
    const acceptsImages = target ? target.capabilities.imageInput : true
    try {
      // The hover box and the half-typed comment are furniture, not marks:
      // they come down before the picture is taken.
      await inOverlayWorld(element, annotateCall('prepare'))
      const list = readAnnotations(await inOverlayWorld(element, annotateCall('list')))
      if (list.length === 0) {
        store.notice('info', 'Nothing marked yet — click an element, drag a region, or draw on the page.')
        return
      }
      const image =
        acceptsImages && typeof element.capturePage === 'function' ? await element.capturePage() : null
      const title = element.getTitle() || element.getURL()
      const body = annotationContext({ title, url: element.getURL() }, list, { withImage: image !== null })
      // The block rides as a chip, not as text: the box holds what a person
      // typed, and an envelope pasted into it is neither readable nor theirs
      // to edit. It is the picture's caption, so it goes first.
      const block = wrapContext(ANNOTATION_LABEL, body)
      const sent = await compose({
        text: '',
        attachments: [
          {
            name: annotationChipName(list),
            path: noteKey(ANNOTATION_LABEL, block),
            kind: 'note' as const,
            text: block,
          },
          ...(image
            ? [{ name: `${title} — annotated`, path: image.toDataURL(), kind: 'image' as const }]
            : []),
        ],
      })
      if (!sent) return
      setAnnotate(null)
      setMarks(0)
      store.notice('info', `${annotationSummary(list)} added to your message.`)
    } catch (error) {
      store.notice('error', error instanceof Error ? error.message : String(error))
    }
  }, [activeRuntime, captureComposer, guest, snapshot.activeRuntime, snapshot.runtimes, store])

  /*
    A browser's keys, while this pane is the one you are working in: ⌘T, ⌘W,
    ⌘L, ⌘1–9, ⌘[ and ⌘]. They run in the capture phase and stop what they
    handle, because the app binds ⌘W to "close pane" — in a browser ⌘W closes
    the tab, and only the *last* tab takes the panel with it, which is what a
    window does anyway.
  */
  /* Both halves of focus: this browser is usually docked to the right now, and
   `layout.focused` names panes only — the shortcuts stopped arming entirely
   the day the browser stopped being a pane. */
  const focused = mount?.embedded || mount?.fixed ? focusedTile : focusedMount(snapshot.workbench) === paneId
  useEffect(() => {
    if (!focused || !paneId || !view) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return
      const take = (): void => {
        event.preventDefault()
        event.stopPropagation()
      }
      const digit = /^[1-9]$/.test(event.key) ? Number(event.key) : null
      if (digit !== null) {
        const target = digit === 9 ? view.tabs[view.tabs.length - 1] : view.tabs[digit - 1]
        if (target) {
          take()
          store.selectBrowserTab(paneId, target.id)
        }
        return
      }
      // Shift changes the letter the layout reports — ⌘⇧T arrives as `T` on
      // some keyboards and as `t` on others — so the modifier decides what
      // the key means, never the case of the character.
      switch (event.key.toLowerCase()) {
        case 't':
          take()
          if (event.shiftKey) {
            // ⌘⇧T, the universal "I did not mean to close that".
            store.reopenClosedBrowserTab(paneId)
            return
          }
          store.newBrowserTab(paneId)
          // A new tab wants a URL; the caret goes where you would put it.
          window.setTimeout(focusAddress, 0)
          return
        case 'w':
          if (event.shiftKey) return
          take()
          store.closeBrowserTab(paneId, view.active)
          return
        case 'l':
          take()
          focusAddress()
          return
        case 'r':
          // ⌘R reloads the page, ⌘⇧R without its caches — a browser's own
          // keys, and the two Codex lists as commands. Taken here so the
          // app's reload never reaches the window while a page has focus.
          take()
          actForPerson((element) => (event.shiftKey ? element.reloadIgnoringCache() : element.reload()))
          return
        case 'f': {
          if (event.shiftKey) return
          // The keyboard in a box outside this browser (a conversation's composer beside the dock)
          // asks that conversation; ⌘F from the page, the browser's own chrome or nowhere asks the page.
          const target = event.target
          if (target instanceof HTMLElement && target !== document.body && !target.closest('[data-slot="tool-pane"]')) return
          take()
          openFind()
          return
        }
        case '=':
        case '+':
          take()
          changeZoom('in')
          return
        case '-':
          take()
          changeZoom('out')
          return
        case '0':
          take()
          changeZoom('reset')
          return
        case '[':
          take()
          actForPerson((element) => element.goBack())
          return
        case ']':
          take()
          actForPerson((element) => element.goForward())
          return
        default:
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [focused, paneId, view, store, actForPerson, focusAddress, openFind, changeZoom])

  // A search belongs to the page it was typed against. Moving to another tab
  // ends it — and clears the highlight the guest left behind.
  const activeTab = view?.active
  useEffect(() => {
    setFind(null)
  }, [activeTab])

  const busy = view ? (loading[view.active] ?? false) : false
  const arrows = view ? (canGo[view.active] ?? { back: false, forward: false }) : { back: false, forward: false }
  const tabs = useMemo(() => view?.tabs ?? [], [view])
  // A blank page is never the whole answer: bring a page back when one was
  // closed, else put the caret where an address goes.
  const blankAction = mount?.embedded || !paneId ? undefined
    : store.hasClosedBrowserTabsFor(profile)
      ? { label: 'Reopen closed page', run: () => store.reopenClosedBrowserTab(paneId) }
      : { label: 'Enter an address', run: () => addressBox.current?.focus() }
  // The project a blank page can start: the owning conversation's folder, or
  // the one the person is looking at, else the workspace.
  const runKey = profileOwner ? makeSessionKey(profileOwner.runtime, profileOwner.sessionId)
    : mount?.embedded || mount?.fixed ? sessionKey : snapshot.activeSessionKey
  const runSession = runKey ? snapshot.sessions.get(runKey) : undefined
  const runCwd = runSession ? (conversationFolder(snapshot, runSession)?.path ?? runSession.cwd) : terminalCwdForSnapshot(snapshot)
  const runProject = mount?.embedded || !paneId || !runCwd ? undefined
    : { cwd: runCwd, ...(runSession && runKey ? { session: runKey } : {}), paneId }
  /* The strip is a sortable order: a tab is its own grip, ⌥← / ⌥→ moves the
     focused one, and every move is said out loud once the layout has it. */
  const sortable = useSortable({
    ids: tabs.map((entry) => entry.id),
    onMove: (id, to) => {
      if (paneId) store.moveBrowserTab(paneId, id, to)
    },
    name: (id) => {
      const entry = tabs.find((one) => one.id === id)
      return entry ? tabName(entry) : 'the tab'
    },
    orientation: 'horizontal',
    grip: 'item',
  })

  if (!mount || !view || !tab || !paneId) return null
  const documents = browserTabLabels(tabs)

  const selectPreset = async (device: BrowserDevice): Promise<void> => {
    const request = ++presetRequest.current
    const current = elements.current.get(tab.id)
    // The chosen preset again still leaves a custom page size.
    if (device === spec.id) { if (tab.pageSize) store.setBrowserDevice(paneId, tab.id, device); return }
    presetScroll.current.delete(tab.id)
    if (current?.ready() && browserDevice(device).userAgent !== spec.userAgent) {
      const { element } = current
      const url = safely(() => element.getURL())
      // A change of user agent replaces the guest. Sample the document
      // before replacing it, then restore against the new scroll extent.
      const fractions: unknown = await element.executeJavaScript(READ_PRESET_SCROLL).catch(() => null)
      if (presetRequest.current !== request || elements.current.get(tab.id) !== current) return
      if (url && url === safely(() => element.getURL()) &&
          Array.isArray(fractions) && fractions.length === 2 &&
          fractions.every(value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1)) {
        presetScroll.current.set(tab.id, { from: element, url, device, x: fractions[0], y: fractions[1] })
      }
    }
    store.setBrowserDevice(paneId, tab.id, device)
  }

  return (
    <ToolPane variant="integrated" className="@container/browser" onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
      if (!event.repeat) annotationEscape.current = annotating
      if (!annotationEscape.current) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) {
        setAnnotate(null)
        annotationToggle.current?.focus()
      }
    }}>
      {!mount.embedded && <ToolBodyControls>
          <div className={styles.tabStrip}>
            <DocumentTabStrip
              tabs={documents}
              value={view.active}
              onValueChange={id => store.selectBrowserTab(paneId, id)}
              aria-label="Browser tabs"
              onDoubleClick={(event) => {
                // Only the strip's own empty space, not a tab inside it.
                if (event.target === event.currentTarget) store.newBrowserTab(paneId)
              }}
            >
              {tabs.map((entry, index) => {
                const isActive = entry.id === view.active
                const { label: name, title } = documents[index]!
                const icon = icons[entry.id]
                const isDriven = entry.id === view.driven && canDrive
                const order = sortable.row(entry.id, index)
                return (
                  <ToolPaneDocumentTab
                    key={entry.id}
                    className="group/tab"
                    role="tab"
                    id={`browser-tab-${entry.id}`}
                    aria-controls={`browser-page-${entry.id}`}
                    aria-selected={isActive}
                    aria-label={name}
                    aria-describedby={isDriven ? `browser-driven-${entry.id}` : undefined}
                    tabIndex={isActive ? 0 : -1}
                    {...order}
                    aria-keyshortcuts={sortable.keys}
                    {...(isActive ? { 'data-active': '' } : {})}
                    onClick={() => store.selectBrowserTab(paneId, entry.id)}
                    onKeyDown={(event) => {
                      // A tab is a span, so that the close button can sit
                      // inside it; the keyboard has to be given what a
                      // button would have brought.
                      if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
                      event.preventDefault()
                      store.selectBrowserTab(paneId, entry.id)
                    }}
                    onAuxClick={(event) => {
                      // Middle click closes a tab, as it does everywhere else.
                      if (event.button === 1) store.closeBrowserTab(paneId, entry.id)
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault()
                      tabMenu.open(event, entry)
                    }}
                    title={title}
                  >
                    {icon ? (
                      <ToolPaneTabIcon src={icon} alt="" aria-hidden="true" />
                    ) : (
                      <GlobeIcon size={13} />
                    )}
                    <span className="truncate">{name}</span>
                    {/* The mark is *offered* on capability — `drivingRuntime`,
                        which falls back to the selected backend, because "can
                        anything here drive a page" is a question the window can
                        always answer. It is *named* only from whoever has the
                        wheel this second: a fallback there puts a real agent's
                        name on a tab it has never touched, and a room of Cursor
                        and Claude Code read "Codex". */}
                    {isDriven && (
                      <span id={`browser-driven-${entry.id}`} data-browser-driven-tab title={`${namedDriver ? `${namedDriver.presentation.name} drives this tab` : 'The browser tools drive this tab'}. When a turn uses the browser, the agent reads this page and clicks, types and navigates here; you can still use it yourself.`}
                        aria-label={namedDriver ? `${namedDriver.presentation.name} drives this tab` : 'Browser tools drive this tab'}>
                        <Dot tone="brand" pulse={Boolean(driving)} />
                      </span>
                    )}
                    <Button
                      type="button"
                      variant="reveal" size="icon-xs" edge="end" edgeGlyph={11}
                      onClick={(event) => {
                        event.stopPropagation()
                        store.closeBrowserTab(paneId, entry.id)
                      }}
                      title={tabs.length === 1 ? 'Close the browser' : 'Close this tab'}
                      aria-label={`Close ${name}`}
                    >
                      <CrossIcon size={11} />
                    </Button>
                  </ToolPaneDocumentTab>
                )
              })}
            </DocumentTabStrip>
            <SortableAnnouncer message={sortable.announcement} />
            <Button
              type="button"
              variant="ghost" size="icon-sm" className={styles.tabAdd}
              onClick={() => store.newBrowserTab(paneId)}
              title="New tab"
              aria-label="New tab"
            >
              <PlusIcon size={12} />
            </Button>
          </div>
        <Popover
          label={<MoreIcon size={14} />}
          title="Browser settings"
          align="right"
         icons="none">
          {(close) => (
            <Menu close={close}>
              <MenuItem
                icon={<CameraIcon size={14} />}
                label="Save screenshot…"
                disabled={inline ? false : 'The desktop app takes the picture.'}
                onSelect={() => void saveScreenshot()}
              />
              <MenuItem
                icon={<PaperclipIcon size={14} />}
                label="Send page to chat"
                disabled={tab.url === BLANK ? 'This tab has no page yet.' : false}
                onSelect={() => void sendPageToChat()}
              />
              <MenuItem
                icon={<DevToolsIcon size={14} />}
                label="Open developer tools"
                disabled={inline ? false : 'Only in the desktop app.'}
                onSelect={() => act((element) => element.openDevTools())}
              />
              <MenuSeparator />
              <MenuItem
                icon={<SearchIcon size={14} />}
                label="Find in page"
                shortcut="⌘F"
                disabled={inline ? false : 'Only in the desktop app.'}
                onSelect={openFind}
              />
              <MenuItem
                icon={<ZoomInIcon size={14} />}
                label="Zoom in"
                shortcut="⌘+"
                disabled={inline ? false : 'Only in the desktop app.'}
                onSelect={() => changeZoom('in')}
              />
              <MenuItem
                icon={<ZoomOutIcon size={14} />}
                label="Zoom out"
                shortcut="⌘−"
                disabled={inline ? false : 'Only in the desktop app.'}
                onSelect={() => changeZoom('out')}
              />
              <MenuItem
                label="Actual size"
                value={`${zoomPercent(activeZoom)}%`}
                disabled={activeZoom === 0}
                onSelect={() => changeZoom('reset')}
              />
              {(customSize || spec.size) && previewFit.tab === tab.id && previewFit.percent < 100 && (
                <MenuNote>{`Device preview fits at ${previewFit.percent}%.`}</MenuNote>
              )}
              <MenuSeparator />
              <MenuItem
                icon={<ExternalIcon size={14} />}
                label="Open in default browser"
                disabled={tab.url === BLANK ? 'This tab has no page yet.' : false}
                onSelect={() => openExternal(tab.url)}
              />
              <MenuSeparator />
              <MenuItem
                icon={<GlobeIcon size={14} />}
                label="Use this tab for browser tools"
                selected={view.driven === view.active}
                disabled={canDrive ? false : `${drivingRuntime?.presentation.name ?? 'This runtime'} cannot receive browser tools.`}
                onSelect={() => store.setBrowserDriven(paneId, view.active)}
              />
              <MenuSeparator />
              <MenuItem
                icon={<TrashIcon size={14} />}
                label="Clear browsing data"
                title="Clears cookies, storage and cache for this pane."
                danger
                disabled={inline ? false : 'Only in the desktop app.'}
                onSelect={() => {
                  void desktop()
                    ?.clearBrowserData?.(profile)
                    .then(() => store.notice('info', 'The browser pane’s cookies and storage were cleared.'))
                    .catch((error: unknown) =>
                      store.notice('error', error instanceof Error ? error.message : String(error)),
                    )
                }}
              />
            </Menu>
          )}
        </Popover>
      </ToolBodyControls>}
      <ToolPaneBar as="form" variant={mount.embedded ? "address-slim" : "address"} onSubmit={go}>
        <Button variant="ghost" size="icon-xs"
          type="button"
          onClick={() => actForPerson((element) => element.goBack())}
          disabled={!arrows.back}
          title="Back"
          aria-label="Back"
        >
          <ArrowLeftIcon size={14} />
        </Button>
        <Button variant="ghost" size="icon-xs"
          type="button"
          onClick={() => actForPerson((element) => element.goForward())}
          disabled={!arrows.forward}
          title="Forward"
          aria-label="Forward"
        >
          <ArrowRightIcon size={14} />
        </Button>
        <Button variant="ghost" size="icon-xs"
          type="button"
          onClick={() => actForPerson((element) => (busy ? element.stop() : element.reload()))}
          title={busy ? 'Stop loading' : 'Reload'}
          aria-label={busy ? 'Stop' : 'Reload'}
        >
          {busy ? <CrossIcon size={14} /> : <RetryIcon size={14} />}
        </Button>
        <Input
          ref={addressBox}
          variant="chrome" className={styles.address}
          value={address === BLANK ? '' : address}
          // This is browser chrome, not a list filter: short wording keeps the
          // URL and query affordance whole in the address field.
          placeholder="Enter a URL or query"
          spellCheck={false}
          onChange={(event) => {
            setTyping(true)
            setAddress(event.target.value)
          }}
          onFocus={(event) => event.target.select()}
          onBlur={() => setTyping(false)}
          aria-label="Address"
        />
        {!mount.embedded && <>
        {busy && <Spinner size="sm" tone="brand" aria-label="Loading" />}
        {/* Chrome shows the level in the omnibox while a page is not at
            100%, and offers the way back in one click. So does this. */}
        {activeZoom !== 0 && (
          <Button
            type="button"
            variant="quiet" size="content" className={styles.zoomLevel}
            onClick={() => changeZoom('reset')}
            title="Back to actual size"
          >
            {zoomPercent(activeZoom)}%
          </Button>
        )}
        <Popover
          label={<DeviceGlyph size={14} />}
          title={`Size: ${customSizeLabel ?? spec.label}`}
          tightTrigger triggerVariant={{ variant: 'ghost', size: 'icon-xs' }}
          align="right"
         icons="none">
          {(close) => (
            <Menu close={close}>
              {customSizeLabel && <MenuNote>{`Custom size ${customSizeLabel}`}</MenuNote>}
              {BROWSER_DEVICES.map((entry) => {
                const Glyph = DEVICE_ICONS[entry.id]
                return (
                  <MenuItem
                    key={entry.id}
                    icon={<Glyph size={14} />}
                    label={entry.label}
                    value={entry.size ? `${entry.size.width} × ${entry.size.height}` : undefined}
                    selected={!customSize && entry.id === spec.id}
                    onSelect={() => void selectPreset(entry.id)}
                  />
                )
              })}
            </Menu>
          )}
        </Popover>
        {/* Point at the thing you mean. Both incumbents have this; ours puts
            it beside the device sizes, because it is the same kind of switch
            — a way of looking at the page rather than a place to go. */}
        <Button ref={annotationToggle} variant={annotating ? 'secondary' : 'ghost'} size="icon-xs"
          type="button"
          onClick={() => setAnnotate(annotating ? null : 'comment')}
          disabled={!inline || tab.url === BLANK}
          title={
            inline
              ? annotating
                ? 'Stop annotating'
                : 'Annotate the page — comment on an element, a region, or draw'
              : 'Only in the desktop app.'
          }
          aria-label="Annotate the page"
          aria-pressed={annotating}
        >
          <AnnotateIcon size={14} />
        </Button>
        </>}
      </ToolPaneBar>
      {/*
        The find bar. It sits under the address bar rather than floating over
        the page, because a floating bar covers the very text it just found.
        Enter walks forward, ⇧Enter back, Escape puts the page back the way
        it was.
      */}
      {find && (
        <FindBar
          label="Find in page"
          inputRef={findBox}
          query={find.query}
          onQueryChange={(query) => {
            setFind({ query, active: 0, total: 0 })
            search(query)
          }}
          position={find.active}
          total={find.total}
          onStep={(forward) => search(find.query, { next: true, forward })}
          onClose={closeFind}
        />
      )}
      {/*
        A right-click inside the page. Chromium's own menu would offer
        "Open link in new tab" and mean a window this app does not have, so
        the pane answers with tabs it owns — and with the two things a
        person debugging a page actually reaches for: the real browser, and
        the element inspector at the exact point they clicked.
      */}
      <ContextMenu at={pageMenu?.at ?? null} label="Page" onClose={() => setPageMenu(null)} icons="all">
        {pageMenu && (
          <>
            {pageMenu.target.linkURL && (
              <>
                <MenuItem
                  icon={<PlusIcon size={14} />}
                  label="Open link in new tab"
                  onSelect={() => store.newBrowserTab(paneId, pageMenu.target.linkURL)}
                />
                <MenuItem
                  icon={<CopyIcon size={14} />}
                  label="Copy link"
                  onSelect={() => void navigator.clipboard?.writeText(pageMenu.target.linkURL).catch(() => {})}
                />
                <MenuSeparator />
              </>
            )}
            {/*
              Chromium fills `selectionText` with a link's own text when the
              click was on a link, so the two groups have to be exclusive or
              a right-click on a link offers to copy a selection nobody made.
              Chrome's menu makes the same choice.
            */}
            {!pageMenu.target.linkURL && pageMenu.target.selectionText && (
              <>
                <MenuItem icon={<CopyIcon size={14} />} label="Copy" onSelect={() => act((element) => element.copy())} />
                <MenuItem
                  icon={<SearchIcon size={14} />}
                  label={`Search for “${pageMenu.target.selectionText.slice(0, 24)}”`}
                  onSelect={() =>
                    store.newBrowserTab(
                      paneId,
                      // Always a search, never a navigation: a selection that
                      // happens to read like a host is still a selection.
                      `https://www.google.com/search?q=${encodeURIComponent(pageMenu.target.selectionText.slice(0, 200))}`,
                    )
                  }
                />
                <MenuSeparator />
              </>
            )}
            <MenuItem
              icon={<ArrowLeftIcon size={14} />}
              label="Back"
              disabled={arrows.back ? false : 'Nothing to go back to.'}
              onSelect={() => actForPerson((element) => element.goBack())}
            />
            <MenuItem
              icon={<ArrowRightIcon size={14} />}
              label="Forward"
              disabled={arrows.forward ? false : 'Nothing to go forward to.'}
              onSelect={() => actForPerson((element) => element.goForward())}
            />
            <MenuItem icon={<RetryIcon size={14} />} label="Reload" onSelect={() => actForPerson((element) => element.reload())} />
            <MenuSeparator />
            <MenuItem
              icon={<ExternalIcon size={14} />}
              label="Open in default browser"
              disabled={tab.url === BLANK ? 'This tab has no page yet.' : false}
              onSelect={() => openExternal(tab.url)}
            />
            <MenuItem
              icon={<DevToolsIcon size={14} />}
              label="Inspect element"
              onSelect={() =>
                act((element) => element.inspectElement(pageMenu.target.x, pageMenu.target.y))
              }
            />
          </>
        )}
      </ContextMenu>
      <ContextMenu at={tabMenu.at} label="Tab" onClose={tabMenu.close} icons="all">
        {tabMenu.tab && (
          <>
            <MenuItem
              icon={<CopyIcon size={14} />}
              label="Duplicate"
              onSelect={() => store.duplicateBrowserTab(paneId, tabMenu.tab!.id)}
            />
            <MenuItem
              icon={<CopyIcon size={14} />}
              label="Copy address"
              disabled={tabMenu.tab.url === BLANK ? 'This tab has no page yet.' : false}
              onSelect={() => void navigator.clipboard?.writeText(tabMenu.tab!.url).catch(() => {})}
            />
            <MenuItem
              icon={<DesktopIcon size={14} />}
              label="Use this tab for browser tools"
              selected={view.driven === tabMenu.tab.id}
              disabled={canDrive ? false : `${drivingRuntime?.presentation.name ?? 'This runtime'} cannot receive browser tools.`}
              onSelect={() => store.setBrowserDriven(paneId, tabMenu.tab!.id)}
            />
            <MenuSeparator />
            <MenuItem
              icon={<CrossIcon size={14} />}
              label={tabs.length === 1 ? 'Close the browser' : 'Close tab'}
              onSelect={() => store.closeBrowserTab(paneId, tabMenu.tab!.id)}
            />
            <MenuItem
              icon={<CrossIcon size={14} />}
              label="Close other tabs"
              disabled={tabs.length < 2 ? 'There is only this one.' : false}
              onSelect={() => store.closeOtherBrowserTabs(paneId, tabMenu.tab!.id)}
            />
            <MenuItem
              icon={<ArrowRightIcon size={14} />}
              label="Close tabs to the right"
              disabled={
                tabs.findIndex((entry) => entry.id === tabMenu.tab!.id) === tabs.length - 1
                  ? 'Nothing is to the right.'
                  : false
              }
              onSelect={() => store.closeOtherBrowserTabs(paneId, tabMenu.tab!.id, { toTheRight: true })}
            />
          </>
        )}
      </ContextMenu>
      {/* Only where the card stood aside for it: in any other placement this pane
          is not the browser the person is asked to use, and the card answers. */}
      {handoff && handoffHere && <BrowserHandoffBar handoff={handoff} />}
      <ToolPaneBody bleed className={`${styles.body} relative overflow-hidden`}>
        {tabs.map((entry) => (
          <BrowserTabPage
            key={`${profile ?? 'default'}:${entry.id}`}
            tab={entry}
            agentPages={mount.embedded}
            emptyAction={blankAction}
            agent={namedDriver?.presentation.name}
            runProject={runProject}
            {...(paneId && !mount.embedded ? { onOpenServer: openServer } : {})}
            serverSession={profileOwner ? makeSessionKey(profileOwner.runtime, profileOwner.sessionId) : sessionKey}
            active={entry.id === view.active}
            driven={entry.id === view.driven}
            partition={partition}
            onReady={onReady}
            onNavigate={onNavigate}
            onTitle={onTitle}
            onLoading={onLoading}
            failure={loadFailures[entry.id] ?? null}
            onFailure={onFailure}
            onCanGo={onCanGo}
            onIcon={onIcon}
            onFound={onFound}
            onPageMenu={onPageMenu}
            zoom={zoom[tabZoomKey(entry.id, Boolean(entry.pageSize))] ?? 0}
            onScale={onScale}
            register={register}
            presetScroll={presetScroll.current}
          />
        ))}
        {/*
          Keep the tools at the preview's bottom edge so entering or leaving
          annotation mode never changes the guest's size or position.
        */}
        {annotate && (
          <ToolPaneBar variant="annotate">
            <ToolPaneToolGroup role="group" aria-label="Annotation tool">
              <Button
                type="button"
                variant="quiet" size="content" className={styles.annotateTool}
                {...(annotate === 'comment' ? { 'data-on': '' } : {})}
                aria-pressed={annotate === 'comment'}
                onClick={() => setAnnotate('comment')}
                title="Click an element or drag a region, then say what you mean."
              >
                <AnnotateIcon size={13} />
                Comment
              </Button>
              <Button
                type="button"
                variant="quiet" size="content" className={styles.annotateTool}
                {...(annotate === 'draw' ? { 'data-on': '' } : {})}
                aria-pressed={annotate === 'draw'}
                onClick={() => setAnnotate('draw')}
                title="Draw on the page, then say what you mean."
              >
                <PencilIcon size={13} />
                Draw
              </Button>
            </ToolPaneToolGroup>
            {/* In a narrow pane a clipped sentence only takes the room the actions need; the tools say it on hover. */}
            <Text role="meta" truncate data-annotation-hint="" className="min-w-0 flex-1">
              {annotate === 'comment'
                ? 'Click an element or drag a region, then say what you mean.'
                : 'Draw on the page, then say what you mean.'}
            </Text>
            {/* The actions wrap as one group, so stopping is always in reach. */}
            <ToolPaneToolGroup role="group" aria-label="Marks" className="ml-auto">
              <Text role="muted" ink="muted" align="end" numeric className="flex-none" aria-live="polite">
                {marks === 0 ? '' : `${marks} mark${marks === 1 ? '' : 's'}`}
              </Text>
              <Button variant="ghost"
                type="button"
                onClick={clearAnnotations}
                disabled={marks === 0}
                title="Clear the marks"
                aria-label="Clear the marks"
              >
                <TrashIcon size={14} />
              </Button>
              <Button
                type="button"
                onClick={() => void addAnnotations()}
                disabled={marks === 0}
                title="Add the marks and a picture of them to your message"
              >
                Add to message
              </Button>
              <Button variant="ghost"
                type="button"
                onClick={() => setAnnotate(null)}
                title="Stop annotating"
                aria-label="Stop annotating"
              >
                <CrossIcon size={14} />
              </Button>
            </ToolPaneToolGroup>
          </ToolPaneBar>
        )}
        {driving && (
          /* One line, so a narrow pane keeps its page: who and what, cut to
             the width, and the whole of it — the full tool description and
             the step — on hover. */
          <ToolPaneActivity
            className={styles.doing}
            title={`${driving.what}\n${driving.key ? `${driving.who} — step ${driving.step} of this turn` : driving.who}`}
          >
            <ToolPaneActivityMark>
              {driving.info ? <RuntimeMark runtime={driving.info} size={13} /> : <GlobeIcon size={13} />}
            </ToolPaneActivityMark>
            <Text as="div" role="muted" ink="primary" truncate className="min-w-0 flex-1">
              {driving.key && <Text role="muted" ink="muted">{driving.who} · </Text>}
              {driving.what}
            </Text>
            {/* Offered only where it can be aimed. With two turns in the page
                at once there is no "the" turn to stop, and a button that
                interrupts whichever conversation was opened first is worse
                than no button — you would not know it had happened. */}
            {driving.key !== null && (
              <Button
                type="button"
                variant="action" size="sm" className={styles.doingStop}
                onClick={() => void store.interrupt(driving.key as SessionKey)}
              >
                Stop
              </Button>
            )}
          </ToolPaneActivity>
        )}
      </ToolPaneBody>
      {/* What the pane is, said once at the bottom. A turn with the wheel is
          not said here: the activity card above already names who is driving
          and what they are doing, and a "Being driven" line under it said it
          twice (blind test, 2026-12-15). */}
      <ToolFooterPublisher left={loadFailures[view.active] ? 'Page failed to load' : handoff ? 'Yours until you return control' : ''}
        right="" />
    </ToolPane>
  )
}
