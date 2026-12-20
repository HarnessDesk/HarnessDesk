/**
 * The one way out of a plugin's page: a message port to the desk, and from
 * the desk to that plugin's own process.
 *
 * The page sends JSON text and nothing else. What is not a string, not JSON,
 * too large, carries ports of its own, or is not one of the two shapes below
 * is dropped without an answer. The plugin a call reaches is the one whose
 * web view the port was handed to, decided here from the guest's session;
 * nothing in a message can name another.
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
 * Pages and their lines. `connect(pluginId, onEvent)` is the plugin host's
 * `connectApp`; `notify` tells the desk's own window about a page (ready).
 * One line per web view: a reload replaces it, and a closed view closes it.
 */
export const createAppBridge = ({ connect, notify = () => {}, makeChannel, logger }) => {
  const lines = new Map()
  let desk = { online: true, tokens: {} }

  const close = (guestId) => {
    const line = lines.get(guestId)
    if (!line) return
    lines.delete(guestId)
    line.link.close()
    try { line.port.close() } catch { /* already closed */ }
  }

  const open = ({ guestId, pluginId, deliverPort }) => {
    close(guestId)
    const { port1: port, port2 } = makeChannel()
    let inFlight = 0
    /** Sends a message; false when it was over the limit and was not sent. */
    const send = (message) => {
      const text = writePageMessage(message)
      if (text === null) {
        logger?.warn?.('a message for a screen was over the limit and was dropped', { plugin: pluginId })
        return false
      }
      try { port.postMessage(text) } catch { /* the page went away */ }
      return true
    }
    // Every call is answered: an answer too large to send becomes an error
    // for the same call, so a page never waits on a reply that will not come.
    const reply = (id, answer) => {
      if (!send({ t: 'reply', id, ...answer })) send({ t: 'reply', id, error: TOO_LARGE })
    }
    const link = connect(pluginId, (name, data) => send({ t: 'event', name, data }))
    const line = { pluginId, port, link, send }
    lines.set(guestId, line)
    port.on('message', ({ data, ports }) => {
      const message = readPageMessage(data, ports)
      if (!message) return
      if (message.t === 'ready') {
        notify({ guestId, pluginId, state: 'ready' })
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
    port.on('close', () => { if (lines.get(guestId) === line) close(guestId) })
    port.start()
    deliverPort(port2)
    send({ t: 'desk', online: desk.online, tokens: desk.tokens })
  }

  /** The desk's state changed: every open page hears it. */
  const setDesk = (next) => {
    desk = { ...desk, ...next }
    for (const line of lines.values()) line.send({ t: 'desk', ...next })
  }

  return { open, close, setDesk, desk: () => desk, size: () => lines.size }
}
