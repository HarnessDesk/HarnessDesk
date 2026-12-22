/**
 * Which sites an agent's browser tools may use, and how the person said so.
 *
 * The Browser plugin's permission says an agent may drive the browser at all.
 * This is the second question, asked per site: the first time a conversation's
 * browser tool acts on a site, the person is asked once, and later calls on that
 * site go straight through for as long as the answer lasts. A download, a file
 * upload and developer access on the page are asked apart, because each reaches
 * further than looking at a page and clicking in it; full developer access to
 * the whole browser is asked apart again, for the conversation and never for
 * good. `docs/browser-control.md`.
 */

/**
 * What a browser call does to a site. `site` is looking and acting in a page;
 * the other three are asked separately because each reaches further:
 * `devtools` is the agent's own code in that site's page (`browser_evaluate`).
 */
export type BrowserAccessKind = 'site' | 'download' | 'upload' | 'devtools'

export const BROWSER_ACCESS_KINDS: readonly BrowserAccessKind[] = ['site', 'download', 'upload', 'devtools']

/**
 * What an agent's browser call is admitted for: one kind of access on a site,
 * or `browser`, full developer access to the whole conversation browser
 * (`browser_cdp`). That one belongs to no site, so no site's answer covers it,
 * no local default passes it and no standing rule keeps it.
 */
export type BrowserCallKind = BrowserAccessKind | 'browser'

export const BROWSER_CALL_KINDS: readonly BrowserCallKind[] = [...BROWSER_ACCESS_KINDS, 'browser']

/** A site as grants and rules hold it. */
export interface BrowserSite {
  /**
   * What grants and rules are keyed by: the host and any port, lower case,
   * a name in another script in its ASCII (punycode) form. http and https of
   * one host are one site. Files on this computer are `file:`; any other
   * scheme keeps its scheme.
   */
  readonly key: string
  /** How the person reads it. The ASCII form of a name, so a lookalike cannot pass for another site. */
  readonly label: string
  /**
   * localhost, 127.0.0.1, [::1], *.localhost and *.test: used without asking
   * unless the person turned that off. Files on this computer are not local
   * here: they are asked about once, like any site.
   */
  readonly local: boolean
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Whether a host name is one the local default covers. */
export const isLocalHost = (hostname: string): boolean => {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return LOCAL_HOSTS.has(host) || host.endsWith('.localhost') || host.endsWith('.test')
}

const parse = (address: string): URL | null => {
  try {
    // The parser drops the control characters and spaces around an address
    // and the tabs and newlines inside one, as the browser does, so a
    // scheme is read the way the browser will read it.
    return new URL(address)
  } catch {
    return null
  }
}

/** Files on this computer, as one site. */
const FILES: BrowserSite = { key: 'file:', label: 'Files on this computer', local: false }

/** The `about:` pages a browser tool may open: a blank page, and a frame's own document. */
const ABOUT_PAGES = new Set(['blank', 'srcdoc'])

/** The browser's own pages, under the schemes it keeps for them. */
const BROWSER_OWN = new Set(['chrome:', 'chrome-extension:', 'chrome-untrusted:', 'chrome-search:', 'chrome-error:', 'devtools:', 'edge:', 'brave:'])

/**
 * Why a browser tool may not open or act on this address, or null when it
 * may. Decided on the scheme of the parsed address, never on its spelling:
 * http, https, file, `about:blank`, `about:srcdoc`, data and blob are the
 * schemes a browser tool works in, and anything else is refused in a
 * sentence the agent can act on.
 */
export const browserAddressRefusal = (address: string): string | null => {
  const url = parse(address)
  if (!url) return 'That is not an address the browser can open. Give the whole address, such as https://example.com/.'
  const scheme = url.protocol
  switch (scheme) {
    case 'http:':
    case 'https:':
    case 'file:':
    case 'data:':
    case 'blob:':
      return null
    case 'about:':
      return ABOUT_PAGES.has(url.pathname) ? null : "That about: page is one of the browser's own, and the browser tools do not open it. about:blank is the blank page they do open."
    case 'javascript:':
      return 'A javascript: address runs code in whatever page is open. Use browser_evaluate for that.'
    case 'view-source:':
      return 'The browser tools do not open view-source: addresses. Open the page itself and read it with browser_read_page.'
    case 'ftp:':
      return 'The browser tools do not open ftp: addresses. Use an http, https or file address.'
    default:
      return BROWSER_OWN.has(scheme)
        ? `A ${scheme} address is one of the browser's own pages, and the browser tools do not open it.`
        : `The browser tools do not open ${scheme} addresses. Use an http, https or file address.`
  }
}

/**
 * The site an address belongs to, or null when it belongs to none.
 *
 * `about:blank`, `about:srcdoc` and `data:` documents reach no site: a page
 * there is used without asking, and nothing that needs a site to answer for
 * it (a download, an upload, developer access) is allowed on it. A `blob:`
 * address belongs to the site that made it. An address a browser tool does
 * not open (`browserAddressRefusal`) belongs to none either, and is refused
 * before this is asked.
 */
export const browserSiteOf = (address: string): BrowserSite | null => {
  const url = parse(address)
  if (!url) return null
  switch (url.protocol) {
    case 'http:':
    case 'https:': {
      const hostname = url.hostname.toLowerCase().replace(/\.$/, '')
      if (!hostname) return null
      const host = `${hostname}${url.port ? `:${url.port}` : ''}`
      return { key: host, label: host, local: isLocalHost(hostname) }
    }
    case 'file:':
      return FILES
    case 'blob:': {
      const maker = parse(url.pathname)
      return maker && (maker.protocol === 'http:' || maker.protocol === 'https:' || maker.protocol === 'file:') ? browserSiteOf(maker.href) : null
    }
    default:
      return null
  }
}

/**
 * A site the person typed into Settings: a bare host means that host on the
 * web, as an address bar reads it. Null when it names no site.
 */
export const browserSiteFromInput = (input: string): BrowserSite | null => browserSiteOf(settingsAddress(input))

function settingsAddress(input: string): string {
  const text = input.trim()
  return /^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^/:]+:\d+(?:\/|$)/.test(text) ? text : `https://${text}`
}

