import type { ProposalScope } from './proposals.js'

/**
 * `ctx.app` — the plugin's side of its own screen.
 *
 * A proposed API (`proposals.ts`): a plugin reaches it by naming `"app"` in
 * its manifest's `proposedApi`, and a released build runs that plugin only
 * with Allow proposed APIs turned on.
 *
 * A plugin granted `app` declares a page (`app.entry` in its manifest). The
 * desk shows that page in a sealed web view: an origin of its own, a strict
 * content policy, no Node, no network and no view of the desk. The page has
 * exactly one way out, a message port to the desk, and the desk forwards
 * what comes through it to this plugin's own process and nowhere else.
 *
 * Both directions carry data, never functions:
 *
 * - **onMessage(method, handler)** — the page calls `method` with JSON
 *   parameters; the handler's return value, also JSON, is its answer. A
 *   method nobody handles is refused to the page. A call has the plugin
 *   host's deadline: past it the page is told so, and the handler's
 *   `signal` aborts, while the process runs on. Longer work is a job the
 *   page follows through `post`.
 * - **post(name, data)** — an event to every page of this plugin that is
 *   open, such as progress the page draws. Nothing is queued for a page that
 *   is closed: its state lives here, in the process, and it asks again. An
 *   event too large to send is refused here, to the plugin, not dropped.
 *
 * The bridge adds no authority. Whatever a handler does, it does with this
 * plugin's own grants, checked at the point of use as every other call is.
 */

/** What crosses the bridge: what JSON can say, and nothing else. */
export type AppJson = null | boolean | number | string | readonly AppJson[] | { readonly [key: string]: AppJson }

/** What a handler is told about the call it answers. */
export interface AppCall {
  /** Aborts when the page stops waiting because the call ran past its deadline. The process runs on. */
  readonly signal: AbortSignal
}

/** A page's call, answered by its plugin. */
export type AppHandler = (params: AppJson, call: AppCall) => unknown

/** The largest message either side may send, as JSON text. */
export const APP_MESSAGE_LIMIT = 1024 * 1024

/** A method or event name: short, plain, and the same on both sides. */
const NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/

export const isAppName = (value: unknown): value is string => typeof value === 'string' && NAME.test(value)

/**
 * A value as the bridge carries it: through JSON and back, within the limit.
 * `undefined` is `null`; anything JSON cannot say (a function, a cycle, a
 * BigInt) is refused here rather than half-sent.
 */
export const asAppJson = (value: unknown): AppJson => {
  if (value === undefined) return null
  let text: string | undefined
  try {
    text = JSON.stringify(value)
  } catch {
    throw new Error('A message to or from a screen must be JSON.')
  }
  if (text === undefined) throw new Error('A message to or from a screen must be JSON.')
  if (text.length > APP_MESSAGE_LIMIT) throw new Error('A message to or from a screen is limited to 1 MB of JSON.')
  return JSON.parse(text) as AppJson
}

/**
 * Refuses an event its page could not be sent: the page receives the event
 * whole, its name and the envelope included, within the one limit.
 */
export const assertAppEventFits = (name: string, data: AppJson): void => {
  if (JSON.stringify({ t: 'event', name, data }).length > APP_MESSAGE_LIMIT) {
    throw new Error('An event for a screen is limited to 1 MB of JSON, its name included.')
  }
}

/**
 * Where events go, supplied by whoever hosts the process: the supervisor in
 * the desk, the remote stub in a plugin's own process. Module state, for
 * the reason `editor.ts` gives.
 */
export interface AppEngine {
  /** Resolves to how many open pages it reached. */
  post(pluginId: string, name: string, data: AppJson): Promise<number>
}

const state: { engine: AppEngine | null } = { engine: null }

export const setAppEngine = (engine: AppEngine | null): void => {
  state.engine = engine
}

/** Each plugin's handlers, by method. A process holds one plugin; the map keeps the rule plain anyway. */
const handlers = new Map<string, Map<string, AppHandler>>()

/**
 * Answers a page's call with its own plugin's handler.
 *
 * `pluginId` is never the page's to say: the desk names it from the web view
 * the call came from, and the plugin host from the process it reaches.
 */
export const answerAppCall = async (pluginId: string, method: string, params: unknown, signal: AbortSignal = new AbortController().signal): Promise<AppJson> => {
  if (!isAppName(method)) throw new Error('A screen called a method with no usable name.')
  const handler = handlers.get(pluginId)?.get(method)
  if (!handler) throw new Error(`This plugin does not answer ${JSON.stringify(method)}.`)
  return asAppJson(await handler(asAppJson(params), { signal }))
}

/**
 * Why the desk shows no page for a screen a manifest declares: the plugin did
 * not ask for `ctx.app`, so nothing in its process could answer the page.
 */
export const screenWithoutProposalSentence = (plugin: string): string =>
  `${plugin} declares a screen but does not ask for ctx.app, which answers it. Add "proposedApi": ["app"] to harnessdesk.plugin.json to show it.`

/** Whether a manifest's `proposedApi` asks for `ctx.app`, which a screen needs. */
export const namesAppProposal = (proposedApi: unknown): boolean =>
  Array.isArray(proposedApi) && proposedApi.includes('app')

/** What `ctx.app` offers a plugin that names it. */
export interface AppApi {
  /** Answers `method` when the page calls it. Removed when the plugin stops, or by the function returned. */
  onMessage(method: string, handler: AppHandler): () => void
  /** Sends an event to this plugin's open pages; resolves to how many it reached. */
  post(name: string, data?: unknown): Promise<number>
}

/**
 * Makes `ctx.app` for one start of one plugin: the `app` proposal's factory.
 * Every call checks the `app` grant at the point of use, and the plugin's
 * handlers go with it when it stops.
 */
export const createAppApi = (scope: ProposalScope): AppApi => {
  const plugin = scope.pluginId
  const table = handlers.get(plugin) ?? new Map<string, AppHandler>()
  handlers.set(plugin, table)
  const mine = new Set<AppHandler>()
  scope.onDispose(() => {
    for (const [method, handler] of table) if (mine.has(handler)) table.delete(method)
    mine.clear()
    if (table.size === 0 && handlers.get(plugin) === table) handlers.delete(plugin)
  })
  return {
    onMessage(method, handler) {
      scope.gate.assertApp()
      if (!isAppName(method)) throw new Error('A method name is a letter, then up to 63 letters, digits, or . _ : -')
      if (typeof handler !== 'function') throw new Error('onMessage needs a function to answer with.')
      if (table.has(method)) throw new Error(`${method} already has a handler.`)
      table.set(method, handler)
      mine.add(handler)
      return () => {
        if (table.get(method) === handler) table.delete(method)
        mine.delete(handler)
      }
    },
    async post(name, data) {
      scope.gate.assertApp()
      if (!isAppName(name)) throw new Error('An event name is a letter, then up to 63 letters, digits, or . _ : -')
      const engine = state.engine
      if (!engine) throw new Error('This process has no screen to post to: `ctx.app` needs a running HarnessDesk host.')
      const json = asAppJson(data)
      assertAppEventFits(name, json)
      return engine.post(plugin, name, json)
    },
  }
}
