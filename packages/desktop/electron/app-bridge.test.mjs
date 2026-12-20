import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'

import { createAppBridge, PAGE_CALLS_IN_FLIGHT, PAGE_CLOSED, PAGE_MESSAGE_LIMIT, PAGE_MESSAGES_PER_SECOND, readPageMessage, writePageMessage } from './app-bridge.mjs'

/**
 * The page's one line out, held without Electron. The plugin a call reaches
 * is fixed when the port is handed over; nothing a page sends can change it.
 */

test('a page speaks JSON text in two shapes, and anything else is dropped', () => {
  assert.deepEqual(readPageMessage('{"t":"ready"}'), { t: 'ready' })
  assert.deepEqual(readPageMessage('{"t":"call","id":3,"method":"render","params":{"cut":"launch"}}'), { t: 'call', id: 3, method: 'render', params: { cut: 'launch' } })
  assert.deepEqual(readPageMessage('{"t":"call","id":0,"method":"ping"}'), { t: 'call', id: 0, method: 'ping', params: null })
  for (const data of [
    { t: 'ready' },
    42,
    null,
    'not json',
    '[1,2]',
    '"ready"',
    '{"t":"call","id":"1","method":"ping"}',
    '{"t":"call","id":-1,"method":"ping"}',
    '{"t":"call","id":1.5,"method":"ping"}',
    '{"t":"call","id":1,"method":"../x"}',
    '{"t":"call","id":1,"method":""}',
    '{"t":"call","id":1}',
    '{"t":"reply","id":1,"result":1}',
    '{"t":"event","name":"x"}',
    `{"t":"call","id":1,"method":"ping","params":"${'x'.repeat(PAGE_MESSAGE_LIMIT)}"}`,
  ]) assert.equal(readPageMessage(data), null, String(data).slice(0, 60))
  assert.equal(readPageMessage('{"t":"ready"}', [{}]), null, 'a message carrying ports is dropped')
  assert.equal(writePageMessage({ t: 'event', name: 'x', data: 'y'.repeat(PAGE_MESSAGE_LIMIT) }), null)
  assert.equal(writePageMessage({ t: 'event', name: 'x', data: 1n }), null)
})

const fakeChannel = () => {
  const port1 = new EventEmitter()
  port1.sent = []
  port1.closed = false
  port1.postMessage = (text) => { if (port1.closed) throw new Error('closed'); port1.sent.push(JSON.parse(text)) }
  port1.start = () => {}
  port1.close = () => { port1.closed = true }
  const port2 = { handedOver: true }
  Object.defineProperty(port2, 'close', { value: () => { port2.closedUnsent = true }, enumerable: false })
  return { port1, port2 }
}

const rig = () => {
  const calls = []
  const sinks = new Map()
  const enders = new Map()
  const closed = []
  const notes = []
  const refused = []
  const channels = []
  let slow = null
  let clock = 0
  const bridge = createAppBridge({
    now: () => clock,
    refuse: (note) => refused.push(note),
    connect: (pluginId, onEvent, onClosed) => {
      sinks.set(pluginId, onEvent)
      enders.set(pluginId, onClosed)
      return {
        call: async (method, params) => {
          calls.push({ pluginId, method, params })
          if (slow) await slow
          if (method === 'fail') throw new Error('It failed.')
          if (method === 'huge') return 'x'.repeat(PAGE_MESSAGE_LIMIT - 2)
          if (method === 'hugeFail') throw new Error('y'.repeat(PAGE_MESSAGE_LIMIT))
          return { pluginId, method }
        },
        close: () => closed.push(pluginId),
      }
    },
    notify: (note) => notes.push(note),
    makeChannel: () => { const channel = fakeChannel(); channels.push(channel); return channel },
  })
  const page = (guestId, pluginId, deliverPort = null) => {
    let handed = null
    const opened = bridge.open({ guestId, pluginId, deliverPort: deliverPort ?? ((port) => { handed = port }) })
    const { port1: port, port2 } = channels.at(-1)
    return { port, port2, handed, opened, say: (data, ports = []) => port.emit('message', { data, ports }) }
  }
  const tick = (ms) => { clock += ms }
  return { bridge, calls, sinks, enders, closed, notes, refused, page, tick, hold: () => { let release; slow = new Promise(resolve => { release = resolve }); return () => { slow = null; release() } } }
}

const settle = () => new Promise(resolve => setImmediate(resolve))

