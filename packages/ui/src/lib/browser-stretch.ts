import { bareToolName, browserSiteOf, effectiveItemStatus, toolWords, type AgentItem, type ToolCallItem } from '@harnessdesk/protocol'

import { isRenderableImageUrl } from './images'
import { sanitizeText } from './sanitize'
import { readToolResult, type ToolResultBlock } from './tool-result'

/**
 * One stretch of browser work, as its card in the transcript says it.
 *
 * An agent working a page makes a dozen small calls — open, screenshot, click,
 * type, screenshot — and drawn one row each they bury the sentence either side
 * of them. Consecutive calls fold into one card (`groupItems`), and this is
 * what the card reads off them: the latest picture of the page, the page, how
 * many steps, the step running now, and once it is over a short past-tense
 * headline. Pure: no React, no store, so the reading is tested on its own.
 *
 * Everything here that came from the page — a title, an address — is the
 * page's words, not ours. The card's line sanitizes what it says (`stretchLine`).
 */

/** The name the desk's own tool server goes by, to every agent. */
const DESK_SERVER = 'harnessdesk'
/** The namespace the desk's browser plugin's tools arrive under, as dynamic tools. */
const BROWSER_NAMESPACE = 'hd_browser'

/**
 * The server a call's own name says it came from, where the name carries
 * one: `mcp__playwright__browser_click`, or `browser_click (playwright MCP
 * Server)`. An agent that reports every tool as its own still names the
 * server this way.
 */
const serverNamed = (tool: string): string | null =>
  /^mcp__(.+?)__[^_]/.exec(tool)?.[1] ?? / \((.+) MCP Server\)$/.exec(tool)?.[1] ?? null

/**
 * One of the desk's own browser tools: from the desk's tool server, the
 * browser plugin's namespace, or an agent's built-in name for them. Another
 * server's `browser_*` tool is that server's, and stays an ordinary row.
 */
export const isBrowserCall = (item: AgentItem): item is ToolCallItem => {
  if (item.type !== 'toolCall') return false
  const named = serverNamed(item.tool)
  const bare = named === null ? bareToolName(item.tool) : bareToolName(item.tool.replace(/ \(.+ MCP Server\)$/, ''))
  if (!bare.startsWith('browser_')) return false
  if (named !== null && named !== DESK_SERVER) return false
  switch (item.source.kind) {
    case 'mcp':
      return item.source.server === DESK_SERVER
    case 'dynamic':
      return item.source.namespace == null || item.source.namespace === BROWSER_NAMESPACE
    case 'builtin':
      return true
  }
}

/** The step running now, said as what it is doing. */
const DOING: Readonly<Record<string, string>> = {
  browser_open: 'Opening a page',
  browser_screenshot: 'Taking a screenshot',
  browser_read_page: 'Reading the page',
  browser_click: 'Clicking',
  browser_steps: 'Running browser steps',
  browser_pointer: 'Using the pointer',
  browser_key: 'Pressing keys',
  browser_type: 'Typing',
  browser_fill: 'Filling in fields',
  browser_console: 'Reading the console',
  browser_network: 'Reading network requests',
  browser_evaluate: 'Running code in the page',
  browser_cdp: 'Using developer tools',
  browser_sign_in: 'Signing in',
  browser_handoff: 'Waiting for you',
  browser_close: 'Closing the browser',
}

const PAGE_DOING: Readonly<Record<string, string>> = {
  back: 'Going back',
  forward: 'Going forward',
  reload: 'Reloading',
  wait: 'Waiting for the page',
  emulate: 'Changing the viewport',
  pdf: 'Saving a PDF',
  upload: 'Uploading files',
}

