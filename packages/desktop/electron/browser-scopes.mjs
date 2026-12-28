import { createHash } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { createBrowserInput } from './browser-input.mjs'
import { answered } from './deadline.mjs'
import { printOptions, printResult } from './pdf.mjs'

const profileKey = (profile) => profile ?? 'default'
const VIEWPORT_WORLD = 1014

export function browserPartition(profile, keep) {
  if (profile === null) return keep ? 'persist:harnessdesk-browser' : 'harnessdesk-browser-once'
  if (
    typeof profile !== 'string' ||
    !(/^(?:lane-[A-Za-z0-9-]{1,100}|session-[A-Za-z0-9_-]+)$/.test(profile)) ||
    profile.endsWith('\n')
  ) {
    throw new Error('The host did not name a browser profile.')
  }
  return `${profile.startsWith('session-') && !keep ? '' : 'persist:'}hd-${profile.startsWith('session-') ? `session-${createHash('sha256').update(profile).digest('hex')}` : profile}`
}

/** Dependency injection keeps the tests on the actual engine, without an Electron process. */
export function createProfileBrowserEngine({
  ipc,
  contents,
  sessionForPartition,
  window: currentWindow,
  show,
  allowedProfile,
  resolveProfile = () => undefined,
  storedPartitions = async () => [],
  keep = () => true,
  readyTimeoutMs = 10_000,
  screenshotTimeoutMs = 5_000,
  viewportTimeoutMs = 2_000,
  paintTimeoutMs = 2_000,
}) {
  const guests = new Map()
  const known = new Map()
  const waiters = new Map()
  const focused = new Map()
  const viewports = new Map()
  const paints = new Map()
  const captures = new WeakMap()
  const deviceMetrics = new WeakMap()
  const banked = new WeakMap()
  const lifetimes = new WeakMap()
  const retire = wc => {
    const life = lifetimes.get(wc)
    if (!life) return
    const error = new Error('The driven browser tab closed or changed.')
    life.tab.abort(error)
    life.document.abort(error)
    lifetimes.delete(wc)
  }
  const partitionProfiles = new Map()
  const profilesByPartition = new Map()
  const chosenPartitions = new Map()
  const attaching = new WeakMap()
  const sendToPage = createBrowserInput()
  let nextRequest = 0
  let tail = Promise.resolve()
  const serial = (body) => {
    const work = tail.then(body, body)
    tail = work.catch(() => {})
    return work
  }
  const deskSender = (event) => event.sender === currentWindow()?.webContents
  const partition = (profile) => {
    const value = chosenPartitions.get(profile) ?? browserPartition(profile, keep())
    if (profile !== null && !allowedProfile(profile)) {
      throw new Error('This browser profile is not owned by a known conversation or kept lane.')
    }
    partitionProfiles.set(sessionForPartition(value), profile)
    profilesByPartition.set(value, profile)
    return value
  }
  const pending = (map, key, message, timeoutMs = readyTimeoutMs) => {
    let entry = map.get(key)
    if (entry) return entry.promise
    let resolve
    let reject
    const promise = new Promise((yes, no) => {
      resolve = yes
      reject = no
    })
    const timer = setTimeout(() => {
      map.delete(key)
      reject(new Error(message))
    }, timeoutMs)
    entry = {
      promise,
      resolve: (value) => {
        clearTimeout(timer)
        map.delete(key)
        resolve(value)
      },
      reject: (error) => {
        clearTimeout(timer)
        map.delete(key)
        reject(error)
      },
    }
    map.set(key, entry)
    promise.catch(() => {})
    return promise
  }
  const assertGuest = (profile, wc) => {
    partition(profile)
    if (
      !wc ||
      wc.isDestroyed() ||
      wc.getType() !== 'webview' ||
      wc.hostWebContents !== currentWindow()?.webContents ||
      !(profile === null
        ? ['persist:harnessdesk-browser', 'harnessdesk-browser-once'].some(
            (key) => wc.session === sessionForPartition(key),
          )
        : wc.session === sessionForPartition(partition(profile)))
    ) {
      throw new Error('That page is not open in this browser profile.')
    }
  }
  ipc.on('harnessdesk:browser-ready', (event, request) => {
    if (!deskSender(event)) return
    const profile = request?.profile
    try {
      const wc = Number.isInteger(request?.webContentsId)
        ? contents.fromId(request.webContentsId)
        : null
      assertGuest(profile, wc)
      const key = profileKey(profile)
      if (guests.get(key) !== wc) retire(guests.get(key))
      guests.set(key, wc)
      if (!known.has(wc.id)) {
        known.set(wc.id, profile)
        wc.once('destroyed', () => {
          retire(wc)
          known.delete(wc.id)
          if (guests.get(key) === wc) guests.delete(key)
        })
      } else if (known.get(wc.id) !== profile) {
        return
      }
      waiters.get(key)?.resolve(wc)
    } catch {
      // Refuse malformed, foreign and unauthorized guest announcements.
    }
  })
  ipc.on('harnessdesk:browser-gone', (event, request) => {
    if (!deskSender(event)) return
    const key = profileKey(request?.profile)
    if (guests.get(key)?.id === request?.webContentsId) {
      retire(guests.get(key))
      guests.delete(key)
    }
  })
  ipc.on('harnessdesk:browser-focused', (event, request) => {
    if (!deskSender(event)) return
    const entry = focused.get(request?.request)
    if (typeof request?.error === 'string') entry?.reject(new Error(request.error))
    else entry?.resolve(null)
  })
  ipc.on('harnessdesk:browser-viewport-ready', (event, reply) => {
    if (!deskSender(event)) return
    const entry = viewports.get(`${reply?.request}:${reply?.webContentsId}`)
    if (!entry) return
    const { width, height, scale, error } = reply
    if (typeof error === 'string') entry.reject(new Error(error))
    else if (Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0 && scale > 0 && scale <= 1) {
      entry.resolve({ width, height, scale })
    }
  })
  ipc.on('harnessdesk:browser-painting', (event, reply) => {
    if (!deskSender(event)) return
    paints.get(reply?.request)?.resolve(reply.moved === true)
  })
  const closedWindow = () => new Error('The browser window is closed. Reopen HarnessDesk and this conversation’s Browser pane, then try again.')
  const front = async (profile, wc, requiresVisible) => {
    const window = currentWindow()
    if (!window || window.isDestroyed()) throw closedWindow()
    const request = ++nextRequest
    const ready = pending(focused, request, 'The Browser pane did not answer in time. Bring HarnessDesk on screen, open this conversation’s Browser pane, and try again.')
    try {
      window.webContents.send('harnessdesk:browser-focus', { profile, request, webContentsId: wc.id, requiresVisible })
    } catch (error) {
      focused.get(request)?.reject(error)
    }
    try {
      await ready
    } finally {
      if (window.isDestroyed() || window !== currentWindow()) throw closedWindow()
    }
  }
  const attach = async (wc) => {
    let work = attaching.get(wc)
    if (work) return work
    work = (async () => {
      if (wc.debugger.isAttached()) return
      wc.debugger.attach('1.3')
      const events = []
      banked.set(wc, events)
      wc.debugger.on('message', (_event, method, params, sessionId) => {
        const life = lifetimes.get(wc)
        const top = !sessionId && method === 'Page.frameNavigated' && !params?.frame?.parentId
        if (life && top) life.mainFrame = params?.frame?.id
        const within = !sessionId && method === 'Page.navigatedWithinDocument' && (!life?.mainFrame || params?.frameId === life.mainFrame)
        if (life && (top || within)) {
          life.document.abort(new Error('The page navigated.'))
          life.document = new AbortController()
        }
        events.push({ method, params: params ?? {} })
        if (events.length > 3000) events.splice(0, events.length - 3000)
      })
      await answered('Page.enable', wc.debugger.sendCommand('Page.enable'))
      await answered('Runtime.enable', wc.debugger.sendCommand('Runtime.enable'))
      for (const domain of ['Log.enable', 'Network.enable']) {
        try {
          await answered(domain, wc.debugger.sendCommand(domain))
        } catch {
          // Optional domain.
        }
      }
    })()
    attaching.set(wc, work)
    try {
      await work
    } finally {
      attaching.delete(wc)
    }
  }
  // A mobile page can lay out wider and shrink into its visible viewport.
  // Measure the surface before that page scale, in a world the page cannot modify.
  const viewportCode = (wc) => deviceMetrics.get(wc)?.mobile
    ? '(() => { const v = visualViewport; return { width: Math.round(v.width * v.scale), height: Math.round(v.height * v.scale) }; })()'
    : '({ width: innerWidth, height: innerHeight })'
  // A guest the window has parked out of sight — a conversation that is not on
  // screen keeps its browser translated off the window or hidden — draws no
  // frame at all. CDP's screenshot waits for one for ever, and while it waits
  // it leaves its own clip scale applied to the page, which then shows as a
  // small picture in the corner. So the pane is asked to lay the guest out
  // where it can draw, unseen, for the length of the capture; and CDP is only
  // asked once the page is known to paint.
  const layOutForPaint = async (wc) => {
    const window = currentWindow()
    if (!window || window.isDestroyed()) return { moved: false, done: () => {} }
    const request = ++nextRequest
    // Read now: a guest closed during its capture can no longer be asked, and its hold still has to be let go.
    const webContentsId = wc.id
    const ready = pending(paints, request, 'The browser pane did not answer the paint request.', paintTimeoutMs)
    const tell = (on) => {
      if (!window.isDestroyed()) window.webContents.send('harnessdesk:browser-paint', { request, webContentsId, on })
    }
    let moved = false
    try {
      tell(true)
      moved = await ready
    } catch {
      // A pane that does not answer is no reason not to try the capture.
      paints.get(request)?.resolve(false)
    }
    return { moved, done: () => tell(false) }
  }
  // The page's size and pixel ratio, read once it has drawn a frame; null when it draws none.
  const frameOf = async (wc) => {
    const code = `new Promise(done => requestAnimationFrame(() => done({ ...${viewportCode(wc)}, ratio: devicePixelRatio })))`
    try {
      return await answered('a frame', wc.executeJavaScriptInIsolatedWorld(VIEWPORT_WORLD, [{ code }]), screenshotTimeoutMs)
    } catch {
      return null
    }
  }
  const undrawable = (cause) => new Error(
    'HarnessDesk could not draw this page, so there is no screenshot. Bring the HarnessDesk window on screen ' +
      'and open this conversation’s browser, then take the screenshot again.',
    { cause },
  )
  // A page that paints but does not answer CDP, or cannot paint for it (a
  // minimised window), is drawn by Electron instead: its capture marks the
  // page as being captured, which makes it paint. (CDP's `fromSurface: false`
  // answers, but with the window around the guest, not the guest.) So is the
  // viewport of a tab that had to be moved to draw: CDP takes seconds over one
  // just brought back, longer than it is given when two are, and Electron's
  // capture puts no scale on the page. Only CDP reaches beyond the viewport.
  const drawn = async (wc, params, moved) => {
    const frame = await frameOf(wc)
    if (frame && (!moved || params.captureBeyondViewport)) {
      try {
        return await answered('Page.captureScreenshot', wc.debugger.sendCommand('Page.captureScreenshot', params), screenshotTimeoutMs)
      } catch (error) {
        if (!/did not answer/.test(error instanceof Error ? error.message : '')) throw error
      }
    }
    const clip = params.clip
    // A small viewport clip is in document coordinates. capturePage already
    // starts at the scroll position and takes a guest-relative rectangle.
    const rect = clip && clip.scale === 1 && !params.captureBeyondViewport
      ? { x: Math.round(clip.x), y: Math.round(clip.y), width: Math.round(clip.width), height: Math.round(clip.height) }
      : undefined
    // Not `stayHidden`: that keeps the guest hidden, and a hidden guest draws no frame for this capture either.
    let image
    try {
      image = await answered('a screenshot', wc.capturePage(rect), 10_000)
    } catch (error) {
      throw undrawable(error)
    }
    if (image.isEmpty()) throw undrawable()
    // Electron's pixels are the display's. A click is aimed in the page's, as
    // CDP would have pictured it, which an emulated pixel ratio sets apart.
    const size = frame ? null : image.getSize()
    const width = frame
      ? ((params.captureBeyondViewport ? null : clip?.width) ?? frame.width) * frame.ratio * (clip?.scale ?? 1)
      : clip?.scale < 1 ? size.width * Math.min(1, 640 / Math.max(size.width, size.height)) : null
    const sized = width && Math.round(width) !== image.getSize().width
      ? image.resize({ width: Math.max(1, Math.round(width)) })
      : image
    return { data: sized.toPNG().toString('base64') }
  }
  // One capture of a guest at a time: two CDP captures with a clip each put the
  // page's metrics back to what they found, and the second would find the first's.
  const screenshot = (wc, params) => {
    const take = async () => {
      const { moved, done } = await layOutForPaint(wc)
      try {
        return await drawn(wc, params, moved)
      } finally {
        done()
      }
    }
    const work = (captures.get(wc) ?? Promise.resolve()).then(take, take)
    captures.set(wc, work.catch(() => {}))
    return work
  }
  const measureViewport = (wc, timeoutMs) =>
    answered('its viewport', wc.executeJavaScriptInIsolatedWorld(VIEWPORT_WORLD, [{ code: viewportCode(wc) }]), timeoutMs)
  const paneViewport = async (profile, wc, { width, height, reset, mobile, deviceScaleFactor } = {}) => {
    assertGuest(profile, wc)
    const key = profileKey(profile)
    const assertDriven = () => {
      if (guests.get(key) !== wc || wc.isDestroyed()) throw new Error('The driven browser tab changed while sizing it.')
    }
    assertDriven()
    if (!reset && (width === undefined) !== (height === undefined)) {
      const current = await measureViewport(wc, viewportTimeoutMs)
      assertDriven()
      width ??= current.width
      height ??= current.height
    }
    const request = ++nextRequest
    const requestKey = `${request}:${wc.id}`
    const expiresAt = Date.now() + viewportTimeoutMs
    const ready = pending(viewports, requestKey, 'The browser pane did not answer the size request in time.', viewportTimeoutMs)
    try {
      currentWindow().webContents.send('harnessdesk:browser-viewport', { request, profile, webContentsId: wc.id, width, height, reset, expiresAt })
    } catch (error) {
      viewports.get(requestKey)?.reject(error)
    }
    const expected = await ready
    assertDriven()
    const send = (method, params) => answered(method, wc.debugger.sendCommand(method, params), viewportTimeoutMs)
    if (reset) {
      await send('Emulation.clearDeviceMetricsOverride', {})
      deviceMetrics.delete(wc)
    } else if (mobile !== undefined || deviceScaleFactor !== undefined) {
      const previous = deviceMetrics.get(wc)
      const flags = { mobile: mobile ?? previous?.mobile ?? false, deviceScaleFactor: deviceScaleFactor ?? previous?.deviceScaleFactor ?? 0 }
      // Let the renderer's guest box own both dimensions.
      await send('Emulation.setDeviceMetricsOverride', { ...flags, width: 0, height: 0, dontSetVisibleSize: true })
      deviceMetrics.set(wc, flags)
    }

    const deadline = Date.now() + viewportTimeoutMs
    const message = `The page did not reach ${expected.width} x ${expected.height} in time.`
    while (Date.now() < deadline) {
      assertDriven()
      const size = await measureViewport(wc, Math.max(1, deadline - Date.now())).catch(error => {
        if (Date.now() >= deadline) throw new Error(message, { cause: error })
        throw error
      })
      assertDriven()
      if (size?.width === expected.width && size?.height === expected.height) return expected
      await pause(25)
    }
    throw new Error(message)
  }
  const senderFor = async (profile, wc, { inPlace = false } = {}) => {
    assertGuest(profile, wc)
    await attach(wc)
    let life = lifetimes.get(wc)
    if (!life) {
      life = { tab: new AbortController(), document: new AbortController() }
      lifetimes.set(wc, life)
    }
    // The queue protects fronting and focus. A pinned guest needs neither,
    // and an unanswered capture must never hold up its input releases.
    const schedule = inPlace ? body => body() : serial
    return {
      tabSignal: life.tab.signal,
      documentSignal: () => life.document.signal,
      release: async (method, params, options) => {
        const stillOwned = () => assertGuest(profile, wc)
        stillOwned()
        return sendToPage(wc, method, params ?? {}, stillOwned, { expectedFrame: options?.expectedFrame })
      },
      send: (method, params, options) => {
        const document = life.document.signal
        const signal = options?.signal
        const input = method.startsWith('Input.')
        const check = () => {
          const window = currentWindow()
          if (!window || window.isDestroyed()) throw closedWindow()
          if ((inPlace || input) && guests.get(profileKey(profile)) !== wc) {
            throw new Error('The driven browser tab closed or changed. Open this conversation’s Browser pane and try again.')
          }
          assertGuest(profile, wc)
        }
        if (options?.input) options.input.dispatched = false
        return schedule(async () => {
          signal?.throwIfAborted()
          check()
          if (!inPlace) await front(profile, wc, input)
          signal?.throwIfAborted()
          check()
          if (method === 'Page.captureScreenshot') return screenshot(wc, params ?? {})
          if (method === 'Page.printToPDF') {
            return printResult(
              await answered(method, wc.printToPDF(printOptions(params ?? {}))),
            )
          }
          return sendToPage(wc, method, params ?? {}, () => {
            signal?.throwIfAborted()
            check()
            document.throwIfAborted()
          }, options)
        })
      },
      drain: async () => {
        assertGuest(profile, wc)
        return (banked.get(wc) ?? []).splice(0)
      },
      paneViewport: (options) => serial(() => paneViewport(profile, wc, options)),
    }
  }
  // Discovery and clearing authorize a storage name without selecting it as
  // the live guest's mode. Cold persistent data must not replace a memory guest.
  const profileAtPartition = (value) => {
    if (value === 'persist:harnessdesk-browser' || value === 'harnessdesk-browser-once') return null
    if (typeof value !== 'string') return undefined
    try {
      const sessionProfile = /^(?:persist:)?hd-session-/.test(value)
      const profile = sessionProfile
        ? (profilesByPartition.get(value) ?? resolveProfile(value))
        : value.startsWith('persist:hd-') ? value.slice('persist:hd-'.length) : undefined
      if (typeof profile !== 'string' || !allowedProfile(profile)) return undefined
      return [browserPartition(profile, true), browserPartition(profile, false)].includes(value) ? profile : undefined
    } catch {
      return undefined
    }
  }
  return {
    partition,
    profileForPartition(value) {
      const profile = profileAtPartition(value)
      if (profile === undefined) return undefined
      chosenPartitions.set(profile, value)
      profilesByPartition.set(value, profile)
      partitionProfiles.set(sessionForPartition(value), profile)
      return profile
    },
    async clearAllData() {
      const targets = new Map(['persist:harnessdesk-browser', 'harnessdesk-browser-once'].map(value => [sessionForPartition(value), null]))
      for (const [guestSession, profile] of partitionProfiles) {
        if (profile === null || allowedProfile(profile)) targets.set(guestSession, profile)
      }
      // These are actual Electron Partitions directory names, already lowercased
      // and escaped by Electron. Only names the current host owns are admitted.
      for (const name of await storedPartitions()) {
        const value = `persist:${name}`
        const profile = profileAtPartition(value)
        if (profile !== undefined) targets.set(sessionForPartition(value), profile)
      }
      await Promise.all([...targets].map(async ([guestSession, profile]) => {
        if (profile !== null && !allowedProfile(profile)) return
        await guestSession.clearStorageData()
        if (profile !== null && !allowedProfile(profile)) return
        await guestSession.clearCache()
      }))
    },
    profileOfSession(value) {
      return partitionProfiles.get(value)
    },
    profileOf(id) {
      return known.has(id) ? known.get(id) : undefined
    },
    knows(id) {
      return known.has(id) && !contents.fromId(id)?.isDestroyed()
    },
    /**
     * Whether a guest is one of the pane's tabs, driven or not: a live
     * `<webview>` of this window in a partition the pane attached. `knows`
     * answers only for the tab the shell drives, since the pane names no
     * other; a person's own tab is the pane's all the same, and annotating
     * it must not wait for an agent to drive it.
     */
    ownsGuest(wc) {
      return Boolean(wc) && !wc.isDestroyed() && wc.getType() === 'webview'
        && wc.hostWebContents === currentWindow()?.webContents && partitionProfiles.has(wc.session)
    },
    async capture(id) {
      if (!known.has(id)) throw new Error('That page is no longer open.')
      const sender = await senderFor(known.get(id), contents.fromId(id))
      const shot = await sender.send('Page.captureScreenshot', { format: 'png' })
      return Buffer.from(shot.data, 'base64')
    },
    async ensure(identity, options) {
      const profile = identity && identity.profile !== 'default' ? identity.profile : null
      partition(profile)
      const key = profileKey(profile)
      let wc = guests.get(key)
      if (!wc || wc.isDestroyed()) {
        if (options?.inPlace) throw new Error('Open the browser pane first.')
        const window = (await show()) ?? currentWindow()
        if (!window) throw new Error('HarnessDesk has no window to show a browser in.')
        const ready = pending(waiters, key, 'The browser pane did not open in time.')
        try {
          window.webContents.send('harnessdesk:browser-show', { profile, url: 'about:blank' })
        } catch (error) {
          waiters.get(key)?.reject(error)
        }
        wc = await ready
      }
      return senderFor(profile, wc, options)
    },
    async close(identity) {
      const profile = identity && identity.profile !== 'default' ? identity.profile : null
      partition(profile)
      const key = profileKey(profile)
      const wc = guests.get(key)
      retire(wc)
      if (wc && !wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach()
      guests.delete(key)
      waiters.get(key)?.reject(new Error('This browser profile was closed.'))
      currentWindow()?.webContents.send('harnessdesk:browser-close', { profile })
    },
  }
}
