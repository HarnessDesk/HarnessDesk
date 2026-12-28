import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'

import { browserPartition, createProfileBrowserEngine } from './browser-scopes.mjs'

function rig(keep = true, storedPartitions = []) {
  const ipc = new EventEmitter()
  const sessions = new Map()
  const sessionForPartition = (key) => {
    if (!sessions.has(key)) sessions.set(key, {
      storageClears: 0, cacheClears: 0,
      async clearStorageData() { this.storageClears++; delete this.cookies; delete this.localStorage },
      async clearCache() { this.cacheClears++ },
    })
    return sessions.get(key)
  }
  const contents = new Map()
  const fronts = []
  const resizes = []
  const reads = []
  const metrics = []
  const paints = []
  let visible = null
  const window = {
    isDestroyed: () => false,
    webContents: {
      send(channel, payload) {
        if (channel === 'harnessdesk:browser-show') {
          const wc = makeGuest(payload.profile)
          ipc.emit(
            'harnessdesk:browser-ready',
            { sender: window.webContents },
            { profile: payload.profile, webContentsId: wc.id },
          )
        }
        if (channel === 'harnessdesk:browser-paint') {
          const wc = contents.get(payload.webContentsId)
          wc.laidOut = payload.on
          paints.push([payload.webContentsId, payload.on])
          if (payload.on) ipc.emit('harnessdesk:browser-painting', { sender: window.webContents }, { request: payload.request, moved: Boolean(wc.parked) })
        }
        if (channel === 'harnessdesk:browser-focus') {
          const wc = contents.get(payload.webContentsId)
          assert.equal(wc.profile, payload.profile)
          if (wc.parked && payload.requiresVisible) {
            ipc.emit('harnessdesk:browser-focused', { sender: window.webContents }, {
              request: payload.request,
              error: 'This conversation’s browser is out of view. Open its Browser pane and try again.',
            })
            return
          }
          visible = payload.profile
          fronts.push(visible)
          ipc.emit(
            'harnessdesk:browser-focused',
            { sender: window.webContents },
            payload,
          )
        }
        if (channel === 'harnessdesk:browser-viewport') {
          const wc = contents.get(payload.webContentsId)
          assert.equal(wc.profile, payload.profile)
          resizes.push(payload)
          if (payload.reset) wc.size = wc.preset
          if (payload.width !== undefined || payload.height !== undefined) {
            wc.size = { width: payload.width ?? wc.size.width, height: payload.height ?? wc.size.height }
          }
          ipc.emit('harnessdesk:browser-viewport-ready', { sender: {} }, { request: payload.request, width: 1, height: 1, scale: 1 })
          ipc.emit('harnessdesk:browser-viewport-ready', { sender: window.webContents }, {
            request: payload.request, webContentsId: wc.id, ...wc.size,
            scale: Math.min(1, 400 / wc.size.width),
          })
        }
      },
    },
  }
  function makeGuest(profile) {
    const wc = new EventEmitter()
    const debug = new EventEmitter()
    let attached = false
    Object.assign(debug, {
      isAttached: () => attached,
      attach: () => {
        attached = true
      },
      detach: () => {
        attached = false
      },
      sendCommand: async (method, params) => {
        if (method.startsWith('Emulation.')) metrics.push({ method, params })
        if (method === 'Runtime.evaluate') {
          assert.equal(visible, profile)
          return { result: { value: profile } }
        }
        if (method === 'Page.captureScreenshot') {
          assert.equal(visible, profile)
          return { data: Buffer.from(String(profile)).toString('base64') }
        }
        return {}
      },
    })
    Object.assign(wc, {
      id: contents.size + 1,
      profile,
      preset: { width: 400, height: 600 },
      size: { width: 400, height: 600 },
      session: sessionForPartition(browserPartition(profile, keep)),
      hostWebContents: window.webContents,
      getType: () => 'webview',
      isDestroyed: () => false,
      debugger: debug,
      focus() {},
      async executeJavaScriptInIsolatedWorld(_world, [{ code }]) {
        // A frame comes only to a page that draws: one not parked, or one laid out for its picture.
        if (code.includes('requestAnimationFrame')) {
          return !wc.blank && (!wc.parked || wc.laidOut) ? { ...wc.size, ratio: wc.ratio ?? 2 } : new Promise(() => {})
        }
        assert.match(code, /innerWidth|visualViewport/)
        reads.push(wc.id)
        if (wc.actualSize && !resizes.some(request => request.webContentsId === wc.id)) return wc.actualSize
        if (!wc.stuck && reads.filter(id => id === wc.id).length > 1) return wc.size
        return wc.preset
      },
    })
    contents.set(wc.id, wc)
    return wc
  }
  const allowedProfiles = new Set(['lane-a', 'lane-b', 'session-WyJhIiwiMSJd', 'session-WyJhIiwiMiJd'])
  const engine = createProfileBrowserEngine({
    ipc,
    contents: { fromId: (id) => contents.get(id) },
    sessionForPartition,
    window: () => window,
    show: async () => window,
    allowedProfile: profile => allowedProfiles.has(profile),
    storedPartitions: typeof storedPartitions === 'function' ? storedPartitions : async () => storedPartitions,
    resolveProfile: partition => ['session-WyJhIiwiMSJd', 'session-WyJhIiwiMiJd'].find(profile => [browserPartition(profile, true), browserPartition(profile, false)].includes(partition)),
    keep: () => keep,
    readyTimeoutMs: 25,
    screenshotTimeoutMs: 25,
    viewportTimeoutMs: 250,
  })
  return { engine, ipc, window, makeGuest, fronts, contents, sessionForPartition, allowedProfiles, resizes, reads, metrics, paints }
}