test("a page's call reaches its own plugin, and that plugin's events reach its own page", async () => {
  const { bridge, calls, sinks, page } = rig()
  const studio = page(1, 'studio')
  const other = page(2, 'other')
  assert.deepEqual(studio.handed, { handedOver: true })
  assert.deepEqual(studio.port.sent[0], { t: 'desk', online: true, tokens: {} })

  studio.say(JSON.stringify({ t: 'call', id: 7, method: 'render', params: { plugin: 'other', to: 'other' } }))
  await settle()
  assert.deepEqual(calls, [{ pluginId: 'studio', method: 'render', params: { plugin: 'other', to: 'other' } }], 'nothing in a message names another plugin')
  assert.deepEqual(studio.port.sent.at(-1), { t: 'reply', id: 7, result: { pluginId: 'studio', method: 'render' } })
  assert.equal(other.port.sent.length, 1, 'the other page heard only its desk state')

  studio.say(JSON.stringify({ t: 'call', id: 8, method: 'fail' }))
  await settle()
  assert.deepEqual(studio.port.sent.at(-1), { t: 'reply', id: 8, error: 'It failed.' })

  sinks.get('other')('progress', { done: 0.5 })
  assert.deepEqual(other.port.sent.at(-1), { t: 'event', name: 'progress', data: { done: 0.5 } })
  assert.equal(studio.port.sent.filter(message => message.t === 'event').length, 0)
  assert.equal(bridge.size(), 2)
})

test('text that is not JSON, or not one of its shapes, gets no call and no answer', async () => {
  const { calls, page, refused, bridge } = rig()
  const studio = page(1, 'studio')
  const before = studio.port.sent.length
  for (const data of ['{bad', '{"t":"call","id":1,"method":"x y"}', '{"t":"reply","id":1,"result":1}']) studio.say(data)
  await settle()
  assert.deepEqual(calls, [])
  assert.equal(studio.port.sent.length, before)
  assert.deepEqual(refused, [], 'text the desk can read cheaply is dropped, not punished')
  assert.equal(bridge.size(), 1)
})

test('a message that is not text, or carries ports, closes its page at its first', async () => {
  for (const [data, ports] of [[{ t: 'call', id: 1, method: 'ping' }, []], [new ArrayBuffer(8), []], ['{"t":"call","id":1,"method":"ping"}', [{}]]]) {
    const { calls, page, refused, closed, bridge } = rig()
    const studio = page(1, 'studio')
    studio.say(data, ports)
    studio.say('{"t":"call","id":2,"method":"ping"}')
    await settle()
    assert.deepEqual(calls, [], 'nothing from it reached its plugin, then or after')
    assert.deepEqual(refused, [{ guestId: 1, pluginId: 'studio', cause: PAGE_CLOSED.notText }])
    assert.equal(studio.port.closed, true)
    assert.deepEqual(closed, ['studio'])
    assert.equal(bridge.size(), 0)
  }
})

test('a message over 1 MB closes its page at once, and nothing of it reaches its plugin', async () => {
  const { calls, page, refused, bridge, sinks } = rig()
  const studio = page(1, 'studio')
  studio.say(JSON.stringify({ t: 'call', id: 1, method: 'ping', params: 'x'.repeat(PAGE_MESSAGE_LIMIT) }))
  studio.say('{"t":"call","id":2,"method":"ping"}')
  await settle()
  assert.deepEqual(calls, [])
  assert.deepEqual(refused, [{ guestId: 1, pluginId: 'studio', cause: PAGE_CLOSED.tooLarge }])
  assert.equal(studio.port.closed, true)
  assert.equal(bridge.size(), 0)
  assert.equal(sinks.get('studio')('late', null), false, 'its plugin hears that a closed page was not sent the event')
})

test('a flood of messages closes its page; the same number spread over seconds does not', async () => {
  const { calls, page, refused, bridge, tick } = rig()
  const steady = page(1, 'steady')
  for (let second = 0; second < 3; second += 1) {
    for (let n = 0; n < PAGE_MESSAGES_PER_SECOND; n += 1) steady.say('{"t":"ready"}')
    tick(1000)
  }
  assert.deepEqual(refused, [], 'three seconds at the limit is allowed')
  const flood = page(2, 'flood')
  for (let n = 0; n <= PAGE_MESSAGES_PER_SECOND; n += 1) flood.say('{"t":"ready"}')
  flood.say('{"t":"call","id":1,"method":"ping"}')
  await settle()
  assert.deepEqual(refused, [{ guestId: 2, pluginId: 'flood', cause: PAGE_CLOSED.flood }])
  assert.equal(flood.port.closed, true)
  assert.deepEqual(calls, [])
  assert.equal(bridge.size(), 1, 'the steady page keeps its line')
})

