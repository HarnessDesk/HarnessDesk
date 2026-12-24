/*
 * HarnessDesk app kit 1: the bridge to a plugin's own process.
 *
 *   <script src="/.harnessdesk/kit/1/kit.js"></script>
 *   const app = await HarnessDesk.connect()   // also tells the desk the page is ready
 *   const answer = await app.call('render', { cut: 'launch' })
 *   app.on('progress', data => …)             // from ctx.app.post('progress', data)
 *   app.onDesk(({ online, scheme }) => …)      // the desk's own state: 'light' or 'dark'
 *   picture.src = app.artifact(reference)      // one of its plugin's own artifacts
 *   const ran = await app.run('publish', 'launch')   // asks the person; true if it ran
 *
 * JSON only, both ways. The page reaches its own plugin process and nothing
 * else; the process acts with its own grants, checked at the point of use.
 */
(() => {
  'use strict'
  const TOKEN = /^--hd-[a-z0-9-]{1,64}$/
  // What the desk reads from a page: anything else it drops unanswered, so a
  // call that could not be read is refused here rather than left waiting.
  const LIMIT = 1024 * 1024
  const METHOD = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/
  const COMMAND = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/
  const ARGUMENT_LIMIT = 1000
  const ARTIFACT = /^artifact:([A-Za-z0-9_-]{6,64})$/
  const applyTokens = (tokens) => {
    if (!tokens || typeof tokens !== 'object') return
    for (const [name, value] of Object.entries(tokens)) {
      if (TOKEN.test(name) && typeof value === 'string') document.documentElement.style.setProperty(name, value)
    }
  }

  const open = (port) => {
    let next = 1
    const waiting = new Map()
    const listeners = new Map()
    const deskListeners = new Set()
    const desk = { online: true, scheme: window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light' }
    const send = (message) => port.postMessage(JSON.stringify(message))
    // The desk let go of the page: nothing it still waits for will be answered. A command it asked for may have been
    // allowed already and run on, so that is an error too rather than the `false` of one that did not run.
    let closed = false
    port.addEventListener('close', () => {
      closed = true
      const left = [...waiting.values()]
      waiting.clear()
      for (const call of left) call.reject(new Error('This screen was closed before its answer came.'))
    })
    const CLOSED = 'This screen is closed.'
    port.onmessage = ({ data }) => {
      let message
      try { message = JSON.parse(data) } catch { return }
      if (!message || typeof message !== 'object') return
      if (message.t === 'reply') {
        const call = waiting.get(message.id)
        if (!call) return
        waiting.delete(message.id)
        if (typeof message.error === 'string') call.reject(new Error(message.error))
        else call.resolve(message.result)
      } else if (message.t === 'event') {
        for (const listener of listeners.get(message.name) ?? []) listener(message.data)
      } else if (message.t === 'desk') {
        if (typeof message.online === 'boolean') desk.online = message.online
        if (message.scheme === 'light' || message.scheme === 'dark') desk.scheme = message.scheme
        applyTokens(message.tokens)
        document.documentElement.setAttribute('data-hd-scheme', desk.scheme)
        document.documentElement.style.setProperty('color-scheme', desk.scheme)
        document.documentElement.toggleAttribute('data-hd-offline', !desk.online)
        for (const listener of deskListeners) listener({ ...desk })
      }
    }
    send({ t: 'ready' })
    return Object.freeze({
      /** Calls a method its plugin answers with `ctx.app.onMessage`; resolves to the answer. */
      call: (method, params) => new Promise((resolve, reject) => {
        if (typeof method !== 'string' || !METHOD.test(method)) {
          reject(new Error('A method is a name of letters, digits and _ . : - that starts with a letter, at most 64 long.'))
          return
        }
        if (closed) {
          reject(new Error(CLOSED))
          return
        }
        const id = next++
        let text
        try { text = JSON.stringify({ t: 'call', id, method, params: params === undefined ? null : params }) } catch { text = undefined }
        if (typeof text !== 'string') {
          reject(new Error('A call carries JSON only, and these parameters are not.'))
          return
        }
        if (text.length > LIMIT) {
          reject(new Error('A call is at most 1 MB as JSON, and this one is larger, so it was not sent.'))
          return
        }
        waiting.set(id, { resolve, reject })
        port.postMessage(text)
      }),
      /** Hears an event its plugin sends with `ctx.app.post`. Returns a function that stops. */
      on: (name, listener) => {
        const set = listeners.get(name) ?? new Set()
        listeners.set(name, set)
        set.add(listener)
        return () => set.delete(listener)
      },
      /**
       * Asks the person to run one of its plugin's commands, named in
       * `permissions.appCommands`: the desk asks over the page, with the
       * command and the whole argument. Resolves to true when it ran and
       * false when it did not; rejects when it could not be asked, or failed.
       * Call it from a press: the desk asks only just after one.
       */
      run: (name, argument = '') => new Promise((resolve, reject) => {
        if (typeof name !== 'string' || !COMMAND.test(name)) {
          reject(new Error('Name a command without its slash.'))
          return
        }
        if (typeof argument !== 'string' || argument.length > ARGUMENT_LIMIT) {
          reject(new Error(`A command’s argument is text of at most ${ARGUMENT_LIMIT} characters, so the person can read it all.`))
          return
        }
        if (closed) {
          reject(new Error(CLOSED))
          return
        }
        const id = next++
        waiting.set(id, { resolve, reject })
        send({ t: 'run', id, name, argument })
      }),
      /** The address of one of its plugin's own artifacts, for an image, a video or `fetch`. */
      artifact: (reference) => {
        const id = ARTIFACT.exec(typeof reference === 'string' ? reference : '')?.[1]
        if (!id) throw new Error('An artifact is named by its reference, artifact:<id>.')
        return `/.harnessdesk/artifact/${id}`
      },
      /** Hears the desk's own state: `{ online, scheme }`, `scheme` being 'light' or 'dark'. */
      onDesk: (listener) => {
        deskListeners.add(listener)
        return () => deskListeners.delete(listener)
      },
      get online() { return desk.online },
      get scheme() { return desk.scheme },
    })
  }

  let connecting = null
  const connect = () => {
    connecting ??= new Promise((resolve, reject) => {
      const receive = (event) => {
        if (event.data !== 'harnessdesk-app:port' || event.ports?.length !== 1) return
        window.removeEventListener('message', receive)
        resolve(open(event.ports[0]))
      }
      window.addEventListener('message', receive)
      const bridge = window.harnessdeskApp
      if (!bridge || !bridge.connect()) {
        window.removeEventListener('message', receive)
        reject(new Error('This page is shown only inside HarnessDesk, and connects once.'))
      }
    })
    return connecting
  }

  window.HarnessDesk = Object.freeze({ kit: 1, connect })
})()
