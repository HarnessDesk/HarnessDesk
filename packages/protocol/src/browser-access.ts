/**
 * Which sites an agent's browser tools may use, and how the person said so.
 *
 * The Browser plugin's permission says an agent may drive the browser at all.
 * This is the second question, asked per site: the first time a conversation's
 * browser tool acts on a site, the person is asked once, and later calls on that
 * site go straight through for as long as the answer lasts. A download, a file
 * upload and full developer access are asked apart, because each reaches further
 * than looking at a page and clicking in it. `docs/browser-control.md`.
 */

/**
 * What a browser call does to a site. `site` is looking and acting in a page;
 * the other three are asked separately because each reaches further.
 */
export type BrowserAccessKind = 'site' | 'download' | 'upload' | 'devtools'

export const BROWSER_ACCESS_KINDS: readonly BrowserAccessKind[] = ['site', 'download', 'upload', 'devtools']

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
  /** localhost, 127.0.0.1, [::1], *.localhost, *.test and files: allowed without asking unless the person turned that off. */
  readonly local: boolean
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Whether a host name is one the local default covers. */
export const isLocalHost = (hostname: string): boolean => {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return LOCAL_HOSTS.has(host) || host.endsWith('.localhost') || host.endsWith('.test')
}

/**
 * The site an address belongs to, or null when it belongs to none.
 *
 * `about:` pages and `data:` documents reach no site, so nothing is asked for
 * them. A `blob:` address belongs to the site that made it. An address that
 * does not parse reaches nothing either: the browser refuses to load it.
 */
export const browserSiteOf = (address: string): BrowserSite | null => {
  let url: URL
  try {
    url = new URL(address.trim())
  } catch {
    return null
  }
  const scheme = url.protocol
  if (scheme === 'about:' || scheme === 'data:') return null
  if (scheme === 'blob:') return browserSiteOf(url.pathname)
  if (scheme === 'file:') return { key: 'file:', label: 'Files on this computer', local: true }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '')
  const host = `${hostname}${url.port ? `:${url.port}` : ''}`
  if (scheme === 'http:' || scheme === 'https:') {
    if (!hostname) return null
    return { key: host, label: host, local: isLocalHost(hostname) }
  }
  const key = `${scheme}//${host}`
  return { key, label: key, local: false }
}

/**
 * A site the person typed into Settings: a bare host means that host on the
 * web, as an address bar reads it. Null when it names no site.
 */
export const browserSiteFromInput = (input: string): BrowserSite | null => {
  const text = input.trim()
  if (!text) return null
  return browserSiteOf(/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^/:]+:\d+(?:\/|$)/.test(text) ? text : `https://${text}`)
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
  /** Local sites and files are allowed without asking. On by default. */
  readonly allowLocal: boolean
  /** Newest first. */
  readonly rules: readonly BrowserSiteRule[]
}

export type BrowserSitesChange =
  | { readonly allowLocal: boolean }
  | { readonly add: { readonly site: string; readonly kind: BrowserAccessKind; readonly decision: 'allow' | 'block' } }
  | { readonly remove: { readonly site: string; readonly kind: BrowserAccessKind } }

/**
 * What a host-asked browser question is about, carried on its permission card.
 *
 * `handoff` is not a card at all: it is the agent giving the person the
 * browser, drawn as a bar in the browser pane, and answered there.
 */
export type BrowserAsk =
  | { readonly kind: BrowserAccessKind; readonly site: string }
  | { readonly kind: 'handoff'; readonly reason: string }

/** The four answers to a browser access question, by option id. */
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
  devtools: 'Full developer access',
}