const argOf = (item: ToolCallItem, key: string): string | null => {
  const args = item.args
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null
  const value = (args as Record<string, unknown>)[key]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/** What one browser call is doing, while it runs. */
export const browserDoing = (item: ToolCallItem): string => {
  const bare = bareToolName(item.tool)
  if (bare === 'browser_page') return PAGE_DOING[argOf(item, 'action') ?? ''] ?? 'Working the page'
  return DOING[bare] ?? toolWords(bare)
}

/** Every block a result carries, however the runtime wrapped it. */
const blocksOf = (item: ToolCallItem): readonly ToolResultBlock[] => {
  const out: ToolResultBlock[] = []
  for (const part of item.result ?? []) {
    if (part.type === 'text' || part.type === 'image') out.push(part)
    else {
      const reading = readToolResult(part.value)
      if (reading.kind === 'blocks') out.push(...reading.blocks)
    }
  }
  return out
}

/**
 * The page a result names: the Browser plugin ends a look at the page with
 * "<title> — <address>". A line it does not end that way names nothing.
 */
const pageOf = (text: string): { readonly title: string; readonly url: string } | null => {
  const line = text.split('\n')[0] ?? ''
  const parts = line.split(' — ')
  if (parts.length < 2) return null
  const url = (parts[parts.length - 1] ?? '').trim()
  if (!/^(?:https?|file):/i.test(url)) return null
  const title = (parts[parts.length - 2] ?? '').trim()
  return { title: title === '(untitled)' ? '' : title, url }
}

/** The page's host, as the card names it: `localhost:5173`, `example.com`. */
const hostOf = (url: string): string | null => {
  const site = browserSiteOf(url)
  if (!site) return null
  return site.key === 'file:' ? 'a file' : site.label
}

/**
 * The picture a card may draw: an image the result carried inline. A link is
 * never fetched for a thumbnail — that is a request sent on an agent's word.
 */
const pictureOf = (url: string): boolean => /^data:image\//i.test(url) && isRenderableImageUrl(url)

export interface BrowserStretch {
  /** Browser calls in the stretch. */
  readonly steps: number
  readonly running: boolean
  /** The latest screenshot, a `data:` image, or null. */
  readonly picture: string | null
  /** The page as the latest result named it. Page text, unsanitized. */
  readonly title: string | null
  /** Its host — `localhost:5173` — or null when no result named one. */
  readonly host: string | null
  /** The step running now, said as what it does; null when none is. */
  readonly doing: string | null
  /** "Opened localhost:5173", "Used example.com": past tense, a few words. */
  readonly headline: string
  /** Steps that failed. */
  readonly failed: number
  /** Steps the person turned down: nothing broke, and nothing ran. */
  readonly declined: number
}

export const readBrowserStretch = (items: readonly AgentItem[]): BrowserStretch => {
  const calls = items.filter(isBrowserCall)
  let picture: string | null = null
  let title: string | null = null
  let url: string | null = null
  let opened: string | null = null
  let doing: string | null = null
  let failed = 0
  let declined = 0
  for (const call of calls) {
    const status = effectiveItemStatus(call)
    if (status === 'declined') {
      // It opened nothing, so it names no page either.
      declined += 1
      continue
    }
    if (status === 'failed') failed += 1
    if (call.status === 'inProgress') doing = browserDoing(call)
    const bare = bareToolName(call.tool)
    if (bare === 'browser_open') {
      const asked = argOf(call, 'url')
      if (asked) opened = asked
    }
    for (const block of blocksOf(call)) {
      if (block.type === 'image' && pictureOf(block.url)) picture = block.url
      if (block.type === 'text') {
        const page = pageOf(block.text)
        if (page) {
          title = page.title || null
          url = page.url
        }
      }
    }
  }
  const running = calls.some((call) => call.status === 'inProgress')
  const host = url ? hostOf(url) : opened ? hostOf(opened) : null
  const openedHost = opened ? hostOf(opened) : null
  const headline = openedHost
    ? `Opened ${openedHost}`
    : host
      ? `Used ${host}`
      : 'Used the browser'
  return { steps: calls.length, running, picture, title, host, doing, headline, failed, declined }
}

/** The card's own line: its words, a quieter fact after them, and the page on hover. Page text is sanitized here. */
export const stretchLine = (stretch: BrowserStretch, running: boolean): { readonly summary: string; readonly detail: string | null; readonly tooltip?: string } => {
  const title = stretch.title ? sanitizeText(stretch.title) : null
  const host = stretch.host ? sanitizeText(stretch.host) : null
  const count = stepCount(stretch.steps)
  const tooltip = [title, host].filter(Boolean).join(' — ')
  return {
    summary: running ? `${title ?? host ?? 'The browser'} · ${count}` : `${sanitizeText(stretch.headline)} · ${count}`,
    detail: running ? stretch.doing
      : [stretch.failed > 0 && `${stretch.failed} failed`, stretch.declined > 0 && `${stretch.declined} declined`].filter(Boolean).join(', ') || null,
    ...(tooltip ? { tooltip } : {}),
  }
}

/** "1 step", "6 steps". */
export const stepCount = (steps: number): string => `${steps} step${steps === 1 ? '' : 's'}`