test('a page its plugin host closes is closed, as no longer its plugin', () => {
  const { page, refused, enders, bridge } = rig()
  const studio = page(1, 'studio')
  enders.get('studio')('Its plugin was installed again.')
  assert.deepEqual(refused, [{ guestId: 1, pluginId: 'studio', cause: PAGE_CLOSED.stale }])
  assert.equal(studio.port.closed, true)
  assert.equal(bridge.size(), 0)
  enders.get('studio')('again')
  assert.equal(refused.length, 1, 'closed once')
})

test('a page whose port could not be handed over is not kept, and its events do not count it', () => {
  const { page, closed, bridge, sinks, refused } = rig()
  const studio = page(1, 'studio', () => { throw new Error('the guest is gone') })
  assert.equal(studio.opened, false)
  assert.equal(bridge.size(), 0)
  assert.deepEqual(closed, ['studio'], 'its plugin host forgot it')
  assert.equal(studio.port.closed, true)
  assert.equal(studio.port2.closedUnsent, true)
  assert.equal(sinks.get('studio')('progress', 1), false)
  assert.deepEqual(refused, [])
})

test('an event for a page that went away is not counted as reaching it', () => {
  const { page, sinks, bridge } = rig()
  const studio = page(1, 'studio')
  assert.equal(sinks.get('studio')('progress', 1), true)
  studio.port.closed = true
  assert.equal(sinks.get('studio')('progress', 2), false)
  assert.equal(bridge.size(), 0, 'its line went with it')
})

test('ready is told to the desk once per line; a reload or a closed page ends its line', async () => {
  const { bridge, closed, notes, page } = rig()
  const first = page(1, 'studio')
  first.say('{"t":"ready"}')
  first.say('{"t":"ready"}')
  assert.deepEqual(notes, [{ guestId: 1, pluginId: 'studio', state: 'ready' }])
  const second = page(1, 'studio')
  assert.deepEqual(closed, ['studio'], 'the same web view asking again replaces its line')
  assert.equal(first.port.closed, true)
  assert.equal(bridge.size(), 1)
  second.port.emit('close')
  assert.deepEqual(closed, ['studio', 'studio'])
  assert.equal(bridge.size(), 0)
  bridge.close(1)
  assert.equal(closed.length, 2, 'closing twice is one close')
})

test('the desk state reaches every open page', () => {
  const { bridge, page } = rig()
  const studio = page(1, 'studio')
  const other = page(2, 'other')
  bridge.setDesk({ online: false })
  assert.deepEqual(studio.port.sent.at(-1), { t: 'desk', online: false })
  assert.deepEqual(other.port.sent.at(-1), { t: 'desk', online: false })
  const late = page(3, 'late')
  assert.deepEqual(late.port.sent[0], { t: 'desk', online: false, tokens: {} })
})

test('a page cannot pile up calls without limit', async () => {
  const { calls, page, hold } = rig()
  const studio = page(1, 'studio')
  const release = hold()
  for (let id = 0; id <= PAGE_CALLS_IN_FLIGHT; id += 1) studio.say(JSON.stringify({ t: 'call', id, method: 'ping' }))
  await settle()
  assert.equal(calls.length, PAGE_CALLS_IN_FLIGHT)
  assert.deepEqual(studio.port.sent.at(-1), { t: 'reply', id: PAGE_CALLS_IN_FLIGHT, error: 'Its plugin is busy. Try again in a moment.' })
  release()
  await settle()
  await settle()
  assert.equal(studio.port.sent.filter(message => message.t === 'reply' && message.result).length, PAGE_CALLS_IN_FLIGHT)
})

test('an answer too large to send still answers its call, with an error', async () => {
  const { page } = rig()
  const studio = page(1, 'studio')
  studio.say(JSON.stringify({ t: 'call', id: 4, method: 'huge' }))
  studio.say(JSON.stringify({ t: 'call', id: 5, method: 'hugeFail' }))
  await settle()
  const replies = studio.port.sent.filter(message => message.t === 'reply')
  assert.deepEqual(replies.map(message => message.id).sort(), [4, 5])
  for (const message of replies) {
    assert.equal(message.result, undefined)
    assert.match(message.error, /more than 1 MB/)
  }
})
