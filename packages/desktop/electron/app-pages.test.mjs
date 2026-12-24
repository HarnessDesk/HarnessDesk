import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'

import { createAppPages, createGates } from './app-pages.mjs'

/** A stand-in for Electron's `utilityProcess`: each fork is a child that records what it was handed. */
const rig = ({ failPosts = 0 } = {}) => {
  const children = []
  let failing = failPosts
  const utilityProcess = {
    fork: () => {
      const child = Object.assign(new EventEmitter(), {
        lines: [],
        killed: false,
        postMessage(message, ports) {
          if (failing > 0) { failing -= 1; throw new Error('the process is gone') }
          child.lines.push({ message, ports })
        },
        kill() { child.killed = true; child.emit('exit', null) },
      })
      children.push(child)
      return child
    },
  }
  const gates = createGates({ utilityProcess, linePath: '/app-line.mjs', idleMs: 20 })
  return { gates, children }
}
const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms))

test("one process reads a plugin's pages, and goes a while after its last line is released", async () => {
  const { gates, children } = rig()
  const first = gates.gate('studio', 'page-1', 'desk-1', () => {})
  const second = gates.gate('studio', 'page-2', 'desk-2', () => {})
  gates.gate('other', 'page-3', 'desk-3', () => {})
  assert.equal(children.length, 2, 'one process for each plugin')
  assert.deepEqual(children[0].lines.map(line => line.ports), [['page-1', 'desk-1'], ['page-2', 'desk-2']])
  first()
  first()
  await wait(40)
  assert.equal(children[0].killed, false, 'a line is still held')
  second()
  await wait(40)
  assert.equal(children[0].killed, true)
  assert.equal(children[1].killed, false, "another plugin's is untouched")
})

test('a line that could not be handed over holds nothing: the process still goes, and its loss is not reported for it', async () => {
  const { gates, children } = rig({ failPosts: 1 })
  const lost = []
  assert.throws(() => gates.gate('studio', 'page-1', 'desk-1', () => lost.push('failed')), /the process is gone/)
  await wait(40)
  assert.equal(children[0].killed, true, 'with no line held, it went after its idle time')
  assert.equal(gates.size(), 0)
  assert.deepEqual(lost, [])

  // A line held beside one that failed keeps it, and only that line hears its loss.
  const { gates: again, children: started } = rig()
  const kept = again.gate('studio', 'page-1', 'desk-1', () => lost.push('kept'))
  started[0].postMessage = () => { throw new Error('the process is gone') }
  assert.throws(() => again.gate('studio', 'page-2', 'desk-2', () => lost.push('failed')))
  await wait(40)
  assert.equal(started[0].killed, false, 'the held line keeps it')
  started[0].emit('exit', 1)
  assert.deepEqual(lost, ['kept'])
  kept()
  assert.equal(again.size(), 0)
})

test("a process that stops tells every line it held, and the next page starts another", () => {
  const { gates, children } = rig()
  const lost = []
  gates.gate('studio', 'page-1', 'desk-1', () => lost.push(1))
  const second = gates.gate('studio', 'page-2', 'desk-2', () => lost.push(2))
  second()
  children[0].emit('exit', 1)
  assert.deepEqual(lost, [1], 'only the line still held')
  gates.gate('studio', 'page-3', 'desk-3', () => {})
  assert.equal(children.length, 2)
})

/** An end of a message channel that records what is sent on it. */
const port = () => Object.assign(new EventEmitter(), { postMessage() {}, close() {}, start() {} })

/** The pages host over stand-ins: one window, and a page it can attach, connect and speak from. */
const pages = ({ now } = {}) => {
  const handles = new Map()
  const listens = new Map()
  const desks = []
  const ses = {}
  const window = { id: 1, sent: [], getType: () => 'window', isDestroyed: () => false, send(_channel, message) { window.sent.push(message) } }
  const host = createAppPages({
    session: { fromPartition: () => ses },
    ipcMain: { handle: (channel, run) => handles.set(channel, run), on: (channel, run) => listens.set(channel, run) },
    MessageChannelMain: class { constructor() { this.port1 = port(); this.port2 = port(); desks.push(this.port1) } },
    utilityProcess: { fork: () => Object.assign(new EventEmitter(), { postMessage() {}, kill() {} }) },
    extensions: () => ({ appPage: async () => ({ ok: true, ticket: 1 }), connectApp: () => ({ call: async () => null, close() {} }) }),
    closeWaitMs: 5,
    ...(now ? { now } : {}),
  })
  const attach = async (id = 7) => {
    await handles.get('harnessdesk:app-prepare')({ sender: window }, 'studio')
    const guest = Object.assign(new EventEmitter(), {
      id, session: ses, hostWebContents: window, gone: false, getType: () => 'webview', setWindowOpenHandler() {},
      isDestroyed: () => guest.gone, close() {}, forcefullyCrashRenderer() {}, postMessage() {},
    })
    assert.equal(host.adopt(guest), true)
    const connect = async () => {
      listens.get('harnessdesk-app:hello')({ sender: guest, senderFrame: { parent: null, url: 'harnessdesk-app://studio/index.html' } })
      await wait(0)
      // Each line makes two channels; the second is the desk's end of it.
      return desks.at(-1)
    }
    return { guest, connect, say: (line, message) => line.emit('message', { data: JSON.stringify(message) }) }
  }
  const ask = (id, sender = window) => handles.get('harnessdesk:app-state')({ sender }, id)
  const ran = (answered, sender = window) => listens.get('harnessdesk:app-ran')({ sender }, answered)
  const desk = (state, sender = window) => listens.get('harnessdesk:app-desk')({ sender }, state)
  return { attach, ask, ran, desk, host, window }
}

