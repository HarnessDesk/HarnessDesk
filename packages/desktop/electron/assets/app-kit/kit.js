/*
 * HarnessDesk app kit 1: the bridge to a plugin's own process.
 *
 *   <script src="/.harnessdesk/kit/1/kit.js"></script>
 *   const app = await HarnessDesk.connect()   // also tells the desk the page is ready
 *   const answer = await app.call('render', { cut: 'launch' })
 *   app.on('progress', data => …)             // from ctx.app.post('progress', data)
 *   app.onDesk(({ online }) => …)              // the desk's own state
 *
 * JSON only, both ways. The page reaches its own plugin process and nothing
 * else; the process acts with its own grants, checked at the point of use.
 */
(() => {
  'use strict'
  const TOKEN = /^--hd-[a-z0-9-]{1,64}$/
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
    const desk = { online: true }
    const send = (message) => port.postMessage(JSON.stringify(message))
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
        applyTokens(message.tokens)
        document.documentElement.toggleAttribute('data-hd-offline', !desk.online)
        for (const listener of deskListeners) listener({ ...desk })
      }
    }
    send({ t: 'ready' })
    return Object.freeze({
      /** Calls a method its plugin answers with `ctx.app.onMessage`; resolves to the answer. */
      call: (method, params) => new Promise((resolve, reject) => {
        const id = next++
        waiting.set(id, { resolve, reject })
        send({ t: 'call', id, method, params: params === undefined ? null : params })
      }),
      /** Hears an event its plugin sends with `ctx.app.post`. Returns a function that stops. */
      on: (name, listener) => {
        const set = listeners.get(name) ?? new Set()
        listeners.set(name, set)
        set.add(listener)
        return () => set.delete(listener)
      },
      /** Hears the desk's own state: `{ online }`. */
      onDesk: (listener) => {
        deskListeners.add(listener)
        return () => deskListeners.delete(listener)
      },
      get online() { return desk.online },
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