const identity = (profile) => ({ invocation: `call-${profile}`, profile })

test('viewport requests resize only their pinned guest and wait for its page without fronting a profile', async () => {
  const { engine, fronts, resizes, reads, contents } = rig()
  await engine.ensure(identity('lane-a'))
  await engine.ensure(identity('lane-b'))
  const a = await engine.ensure(identity('lane-a'), { inPlace: true })
  const b = await engine.ensure(identity('lane-b'), { inPlace: true })
  const [first, second] = await Promise.all([
    a.paneViewport({ width: 916, height: 576 }),
    b.paneViewport({ height: 812 }),
  ])
  assert.deepEqual(first, { width: 916, height: 576, scale: 400 / 916 })
  assert.deepEqual(second, { width: 400, height: 812, scale: 1 })
  assert.equal(reads.filter(id => id === 1).length, 2)
  assert.equal(reads.filter(id => id === 2).length, 2)
  assert.deepEqual(resizes.map(r => [r.profile, r.webContentsId]), [['lane-a', 1], ['lane-b', 2]])
  assert.deepEqual(fronts, [])
  assert.deepEqual(contents.get(2).size, { width: 400, height: 812 })
})

test('a viewport that never reaches its requested size fails within the settle deadline', async () => {
  const { engine, contents } = rig()
  await engine.ensure(identity('lane-a'))
  contents.get(1).stuck = true
  const sender = await engine.ensure(identity('lane-a'), { inPlace: true })
  await assert.rejects(sender.paneViewport({ width: 916, height: 576 }), /did not reach 916 x 576/)
})

test('in-place sizing does not open or reveal a missing pane', async () => {
  const { engine, contents } = rig()
  await assert.rejects(engine.ensure(identity('lane-a'), { inPlace: true }), /open.*pane/i)
  assert.equal(contents.size, 0)
})

test('an omitted axis comes from the page and mobile metrics leave the guest box in charge', async () => {
  const { engine, contents, resizes, metrics } = rig()
  await engine.ensure(identity('lane-a'))
  contents.get(1).actualSize = { width: 400, height: 599 }
  const sender = await engine.ensure(identity('lane-a'), { inPlace: true })

  const size = await sender.paneViewport({ width: 916, mobile: true, deviceScaleFactor: 2 })
  assert.deepEqual(size, { width: 916, height: 599, scale: 400 / 916 })
  assert.equal(resizes[0].height, 599)
  assert.deepEqual(metrics, [{
    method: 'Emulation.setDeviceMetricsOverride',
    params: { width: 0, height: 0, mobile: true, deviceScaleFactor: 2, dontSetVisibleSize: true },
  }])
  assert.deepEqual(await sender.paneViewport({ reset: true }), { width: 400, height: 600, scale: 1 })
  assert.equal(metrics[1].method, 'Emulation.clearDeviceMetricsOverride')
})

