import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { createBrowserOpener } from './open-in-browser.mjs'

const url = 'https://app.harnessdesk.app/link#code=ABCD-EFGH'

/** A scripted `spawn`: each call returns a child the test ends by hand, and records what was started. */
const fakeSpawn = () => {
  const calls = []
  const spawn = (command, args, options) => {
    const child = Object.assign(new EventEmitter(), { unrefed: false, unref() { this.unrefed = true } })
    calls.push({ command, args, options, child })
    return child
  }
  return { spawn, calls }
}
/** Timers the test runs by hand. */
const fakeTimers = () => {
  const due = []
  return { due, setTimer: fn => { due.push(fn); return fn }, clearTimer: fn => { const at = due.indexOf(fn); if (at >= 0) due.splice(at, 1) } }
}

test('macOS and Windows open the page with the system call, and its failure is the opener’s', async () => {
  for (const platform of ['darwin', 'win32']) {
    const opened = []
    const open = createBrowserOpener({ platform, openExternal: async page => { opened.push(page) }, spawn: () => assert.fail('no xdg-open') })
    await open(url)
    assert.deepEqual(opened, [url])
    const failing = createBrowserOpener({ platform, openExternal: async () => { throw new Error('no handler') } })
    await assert.rejects(failing(url), /no handler/)
  }
})

test('Linux runs xdg-open on the page alone, apart from the desk, and counts a clean exit as opened', async () => {
  const { spawn, calls } = fakeSpawn()
  const timers = fakeTimers()
  const open = createBrowserOpener({ platform: 'linux', openExternal: () => assert.fail('Electron cannot tell'), spawn, ...timers })
  const opening = open(url)
  assert.deepEqual(calls.map(({ command, args, options }) => ({ command, args, options })), [{ command: 'xdg-open', args: [url], options: { stdio: 'ignore', detached: true } }])
  calls[0].child.emit('exit', 0, null)
  await opening
  assert.equal(timers.due.length, 0)
})

test('Linux fails when no browser opened: xdg-open missing, exiting non-zero, or stopped', async () => {
  for (const end of [child => child.emit('error', Object.assign(new Error('spawn xdg-open ENOENT'), { code: 'ENOENT' })), child => child.emit('exit', 3, null), child => child.emit('exit', null, 'SIGTERM')]) {
    const { spawn, calls } = fakeSpawn()
    const timers = fakeTimers()
    const opening = createBrowserOpener({ platform: 'linux', openExternal: () => assert.fail('unused'), spawn, ...timers })(url)
    end(calls[0].child)
    await assert.rejects(opening, /xdg-open/)
    assert.equal(timers.due.length, 0)
  }
  const thrown = createBrowserOpener({ platform: 'linux', openExternal: () => assert.fail('unused'), spawn: () => { throw new Error('spawn refused') } })
  await assert.rejects(thrown(url), /spawn refused/)
})

test('Linux counts an xdg-open still running after a few seconds as opened, and lets it run on its own', async () => {
  const { spawn, calls } = fakeSpawn()
  const timers = fakeTimers()
  const opening = createBrowserOpener({ platform: 'linux', openExternal: () => assert.fail('unused'), spawn, ...timers })(url)
  timers.due.shift()()
  await opening
  assert.equal(calls[0].child.unrefed, true)
  // A late exit, even a failing one, changes nothing once the page counted as opened.
  calls[0].child.emit('exit', 1, null)
})
