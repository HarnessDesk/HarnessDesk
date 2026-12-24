import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'

import { createAppBridge, gatePage, PAGE_ARGUMENT_LIMIT, PAGE_CALLS_IN_FLIGHT, PAGE_CLOSED, PAGE_MESSAGE_LIMIT, PAGE_MESSAGES_PER_SECOND, PAGE_TEXT_PER_SECOND, readPageMessage, writePageMessage } from './app-bridge.mjs'

/**
 * The page's one line out, held without Electron. The plugin a call reaches
 * is fixed when the port is handed over; nothing a page sends can change it.
 * The page's port is read by its plugin's gate (`gatePage`), run here in
 * this process; the desk reads only what the gate passed on.
 */

test('a page speaks JSON text in three shapes, and anything else is dropped', () => {
  assert.deepEqual(readPageMessage('{"t":"ready"}'), { t: 'ready' })
  assert.deepEqual(readPageMessage('{"t":"call","id":3,"method":"render","params":{"cut":"launch"}}'), { t: 'call', id: 3, method: 'render', params: { cut: 'launch' } })
  assert.deepEqual(readPageMessage('{"t":"call","id":0,"method":"ping"}'), { t: 'call', id: 0, method: 'ping', params: null })
  assert.deepEqual(readPageMessage('{"t":"run","id":4,"name":"publish","argument":"launch cut","owner":"other"}'), { t: 'run', id: 4, name: 'publish', argument: 'launch cut' }, 'and nothing it adds comes along')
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
    '{"t":"run","id":1,"name":"publish"}',
    '{"t":"run","id":1,"name":"/publish","argument":""}',
    '{"t":"run","id":1,"name":"publish now","argument":""}',
    '{"t":"run","id":-1,"name":"publish","argument":""}',
    '{"t":"run","id":1,"name":"publish","argument":{"to":"all"}}',
    `{"t":"run","id":1,"name":"publish","argument":"${'x'.repeat(PAGE_ARGUMENT_LIMIT + 1)}"}`,
    `{"t":"call","id":1,"method":"ping","params":"${'x'.repeat(PAGE_MESSAGE_LIMIT)}"}`,
  ]) assert.equal(readPageMessage(data), null, String(data).slice(0, 60))
  assert.equal(readPageMessage('{"t":"ready"}', [{}]), null, 'a message carrying ports is dropped')
  assert.equal(writePageMessage({ t: 'event', name: 'x', data: 'y'.repeat(PAGE_MESSAGE_LIMIT) }), null)
  assert.equal(writePageMessage({ t: 'event', name: 'x', data: 1n }), null)
})