test('a page may ask to run a command just after a press in it, and the window that draws it answers', async () => {
  let clock = 1000
  const { attach, ran, window } = pages({ now: () => clock })
  const page = await attach()
  const line = await page.connect()
  const replies = []
  line.postMessage = text => replies.push(JSON.parse(text))
  const run = id => page.say(line, { t: 'run', id, name: 'publish', argument: 'launch' })
  const asked = () => window.sent.filter(message => message.state === 'run')
  const press = (...types) => { for (const type of types) page.guest.emit('input-event', {}, { type }) }

  run(1)
  press('mouseMove', 'mouseWheel', 'mouseEnter', 'pointerMove')
  run(2)
  assert.deepEqual(asked(), [], 'moving over a page is not pressing it')
  assert.equal(replies.length, 2)

  press('mouseDown', 'mouseUp')
  run(3)
  assert.deepEqual(asked(), [{ guestId: 7, pluginId: 'studio', id: 1, name: 'publish', argument: 'launch', state: 'run' }])
  ran({ guestId: 7, id: 1, outcome: true }, { id: 2, getType: () => 'window' })
  ran({ guestId: 7, id: 1, outcome: true }, page.guest)
  assert.equal(replies.length, 2, 'no other window, and no page, answers for the one that draws it')
  ran({ guestId: 7, id: 1, outcome: false })
  assert.deepEqual(replies.at(-1), { t: 'reply', id: 3, result: false })

  // Asked while the mouse was down: letting go of it is the same press.
  press('mouseDown')
  run(4)
  ran({ guestId: 7, id: 2, outcome: false })
  press('mouseUp')
  run(5)
  assert.match(replies.at(-1).error, /only just after/)

  // A key held down is one press, and a press is soon an old one.
  page.guest.emit('input-event', {}, { type: 'rawKeyDown' })
  run(6)
  ran({ guestId: 7, id: 3, outcome: { error: 'The upload was refused.' } })
  assert.deepEqual(replies.at(-1), { t: 'reply', id: 6, error: 'The upload was refused.' })
  page.guest.emit('input-event', {}, { type: 'rawKeyDown', isAutoRepeat: true })
  run(7)
  assert.match(replies.at(-1).error, /only just after/)
  press('mouseDown', 'mouseUp')
  clock += 5001
  run(8)
  assert.match(replies.at(-1).error, /only just after/)
  assert.equal(asked().length, 3)
})

test('a press in a page is gone when it loads again, and so is its question', async () => {
  const { attach, window } = pages()
  const page = await attach()
  page.guest.emit('input-event', {}, { type: 'mouseDown' })
  page.say(await page.connect(), { t: 'run', id: 1, name: 'publish', argument: '' })
  page.guest.emit('input-event', {}, { type: 'mouseDown' })
  page.guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  assert.deepEqual(window.sent.at(-1), { guestId: 7, pluginId: 'studio', id: 1, state: 'run-withdrawn' })
  page.say(await page.connect(), { t: 'run', id: 1, name: 'publish', argument: '' })
  assert.equal(window.sent.filter(message => message.state === 'run').length, 1)
})

test('only the desk says whether it is light or dark, in one of the two words', async () => {
  const { attach, desk, host } = pages()
  const page = await attach()
  desk({ scheme: 'dark' })
  assert.equal(host.bridge.desk().scheme, 'dark')
  desk({ scheme: 'sepia' })
  desk({ scheme: 'light' }, page.guest)
  assert.equal(host.bridge.desk().scheme, 'dark')
})

test('a window that missed a page saying it is ready is told when it asks', async () => {
  const { attach, ask } = pages()
  const page = await attach()
  assert.equal(await ask(7), null, 'attached, and not yet ready')
  page.say(await page.connect(), { t: 'ready' })
  assert.deepEqual(await ask(7), { guestId: 7, pluginId: 'studio', state: 'ready' })
  assert.equal(await ask(99), null)
  assert.equal(await ask(7, { id: 2, getType: () => 'window' }), null, 'no other window hears of it')
})

test('a page that was loaded again, crashed, closed or removed is never answered as ready', async () => {
  const { attach, ask } = pages()
  const page = await attach()
  page.say(await page.connect(), { t: 'ready' })
  assert.equal((await ask(7)).state, 'ready')
  page.guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  assert.equal(await ask(7), null, 'loading again')
  const second = await page.connect()
  assert.equal(await ask(7), null, 'the new document has said nothing')
  page.say(second, { t: 'ready' })
  page.guest.emit('render-process-gone')
  assert.deepEqual(await ask(7), { guestId: 7, pluginId: 'studio', state: 'page-gone' })
  page.guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  page.say(await page.connect(), { t: 'ready' })
  const third = await page.connect()
  page.say(third, { t: 'ready' })
  third.emit('message', { data: JSON.stringify(['end', 'flood']) })
  const closed = { guestId: 7, pluginId: 'studio', state: 'closed', cause: 'flood' }
  assert.deepEqual(await ask(7), closed)
  page.guest.gone = true
  page.guest.emit('destroyed')
  assert.deepEqual(await ask(7), closed, 'a window that asks late still learns why')

  const other = await attach(8)
  other.say(await other.connect(), { t: 'ready' })
  other.guest.gone = true
  other.guest.emit('destroyed')
  assert.equal(await ask(8), null)
})
