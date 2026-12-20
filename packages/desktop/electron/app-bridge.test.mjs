import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'

import { createAppBridge, PAGE_CALLS_IN_FLIGHT, PAGE_MESSAGE_LIMIT, readPageMessage, writePageMessage } from './app-bridge.mjs'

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
  return { port1, port2: { handedOver: true } }
}

const rig = () => {
  const calls = []
  const sinks = new Map()
  const closed = []
  const notes = []
  const channels = []
  let slow = null
  const bridge = createAppBridge({
    connect: (pluginId, onEvent) => {
      sinks.set(pluginId, onEvent)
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
  const page = (guestId, pluginId) => {
    let handed = null
    bridge.open({ guestId, pluginId, deliverPort: (port) => { handed = port } })
    const port = channels.at(-1).port1
    return { port, handed, say: (data, ports = []) => port.emit('message', { data, ports }) }
  }
  return { bridge, calls, sinks, closed, notes, page, hold: () => { let release; slow = new Promise(resolve => { release = resolve }); return () => { slow = null; release() } } }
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

test('a message that is not JSON text gets no call and no answer', async () => {
  const { calls, page } = rig()
  const studio = page(1, 'studio')
  const before = studio.port.sent.length
  for (const data of ['{bad', { t: 'call', id: 1, method: 'ping' }, new ArrayBuffer(8), '{"t":"call","id":1,"method":"x y"}']) studio.say(data)
  studio.say('{"t":"call","id":1,"method":"ping"}', [{}])
  await settle()
  assert.deepEqual(calls, [])
  assert.equal(studio.port.sent.length, before)
})

test('ready is told to the desk; a reload or a closed page ends its line', async () => {
  const { bridge, closed, notes, page } = rig()
  const first = page(1, 'studio')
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
