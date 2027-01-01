import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { test } from 'node:test'

import { DeskWindows, WINDOW_GRACE_MS, WINDOW_UNHEARD_MS } from '../src/desk-windows.js'
import { Host } from '../src/host.js'
import { Logger } from '../src/log.js'
import { StateStore } from '../src/state.js'

/**
 * Whether a window is gone for good, which is when another may take up or
 * clear what it kept. A link that dropped is not that, and neither is a window
 * this desk has only not heard from yet.
 */

/** For a window that said goodbye, and, far longer, for one that never did. */
const GRACE = 40, UNHEARD = 400

/** A page of a window, connected. */
const connected = (windows: DeskWindows, window: string, page = `${window}-page`): AbortController & { readonly taken: boolean } => {
  const connection = new AbortController()
  const mine = windows.here(window, page, connection.signal)
  return Object.assign(connection, { taken: !mine })
}

test('a window that is connected, or only lost its link, is not gone however long ago', async () => {
  const windows = new DeskWindows(GRACE, UNHEARD)
  const one = connected(windows, 'one')
  connected(windows, 'two')
  assert.deepEqual(windows.gone('two', ['one']), [])
  one.abort()
  await wait(UNHEARD * 1.5)
  assert.deepEqual(windows.gone('two', ['one']), [])
})

test('a window that said goodbye and did not come back is gone after a moment, and one that reloaded is not', async () => {
  const windows = new DeskWindows(GRACE, UNHEARD)
  const one = connected(windows, 'one'), three = connected(windows, 'three')
  connected(windows, 'two')
  windows.leaving('one', 'one-page'); one.abort()
  windows.leaving('three', 'three-page'); three.abort()
  assert.deepEqual(windows.gone('two', ['one', 'three']), [], 'not the moment it says so')
  assert.equal(connected(windows, 'three', 'reloaded').taken, false)
  await wait(GRACE * 2)
  assert.deepEqual(windows.gone('two', ['one', 'three']), ['one'])
})

test('a window that never said goodbye gets far longer after the desk starts', async () => {
  const windows = new DeskWindows(GRACE, UNHEARD)
  connected(windows, 'new')
  await wait(GRACE * 3)
  assert.deepEqual(windows.gone('new', ['asleep']), [])
  await wait(UNHEARD)
  assert.deepEqual(windows.gone('new', ['asleep']), ['asleep'])
  // Minutes, on a desk of its own times: a tunnel to another computer retries every fifteen seconds.
  assert.ok(WINDOW_GRACE_MS <= 15_000 && WINDOW_UNHEARD_MS >= 5 * 60_000)
})

test('what a gone window kept goes to one window, the first to ask', async () => {
  const windows = new DeskWindows(GRACE, UNHEARD)
  const one = connected(windows, 'one'), two = connected(windows, 'two')
  connected(windows, 'three')
  windows.leaving('one', 'one-page'); one.abort()
  await wait(GRACE * 2)
  assert.deepEqual(windows.gone('two', ['one']), ['one'])
  assert.deepEqual(windows.gone('three', ['one']), [])
  assert.deepEqual(windows.gone('two', ['one']), ['one'])
  // Until that one is gone too.
  windows.leaving('two', 'two-page'); two.abort()
  assert.deepEqual(windows.gone('three', ['one']), [])
  await wait(GRACE * 2)
  assert.deepEqual(windows.gone('three', ['one']), ['one'])
})

test('a second living page with a name that is connected is told to take another', () => {
  const windows = new DeskWindows(GRACE, UNHEARD)
  const first = connected(windows, 'one', 'first')
  assert.equal(first.taken, false)
  assert.equal(connected(windows, 'one', 'copy').taken, true)
  // The page itself, back over a new link while the desk has not yet noticed the old one end.
  assert.equal(connected(windows, 'one', 'first').taken, false)
  // A goodbye of the copy's says nothing of the page that holds the name.
  windows.leaving('one', 'copy')
  assert.equal(connected(windows, 'one', 'copy').taken, true)
})

test('a name is free for the next page once its own has said goodbye or is not connected', () => {
  const windows = new DeskWindows(GRACE, UNHEARD)
  connected(windows, 'reloads', 'before')
  windows.leaving('reloads', 'before')
  assert.equal(connected(windows, 'reloads', 'after').taken, false, 'a reload, whose old link has not ended yet')
  connected(windows, 'closed', 'before').abort()
  assert.equal(connected(windows, 'closed', 'after').taken, false, 'a tab restored after it was closed')
})

test('the desk knows a window by the connection it spoke over', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'hd-desk-windows-'))
  const host = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'),
    libraryHome: join(home, 'library'), logger: new Logger('test', { level: 'error', console: false }) })
  t.after(async () => { await host.dispose(); await rm(home, { recursive: true, force: true }) })
  await host.start()
  const one = new AbortController(), two = new AbortController(), copy = new AbortController()
  assert.deepEqual(await host.call('app/window', { window: 'one', page: 'a' }, one.signal), { gone: [] })
  await host.call('app/window', { window: 'two', page: 'b' }, two.signal)
  assert.deepEqual(await host.call('app/window', { window: 'two', page: 'b', ask: ['one', 'never-heard'] }, two.signal), { gone: [] })
  assert.deepEqual(await host.call('app/window', { window: 'one', page: 'c' }, copy.signal), { gone: [], taken: true })
})