/** Two linked ports, as `MessageChannelMain` gives: what one posts, the other hears; closing one closes both. */
const fakeChannel = () => {
  const make = () => Object.assign(new EventEmitter(), { sent: [], closed: false, start: () => {} })
  const port1 = make()
  const port2 = make()
  const link = (from, to) => {
    from.postMessage = (data, ports = []) => {
      if (from.closed) throw new Error('closed')
      from.sent.push(typeof data === 'string' && data.startsWith('{') ? JSON.parse(data) : data)
      if (!to.closed) to.emit('message', { data, ports })
    }
    from.close = () => {
      if (from.closed) return
      from.closed = true
      if (!to.closed) {
        to.closed = true
        to.emit('close')
      }
    }
  }
  link(port1, port2)
  link(port2, port1)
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
  const gates = []
  const unsettled = []
  const asked = []
  const withdrawn = []
  let presses = 0
  let slow = null
  let clock = 0
  const bridge = createAppBridge({
    refuse: (note) => refused.push(note),
    connect: (pluginId, onEvent, onClosed, ticket) => {
      if (ticket === 'stale') throw new Error('Its plugin was stopped or changed since the page opened.')
      sinks.set(pluginId, onEvent)
      enders.set(pluginId, onClosed)
      return {
        call: async (method, params, settled) => {
          calls.push({ pluginId, method, params })
          // Answered at once, its handler running on until let go.
          if (method === 'linger') {
            unsettled.push(settled)
            throw new Error('Its plugin did not answer within 30s, so the call was stopped.')
          }
          try {
            if (slow) await slow
            if (method === 'fail') throw new Error('It failed.')
            if (method === 'huge') return 'x'.repeat(PAGE_MESSAGE_LIMIT - 2)
            if (method === 'hugeFail') throw new Error('y'.repeat(PAGE_MESSAGE_LIMIT))
            return { pluginId, method }
          } finally {
            settled()
          }
        },
        close: () => closed.push(pluginId),
      }
    },
    // The gate, in this process: what `app-line.mjs` runs on its own.
    gate: (pluginId, page, desk, onLost) => {
      gatePage({ page, desk, now: () => clock })
      const held = { pluginId, page, desk, lost: onLost, released: false }
      gates.push(held)
      return () => { held.released = true }
    },
    notify: (note) => notes.push(note),
    ask: (question) => asked.push(question),
    withdraw: (question) => withdrawn.push(question),
    pressed: () => presses > 0 && presses-- > 0,
    makeChannel: () => { const channel = fakeChannel(); channels.push(channel); return channel },
  })
  const page = (guestId, pluginId, { deliverPort = null, ticket } = {}) => {
    let handed = null
    const opened = bridge.open({ guestId, pluginId, ticket, deliverPort: deliverPort ?? ((port) => { handed = port }) })
    // The page's channel, then the line's: the page's own port is the second of the first.
    const { port1: port, port2 } = channels.at(-2)
    const { port1: line } = channels.at(-1)
    return { port, port2, line, handed, opened, gate: gates.at(-1), say: (data, ports = []) => port.emit('message', { data, ports }) }
  }
  const tick = (ms) => { clock += ms }
  return { bridge, calls, sinks, enders, closed, notes, refused, page, tick, unsettled, asked, withdrawn, press: () => { presses += 1 }, hold: () => { let release; slow = new Promise(resolve => { release = resolve }); return () => { slow = null; release() } } }
}

const settle = () => new Promise(resolve => setImmediate(resolve))

test("a page's call reaches its own plugin, and that plugin's events reach its own page", async () => {
  const { bridge, calls, sinks, page } = rig()
  const studio = page(1, 'studio')
  const other = page(2, 'other')
  assert.equal(studio.handed, studio.port2, 'the page was handed its own end of its channel')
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
  const studio = page(1, 'studio', { deliverPort: () => { throw new Error('the guest is gone') } })
  assert.equal(studio.opened, false)
  assert.equal(bridge.size(), 0)
  assert.deepEqual(closed, ['studio'], 'its plugin host forgot it')
  assert.equal(studio.port.closed, true)
  assert.equal(studio.port2.closed, true)
  assert.equal(studio.line.closed, true)
  assert.equal(studio.gate.released, true, 'its place at the gate was given back')
  assert.equal(sinks.get('studio')('progress', 1), false)
  assert.deepEqual(refused, [])
})

test('a page whose plugin is no longer the one it was served for is closed as such, and nothing of it is kept', () => {
  const { page, bridge, refused, calls } = rig()
  const studio = page(1, 'studio', { ticket: 'stale' })
  assert.equal(studio.opened, false)
  assert.equal(bridge.size(), 0)
  assert.deepEqual(refused, [{ guestId: 1, pluginId: 'studio', cause: PAGE_CLOSED.stale }])
  assert.equal(studio.handed, null, 'it was never handed a port')
  assert.deepEqual(calls, [])
})

test('an event for a page that went away is not counted as reaching it', () => {
  const { page, sinks, bridge } = rig()
  const studio = page(1, 'studio')
  assert.equal(sinks.get('studio')('progress', 1), true)
  assert.deepEqual(studio.port.sent.at(-1), { t: 'event', name: 'progress', data: 1 })
  // The page let go of its port: the gate says so, and its line goes.
  studio.port2.close()
  assert.equal(sinks.get('studio')('progress', 2), false)
  assert.equal(bridge.size(), 0, 'its line went with it')
})