test('concurrent senders stay bound to their own guest and wait for that profile to be fronted', async () => {
  const { engine, fronts } = rig()
  const [a, b] = await Promise.all([
    engine.ensure(identity('lane-a')),
    engine.ensure(identity('lane-b')),
  ])
  const values = await Promise.all([a.send('Runtime.evaluate'), b.send('Runtime.evaluate')])
  assert.deepEqual(
    values.map((value) => value.result.value),
    ['lane-a', 'lane-b'],
  )
  assert.deepEqual(fronts, ['lane-a', 'lane-b'])
  const shots = await Promise.all([engine.capture(1), engine.capture(2)])
  assert.deepEqual(
    shots.map((value) => value.toString()),
    ['lane-a', 'lane-b'],
  )
})

test('fronted clicks go only to the named guest and refuse an unavailable pane', async () => {
  const { engine, contents, ipc, window } = rig()
  const sender = await engine.ensure(identity('lane-a'))
  const other = await engine.ensure(identity('lane-b'))
  const calls = []
  window.webContents.executeJavaScript = async () => {}
  window.webContents.isDestroyed = () => false
  contents.get(1).debugger.sendCommand = async (method) => {
    if (method.startsWith('Input.')) calls.push(method)
    return {}
  }
  const click = () => sender.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 10, y: 20, button: 'left' })
  await click()
  assert.deepEqual(calls, ['Input.dispatchMouseEvent'])

  await other.send('Runtime.evaluate')
  contents.get(1).parked = true
  await assert.rejects(click(), /out of view.*Open its Browser pane/)
  ipc.emit('harnessdesk:browser-gone', { sender: window.webContents }, { profile: 'lane-a', webContentsId: 1 })
  await assert.rejects(click(), /closed or changed.*Open this conversation’s Browser pane/)
  window.isDestroyed = () => true
  await assert.rejects(click(), /window is closed.*Reopen HarnessDesk/)
  assert.deepEqual(calls, ['Input.dispatchMouseEvent'])
})

test('foreign renderer, foreign host and wrong partition cannot announce a driven guest', async () => {
  const { engine, ipc, window, makeGuest } = rig()
  const a = makeGuest('lane-a')
  const announce = (sender, profile) =>
    ipc.emit(
      'harnessdesk:browser-ready',
      { sender },
      { profile, webContentsId: a.id },
    )
  announce({}, 'lane-a')
  assert.equal(engine.knows(a.id), false)
  announce(window.webContents, 'lane-b')
  assert.equal(engine.knows(a.id), false)
  a.hostWebContents = {}
  announce(window.webContents, 'lane-a')
  assert.equal(engine.knows(a.id), false)
  a.hostWebContents = window.webContents
  announce(window.webContents, 'lane-a')
  assert.equal(engine.knows(a.id), true)
  await assert.rejects(engine.ensure(identity('lane-unknown')), /not owned/)
})

test('closing B preserves A, and event drains do not cross profiles', async () => {
  const { engine, contents } = rig()
  const a = await engine.ensure(identity('lane-a'))
  const b = await engine.ensure(identity('lane-b'))
  contents.get(1).debugger.emit('message', {}, 'Log.entryAdded', { text: 'A' })
  contents.get(2).debugger.emit('message', {}, 'Log.entryAdded', { text: 'B' })
  assert.deepEqual(await a.drain(), [{ method: 'Log.entryAdded', params: { text: 'A' } }])
  assert.deepEqual(await b.drain(), [{ method: 'Log.entryAdded', params: { text: 'B' } }])
  await engine.close(identity('lane-b'))
  assert.equal((await a.send('Runtime.evaluate')).result.value, 'lane-a')
})

