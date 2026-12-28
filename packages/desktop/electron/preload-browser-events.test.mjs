import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const preload = readFileSync(new URL('./preload.cjs', import.meta.url), 'utf8')

const loadWindow = () => {
  const ipc = new EventEmitter()
  let bridge
  runInNewContext(preload, {
    process: { platform: 'darwin' },
    require: () => ({
      ipcRenderer: ipc,
      contextBridge: { exposeInMainWorld: (_name, exposed) => { bridge = exposed } },
    }),
  })
  return { ipc, bridge }
}

for (const [name, method, payload] of [
  ['browser-close', 'onBrowserClose', { profile: 'lane-a' }],
  ['shortcut', 'onShortcut', 'browser-zoom-in:11'],
  ['browser-open-tab', 'onBrowserOpenTab', { profile: 'lane-a', url: 'https://example.com/popup' }],
  ['browser-viewport', 'onBrowserViewport', { profile: 'lane-a', webContentsId: 11, request: 1 }],
]) {
  test(`${name} shares one listener across twelve subscribers and releases it per window`, () => {
    const channel = `harnessdesk:${name}`
    const first = loadWindow()
    const second = loadWindow()
    const firstCalls = []
    const secondCalls = []
    const subscribers = Array.from({ length: 12 }, (_, index) => first.bridge[method](
      (...args) => firstCalls.push([index, ...structuredClone(args)]),
    ))
    const stopSecond = second.bridge[method]((...args) => secondCalls.push(structuredClone(args)))

    const open = first.ipc.listenerCount(channel)
    first.ipc.emit(channel, {}, payload)
    assert.deepEqual(firstCalls, subscribers.map((_, index) => [index, payload]))
    assert.deepEqual(secondCalls, [])

    for (const stop of subscribers.slice(1)) stop()
    const oneLeft = first.ipc.listenerCount(channel)
    firstCalls.length = 0
    first.ipc.emit(channel, {}, payload)
    assert.deepEqual(firstCalls, [[0, payload]])

    subscribers[0]()
    const closed = first.ipc.listenerCount(channel)
    assert.deepEqual({ open, oneLeft, closed }, { open: 1, oneLeft: 1, closed: 0 })

    assert.equal(second.ipc.listenerCount(channel), 1)
    second.ipc.emit(channel, {}, payload)
    assert.deepEqual(secondCalls, [[payload]])
    assert.deepEqual(firstCalls, [[0, payload]])
    stopSecond()
    assert.equal(second.ipc.listenerCount(channel), 0)
  })
}