test("a page whose gate stopped is closed: nothing it sends can be read", () => {
  for (const stop of [(studio) => studio.gate.lost(), (studio) => studio.gate.desk.close()]) {
    const { page, refused, bridge, calls } = rig()
    const studio = page(1, 'studio')
    stop(studio)
    studio.say('{"t":"call","id":1,"method":"ping"}')
    assert.deepEqual(refused, [{ guestId: 1, pluginId: 'studio', cause: PAGE_CLOSED.lost }])
    assert.equal(bridge.size(), 0)
    assert.deepEqual(calls, [])
  }
})

test('the desk reads only what the gate passed on, within its limits', () => {
  const { page, refused, bridge } = rig()
  const studio = page(1, 'studio')
  // Something no gate sends: a message over the limit on the line itself.
  studio.gate.desk.postMessage('x'.repeat(PAGE_MESSAGE_LIMIT + 1))
  assert.deepEqual(refused, [{ guestId: 1, pluginId: 'studio', cause: PAGE_CLOSED.lost }])
  assert.equal(bridge.size(), 0)
})

test('more text in a second than a page may send closes it, under the message count; the same spread over seconds does not', async () => {
  const { calls, page, refused, tick, bridge } = rig()
  const large = JSON.stringify({ t: 'call', id: 1, method: 'ping', params: 'x'.repeat(PAGE_MESSAGE_LIMIT - 64) })
  const each = Math.floor(PAGE_TEXT_PER_SECOND / large.length)
  const steady = page(1, 'steady')
  for (let second = 0; second < 3; second += 1) {
    for (let n = 0; n < each; n += 1) steady.say(large)
    tick(1000)
  }
  await settle()
  assert.deepEqual(refused, [], 'three seconds at the limit is allowed')
  assert.equal(calls.length, each * 3)
  const burst = page(2, 'burst')
  for (let n = 0; n <= each; n += 1) burst.say(large)
  await settle()
  assert.deepEqual(refused, [{ guestId: 2, pluginId: 'burst', cause: PAGE_CLOSED.flood }])
  assert.equal(calls.filter(call => call.pluginId === 'burst').length, each, 'what came before the limit was passed on, and nothing after')
  assert.equal(bridge.size(), 1)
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
  bridge.setDesk({ scheme: 'dark' })
  assert.deepEqual(studio.port.sent.at(-1), { t: 'desk', scheme: 'dark' })
  assert.deepEqual(page(4, 'later').port.sent[0], { t: 'desk', online: false, tokens: {}, scheme: 'dark' })
})

test('a page asks to run a command only just after a press, once for each, and one at a time', () => {
  const { bridge, page, asked, press, calls } = rig()
  const studio = page(1, 'studio')
  const run = (id, name = 'publish', argument = 'launch') => studio.say(JSON.stringify({ t: 'run', id, name, argument }))
  run(1)
  assert.match(studio.port.sent.at(-1).error, /only just after you press something/)
  assert.deepEqual(asked, [])

  press()
  run(2)
  assert.deepEqual(asked, [{ guestId: 1, pluginId: 'studio', id: 1, name: 'publish', argument: 'launch' }])
  assert.equal(studio.port.sent.at(-1).id, 1, 'the page waits for the person')
  press()
  run(3)
  assert.match(studio.port.sent.at(-1).error, /last command is not over/)
  assert.equal(asked.length, 1)

  bridge.ran(1, 1, false)
  assert.deepEqual(studio.port.sent.at(-1), { t: 'reply', id: 2, result: false })
  run(4)
  assert.equal(asked.length, 2, 'the press made while it was asking is still one press')
  bridge.ran(1, 1, true)
  assert.equal(studio.port.sent.at(-1).id, 2, 'an answer to the question before is not one to this')
  bridge.ran(1, 2, true)
  assert.deepEqual(studio.port.sent.at(-1), { t: 'reply', id: 4, result: true })
  run(5)
  assert.match(studio.port.sent.at(-1).error, /only just after/, 'each press asks once')
  press()
  run(6)
  bridge.ran(1, 3, { error: 'The upload was refused.' })
  assert.deepEqual(studio.port.sent.at(-1), { t: 'reply', id: 6, error: 'The upload was refused.' })
  assert.deepEqual(calls, [], 'none of it reaches its plugin as a call')
})