test('default browser remains available and unknown partition strings refuse', async () => {
  const { engine } = rig()
  const ordinary = await engine.ensure()
  assert.equal((await ordinary.send('Runtime.evaluate')).result.value, null)
  assert.throws(() => engine.partition('../personal'), /host did not name/)
})


test('session profiles isolate persistent storage, restore admission and close independently', async () => {
  const { engine, contents } = rig()
  const aProfile = 'session-WyJhIiwiMSJd'
  const bProfile = 'session-WyJhIiwiMiJd'
  const a = await engine.ensure(identity(aProfile))
  const b = await engine.ensure(identity(bProfile))
  const [aGuest, bGuest] = [...contents.values()]
  aGuest.session.cookies = { login: 'alpha' }
  aGuest.session.localStorage = { login: 'alpha' }
  assert.notEqual(aGuest.session, bGuest.session)
  assert.equal(bGuest.session.cookies, undefined)
  assert.equal(bGuest.session.localStorage, undefined)
  assert.equal(engine.profileForPartition(browserPartition(aProfile, true)), aProfile)
  assert.equal(engine.profileForPartition('persist:hd-session-forged'), undefined)
  await engine.close(identity(bProfile))
  assert.equal((await a.send('Runtime.evaluate')).result.value, aProfile)
  assert.equal(aGuest.session.cookies.login, 'alpha')
  await assert.rejects(engine.ensure(identity('session-forged')), /not owned/)
})

test('persisted session partitions stay distinct after Electron lowercases their directory names', () => {
  const first = 'session-WyJmaXh0dXJlIiwiYWFhIl0'
  const second = 'session-WyJmaXh0dXJlIiwiYWFHIl0'
  assert.notEqual(browserPartition(first, true).toLowerCase(), browserPartition(second, true).toLowerCase())
})

test('a long logical session identity stays within one portable filesystem component', () => {
  const profile = `session-${Buffer.from(JSON.stringify(['fixture', 's'.repeat(180)])).toString('base64url')}`
  assert.ok(Buffer.byteLength(browserPartition(profile, true).slice('persist:'.length)) <= 100)
})

test('cold hashed partitions need a host-owned logical identity before any guest announces itself', () => {
  const { engine } = rig()
  assert.equal(engine.profileForPartition(browserPartition('session-WyJhIiwiMSJd', true)), 'session-WyJhIiwiMSJd')
  assert.equal(engine.profileForPartition(`persist:hd-session-${'a'.repeat(64)}`), undefined)
})

test('session persistence follows the preference while legacy lanes stay persisted', () => {
  const profile = 'session-WyJhIiwiMSJd'
  assert.equal(browserPartition(profile, false), browserPartition(profile, true).slice('persist:'.length))
  assert.equal(browserPartition('lane-a', false), 'persist:hd-lane-a')
})

test('cold in-memory session partitions require the same known owner and remain isolated', async () => {
  const { engine, contents } = rig(false)
  const profile = 'session-WyJhIiwiMSJd'
  const memory = browserPartition(profile, true).slice('persist:'.length)
  assert.equal(engine.profileForPartition(memory), profile)
  assert.equal(engine.profileForPartition(`hd-session-${'a'.repeat(64)}`), undefined)
  assert.equal(engine.partition(profile), memory)
  const first = await engine.ensure(identity(profile))
  await engine.ensure(identity('session-WyJhIiwiMiJd'))
  const guests = [...contents.values()]
  assert.notEqual(guests[0].session, guests[1].session)
  assert.equal((await first.send('Runtime.evaluate')).result.value, profile)
})

