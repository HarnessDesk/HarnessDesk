import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { compileFunction } from 'node:vm'
import { MessageChannel, type MessagePort } from 'node:worker_threads'

import type { SupervisedExtensionHost } from '@harnessdesk/extension-host'

import type { Commands } from './commands.js'

/** What `HarnessDesk.connect()` gives a page (`docs/extending.md`, "A screen of its own"). */
export interface PageApp {
  call(method: string, params?: unknown): Promise<unknown>
  on(name: string, listener: (data: unknown) => void): () => void
  run(name: string, argument?: string): Promise<boolean>
  artifact(reference: string): string
  onDesk(listener: (desk: DeskLook) => void): () => void
  readonly online: boolean
  readonly scheme: 'light' | 'dark'
}

/** The desk's own state, as a page hears it. */
export interface DeskLook {
  readonly online: boolean
  readonly scheme: 'light' | 'dark'
}

/** One end of a line between a page and the desk, as the desk's own code takes it. */
interface Port {
  readonly raw: MessagePort
  on(event: 'message' | 'close', listener: (event: { data: unknown; ports: readonly unknown[] }) => void): void
  postMessage(data: unknown): void
  start(): void
  close(): void
}

/** The desk's own code for app pages, from the desktop package's sources. */
interface Desk {
  createAppBridge(parts: {
    connect: SupervisedExtensionHost['connectApp']
    gate(pluginId: string, page: Port, desk: Port, onLost: () => void): () => void
    refuse(page: { guestId: number; cause: string }): void
    ask(question: { guestId: number; pluginId: string; id: number; name: string; argument: string }): void
    withdraw(question: { guestId: number; id: number }): void
    pressed(guestId: number): boolean
    makeChannel(): { port1: Port; port2: Port }
  }): {
    open(page: { guestId: number; pluginId: string; ticket: unknown; deliverPort(port: Port): void }): boolean
    close(guestId: number): void
    ran(guestId: number, id: number, outcome: boolean | { error: string }): void
    setDesk(next: Partial<DeskLook>): void
    desk(): { tokens: Readonly<Record<string, string>>; scheme?: 'light' | 'dark' }
  }
  gatePage(ports: { page: Port; desk: Port }): void
  readonly PAGE_PRESS_MS: number
  appOrigin(pluginId: string): string
  serveAppRequest(request: Request, parts: {
    pluginId: string
    page: SupervisedExtensionHost['appPage']
    artifact(reference: string): ReturnType<SupervisedExtensionHost['appArtifact']>
    kitDirectory: string
    tokens(): Readonly<Record<string, string>>
    scheme(): 'light' | 'dark' | undefined
  }): Promise<Response>
  /** The script a page loads (`/.harnessdesk/kit/1/kit.js`), as a function of its window and document. */
  readonly pageKit: (window: object, document: object) => void
  readonly kitDirectory: string
}

/**
 * The page's side and the desk's side are the ones the app ships, read from
 * the checkout the kit is used from. A copy here would answer as the app did
 * the day it was made.
 */
const loadDesk = async (): Promise<Desk> => {
  const electron = new URL('../../../desktop/electron/', import.meta.url)
  const kitDirectory = fileURLToPath(new URL('assets/app-kit/', electron))
  const [bridge, sandbox, source] = await Promise.all([
    import(new URL('app-bridge.mjs', electron).href) as Promise<Pick<Desk, 'createAppBridge' | 'gatePage' | 'PAGE_PRESS_MS'>>,
    import(new URL('app-sandbox.mjs', electron).href) as Promise<Pick<Desk, 'appOrigin' | 'serveAppRequest'>>,
    readFile(new URL('assets/app-kit/kit.js', electron), 'utf8'),
  ])
  const { createAppBridge, gatePage, PAGE_PRESS_MS } = bridge
  const { appOrigin, serveAppRequest } = sandbox
  return { createAppBridge, gatePage, PAGE_PRESS_MS, appOrigin, serveAppRequest, kitDirectory, pageKit: compileFunction(source, ['window', 'document'], { filename: 'kit.js' }) as Desk['pageKit'] }
}

const portOf = (raw: MessagePort): Port => ({
  raw,
  on: (event, listener) => {
    if (event === 'message') raw.on('message', (data: unknown) => listener({ data, ports: [] }))
    else raw.on('close', () => listener({ data: undefined, ports: [] }))
  },
  postMessage: (data) => raw.postMessage(data),
  start: () => raw.start(),
  close: () => raw.close(),
})

/** What the kit's script needs of a browser: somewhere to hear its port, and an element to dress. */
const browserFor = (deliver: (hand: (port: MessagePort) => void) => void) => {
  const listeners = new Set<(event: { data: unknown; ports: readonly unknown[] }) => void>()
  let asked = false
  const window: Record<string, unknown> & { HarnessDesk?: { connect(): Promise<PageApp> } } = {
    addEventListener: (type: string, listener: (event: { data: unknown; ports: readonly unknown[] }) => void) => { if (type === 'message') listeners.add(listener) },
    removeEventListener: (_type: string, listener: (event: { data: unknown; ports: readonly unknown[] }) => void) => { listeners.delete(listener) },
    harnessdeskApp: {
      connect: () => {
        if (asked) return false
        asked = true
        deliver((port) => { for (const listener of [...listeners]) listener({ data: 'harnessdesk-app:port', ports: [port] }) })
        return true
      },
    },
  }
  const document = { documentElement: { style: { setProperty: () => {} }, setAttribute: () => {}, toggleAttribute: () => {} } }
  return { window, document }
}

/**
 * A plugin's own page, open, without a browser: a test drives what the page's
 * script would. `app` is what the script gets from `HarnessDesk.connect()`,
 * made by the same script; what it sends goes through the desk's own reading
 * of a page to the plugin's process.
 */