test('a page that goes takes its question with it, and an answer that comes after reaches no page', () => {
  const { bridge, page, asked, withdrawn, press } = rig()
  const studio = page(1, 'studio')
  press()
  studio.say(JSON.stringify({ t: 'run', id: 1, name: 'publish', argument: '' }))
  bridge.close(1)
  assert.deepEqual(withdrawn, [{ guestId: 1, pluginId: 'studio', id: asked[0].id }])
  const again = page(1, 'studio')
  const before = again.port.sent.length
  bridge.ran(1, asked[0].id, true)
  assert.equal(again.port.sent.length, before)
  bridge.close(1)
  assert.equal(withdrawn.length, 1, 'a page with no question takes none back')
})

test("a call answered at its deadline keeps its place until its handler ends", async () => {
  const { calls, page, unsettled } = rig()
  const studio = page(1, 'studio')
  for (let id = 0; id < PAGE_CALLS_IN_FLIGHT; id += 1) studio.say(JSON.stringify({ t: 'call', id, method: 'linger' }))
  await settle()
  assert.equal(studio.port.sent.filter(message => message.t === 'reply' && /did not answer/.test(message.error)).length, PAGE_CALLS_IN_FLIGHT, 'every call was answered')
  // Their handlers run on, so a page cannot start more of them than its places.
  studio.say(JSON.stringify({ t: 'call', id: 100, method: 'ping' }))
  await settle()
  assert.equal(calls.length, PAGE_CALLS_IN_FLIGHT)
  assert.deepEqual(studio.port.sent.at(-1), { t: 'reply', id: 100, error: 'Its plugin is busy. Try again in a moment.' })
  unsettled[0]()
  unsettled[0]()
  studio.say(JSON.stringify({ t: 'call', id: 101, method: 'ping' }))
  studio.say(JSON.stringify({ t: 'call', id: 102, method: 'ping' }))
  await settle()
  assert.deepEqual(studio.port.sent.filter(message => message.id === 101), [{ t: 'reply', id: 101, result: { pluginId: 'studio', method: 'ping' } }], 'one handler ended, so one place came back')
  assert.deepEqual(studio.port.sent.filter(message => message.id === 102), [{ t: 'reply', id: 102, error: 'Its plugin is busy. Try again in a moment.' }], 'ending twice gives back one place')
  // Reloaded, the same web view's handlers still running still count: one place is free, and no more.
  const reloaded = page(1, 'studio')
  reloaded.say(JSON.stringify({ t: 'call', id: 1, method: 'linger' }))
  reloaded.say(JSON.stringify({ t: 'call', id: 2, method: 'ping' }))
  await settle()
  assert.deepEqual(reloaded.port.sent.filter(message => message.id === 2), [{ t: 'reply', id: 2, error: 'Its plugin is busy. Try again in a moment.' }])
  unsettled[1]()
  reloaded.say(JSON.stringify({ t: 'call', id: 3, method: 'ping' }))
  await settle()
  assert.deepEqual(reloaded.port.sent.at(-1), { t: 'reply', id: 3, result: { pluginId: 'studio', method: 'ping' } })
  // Another web view has places of its own.
  const another = page(2, 'studio')
  another.say(JSON.stringify({ t: 'call', id: 1, method: 'ping' }))
  await settle()
  assert.deepEqual(another.port.sent.at(-1), { t: 'reply', id: 1, result: { pluginId: 'studio', method: 'ping' } })
})

test("a page cannot speak for its gate", async () => {
  const { page, refused, bridge, calls } = rig()
  const studio = page(1, 'studio')
  for (const text of ['["end","stale"]', ' ["gone"]', '{"t":"end","cause":"stale"}', '{"t":"end","cause":"flood","t":"call","id":1,"method":"ping"}']) studio.say(text)
  await settle()
  assert.deepEqual(refused, [], 'nothing it sent closed it')
  assert.equal(bridge.size(), 1)
  assert.deepEqual(calls.map(call => call.method), ['ping'], 'the last, read as JSON reads it, is a call')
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