test('global clear covers live and cold owned browser storage without clearing foreign or released profiles or changing the live mode', async () => {
  const profile = 'session-WyJhIiwiMSJd'
  const coldPartition = browserPartition(profile, true)
  const foreignPartition = `persist:hd-session-${'f'.repeat(64)}`
  const { engine, sessionForPartition, allowedProfiles } = rig(false, [coldPartition.slice('persist:'.length), 'hd-lane-b', foreignPartition.slice('persist:'.length), 'unrelated-agent'])
  const sender = await engine.ensure(identity(profile))
  const livePartition = browserPartition(profile, false)
  const live = sessionForPartition(livePartition)
  const cold = sessionForPartition(coldPartition)
  const released = sessionForPartition('persist:hd-lane-b')
  const foreign = sessionForPartition(foreignPartition)
  const other = sessionForPartition('persist:unrelated-agent')
  for (const target of [live, cold, released, foreign, other]) target.cookies = { login: 'fixture' }
  allowedProfiles.delete('lane-b')
  await engine.clearAllData()
  for (const target of [live, cold]) {
    assert.equal(target.cookies, undefined)
    assert.equal(target.storageClears, 1)
    assert.equal(target.cacheClears, 1)
  }
  for (const target of [released, foreign, other]) {
    assert.deepEqual(target.cookies, { login: 'fixture' })
    assert.equal(target.storageClears, 0)
  }
  assert.equal(engine.partition(profile), livePartition, 'cold discovery never changes the live guest partition')
  assert.equal((await sender.send('Runtime.evaluate')).result.value, profile)
})

test('global clear rechecks a lane released while persisted discovery is pending', async () => {
  let revoke = () => {}
  const { engine, contents, allowedProfiles } = rig(true, async () => { revoke(); return [] })
  await engine.ensure(identity('lane-b'))
  const guest = [...contents.values()][0]
  guest.session.cookies = { login: 'retained' }
  revoke = () => allowedProfiles.delete('lane-b')
  await engine.clearAllData()
  assert.deepEqual(guest.session.cookies, { login: 'retained' })
})

test('global clear reaches a known persistent session before any browser guest attaches after restart', async () => {
  const profile = 'session-WyJhIiwiMiJd'
  const persisted = browserPartition(profile, true)
  const { engine, sessionForPartition, contents } = rig(true, [persisted.slice('persist:'.length)])
  const cold = sessionForPartition(persisted)
  cold.cookies = { login: 'old' }
  await engine.clearAllData()
  assert.equal(cold.cookies, undefined)
  assert.equal(cold.cacheClears, 1)
  assert.equal(contents.size, 0)
})

test('a screenshot the hidden page never answers is drawn by Electron instead', async (t) => {
  // The deadline's own timer never keeps a process up (deadline.mjs), so on its own this wait ends the run early.
  const held = setInterval(() => {}, 1_000)
  t.after(() => clearInterval(held))
  const { engine, contents } = rig()
  await engine.ensure(identity('lane-a'))
  const wc = [...contents.values()].at(-1)
  wc.debugger.sendCommand = (method) => method === 'Page.captureScreenshot' ? new Promise(() => {}) : Promise.resolve({})
  const asked = []
  wc.capturePage = async (rect, options) => {
    asked.push([rect, options])
    return { isEmpty: () => false, getSize: () => ({ width: 800, height: 1200 }), toPNG: () => Buffer.from('drawn') }
  }
  const shot = await engine.capture(wc.id)
  assert.equal(shot.toString(), 'drawn')
  assert.deepEqual(asked, [[undefined, undefined]])
  wc.capturePage = async () => ({ isEmpty: () => true, toPNG: () => Buffer.alloc(0) })
  await assert.rejects(engine.capture(wc.id), /could not draw this page.*Bring the HarnessDesk window on screen/)
})

// UX round 12-15: Comment in a person's own tab dropped every click, because the overlay could only be put up in
// the tab the shell drives — the one tab the pane announces.
test('a tab of the pane is its own whether or not it is driven, and nothing else is', () => {
  const { engine, makeGuest, sessionForPartition } = rig()
  engine.profileForPartition(browserPartition(null, true))
  const mine = makeGuest(null)
  assert.equal(engine.knows(mine.id), false)
  assert.equal(engine.ownsGuest(mine), true)
  const stray = makeGuest(null)
  stray.session = sessionForPartition('persist:some-other-partition')
  assert.equal(engine.ownsGuest(stray), false)
  const foreign = makeGuest(null)
  foreign.hostWebContents = {}
  assert.equal(engine.ownsGuest(foreign), false)
  const gone = makeGuest(null)
  gone.isDestroyed = () => true
  assert.equal(engine.ownsGuest(gone), false)
  assert.equal(engine.ownsGuest(null), false)
})

