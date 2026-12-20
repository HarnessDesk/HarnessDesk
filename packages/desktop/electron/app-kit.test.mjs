import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'

import { PAGE_MESSAGE_LIMIT, readPageMessage } from './app-bridge.mjs'

/**
 * The kit a page loads, run without Chromium: a call the desk would drop
 * unanswered is refused in the page instead, so nothing waits forever.
 */

const kit = await readFile(new URL('./assets/app-kit/kit.js', import.meta.url), 'utf8')

const page = async () => {
  const sent = []
  const port = { postMessage: (text) => sent.push(text), onmessage: null }
  const listeners = new Set()
  const window = {
    addEventListener: (type, listener) => { if (type === 'message') listeners.add(listener) },
    removeEventListener: (type, listener) => listeners.delete(listener),
    harnessdeskApp: { connect: () => { queueMicrotask(() => { for (const listener of [...listeners]) listener({ data: 'harnessdesk-app:port', ports: [port] }) }); return true } },
  }
  const document = { documentElement: { style: { setProperty: () => {} }, toggleAttribute: () => {} } }
  vm.runInNewContext(kit, { window, document, queueMicrotask, Object, Map, Set, JSON, Promise, Error })
  const app = await window.HarnessDesk.connect()
  return { app, sent, reply: (message) => port.onmessage({ data: JSON.stringify(message) }) }
}

test('a call the desk can read is sent, and its reply settles it', async () => {
  const { app, sent, reply } = await page()
  assert.deepEqual(JSON.parse(sent[0]), { t: 'ready' })
  const answer = app.call('render', { file: 'launch.json' })
  const call = readPageMessage(sent.at(-1))
  assert.deepEqual(call, { t: 'call', id: 1, method: 'render', params: { file: 'launch.json' } })
  reply({ t: 'reply', id: 1, result: { frames: 3 } })
  assert.deepEqual(await answer, { frames: 3 })
})

test('a call the desk would drop is refused in the page, and never sent', async () => {
  const { app, sent } = await page()
  const before = sent.length
  // Its parameters fit the limit as JSON, but the whole call does not.
  await assert.rejects(app.call('render', 'x'.repeat(PAGE_MESSAGE_LIMIT - 2)), /at most 1 MB/)
  await assert.rejects(app.call('../other'), /A method is a name/)
  await assert.rejects(app.call(42), /A method is a name/)
  await assert.rejects(app.call('render', { big: 1n }), /JSON only/)
  const cycle = {}
  cycle.self = cycle
  await assert.rejects(app.call('render', cycle), /JSON only/)
  assert.equal(sent.length, before)
})