export interface NewSignIn {
  readonly site: string
  readonly username: string
  readonly password: string
  readonly seed?: string
}

export interface SavedSignIn {
  readonly id: string
  readonly site: string
  readonly label: string
  readonly username: string
  readonly hasCode: boolean
  readonly createdAt: number
  readonly lastUsed?: number
}

export interface SignInsView {
  readonly items: readonly SavedSignIn[]
  readonly protection: string
  readonly available: boolean
}

/** Only Settings accepts a bare host. A document must have an actual secure or local web address. */
export function signInSite(address: string, fromInput = false): BrowserSite | null {
  const url = parse(fromInput ? settingsAddress(address) : address)
  if (!url || url.username || url.password) return null
  const site = browserSiteOf(url.href)
  return url.protocol === 'https:' || (url.protocol === 'http:' && site?.local) ? site : null
}

/** A standing rule: always allow, or never allow, one kind of access on one site. */
export interface BrowserSiteRule {
  /** A `BrowserSite.key`. */
  readonly site: string
  /** The site as the person reads it, recorded when the rule was made. */
  readonly label: string
  readonly kind: BrowserAccessKind
  readonly decision: 'allow' | 'block'
  /** When the rule was made, in milliseconds. */
  readonly at: number
}

/** Settings › Browser › Sites. */
export interface BrowserSitesView {
  /** Local sites are used without asking. On by default. */
  readonly allowLocal: boolean
  /** Newest first. */
  readonly rules: readonly BrowserSiteRule[]
  /**
   * The standing answers were reset because the file that kept them could
   * not be read: when, and the name it was set aside under. Shown until the
   * person dismisses it.
   */
  readonly reset?: { readonly at: number; readonly file: string }
}

export type BrowserSitesChange =
  | { readonly allowLocal: boolean }
  | { readonly dismissReset: true }
  | { readonly add: { readonly site: string; readonly kind: BrowserAccessKind; readonly decision: 'allow' | 'block' } }
  | { readonly remove: { readonly site: string; readonly kind: BrowserAccessKind } }

/**
 * What a host-asked browser question is about, carried on its permission card.
 *
 * `browser` is full developer access to the conversation's whole browser,
 * asked of no site. `handoff` is the agent giving the person the browser: drawn
 * as a bar in the browser pane where that pane is showing the conversation's
 * browser, and as an ordinary card everywhere else, so it can always be
 * answered.
 */
export type BrowserAsk =
  | { readonly kind: 'signIn'; readonly site: string; readonly username: string }
  | { readonly kind: BrowserAccessKind; readonly site: string }
  | { readonly kind: 'browser' }
  | { readonly kind: 'handoff'; readonly reason: string }

/**
 * The answers to a browser access question, by option id. Full developer
 * access to the whole browser, and a file a page made, are never offered
 * "always": neither has a site to keep the answer for.
 */
export const BROWSER_ALLOW_TURN = 'browser-turn'
export const BROWSER_ALLOW_CONVERSATION = 'browser-conversation'
export const BROWSER_ALLOW_ALWAYS = 'browser-always'
export const BROWSER_REFUSE = 'browser-refuse'

/** The two answers to a hand-off, by option id. */
export const BROWSER_RETURNED = 'browser-returned'
export const BROWSER_CANCELLED = 'browser-cancelled'

/** How a browser access kind reads in a list of rules. */
export const BROWSER_ACCESS_WORDS: Readonly<Record<BrowserAccessKind, string>> = {
  site: 'Use the site',
  download: 'Downloads',
  upload: 'File uploads',
  devtools: 'Developer access',
}