test('in-place input stays behind the selected tab and release never queues behind a picture', async () => {
  const { engine, contents, fronts } = rig()
  await engine.ensure(identity('lane-a'))
  const sender = await engine.ensure(identity('lane-a'), { inPlace: true })
  const guest = contents.get(1)
  const calls = []
  guest.focus = () => calls.push('focus')
  guest.sendInputEvent = ({ type }) => calls.push(type)
  const picture = Promise.withResolvers()
  guest.debugger.sendCommand = async (method, params) => {
    calls.push(params?.type ?? method)
    if (method === 'Page.captureScreenshot') return picture.promise
  }
  await sender.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a' })
  const pending = sender.send('Page.captureScreenshot').catch(() => {})
  const up = sender.release('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a' })
  await new Promise(resolve => setImmediate(resolve))
  picture.resolve({ data: 'AAAA' })
  // Both went out while the picture was still unanswered: the release did not wait behind it.
  assert.deepEqual([...calls].sort(), ['Page.captureScreenshot', 'keyDown', 'keyUp'])
  await Promise.all([pending, up])
  assert.deepEqual(fronts, [])
  const doc = sender.documentSignal()
  guest.debugger.emit('message', {}, 'Page.frameNavigated', { frame: { parentId: 'top' } })
  assert.equal(doc.aborted, false)
  guest.debugger.emit('message', {}, 'Page.frameNavigated', { frame: { id: 'top' } })
  assert.equal(doc.aborted, true)
  const fresh = sender.documentSignal()
  guest.emit('destroyed')
  assert.equal(fresh.aborted, true)
  assert.equal(sender.tabSignal.aborted, true)
})

test('cancelling queued keys and text leaves a pressed key free to release', async () => {
  const { engine, contents } = rig()
  await engine.ensure(identity('lane-a'))
  const sender = await engine.ensure(identity('lane-a'), { inPlace: true })
  const guest = contents.get(1)
  const started = Promise.withResolvers()
  const tree = Promise.withResolvers()
  const first = { key: 'a' }
  const pressed = { dispatched: true }
  const queued = { dispatched: true }
  const calls = []
  guest.mainFrame = {
    processId: 1, framesInSubtree: [{ processId: 2 }],
    isDestroyed: () => false,
  }
  guest.debugger.sendCommand = async method => {
    if (method === 'Page.getFrameTree') {
      started.resolve()
      return tree.promise
    }
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 }
    if (method === 'Runtime.evaluate') return { result: { subtype: 'null' } }
    throw new Error(`Unexpected command ${method}`)
  }
  guest.sendInputEvent = ({ type, keyCode }) => calls.push([type, keyCode])
  guest.insertText = text => calls.push(['text', text])
  guest.executeJavaScriptInIsolatedWorld = async () => {}

  const down = sender.send('Input.dispatchKeyEvent', { ...first, type: 'keyDown' }, { input: pressed })
  await started.promise
  const stop = new AbortController()
  const cancelled = new Error('The action stopped.')
  const results = Promise.allSettled([
    sender.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'b' }, { signal: stop.signal, input: queued }),
    sender.send('Input.insertText', { text: 'late text' }, { signal: stop.signal }),
  ])
  stop.abort(cancelled)
  tree.resolve({ frameTree: { frame: { id: 'top' } } })
  await down
  await sender.release('Input.dispatchKeyEvent', { ...first, type: 'keyUp' })
  const settled = await results

  assert.deepEqual(calls, [['keyDown', 'a'], ['keyUp', 'a']])
  assert.equal(pressed.dispatched, true)
  assert.equal(queued.dispatched, false)
  assert.deepEqual(settled, [
    { status: 'rejected', reason: cancelled },
    { status: 'rejected', reason: cancelled },
  ])
})