export class KitPage {
  /** What the page's script talks to its plugin and the desk with. */
  readonly app: PageApp
  readonly #parts: PageParts

  constructor(app: PageApp, parts: PageParts) {
    this.app = app
    this.#parts = parts
  }

  /** Why the desk closed the page, or null while it is open. A page whose plugin was stopped or changed is `stale`. */
  get closed(): string | null {
    return this.#parts.state.closed
  }

  /**
   * Presses something in the page as the person, and does what it does:
   * `app.run` may ask only just after a press, and once for each.
   */
  press<T>(action: () => T): T {
    this.#parts.state.pressedAt = Date.now()
    return action()
  }

  /** Loads something of the page's own address, as the page would: a file of its folder, or an artifact's address. */
  get(address: string, options: { readonly headers?: Readonly<Record<string, string>> } = {}): Promise<Response> {
    return this.#parts.serve(address, options.headers)
  }

  /** Turns the desk light or dark, or takes it offline. Every open page hears it. */
  desk(next: Partial<DeskLook>): void {
    this.#parts.desk(next)
  }

  /** Closes the page, as the person leaving it does. A question it asked is taken back. */
  close(): void {
    this.#parts.close()
  }
}

interface PageState {
  closed: string | null
  /** When the person last pressed something in it, until that press has asked for a command. */
  pressedAt: number | null
}

interface PageParts {
  readonly state: PageState
  serve(address: string, headers?: Readonly<Record<string, string>>): Promise<Response>
  desk(next: Partial<DeskLook>): void
  close(): void
}

/** The pages a kit has open, on the desk's own bridge. */
export class Pages {
  readonly #open = new Map<number, { readonly state: PageState; readonly close: () => void }>()
  /** Questions on their way, by page and question: aborted when the page goes. */
  readonly #questions = new Map<string, AbortController>()
  readonly #ready: Promise<{ readonly desk: Desk; readonly bridge: ReturnType<Desk['createAppBridge']> }>
  #next = 1

  constructor(readonly host: SupervisedExtensionHost, readonly commands: Commands) {
    this.#ready = loadDesk().then((desk) => ({ desk, bridge: this.#bridge(desk) }))
  }

  #bridge(desk: Desk): ReturnType<Desk['createAppBridge']> {
    const bridge = desk.createAppBridge({
      connect: (pluginId, onEvent, onClosed, ticket) => this.host.connectApp(pluginId, onEvent, onClosed, ticket),
      gate: (_pluginId, page, line) => {
        desk.gatePage({ page, desk: line })
        return () => {}
      },
      refuse: ({ guestId, cause }) => {
        const page = this.#open.get(guestId)
        if (page) page.state.closed = cause
        this.#open.delete(guestId)
      },
      ask: ({ guestId, pluginId, id, name, argument }) => {
        const gone = new AbortController()
        const key = `${guestId}:${id}`
        this.#questions.set(key, gone)
        const owner = String(this.host.plugins().find((one) => one.identity.id === pluginId)?.instanceId)
        this.commands.run({ name, argument, owner, scope: {} }, gone.signal)
          // Only a question that was asked is answered with true or false; a step that is Off refuses, as an error.
          .then((outcome) => outcome.ran || outcome.asked ? outcome.ran : { error: outcome.refusal }, (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }))
          .then((outcome) => bridge.ran(guestId, id, outcome))
          .finally(() => this.#questions.delete(key))
      },
      withdraw: ({ guestId, id }) => this.#questions.get(`${guestId}:${id}`)?.abort(),
      pressed: (guestId) => {
        const state = this.#open.get(guestId)?.state
        if (!state || state.pressedAt === null || Date.now() - state.pressedAt > desk.PAGE_PRESS_MS) return false
        state.pressedAt = null
        return true
      },
      makeChannel: () => {
        const { port1, port2 } = new MessageChannel()
        return { port1: portOf(port1), port2: portOf(port2) }
      },
    })
    return bridge
  }

  /** Opens a plugin's page; throws with the desk's reason when it may not be shown. */
  async open(pluginId: string): Promise<KitPage> {
    const { desk, bridge } = await this.#ready
    const served = await this.host.appPage(pluginId)
    if (!served.ok) throw new Error(served.reason)
    const guestId = this.#next++
    const state: PageState = { closed: null, pressedAt: null }
    const close = (): void => {
      if (!this.#open.delete(guestId)) return
      state.closed = 'closed'
      bridge.close(guestId)
    }
    this.#open.set(guestId, { state, close })
    let app: PageApp
    try {
      app = await new Promise<PageApp>((resolve, reject) => {
        const { window, document } = browserFor((hand) => {
          if (!bridge.open({ guestId, pluginId, ticket: served.ticket, deliverPort: (port) => hand(port.raw) })) reject(new Error('The page could not be connected to its plugin.'))
        })
        desk.pageKit(window, document)
        window.HarnessDesk!.connect().then(resolve, reject)
      })
    } catch (error) {
      close()
      throw error
    }
    const origin = desk.appOrigin(pluginId)
    return new KitPage(app, {
      state,
      close,
      desk: (next) => bridge.setDesk(next),
      serve: (address, headers) => desk.serveAppRequest(new Request(new URL(address, `${origin}/`), headers ? { headers } : {}), {
        pluginId,
        page: (id) => this.host.appPage(id),
        artifact: (reference) => this.host.appArtifact(pluginId, reference),
        kitDirectory: desk.kitDirectory,
        tokens: () => bridge.desk().tokens,
        scheme: () => bridge.desk().scheme,
      }),
    })
  }

  /** Closes every page still open. */
  dispose(): void {
    for (const { close } of [...this.#open.values()]) close()
  }
}
