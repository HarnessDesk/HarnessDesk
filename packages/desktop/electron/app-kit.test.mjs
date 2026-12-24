import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'

import { PAGE_ARGUMENT_LIMIT, PAGE_MESSAGE_LIMIT, readPageMessage } from './app-bridge.mjs'
import { APP_ARTIFACT_PATH } from './app-sandbox.mjs'

/**
 * The kit a page loads, run without Chromium: a call the desk would drop
 * unanswered is refused in the page instead, so nothing waits forever.
 */

const kit = await readFile(new URL('./assets/app-kit/kit.js', import.meta.url), 'utf8')

const page = async () => {
  const sent = []
  const closing = new Set()
  const port = {
    postMessage: (text) => sent.push(text), onmessage: null,
    addEventListener: (type, listener) => { if (type === 'close') closing.add(listener) },
  }
  const listeners = new Set()
  const window = {
    addEventListener: (type, listener) => { if (type === 'message') listeners.add(listener) },
    removeEventListener: (type, listener) => listeners.delete(listener),
    harnessdeskApp: { connect: () => { queueMicrotask(() => { for (const listener of [...listeners]) listener({ data: 'harnessdesk-app:port', ports: [port] }) }); return true } },
  }
  const look = { style: {}, attributes: {} }
  const document = { documentElement: {
    style: { setProperty: (name, value) => { look.style[name] = value } },
    toggleAttribute: () => {},
    setAttribute: (name, value) => { look.attributes[name] = value },
  } }
  vm.runInNewContext(kit, { window, document, queueMicrotask, Object, Map, Set, JSON, Promise, Error })
  const app = await window.HarnessDesk.connect()
  return { app, sent, look, reply: (message) => port.onmessage({ data: JSON.stringify(message) }), close: () => { for (const listener of closing) listener({}) } }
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

test('what a page still waits for when its line closes is refused, and so is what it asks after', async () => {
  const { app, sent, reply, close } = await page()
  const answered = app.call('render')
  const call = app.call('render')
  const run = app.run('publish')
  reply({ t: 'reply', id: 1, result: 'done' })
  close()
  assert.equal(await answered, 'done')
  await assert.rejects(call, /This screen was closed before its answer came\./)
  // Not `false`, which says the command did not run: one already allowed runs on, and the page cannot know.
  await assert.rejects(run, /This screen was closed before its answer came\./)
  const before = sent.length
  await assert.rejects(app.call('render'), /This screen is closed\./)
  await assert.rejects(app.run('publish'), /This screen is closed\./)
  assert.equal(sent.length, before)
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

test('app.run asks in words the desk reads, and hears whether it ran', async () => {
  const { app, sent, reply } = await page()
  const ran = app.run('publish', 'launch cut')
  assert.deepEqual(readPageMessage(sent.at(-1)), { t: 'run', id: 1, name: 'publish', argument: 'launch cut' })
  reply({ t: 'reply', id: 1, result: true })
  assert.equal(await ran, true)
  const declined = app.run('publish')
  assert.deepEqual(readPageMessage(sent.at(-1)), { t: 'run', id: 2, name: 'publish', argument: '' })
  reply({ t: 'reply', id: 2, result: false })
  assert.equal(await declined, false)
  const refused = app.run('erase')
  reply({ t: 'reply', id: 3, error: 'Permission denied: appCommands' })
  await assert.rejects(refused, /Permission denied/)

  const before = sent.length
  await assert.rejects(app.run('/publish'), /without its slash/)
  await assert.rejects(app.run('publish', { to: 'all' }), /at most 1000 characters/)
  await assert.rejects(app.run('publish', 'x'.repeat(PAGE_ARGUMENT_LIMIT + 1)), /at most 1000 characters/)
  assert.equal(sent.length, before)
})

test("an artifact's address is on the page's own origin, and only a reference has one", async () => {
  const { app } = await page()
  assert.equal(app.artifact('artifact:abc_123-X'), `${APP_ARTIFACT_PATH}abc_123-X`)
  for (const wrong of ['abc_123-X', 'artifact:', 'artifact:../../index.html', 'artifact:abc 123', 'artifact:abc123?x=1', null, 7]) {
    assert.throws(() => app.artifact(wrong), /named by its reference/, String(wrong))
  }
})

test('a page hears whether the desk is light or dark, and wears it', async () => {
  const { app, reply, look } = await page()
  assert.equal(app.scheme, 'light')
  const heard = []
  app.onDesk(desk => heard.push({ ...desk }))
  reply({ t: 'desk', online: true, tokens: {}, scheme: 'dark' })
  assert.deepEqual(heard, [{ online: true, scheme: 'dark' }])
  assert.equal(app.scheme, 'dark')
  assert.deepEqual([look.attributes['data-hd-scheme'], look.style['color-scheme']], ['dark', 'dark'])
  reply({ t: 'desk', online: false })
  reply({ t: 'desk', scheme: 'sepia' })
  assert.equal(app.scheme, 'dark', 'what does not say, or is neither, changes nothing')
  reply({ t: 'desk', scheme: 'light' })
  assert.deepEqual([app.scheme, look.attributes['data-hd-scheme']], ['light', 'light'])
})
