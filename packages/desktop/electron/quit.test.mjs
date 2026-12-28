import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { createQuitController, finishingMenuTemplate, finishingSummary } from './keep-running.mjs'

const source = readFileSync(new URL('./main.mjs', import.meta.url), 'utf8')
const section = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)))
const trayWiring = section('const createTray =', '/**')
// The disposal every non-finishing quit ends in; when it runs is
// `createQuitController`'s decision, tested in keep-running.test.mjs.
const handler = `${section('const disposeDesk = async', "/** Counts the host's work")}
globalThis.dispose = (markStep = () => {}) => disposeDesk(markStep)`
const run = (sandbox, extra = '') => {
  sandbox.finisher = null
  sandbox.Menu = { buildFromTemplate: template => template }
  vm.runInNewContext(`${trayWiring}\n${handler}\n${extra}`, sandbox)
  return sandbox.dispose
}
const statusItem = destroy => ({ destroy, setTitle() {}, setToolTip() {}, setContextMenu() {} })
const shutdownOrder = ['machines', 'client door', 'server', 'host', 'extensions', 'log flush', 'tray', 'desk writer']

for (const failing of shutdownOrder) {
  test(`quit finishes without a rejected handler when ${failing} fails`, async () => {
    const calls = [], failures = []
    const step = name => () => {
      calls.push(name)
      if (name === failing) throw new Error(`${name} failed: unsaved history`)
    }
    const sandbox = {
      machines: { close: step('machines') },
      clientDoor: { close: step('client door') },
      running: { close: step('server') }, host: { dispose: step('host') },
      extensions: { dispose: step('extensions') }, tray: statusItem(step('tray')),
      logger: { flush: step('log flush'), error: (message, detail) => failures.push({ message, detail }) },
      deskWriter: { release: step('desk writer') },
      setTimeout, clearTimeout,
    }
    await assert.doesNotReject(() => run(sandbox)())
    const expected = failing === 'tray' ? shutdownOrder.toSpliced(-1, 0, 'log flush') : shutdownOrder
    assert.deepEqual(calls, expected)
    assert.equal(failures.length, 1)
    assert.match(failures[0].message, new RegExp(failing))
    assert.match(failures[0].detail.error, /failed: unsaved history/)
    assert.equal(sandbox.host, null)
    assert.equal(sandbox.running, null)
    assert.equal(sandbox.deskWriter, null)
  })
}

test('quit waits for host drain before disposing extensions and quitting', async () => {
  const calls = []
  let enteredHostDrain
  let releaseHostDrain
  const hostDrainEntered = new Promise(resolve => { enteredHostDrain = resolve })
  const hostDrain = new Promise(resolve => { releaseHostDrain = resolve })
  const sandbox = {
    machines: { close: () => calls.push('machines') },
    clientDoor: { close: () => calls.push('client door') },
    running: { close: () => calls.push('server') },
    host: { dispose: () => { calls.push('host'); enteredHostDrain(); return hostDrain } },
    extensions: { dispose: () => calls.push('extensions') },
    tray: statusItem(() => calls.push('tray')),
    logger: { flush: () => calls.push('log flush') },
    deskWriter: { release: () => calls.push('desk writer') },
  }
  const quitting = run(sandbox)()
  await hostDrainEntered
  assert.deepEqual(calls, ['machines', 'client door', 'server', 'host'])

  releaseHostDrain()
  await quitting
  assert.deepEqual(calls, shutdownOrder)
})

test('the menu bar shows saving and offers Quit as soon as the agents finish', async () => {
  const shown = Promise.withResolvers()
  const flushing = Promise.withResolvers()
  const releaseFlush = Promise.withResolvers()
  let menu, title, onSummary
  let now = 0
  let questions = 0
  let exits = 0
  const sandbox = {
    process: { platform: 'darwin' },
    machines: { close() {} },
    clientDoor: null, running: null, host: { dispose() {} }, extensions: null, deskWriter: null,
    traySummary: { title: '', tooltip: '', agents: [] },
    buildTrayMenu: () => [{ label: 'Open HarnessDesk' }],
    ipcMain: { on: (_channel, listener) => { onSummary = listener } },
    tray: {
      ...statusItem(() => {}),
      setTitle: value => { title = value },
      setContextMenu: value => { menu = value },
    },
    logger: { flush() { flushing.resolve(); return releaseFlush.promise } },
    finishingMenuTemplate, finishingSummary,
  }
  const dispose = run(sandbox, `${section('const showFinishing =', 'const enterBackground =')}
${section("ipcMain.on('harnessdesk:tray-summary'", 'if (primaryInstance)')}
globalThis.showFinishing = showFinishing`)
  const quitController = sandbox.quitController = createQuitController({
    hasHost: () => !!sandbox.host,
    decide: () => 'finish',
    enterBackground() { sandbox.showFinishing(1); shown.resolve() },
    dispose, now: () => now, quit: () => { exits++ },
    askToAbandon: () => { questions++; return false },
  })
  quitController.beforeQuit({ preventDefault() {} })
  await shown.promise
  assert.equal(menu[0].label, 'Finishing 1 agent…')
  assert.equal(title, '1')

  const closing = quitController.finished()
  try {
    assert.deepEqual(Array.from(menu, row => row.label).filter(Boolean), ['Saving…', 'Quit'])
    assert.equal(menu[0].enabled, false)
    assert.equal(title, '')
    await flushing.promise
    onSummary(null, { title: '70%', tooltip: 'Usage' })
    assert.deepEqual(Array.from(menu, row => row.label).filter(Boolean), ['Saving…', 'Quit'])
    assert.equal(title, '')
    assert.equal(sandbox.traySummary.title, '')
    menu.find(row => row.label === 'Quit').click()
    assert.equal(questions, 0)
    now = 30_001
    menu.find(row => row.label === 'Quit').click()
    assert.equal(questions, 1)
    assert.equal(exits, 0)
  } finally {
    releaseFlush.resolve()
    await closing
  }
  assert.equal(exits, 1)
})

test('flush includes a tray shutdown failure before the app quits', async () => {
  const entries = [], flushed = []
  const sandbox = {
    machines: { close() {} },
    clientDoor: null, running: { close() {} }, host: null, extensions: null, deskWriter: null,
    tray: statusItem(() => { throw new Error('Tray unavailable') }),
    logger: { error(message) { entries.push(message) }, flush() { flushed.push(...entries) } },
    setTimeout, clearTimeout,
  }
  await run(sandbox)()
  assert.deepEqual(flushed, ['Shutdown tray failed'])
})

test('a stalled flush of the tray failure cannot hold quit indefinitely', async () => {
  const lastFlushStarted = Promise.withResolvers()
  let flushes = 0
  let timer, cleared
  const sandbox = {
    machines: { close() {} },
    clientDoor: null, running: null, host: null, extensions: null, deskWriter: null,
    tray: statusItem(() => { throw new Error('Tray unavailable') }),
    logger: {
      error() {},
      flush() {
        if (++flushes === 1) return
        lastFlushStarted.resolve()
        return new Promise(() => {})
      },
    },
    setTimeout: (fire, ms) => { timer = { fire, ms }; return timer },
    clearTimeout: id => { cleared = id },
  }
  const quitting = run(sandbox)()
  await Promise.race([lastFlushStarted.promise, quitting])
  assert.equal(flushes, 2)
  assert.equal(timer?.ms, 1_000)
  timer.fire()
  await quitting
  assert.equal(cleared, timer)
  assert.equal(flushes, 2)
})