test('a reload is the tab\'s own, and nothing a page is sent closes the app', async () => {
  // Chromium answers Page.reload on an embedded page by reloading the window around it.
  const { engine, contents } = rig()
  const sender = await engine.ensure(identity('lane-a'))
  const guest = contents.get(1), sent = [], reloads = []
  guest.debugger.sendCommand = async method => { sent.push(method); return {} }
  guest.reload = () => reloads.push('page')
  guest.reloadIgnoringCache = () => reloads.push('page, no cache')
  assert.deepEqual(await sender.send('Page.reload'), {})
  assert.deepEqual(await sender.send('Page.reload', { ignoreCache: true }), {})
  assert.deepEqual(reloads, ['page', 'page, no cache'])
  await assert.rejects(sender.send('Page.reload', { scriptToEvaluateOnLoad: 'x' }), /runs no script/)
  for (const method of ['Browser.close', 'Browser.crash', 'Browser.crashGpuProcess']) await assert.rejects(sender.send(method), /Close the tab instead/)
  assert.deepEqual(sent, [])
  await sender.send('Browser.getVersion')
  assert.deepEqual(sent, ['Browser.getVersion'])
})

test('a hidden viewport thumbnail stays small and captures the visible area after scrolling', async t => {
  const { engine, contents } = rig()
  await engine.ensure(identity('lane-a'))
  const sender = await engine.ensure(identity('lane-a'), { inPlace: true })
  const guest = contents.get(1)
  const keepAlive = setInterval(() => {}, 1000)
  t.after(() => clearInterval(keepAlive))
  guest.debugger.sendCommand = () => new Promise(() => {})
  guest.capturePage = async rect => {
    assert.equal(rect, undefined)
    return {
      isEmpty: () => false, getSize: () => ({ width: 960, height: 540 }),
      resize: ({ width }) => ({ toPNG: () => Buffer.from(String(width)) }),
    }
  }
  const result = await sender.send('Page.captureScreenshot', {
    clip: { x: 0, y: 800, width: 960, height: 540, scale: 1 / 3 }, captureBeyondViewport: false,
  })
  assert.equal(Buffer.from(result.data, 'base64').toString(), '640')
})

test('same-document navigation ends an active gesture without losing the tab', async () => {
  const { engine, contents } = rig()
  const sender = await engine.ensure(identity('lane-a'))
  const debug = contents.get(1).debugger
  debug.emit('message', {}, 'Page.frameNavigated', { frame: { id: 'main' } })
  const document = sender.documentSignal()
  debug.emit('message', {}, 'Page.navigatedWithinDocument', { frameId: 'child' })
  assert.equal(document.aborted, false)
  debug.emit('message', {}, 'Page.navigatedWithinDocument', { frameId: 'main' })
  assert.equal(document.aborted, true)
  assert.equal(sender.tabSignal.aborted, false)
})

// #2808: a conversation that is not on screen keeps its browser parked off the window, where it draws nothing. CDP's
// screenshot waited for a frame that never came, and left its clip scale on the page: a small picture in the corner.
const parkedGuest = async (t) => {
  const held = setInterval(() => {}, 1_000)
  t.after(() => clearInterval(held))
  const made = rig()
  await made.engine.ensure(identity('lane-a'))
  const wc = made.contents.get(1)
  wc.parked = true
  const asked = []
  wc.debugger.sendCommand = (method) => {
    if (method !== 'Page.captureScreenshot') return Promise.resolve({})
    asked.push(Boolean(wc.laidOut))
    return wc.laidOut || !wc.parked ? Promise.resolve({ data: 'AAAA' }) : new Promise(() => {})
  }
  wc.capturePage = async () => {
    if (!wc.laidOut && wc.parked) throw new Error('UnknownVizError')
    return { isEmpty: () => false, getSize: () => ({ width: 800, height: 1200 }), toPNG: () => Buffer.from('drawn') }
  }
  const sender = await made.engine.ensure(identity('lane-a'), { inPlace: true })
  return { ...made, wc, sender, asked }
}

const drawn = { data: Buffer.from('drawn').toString('base64') }

