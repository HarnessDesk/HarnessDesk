import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  BROWSER_UNOWNED,
  ExtensionKernel,
  PAGE_KEPT_MOVING,
  admitBrowserRequests,
  browserCdpAccess,
  browserFramedRequests,
  browserSiteEvents,
  setBrowserAccess,
  setBrowserEngine,
  type BrowserAccess,
  type BrowserAccessRequest,
  type BrowserEngine,
  type HarnessPlugin,
} from '../src/index.js'

/*
 * The browser service's half of the site gate: what each call is asked about,
 * that it is asked before anything reaches the page, and which addresses are
 * never opened at all. The gate itself — rules, questions, turns — is the
 * host's and is tested there; here it is a fake that records and refuses.
 */

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60))

/** An engine on one tab that answers where it is from its history, as Chrome does. */
const pageEngine = (start: string) => {
  let entries = [{ id: 1, url: start }]
  let index = 0
  const calls: { method: string; params?: Record<string, unknown> }[] = []
  /** What the page logs and fetches, handed over on the next drain. */
  const pending: { method: string; params: Record<string, unknown> }[] = []
  /** Runs once, as the next read of the history begins: the page moving just then. */
  const hooks: { history?: () => void } = {}
  const engine: BrowserEngine = {
    async ensure() {
      return {
        async send(method, params) {
          calls.push({ method, ...(params ? { params } : {}) })
          if (method === 'Page.getNavigationHistory') {
            const moving = hooks.history
            hooks.history = undefined
            moving?.()
            return { currentIndex: index, entries: entries.map((entry) => ({ ...entry, title: 'Page' })) }
          }
          if (method === 'Page.navigate') {
            entries = [...entries.slice(0, index + 1), { id: entries.length + 1, url: String(params?.['url']) }]
            index = entries.length - 1
          }
          if (method === 'Page.navigateToHistoryEntry') index = entries.findIndex((entry) => entry.id === params?.['entryId'])
          if (method === 'Runtime.evaluate') return { result: { value: 1 } }
          return {}
        },
        async drain() {
          return pending.splice(0)
        },
      }
    },
    async close() {},
  }
  return {
    engine,
    calls,
    hooks,
    go: (address: string) => { entries[index] = { ...entries[index]!, url: address } },
    emit: (...events: { method: string; params: Record<string, unknown> }[]) => { pending.push(...events) },
  }
}

/** A gate that records what it was asked and refuses what `refuse` says. */
const fakeGate = (refuse: (request: BrowserAccessRequest) => string | null = () => null) => {
  const asked: { kind: string; url: string; method?: string; caller?: string }[] = []
  const access: BrowserAccess = {
    async admit(request, identity) {
      asked.push({ kind: request.kind, url: request.url, ...(request.method ? { method: request.method } : {}), ...(identity.caller ? { caller: identity.caller.sessionId } : {}) })
      const refused = refuse(request)
      if (refused) throw new Error(refused)
    },
    async handoff() {
      return 'returned'
    },
  }
  return { access, asked }
}

const tools: HarnessPlugin = {
  manifest: { id: 'gated', name: 'Gated', permissions: { browser: true } },
  plugin: {
    name: 'gated',
    inject: ['tools', 'browser', 'commands'],
    apply(ctx: any) {
      const tool = (name: string, run: (args: any) => Promise<unknown>) =>
        ctx.tools.register({
          name,
          description: name,
          inputSchema: { type: 'object', properties: {} },
          execute: async (args: any) => JSON.stringify((await run(args)) ?? null),
        })
      tool('go', (args) => ctx.browser.open(args.url))
      tool('where', () => ctx.browser.page())
      tool('run', () => ctx.browser.evaluate('1'))
      tool('raw', (args) => ctx.browser.cdp(args.method, args.params ?? {}))
      tool('stream', () => ctx.browser.events())
      tool('attach', (args) => ctx.browser.upload('ref_1', [args.file]))
      tool('back', () => ctx.browser.history('back'))
      tool('logs', () => ctx.browser.console())
      tool('requests', (args) => ctx.browser.network(args))
      ctx.commands.register({ name: 'go', description: 'Opens an address', run: (url: string) => ctx.browser.open(url) })
    },
  },
}

