/**
 * The one way out of a plugin's page: a message port to the desk, and from
 * the desk to that plugin's own process.
 *
 * The page sends JSON text and nothing else. Text that is not JSON, or not
 * one of the two shapes below, is dropped without an answer. A message that
 * is not text, carries ports of its own or is over 1 MB, or more messages in
 * a second than `PAGE_MESSAGES_PER_SECOND`, closes the page at the first
 * one: the desk closes its port and its web view, and draws why in its
 * place. The plugin a call reaches is the one whose web view the port was
 * handed to, decided here from the guest's session; nothing in a message can
 * name another.
 *
 *   page → desk   {"t":"ready"}                                the page is up
 *                 {"t":"call","id":1,"method":"render","params":{…}}
 *   desk → page   {"t":"reply","id":1,"result":…} | {"t":"reply","id":1,"error":"…"}
 *                 {"t":"event","name":"progress","data":…}     from ctx.app.post
 *                 {"t":"desk","online":false}                  the desk's own state
 *                 {"t":"desk","tokens":{"--hd-…":"…"}}          its look, lent
 */

/** The largest message either way, as JSON text: the plugin side's limit too. */
export const PAGE_MESSAGE_LIMIT = 1024 * 1024
/** Calls a page may have waiting at once; past that it is told the plugin is busy. */
export const PAGE_CALLS_IN_FLIGHT = 64
/** Messages a page may send in a second; one more closes it. */
export const PAGE_MESSAGES_PER_SECOND = 300

/**
 * Why the desk closed a page, as the desk's window draws it: the page sent
 * something other than text, too large a message, too many, or its plugin
 * is no longer the one it was opened for.
 */
export const PAGE_CLOSED = Object.freeze({ notText: 'not-text', tooLarge: 'too-large', flood: 'flood', stale: 'stale' })

const NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/

/** The answer a page gets when its plugin's own answer is over the limit. */
const TOO_LARGE = 'Its plugin answered with more than 1 MB, so the answer was not sent.'

/** One message from a page, read; null for anything that is not one. */
export const readPageMessage = (data, ports = []) => {
  if (ports.length > 0 || typeof data !== 'string' || data.length > PAGE_MESSAGE_LIMIT) return null
  let value
  try { value = JSON.parse(data) } catch { return null }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (value.t === 'ready') return { t: 'ready' }
  if (value.t === 'call' && Number.isSafeInteger(value.id) && value.id >= 0 && typeof value.method === 'string' && NAME.test(value.method)) {
    return { t: 'call', id: value.id, method: value.method, params: value.params === undefined ? null : value.params }
  }
  return null
}

/** A message for a page, as text, or null when it would be over the limit. */
export const writePageMessage = (message) => {
  let text
  try { text = JSON.stringify(message) } catch { return null }
  return typeof text === 'string' && text.length <= PAGE_MESSAGE_LIMIT ? text : null
}

/**
 * Pages and their lines. `connect(pluginId, onEvent, onClosed)` is the
 * plugin host's `connectApp`; `notify` tells the desk's own window about a
 * page (ready, once per line); `refuse` closes a page the desk will not keep
 * open, and draws why (`PAGE_CLOSED`). One line per web view: a reload
 * replaces it, and a closed view closes it.
 */
export const createAppBridge = ({ connect, notify = () => {}, refuse = () => {}, makeChannel, logger, now = Date.now }) => {
  const lines = new Map()
  let desk = { online: true, tokens: {} }

  const close = (guestId) => {
    const line = lines.get(guestId)
    if (!line) return
    lines.delete(guestId)
    line.link.close()
    try { line.port.close() } catch { /* already closed */ }
  }

  /** Opens a page's line; false when its port could not be handed over, and nothing of it is kept. */
  const open = ({ guestId, pluginId, deliverPort }) => {
    close(guestId)
    const { port1: port, port2 } = makeChannel()
    let inFlight = 0
    let ready = false
    let second = { start: now(), count: 0 }
    const live = () => lines.get(guestId) === line
    /** The desk will not keep this page open: its line ends, and its web view is closed with the reason. */
    const end = (cause) => {
      if (!live()) return
      close(guestId)
      logger?.warn?.('a screen was closed', { plugin: pluginId, cause })
      refuse({ guestId, pluginId, cause })
    }
    /** Sends a message; false when it was not sent, over the limit or to a page that is gone. */
    const send = (message) => {
      const text = writePageMessage(message)
      if (text === null) {
        logger?.warn?.('a message for a screen was over the limit and was dropped', { plugin: pluginId })
        return false
      }
      try {
        port.postMessage(text)
        return true
      } catch {
        // The page went away: its line goes with it.
        if (live()) close(guestId)
        return false
      }
    }
    // Every call is answered: an answer too large to send becomes an error
    // for the same call, so a page never waits on a reply that will not come.
    const reply = (id, answer) => {
      if (!live()) return
      if (!send({ t: 'reply', id, ...answer })) send({ t: 'reply', id, error: TOO_LARGE })
    }
    const link = connect(
      pluginId,
      (name, data) => live() && send({ t: 'event', name, data }),
      () => end(PAGE_CLOSED.stale),
    )
    const line = { pluginId, port, link, send }
    lines.set(guestId, line)
    port.on('message', ({ data, ports }) => {
      if (!live()) return
      // A message that is not text, or is too large, costs the desk to read
      // whether or not it is answered: the first one closes the page.
      if ((ports?.length ?? 0) > 0 || typeof data !== 'string') return end(PAGE_CLOSED.notText)
      if (data.length > PAGE_MESSAGE_LIMIT) return end(PAGE_CLOSED.tooLarge)
      const at = now()
      if (at - second.start >= 1000) second = { start: at, count: 0 }
      second.count += 1
      if (second.count > PAGE_MESSAGES_PER_SECOND) return end(PAGE_CLOSED.flood)
      const message = readPageMessage(data)
      if (!message) return
      if (message.t === 'ready') {
        // Told once per line: a page cannot make the desk's window redraw by repeating itself.
        if (!ready) notify({ guestId, pluginId, state: 'ready' })
        ready = true
        return
      }
      if (inFlight >= PAGE_CALLS_IN_FLIGHT) {
        reply(message.id, { error: 'Its plugin is busy. Try again in a moment.' })
        return
      }
      inFlight += 1
      void Promise.resolve()
        .then(() => link.call(message.method, message.params))
        .then(
          result => reply(message.id, { result: result === undefined ? null : result }),
          error => reply(message.id, { error: error instanceof Error ? error.message : String(error) }),
        )
        .finally(() => { inFlight -= 1 })
    })
    port.on('close', () => { if (live()) close(guestId) })
    port.start()
    try {
      deliverPort(port2)
    } catch (error) {
      // Never handed over, so never a page: nothing of it is kept, and its
      // plugin's events are not counted as reaching it.
      if (live()) close(guestId)
      try { port2.close() } catch { /* already closed */ }
      logger?.warn?.('a screen could not be given its port', { plugin: pluginId, error: String(error) })
      return false
    }
    send({ t: 'desk', online: desk.online, tokens: desk.tokens })
    return true
  }

  /** The desk's state changed: every open page hears it. */
  const setDesk = (next) => {
    desk = { ...desk, ...next }
    for (const line of lines.values()) line.send({ t: 'desk', ...next })
  }

  return { open, close, setDesk, desk: () => desk, size: () => lines.size }
}