test('a screenshot of a parked page is taken while the pane has it laid out, and it is put back after', async (t) => {
  const { sender, wc, asked, paints } = await parkedGuest(t)
  assert.deepEqual(await sender.send('Page.captureScreenshot', { format: 'png' }), drawn)
  // Not through CDP, which is slow over a tab just brought back and leaves its scale on one it gives up on.
  assert.deepEqual(asked, [])
  assert.deepEqual(paints, [[wc.id, true], [wc.id, false]])
})

test('a picture beyond the viewport of a parked page is CDP\'s, taken while it is laid out', async (t) => {
  const { sender, asked } = await parkedGuest(t)
  assert.deepEqual(await sender.send('Page.captureScreenshot', { captureBeyondViewport: true }), { data: 'AAAA' })
  assert.deepEqual(asked, [true])
})

test('a page that draws no frame is never left holding a CDP capture, and the next request works', async (t) => {
  const { sender, wc, asked, paints } = await parkedGuest(t)
  wc.blank = true
  wc.capturePage = async () => { throw new Error('UnknownVizError') }
  await assert.rejects(sender.send('Page.captureScreenshot', { captureBeyondViewport: true }), /could not draw this page.*take the screenshot again/)
  assert.deepEqual(asked, [])
  assert.deepEqual(paints.at(-1), [wc.id, false])
  wc.blank = false
  assert.deepEqual(await sender.send('Page.captureScreenshot', { captureBeyondViewport: true }), { data: 'AAAA' })
})

test('captures of one page are taken one at a time', async (t) => {
  const { sender, paints } = await parkedGuest(t)
  await Promise.all([sender.send('Page.captureScreenshot'), sender.send('Page.captureScreenshot')])
  assert.deepEqual(paints.map(([, on]) => on), [true, false, true, false])
})

test('a slow page holds up no other page\'s screenshot', async (t) => {
  const { engine, contents, sender, paints } = await parkedGuest(t)
  await engine.ensure(identity('lane-b'))
  const other = contents.get(2)
  other.parked = true
  other.capturePage = async () => ({ isEmpty: () => false, getSize: () => ({ width: 800, height: 1200 }), toPNG: () => Buffer.from('drawn') })
  const slow = Promise.withResolvers()
  contents.get(1).capturePage = () => slow.promise
  const first = sender.send('Page.captureScreenshot')
  const second = await engine.ensure(identity('lane-b'), { inPlace: true })
  assert.deepEqual(await second.send('Page.captureScreenshot'), drawn)
  assert.deepEqual(paints.filter(([id]) => id === 1), [[1, true]])
  slow.resolve({ isEmpty: () => false, getSize: () => ({ width: 800, height: 1200 }), toPNG: () => Buffer.from('drawn') })
  await first
})

test('a capture that times out, or whose tab closed under it, still lets its hold go', async (t) => {
  const { sender, wc, paints } = await parkedGuest(t)
  const id = wc.id
  wc.capturePage = async () => {
    Object.defineProperty(wc, 'id', { get() { throw new Error('Object has been destroyed') } })
    throw new Error('closed')
  }
  await assert.rejects(sender.send('Page.captureScreenshot'))
  assert.deepEqual(paints, [[id, true], [id, false]])
})

// Electron's picture is in the display's pixels; a click is aimed in the page's, which emulation sets for itself.
test('a parked page is pictured in its own pixels, whole and small', async (t) => {
  const { sender, wc } = await parkedGuest(t)
  const widths = []
  const image = (width) => ({
    isEmpty: () => false,
    getSize: () => ({ width, height: width * 1.5 }),
    resize: (to) => { widths.push(to.width); return image(to.width) },
    toPNG: () => Buffer.from(String(width)),
  })
  wc.capturePage = async () => image(800)
  const width = async (params) => Buffer.from((await sender.send('Page.captureScreenshot', params)).data, 'base64').toString()
  wc.ratio = 1
  assert.equal(await width({}), '400')
  assert.equal(await width({ captureBeyondViewport: false, clip: { x: 0, y: 0, width: 400, height: 600, scale: 0.5 } }), '200')
  wc.ratio = 3
  assert.equal(await width({}), '1200')
  wc.ratio = 2
  assert.equal(await width({}), '800')
  assert.deepEqual(widths, [400, 200, 1200])
})