const JANE = { invocation: '', profile: 'default', caller: { runtime: 'fake', sessionId: 'jane' } }
let invocations = 0

const desk = async (t: { after: (fn: () => void) => void }, start: string, refuse?: (request: BrowserAccessRequest) => string | null) => {
  const page = pageEngine(start)
  setBrowserEngine(page.engine)
  const gate = fakeGate(refuse)
  setBrowserAccess(gate.access)
  const kernel = new ExtensionKernel()
  t.after(() => {
    setBrowserAccess(null)
    setBrowserEngine(null)
    kernel.dispose()
  })
  await kernel.load(tools)
  await settle()
  const call = async (name: string, args: Record<string, unknown> = {}, identity: typeof JANE | null = JANE) => {
    const tool = kernel.list('tool').find((entry) => entry.name === name)!
    const inherited = identity ? { ...identity, invocation: `call-${++invocations}` } : null
    return kernel.invokeTool(tool.id, args, {}, inherited)
  }
  return { ...page, ...gate, kernel, call }
}

const errorOf = (result: { ok: boolean; error?: string }): string => (result.ok ? '' : result.error ?? '')

test('an agent call is asked about by what it does, for the page it acts in', async (t) => {
  const { call, asked, calls } = await desk(t, 'https://example.com/a')

  assert.equal((await call('where')).ok, true)
  assert.deepEqual(asked, [{ kind: 'site', url: 'https://example.com/a', caller: 'jane' }])

  asked.length = 0
  assert.equal((await call('run')).ok, true)
  assert.deepEqual(asked, [{ kind: 'devtools', url: 'https://example.com/a', caller: 'jane' }], 'running code is developer access on the site')

  // A raw protocol call is the whole browser. Where the page is, read from its
  // history and never by code in it, and the method only name it on the card.
  asked.length = 0
  calls.length = 0
  assert.equal((await call('raw', { method: 'Target.getTargets' })).ok, true)
  assert.deepEqual(asked, [{ kind: 'browser', url: 'https://example.com/a', method: 'Target.getTargets', caller: 'jane' }])
  assert.deepEqual(calls.map((entry) => entry.method).filter((method) => method !== 'Page.getNavigationHistory'), ['Target.getTargets'])
  assert.equal(calls.some((entry) => entry.method === 'Runtime.evaluate'), false, 'nothing ran in the page to name it')
  // A call that opens an address names that one.
  asked.length = 0
  await call('raw', { method: 'Target.createTarget', params: { url: 'http://127.0.0.1:8000/' } })
  assert.deepEqual(asked, [{ kind: 'browser', url: 'http://127.0.0.1:8000/', method: 'Target.createTarget', caller: 'jane' }])

  asked.length = 0
  assert.equal((await call('stream')).ok, true)
  assert.deepEqual(asked, [{ kind: 'browser', url: '', caller: 'jane' }], 'the raw event stream is the whole browser too')

  const dir = mkdtempSync(join(tmpdir(), 'hd-gate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'a.txt'), 'a')
  asked.length = 0
  await call('attach', { file: join(dir, 'a.txt') })
  // Both once more at the end: the first can be refused while the second is asked about.
  assert.deepEqual(asked.map((entry) => entry.kind), ['site', 'upload', 'site', 'upload'])
})

test('a requested page resize names its dimensions before the call can run', async (t) => {
  let asked: BrowserAccessRequest | undefined
  const { call, calls } = await desk(t, 'https://example.com/a', (request) => {
    asked = request
    return 'Declined.'
  })
  const method = 'Emulation.setDeviceMetricsOverride'
  assert.equal((await call('raw', { method, params: { width: 375, height: 812, mobile: true } })).ok, false)
  assert.deepEqual(asked, { kind: 'browser', url: 'https://example.com/a', method, viewport: { width: 375, height: 812 } })
  assert.equal(calls.some((entry) => entry.method === method), false)
  assert.equal((await call('raw', { method, params: { width: 0, height: 812 } })).ok, false)
  assert.deepEqual(asked, { kind: 'browser', url: 'https://example.com/a', method })
})

test('a refused call reaches nothing: the page is not read by code, nor acted in', async (t) => {
  const refuse = (request: BrowserAccessRequest) =>
    request.kind === 'browser' ? null : 'The person has the browser right now. Wait until they hand it back.'
  const { call, calls } = await desk(t, 'https://example.com/a', refuse)

  // Reading where the page is, during a hand-off, is refused like anything else.
  assert.match(errorOf(await call('where')), /The person has the browser right now/)
  assert.match(errorOf(await call('run')), /The person has the browser right now/)
  // Only the browser's history was read to know which site to ask about.
  assert.deepEqual([...new Set(calls.map((entry) => entry.method))], ['Page.getNavigationHistory'])
})

test('a page that moves to another site while the person is asked is asked about again before anything acts', async (t) => {
  // The person changes sites in the pane while the question about the first
  // one is open; the answer for that site says nothing about the new one.
  let moving: ((request: BrowserAccessRequest) => void) | undefined
  const refuse = (request: BrowserAccessRequest) => {
    moving?.(request)
    return request.url.startsWith('https://example.com') ? 'The person did not allow developer access on example.com.' : null
  }
  const { call, asked, calls, go } = await desk(t, 'https://acme.dev/a', refuse)
  moving = (request) => { if (request.url === 'https://acme.dev/a') go('https://example.com/b') }
  assert.match(errorOf(await call('run')), /did not allow developer access on example\.com/)
  assert.deepEqual(asked.map((entry) => [entry.kind, entry.url]), [['devtools', 'https://acme.dev/a'], ['devtools', 'https://example.com/b']])
  assert.equal(calls.some((entry) => entry.method === 'Runtime.evaluate'), false, 'no code ran in the page it moved to')

  // Within one site there is nothing new to ask: the call goes on.
  go('https://acme.dev/a')
  asked.length = 0
  moving = (request) => { if (request.url === 'https://acme.dev/a') go('https://acme.dev/c') }
  assert.equal((await call('run')).ok, true)
  assert.deepEqual(asked.map((entry) => entry.url), ['https://acme.dev/a'])
})

test('a page that keeps moving to other sites while the person is asked is refused, not chased', async (t) => {
  let hops = 0
  const { call, calls, go } = await desk(t, 'https://acme.dev/', () => {
    go(`https://site${++hops}.example.com/`)
    return null
  })
  assert.equal(errorOf(await call('run')), PAGE_KEPT_MOVING)
  assert.equal(calls.some((entry) => entry.method === 'Runtime.evaluate'), false)
})

test('a site allowed first and refused while the next one is asked about is refused', async () => {
  const main: BrowserAccessRequest = { kind: 'site', url: 'https://acme.dev/' }, frame: BrowserAccessRequest = { kind: 'site', url: 'https://example.com/' }
  const asked: string[] = []
  const blocked = new Set<string>()
  const admit = async (request: BrowserAccessRequest): Promise<void> => {
    asked.push(request.url)
    if (blocked.has(request.url)) throw new Error('The person did not allow it.')
    // While the second question waits, the person says no to the first site for another call.
    if (request === frame) blocked.add(main.url)
  }
  await assert.rejects(admitBrowserRequests(async () => [main, frame], admit), /did not allow it/)
  assert.deepEqual(asked, [main.url, frame.url, main.url])

  // One page is asked about once, and several that stay allowed once more.
  blocked.clear()
  asked.length = 0
  await admitBrowserRequests(async () => [main], admit)
  assert.deepEqual(asked, [main.url])
  asked.length = 0
  await admitBrowserRequests(async () => [main, frame], async ({ url }) => { asked.push(url) })
  assert.deepEqual(asked, [main.url, frame.url, main.url, frame.url])
})

test('a site that left the page and came back while the rest was confirmed is asked about once more', async () => {
  const [one, two, three] = ['https://acme.dev/', 'https://example.com/', 'https://example.org/'].map((url): BrowserAccessRequest => ({ kind: 'site', url })) as [BrowserAccessRequest, BrowserAccessRequest, BrowserAccessRequest]
  // The second site's frame goes for a moment, and the person says no to it for another call meanwhile.
  const pages = [[one, two, three], [one, three], [one, two, three]]
  let reads = 0
  await assert.rejects(admitBrowserRequests(async () => pages[Math.min(reads++, 2)]!, async ({ url }) => {
    if (reads >= 2 && url === two.url) throw new Error('The person did not allow it.')
  }), /did not allow it/)

  // Still allowed, it goes on once everything there now has been confirmed.
  reads = 0
  const asked: string[] = []
  await admitBrowserRequests(async () => pages[Math.min(reads++, 2)]!, async ({ url }) => { asked.push(url) })
  assert.deepEqual(asked, [one, two, three, one, three, one, two, three].map((request) => request.url))

  // Sites that keep taking turns are refused, not chased.
  let turn = 0
  await assert.rejects(admitBrowserRequests(async () => turn++ % 2 ? [one, two] : [one, three], async () => {}), { message: PAGE_KEPT_MOVING })
})

/** A tool's answer, read back from the JSON the test tools return. */
const valueOf = (result: Awaited<ReturnType<Awaited<ReturnType<typeof desk>>['call']>>): unknown => {
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  const part = result.ok ? result.content[0] : undefined
  return JSON.parse(part?.type === 'text' ? part.text : 'null')
}

test('going back or forward is asked about for the page it loads, before it loads', async (t) => {
  const refuse = (request: BrowserAccessRequest) => request.url.startsWith('https://example.com') ? 'The person did not allow example.com.' : null
  const { call, asked, calls } = await desk(t, 'https://example.com/a', refuse)
  assert.equal((await call('go', { url: 'https://acme.dev/b' })).ok, true)
  asked.length = 0
  calls.length = 0
  assert.match(errorOf(await call('back')), /did not allow example\.com/)
  // The page it leaves, then the page it would load; the tab never went there.
  assert.deepEqual(asked.map((entry) => entry.url), ['https://acme.dev/b', 'https://example.com/a'])
  assert.equal(calls.some((entry) => entry.method === 'Page.navigateToHistoryEntry'), false)
})

test('what a page logged and fetched is its own document\'s: a new document starts both afresh', async (t) => {
  const { call, emit } = await desk(t, 'https://acme.dev/')
  const log = (text: string) => ({ method: 'Runtime.consoleAPICalled', params: { type: 'log', args: [{ type: 'string', value: text }] } })
  const request = (requestId: string, loaderId: string, url: string) => ({ method: 'Network.requestWillBeSent', params: { requestId, loaderId, type: 'Fetch', request: { method: 'GET', url } } })
  emit(
    log('from example.com'),
    request('old', 'loader-a', 'https://example.com/api'),
    // The next document's own request starts before it commits; the old page still logs as it goes.
    request('doc', 'loader-b', 'https://acme.dev/'),
    log('example.com unloading'),
    { method: 'Page.frameNavigated', params: { frame: { id: 'main', loaderId: 'loader-b', url: 'https://acme.dev/' } } },
    log('from acme.dev'),
    // A frame inside the page navigating is not a new page.
    { method: 'Page.frameNavigated', params: { frame: { id: 'inner', parentId: 'main', loaderId: 'loader-c', url: 'https://acme.dev/frame' } } },
    log('still acme.dev'),
  )
  assert.deepEqual((valueOf(await call('logs')) as { text: string }[]).map((entry) => entry.text), ['from acme.dev', 'still acme.dev'])
  assert.deepEqual((valueOf(await call('requests')) as { requestId: string }[]).map((entry) => entry.requestId), ['doc'])
})

test('a response body is read only for a request the page open now made', async (t) => {
  const { call, emit, calls } = await desk(t, 'https://acme.dev/')
  const request = (requestId: string, loaderId: string, url: string) => ({ method: 'Network.requestWillBeSent', params: { requestId, loaderId, type: 'Fetch', request: { method: 'GET', url } } })
  emit(
    request('old', 'loader-a', 'https://example.com/api'),
    request('doc', 'loader-b', 'https://acme.dev/'),
    { method: 'Page.frameNavigated', params: { frame: { id: 'main', loaderId: 'loader-b', url: 'https://acme.dev/' } } },
  )
  const bodies = () => calls.filter((entry) => entry.method === 'Network.getResponseBody').map((entry) => entry.params?.['requestId'])
  // An id learned on the page before, and one never seen, name nothing here.
  for (const id of ['old', 'never-seen']) assert.match(errorOf(await call('requests', { requestId: id })), /not one the page open now made/, id)
  assert.deepEqual(bodies(), [], 'neither reached the browser')
  assert.deepEqual(valueOf(await call('requests', { requestId: 'doc' })), { body: '', base64: false })
  assert.deepEqual(bodies(), ['doc'])
})

test('a page that moved just before the call read where it is gives back nothing of the document before', async (t) => {
  const { call, emit, calls, asked, go, hooks } = await desk(t, 'https://example.com/a')
  const log = (text: string) => ({ method: 'Runtime.consoleAPICalled', params: { type: 'log', args: [{ type: 'string', value: text }] } })
  emit(
    log('logged on example.com'),
    { method: 'Network.requestWillBeSent', params: { requestId: 'from-a', loaderId: 'loader-a', type: 'Fetch', request: { method: 'GET', url: 'https://example.com/api' } } },
  )
  assert.equal((await call('logs')).ok, true, 'example.com is read while the page is on it')
  asked.length = 0
  // The next call collects what the engine holds first; the page commits
  // a navigation to acme.dev after that, as the call reads where it is.
  const moved = () => {
    go('https://acme.dev/b')
    emit({ method: 'Page.frameNavigated', params: { frame: { id: 'main', loaderId: 'loader-b', url: 'https://acme.dev/b' } } })
  }
  hooks.history = moved
  assert.match(errorOf(await call('requests', { requestId: 'from-a' })), /not one the page open now made/)
  assert.deepEqual(asked.map((entry) => entry.url), ['https://acme.dev/b'], 'only acme.dev was admitted')
  assert.equal(calls.some((entry) => entry.method === 'Network.getResponseBody'), false, "example.com's body never left the browser")
  assert.equal(JSON.stringify(valueOf(await call('logs'))).includes('logged on example.com'), false, "nor its console, through acme.dev's")
})

test('only pages are opened; the browser\'s own pages and code addresses are refused, whoever asks', async (t) => {
  const { call, asked, calls, kernel } = await desk(t, 'about:blank')
  for (const [address, words] of [
    ['view-source:https://example.com/', /do not open view-source: addresses/],
    ['\x01javascript:alert(1)', /javascript: address runs code/],
    ['JAVA\tSCRIPT:alert(1)', /javascript: address runs code/],
    ['chrome://settings', /chrome: address is one of the browser's own pages/],
    ['devtools://devtools/bundled/inspector.html', /devtools: address/],
    ['about:version', /about: page is one of the browser's own/],
  ] as const) {
    assert.match(errorOf(await call('go', { url: address })), words, address)
    // A person's own command is held to the same list: these are not pages.
    await assert.rejects(kernel.runCommand('go', address, {}), words, address)
  }
  assert.deepEqual(asked, [])
  assert.deepEqual(calls, [], 'nothing reached the engine')
})

test('an agent call with no conversation behind it is refused with a reason, never run as nobody', async (t) => {
  const { call, calls, asked } = await desk(t, 'https://example.com/')
  assert.equal(errorOf(await call('where', {}, null)), BROWSER_UNOWNED)
  assert.equal(errorOf(await call('go', { url: 'https://example.com/' }, null)), BROWSER_UNOWNED)
  assert.deepEqual(calls, [])
  assert.deepEqual(asked, [])
})

test('a raw protocol call is classified by what the method can reach', () => {
  const cases: readonly (readonly [string, Record<string, unknown> | undefined, ReturnType<typeof browserCdpAccess>])[] = [
    ['Page.navigate', { url: 'https://acme.dev/' }, { kinds: ['site'], url: 'https://acme.dev/' }],
    ['DOM.setFileInputFiles', { files: ['/tmp/a'] }, { kinds: ['site', 'upload'], frames: true }],
    ['Runtime.evaluate', { expression: '1' }, { kinds: ['devtools'], frames: true }],
    ['Runtime.callFunctionOn', {}, { kinds: ['devtools'], frames: true }],
    ['Runtime.compileScript', {}, { kinds: ['devtools'], frames: true }],
    ['Runtime.runScript', {}, { kinds: ['devtools'], frames: true }],
    ['Target.createTarget', { url: 'https://example.com/' }, { kinds: ['browser'] }],
    ['Browser.getVersion', undefined, { kinds: ['browser'] }],
    ['Storage.getCookies', undefined, { kinds: ['browser'] }],
    ['Network.getAllCookies', undefined, { kinds: ['browser'] }],
    ['Network.getCookies', undefined, { kinds: ['browser'] }],
    ['Network.setCookie', {}, { kinds: ['browser'] }],
    ['Network.setCookies', {}, { kinds: ['browser'] }],
    ['Network.deleteCookies', {}, { kinds: ['browser'] }],
    ['Network.clearBrowserCookies', undefined, { kinds: ['browser'] }],
    ['Fetch.enable', {}, { kinds: ['browser'] }],
    ['Debugger.enable', undefined, { kinds: ['browser'] }],
    ['IO.read', {}, { kinds: ['browser'] }],
    ['Page.setDownloadBehavior', {}, { kinds: ['browser'] }],
    ['Input.dispatchMouseEvent', {}, { kinds: ['site'] }],
    ['Page.captureScreenshot', undefined, { kinds: ['site'] }],
    ['Accessibility.getFullAXTree', undefined, { kinds: ['site'], frames: true }],
    ['DOM.getOuterHTML', { nodeId: 1 }, { kinds: ['site'], frames: true }],
    // Where the page's frames are is a document read; the page as it shows is not.
    ['Page.getFrameTree', undefined, { kinds: ['site'], frames: true }],
    ['Page.reload', {}, { kinds: ['site'] }],
    // A method nobody has read is never using a page.
    ['Network.enable', undefined, { kinds: ['browser'] }],
    // A body named by id alone says nothing of which document made it.
    ['Network.getResponseBody', { requestId: '1' }, { kinds: ['browser'] }],
    ['Network.loadNetworkResource', {}, { kinds: ['browser'] }],
    ['Page.addScriptToEvaluateOnNewDocument', { source: '1' }, { kinds: ['browser'] }],
    ['Page.navigateToHistoryEntry', { entryId: 1 }, { kinds: ['site'], historyEntry: 1 }],
    ['Runtime.addBinding', { name: 'x' }, { kinds: ['browser'] }],
    ['Made.up', undefined, { kinds: ['browser'] }],
    // Code in the page, by any route, is developer access on its site.
    ['Page.reload', { scriptToEvaluateOnLoad: '1' }, { kinds: ['devtools'], frames: true }],
    ['DOM.setOuterHTML', { nodeId: 1, outerHTML: '<img onerror=1>' }, { kinds: ['devtools'], frames: true }],
    ['DOM.setAttributeValue', { nodeId: 1, name: 'onclick', value: '1' }, { kinds: ['devtools'], frames: true }],
    ['Runtime.getProperties', {}, { kinds: ['devtools'], frames: true }],
    ['Page.createIsolatedWorld', {}, { kinds: ['devtools'], frames: true }],
    // A drag that carries files is an upload.
    ['Input.dispatchDragEvent', { type: 'drop', data: { items: [], files: ['/tmp/a'] } }, { kinds: ['site', 'upload'], frames: true }],
    ['Input.dispatchDragEvent', { type: 'drop', data: { items: [] } }, { kinds: ['site'] }],
  ]
  for (const [method, params, expected] of cases) assert.deepEqual(browserCdpAccess(method, params), expected, method)
})

test("a call that reaches the page's documents asks about each other site framed in it, once", async () => {
  const frame = (url: string, childFrames: readonly unknown[] = []) => ({ frame: { url }, childFrames })
  const tree = (childFrames: readonly unknown[]) => ({
    async send(method: string) {
      assert.equal(method, 'Page.getFrameTree')
      return { frameTree: { frame: { url: 'https://acme.dev/' }, childFrames } }
    },
  })
  const framed = [
    frame('https://acme.dev/same'),
    frame('https://example.com/widget', [frame('about:blank'), frame('https://pay.example.org/card')]),
    frame('https://example.com/other'),
    // The page's own, or nobody's.
    frame('data:text/html,hi'),
    frame('about:srcdoc'),
    frame(''),
    frame('blob:https://acme.dev/1'),
  ]
  assert.deepEqual(await browserFramedRequests(tree(framed), ['devtools'], 'https://acme.dev/'), [
    { kind: 'devtools', url: 'https://example.com/widget' },
    { kind: 'devtools', url: 'https://pay.example.org/card' },
  ])
  // Every kind the call needs, for each framed site; a port is a site of its own.
  assert.deepEqual(await browserFramedRequests(tree([frame('http://localhost:4000/')]), ['site', 'upload'], 'http://localhost:3000/'), [
    { kind: 'site', url: 'http://localhost:4000/' },
    { kind: 'upload', url: 'http://localhost:4000/' },
  ])
  // One of the browser's own pages framed, or a tree that cannot be read, is the whole browser.
  assert.deepEqual(await browserFramedRequests(tree([frame('chrome-extension://abc/x.html')]), ['site'], 'https://acme.dev/'), [{ kind: 'browser', url: '' }])
  const unreadable = { async send(): Promise<unknown> { throw new Error('gone') } }
  assert.deepEqual(await browserFramedRequests(unreadable, ['site'], 'https://acme.dev/'), [{ kind: 'browser', url: '' }])
})

test('a site-level drain keeps the console and the requests, and drops headers, cookies and every other event', () => {
  const kept = browserSiteEvents([
    { method: 'Runtime.consoleAPICalled', params: { type: 'log', args: [{ type: 'string', value: 'ready' }] } },
    {
      method: 'Network.requestWillBeSent',
      params: {
        requestId: '1',
        loaderId: 'loader-1',
        type: 'Fetch',
        timestamp: 1,
        request: { method: 'GET', url: 'https://acme.dev/api?token=abc&page=2', headers: { Cookie: 'sid=secret' } },
      },
    },
    { method: 'Page.frameNavigated', params: { frame: { id: 'main', loaderId: 'loader-1', url: 'https://acme.dev/inbox?secret=1', securityOrigin: 'https://acme.dev' } } },
    { method: 'Page.frameNavigated', params: { frame: { id: 'ad', parentId: 'main', loaderId: 'loader-2', url: 'https://example.com/frame' } } },
    { method: 'Network.requestWillBeSentExtraInfo', params: { requestId: '1', headers: { Cookie: 'sid=secret' } } },
    {
      method: 'Network.responseReceived',
      params: { requestId: '1', type: 'Fetch', timestamp: 2, response: { url: 'https://acme.dev/api', status: 200, statusText: 'OK', mimeType: 'application/json', headers: { 'Set-Cookie': 'sid=secret' } } },
    },
    { method: 'Network.responseReceivedExtraInfo', params: { requestId: '1', headers: { 'set-cookie': 'sid=secret' } } },
    { method: 'Network.loadingFinished', params: { requestId: '1', timestamp: 3, encodedDataLength: 12 } },
    { method: 'Target.attachedToTarget', params: { targetInfo: { url: 'https://example.com/' } } },
  ])
  assert.deepEqual(
    kept.map((event) => event.method),
    ['Runtime.consoleAPICalled', 'Network.requestWillBeSent', 'Page.frameNavigated', 'Network.responseReceived', 'Network.loadingFinished'],
  )
  // The main frame's commit says only that a document began, and with which loader; a frame inside it says nothing.
  assert.deepEqual(kept[2]?.params, { frame: { loaderId: 'loader-1' } })
  assert.equal(kept[1]?.params['loaderId'], 'loader-1')
  const text = JSON.stringify(kept)
  assert.doesNotMatch(text, /secret/)
  assert.doesNotMatch(text, /headers/i)
  assert.deepEqual(kept[1]?.params['request'], { method: 'GET', url: 'https://acme.dev/api?token=%28hidden%29&page=2' })
  assert.deepEqual(kept[3]?.params['response'], { url: 'https://acme.dev/api', status: 200, statusText: 'OK', mimeType: 'application/json' })
})
