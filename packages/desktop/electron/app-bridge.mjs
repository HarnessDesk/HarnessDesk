/**
 * The one way out of a plugin's page: a message port to the desk, and from
 * the desk to that plugin's own process.
 *
 * The page's port is never read in the desk's main process. It is handed to
 * a gate (`gatePage`), which runs in a process of its own for each plugin
 * (`app-line.mjs`): whatever a page sends costs that process to read, and
 * not the desk. The gate checks every message before it goes on, and the
 * main process reads only what the gate passed, within the same limits.
 *
 * The page sends JSON text and nothing else. Text that is not JSON, or not
 * one of the three shapes below, is dropped without an answer. A message that
 * is not text, carries ports of its own or is over 1 MB, or more messages or
 * more text in a second than a page may send, closes the page at the first
 * one: the desk closes its port and its web view, and draws why in its
 * place. The plugin a call reaches is the one whose web view the port was
 * handed to, decided in the main process from the guest's session; nothing
 * in a message can name another.
 *
 *   page → desk   {"t":"ready"}                                the page is up
 *                 {"t":"call","id":1,"method":"render","params":{…}}
 *                 {"t":"run","id":2,"name":"publish","argument":"…"}   ask the person to run /publish
 *   desk → page   {"t":"reply","id":1,"result":…} | {"t":"reply","id":1,"error":"…"}
 *                 {"t":"event","name":"progress","data":…}     from ctx.app.post
 *                 {"t":"desk","online":false}                  the desk's own state
 *                 {"t":"desk","tokens":{"--hd-…":"…"}}          its look, lent
 *                 {"t":"desk","scheme":"dark"}                 drawn light or dark
 *
 * Between the gate and the main process, besides what the page sent, the
 * gate's own word, an array, which no message a page may send is:
 *
 *   gate → desk   ["end","flood"]                              close the page, and say why
 *                 ["gone"]                                     the page closed its port
 */

/** The largest message either way, as JSON text: the plugin side's limit too. */
export const PAGE_MESSAGE_LIMIT = 1024 * 1024
/** Calls a page may have under way at once; past that it is told the plugin is busy. */
export const PAGE_CALLS_IN_FLIGHT = 64
/** Messages a page may send in a second; one more closes it. */
export const PAGE_MESSAGES_PER_SECOND = 300
/** Text a page may send in a second, its messages together; more closes it. */
export const PAGE_TEXT_PER_SECOND = 4 * 1024 * 1024
/** How long after a press in a page, in milliseconds, the page may ask to run a command. */
export const PAGE_PRESS_MS = 5000

/**
 * Why the desk closed a page, as the desk's window draws it: the page sent
 * something other than text, too large a message, too much in a second, or
 * its plugin is no longer the one it was opened for; or the process that
 * reads its port stopped.
 */
export const PAGE_CLOSED = Object.freeze({ notText: 'not-text', tooLarge: 'too-large', flood: 'flood', stale: 'stale', lost: 'lost' })
const CAUSES = new Set(Object.values(PAGE_CLOSED))

const NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/
/** A command's name, as a manifest's `permissions.appCommands` spells it. */
const COMMAND = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/
/** The longest argument a page may ask to run a command with: the person is shown all of it. The host holds the same line. */
export const PAGE_ARGUMENT_LIMIT = 1000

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
  if (value.t === 'run' && Number.isSafeInteger(value.id) && value.id >= 0 && typeof value.name === 'string' && COMMAND.test(value.name)
    && typeof value.argument === 'string' && value.argument.length <= PAGE_ARGUMENT_LIMIT) {
    return { t: 'run', id: value.id, name: value.name, argument: value.argument }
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
 * Reads a page's port, in the process that holds it: the first message that
 * breaks the port's rules closes the page's port and tells the desk why;
 * what the page sent within them goes on as it came, and what the desk sends
 * goes to the page. Nothing here decides which plugin a call reaches.
 */
export const gatePage = ({ page, desk, now = Date.now }) => {
  let open = true
  let second = { start: now(), count: 0, text: 0 }
  const shut = (cause) => {
    if (!open) return
    open = false
    try { page.close() } catch { /* already closed */ }
    try { desk.postMessage(JSON.stringify(cause ? ['end', cause] : ['gone'])) } catch { /* the desk let go first */ }
  }
  page.on('message', ({ data, ports }) => {
    if (!open) return
    if ((ports?.length ?? 0) > 0 || typeof data !== 'string') return shut(PAGE_CLOSED.notText)
    if (data.length > PAGE_MESSAGE_LIMIT) return shut(PAGE_CLOSED.tooLarge)
    const at = now()
    if (at - second.start >= 1000) second = { start: at, count: 0, text: 0 }
    second.count += 1
    second.text += data.length
    if (second.count > PAGE_MESSAGES_PER_SECOND || second.text > PAGE_TEXT_PER_SECOND) return shut(PAGE_CLOSED.flood)
    if (!readPageMessage(data)) return
    try {
      desk.postMessage(data)
    } catch {
      // The desk let go of the line: the page has no one to speak to.
      open = false
      try { page.close() } catch { /* already closed */ }
    }
  })
  page.on('close', () => shut(null))
  desk.on('message', ({ data }) => {
    if (!open || typeof data !== 'string') return
    try { page.postMessage(data) } catch { shut(null) }
  })
  desk.on('close', () => {
    open = false
    try { page.close() } catch { /* already closed */ }
  })
  page.start()
  desk.start()
}

/**
 * What the gate passed on: a page's message, or the gate's own word about the
 * page; null for anything else. The gate's word is an array, and the gate
 * passes on only messages that read as objects, so a page cannot speak it.
 */
export const readGateMessage = (data) => {
  if (typeof data !== 'string' || data.length > PAGE_MESSAGE_LIMIT) return null
  if (data.startsWith('[')) {
    try {
      const [word, cause] = JSON.parse(data)
      if (word === 'gone') return { t: 'gone' }
      return word === 'end' && CAUSES.has(cause) ? { t: 'end', cause } : null
    } catch { return null }
  }
  return readPageMessage(data)
}

/**
 * Pages and their lines. `connect(pluginId, onEvent, onClosed, ticket)` is
 * the plugin host's `connectApp`; `gate(pluginId, page, desk, onLost)` hands
 * a page's port and the desk's end of its line to that plugin's gate, and
 * returns its release; `notify` tells the desk's own window about a page
 * (ready, once per line); `refuse` closes a page the desk will not keep
 * open, and draws why (`PAGE_CLOSED`). One line per web view: a reload
 * replaces it, and a closed view closes it.
 *
 * A call holds one of its web view's `PAGE_CALLS_IN_FLIGHT` places until
 * its plugin says the handler has ended, which may be after the page was
 * answered, or reloaded: a call stopped at its deadline whose handler runs
 * on still counts, so a page cannot start more by reloading.
 *
 * A page that asks to run a command is answered by a person, through the
 * window that draws it: `ask` puts the question there, and `ran` brings the
 * answer back. A page has one question at a time, and only while `pressed`
 * says the person just pressed something in it, once for each press, so a
 * page cannot keep asking someone who said no. `withdraw` takes back the
 * question of a page that is gone. Whether the command is one the page may
 * ask for is the host's to decide.
 */
export const createAppBridge = ({ connect, gate, notify = () => {}, refuse = () => {}, ask = () => {}, withdraw = () => {}, pressed = () => false, makeChannel, logger }) => {
  const lines = new Map()
  /** Calls whose handlers have not ended, by web view, across its lines. */
  const running = new Map()
  let desk = { online: true, tokens: {} }
  let questions = 0

  const close = (guestId) => {
    const line = lines.get(guestId)
    if (!line) return
    lines.delete(guestId)
    if (line.question) withdraw({ guestId, pluginId: line.pluginId, id: line.question.id })
    line.link?.close()
    try { line.desk.close() } catch { /* already closed */ }
    line.release?.()
  }

  /** Opens a page's line; false when it could not be, and nothing of it is kept. */
  const open = ({ guestId, pluginId, ticket, deliverPort }) => {
    close(guestId)
    const page = makeChannel()
    const { port1: own, port2: theirs } = makeChannel()
    const line = { pluginId, desk: own, link: null, release: null, send: () => false, ready: false, question: null, reply: () => {} }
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
      if (!live()) return false
      try {
        own.postMessage(text)
        return true
      } catch {
        // The page went away: its line goes with it.
        if (live()) close(guestId)
        return false
      }
    }
    line.send = send
    // Every call is answered: an answer too large to send becomes an error
    // for the same call, so a page never waits on a reply that will not come.
    const reply = (id, answer) => {
      if (!live()) return
      if (!send({ t: 'reply', id, ...answer })) send({ t: 'reply', id, error: TOO_LARGE })
    }
    line.reply = reply
    lines.set(guestId, line)
    const forget = () => {
      if (live()) close(guestId)
      for (const port of [page.port1, page.port2, theirs]) try { port.close() } catch { /* already closed */ }
    }
    try {
      line.link = connect(
        pluginId,
        (name, data) => live() && send({ t: 'event', name, data }),
        () => end(PAGE_CLOSED.stale),
        ticket,
      )
    } catch (error) {
      // Its plugin is not the one the page was opened for: it is closed as such.
      forget()
      logger?.warn?.('a screen could not be connected', { plugin: pluginId, error: String(error) })
      refuse({ guestId, pluginId, cause: PAGE_CLOSED.stale })
      return false
    }
    own.on('message', ({ data, ports }) => {
      if (!live()) return
      if ((ports?.length ?? 0) > 0) return end(PAGE_CLOSED.lost)
      const message = readGateMessage(data)
      if (!message) {
        // The gate passes only text within the limit; anything else means it is not the gate it was.
        if (typeof data !== 'string' || data.length > PAGE_MESSAGE_LIMIT) end(PAGE_CLOSED.lost)
        return
      }
      if (message.t === 'gone') return close(guestId)
      if (message.t === 'end') return end(message.cause)
      if (message.t === 'ready') {
        // Told once per line: a page cannot make the desk's window redraw by repeating itself.
        if (!line.ready) notify({ guestId, pluginId, state: 'ready' })
        line.ready = true
        return
      }
      if (message.t === 'run') {
        if (line.question) return reply(message.id, { error: 'This screen’s last command is not over yet.' })
        if (!pressed(guestId)) return reply(message.id, { error: 'A screen may ask to run a command only just after you press something in it.' })
        line.question = { id: ++questions, call: message.id }
        ask({ guestId, pluginId, id: line.question.id, name: message.name, argument: message.argument })
        return
      }
      const count = running.get(guestId) ?? 0
      if (count >= PAGE_CALLS_IN_FLIGHT) {
        reply(message.id, { error: 'Its plugin is busy. Try again in a moment.' })
        return
      }
      running.set(guestId, count + 1)
      let freed = false
      // Its place is given back when its plugin says the handler ended, not
      // when the page is answered.
      const settled = () => {
        if (freed) return
        freed = true
        const left = (running.get(guestId) ?? 1) - 1
        if (left > 0) running.set(guestId, left)
        else running.delete(guestId)
      }
      void Promise.resolve()
        .then(() => line.link.call(message.method, message.params, settled))
        .then(
          result => reply(message.id, { result: result === undefined ? null : result }),
          error => reply(message.id, { error: error instanceof Error ? error.message : String(error) }),
        )
    })
    // The gate stopped, or let go of the line, without a word: the page cannot be read, so it is closed.
    own.on('close', () => end(PAGE_CLOSED.lost))
    own.start()
    try {
      line.release = gate(pluginId, page.port1, theirs, () => end(PAGE_CLOSED.lost))
      deliverPort(page.port2)
    } catch (error) {
      // Never handed over, so never a page: nothing of it is kept, and its
      // plugin's events are not counted as reaching it.
      forget()
      logger?.warn?.('a screen could not be given its port', { plugin: pluginId, error: String(error) })
      return false
    }
    send({ t: 'desk', ...desk })
    return true
  }

  /**
   * How a page's question ended: `true` when its command ran, `false` when
   * the person said no or the question closed, or `{ error }` when it could
   * not be asked or its command failed. Only for the question that page still has.
   */
  const ran = (guestId, id, outcome) => {
    const line = lines.get(guestId)
    if (!line?.question || line.question.id !== id) return
    const { call } = line.question
    line.question = null
    line.reply(call, typeof outcome === 'boolean' ? { result: outcome } : { error: outcome.error })
  }

  /** The desk's state changed: every open page hears it. */
  const setDesk = (next) => {
    desk = { ...desk, ...next }
    for (const line of lines.values()) line.send({ t: 'desk', ...next })
  }

  /** Whether a web view's page has said it is ready on the line it holds now; a line that ended says nothing. */
  const isReady = (guestId) => lines.get(guestId)?.ready === true

  return { open, close, ran, setDesk, isReady, desk: () => desk, size: () => lines.size }
}
