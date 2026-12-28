import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { dirname, join } from 'node:path'
import { createQuitController } from './keep-running.mjs'
import { attachQuitConfirmation, confirmStalledQuit } from './quit-confirm.mjs'
import { attachQuitSignals } from './quit-signals.mjs'

const source = readFileSync(new URL('./main.mjs', import.meta.url), 'utf8')
const messageBox = source.slice(source.indexOf('const showMessage ='), source.indexOf('/**', source.indexOf('const showMessage =')))
const savingMenu = source.slice(source.indexOf('const showSavingInTray ='), source.indexOf('/**', source.indexOf('const showSavingInTray =')))
const disposal = source.slice(source.indexOf('const disposeDesk = async'), source.indexOf('/** Counts the host'))
const windowEvents = source.slice(source.indexOf('if (primaryInstance) app.whenReady().then(start)'), source.indexOf('// Quitting stops every agent turn'))
const listeners = source.slice(source.indexOf('const quitController = createQuitController('))

const preventableEvent = () => ({ defaultPrevented: false, preventDefault() { this.defaultPrevented = true } })
const settle = () => new Promise(resolve => setImmediate(resolve))

const desk = ({
  withHost = true, withWindow = true, closeMachines = () => {}, platform = 'darwin', start,
  plan = 'quit', writeLog = async () => {},
} = {}) => {
  const app = new EventEmitter()
  app.whenReady = async () => {}
  app.focus = () => {}
  const signals = new EventEmitter()
  const nativeUpdater = new EventEmitter()
  const powerMonitor = new EventEmitter()
  const calls = []
  const questions = []
  const dialogParents = []
  let now = 700
  let timer = null
  let installing = false
  const window = { webContents: new EventEmitter(), isDestroyed: () => false, isVisible: () => true, isMinimized: () => false }
  const timers = {
    setTimeout(run, ms) { timer = { run, due: now + ms }; return timer },
    clearTimeout(id) { if (id === timer) timer = null },
  }
  let vetoUnload = false
  const emitQuit = (name) => {
    const event = preventableEvent()
    app.emit(name, event)
    return event.defaultPrevented
  }
  app.quit = () => {
    if (emitQuit('before-quit')) return
    if (vetoUnload) {
      const event = preventableEvent()
      window.webContents.emit('will-prevent-unload', event)
      if (!event.defaultPrevented) { calls.push('unload cancelled'); return }
    }
    if (!emitQuit('will-quit')) { calls.push('exit'); app.emit('exit') }
  }
  const sandbox = {
    app, finisher: null, repairStopping: false, clientDoor: null, extensions: null, tray: null,
    host: withHost ? { workingConversations: () => 1, dispose: () => calls.push('save interrupted turn') } : null,
    running: withHost ? { close: () => calls.push('server') } : null,
    machines: { close: () => { calls.push('machines'); return closeMachines() } },
    deskWriter: withHost ? { release: () => calls.push('desk writer') } : null,
    logger: { flush: () => calls.push('flush log') },
    createQuitController: options => createQuitController({ ...options, now: () => now, timers }),
    attachQuitSignals, confirmStalledQuit, nativeUpdater, powerMonitor,
    join, dirname, stateDir: 'test-state', mkdir: async () => {},
    appendFile: async (_path, text) => { calls.push(`log interrupted ${JSON.parse(text).details.step}`); await writeLog() },
    primaryInstance: !!start, start,
    mainWindow: withWindow ? window : null,
    Menu: { buildFromTemplate: template => template },
    BaseWindow: class {
      shown = false
      destroyed = false
      constructor() { dialogParents.push(this) }
      show() { this.shown = true }
      isDestroyed() { return this.destroyed }
      destroy() { this.destroyed = true }
    },
    dialog: {
      showErrorBox() {},
      showMessageBox(parent, options) {
        const answer = Promise.withResolvers()
        questions.push({ parent, options, answer: response => answer.resolve({ response }) })
        options.signal.addEventListener('abort', () => answer.resolve({ response: options.cancelId }), { once: true })
        return answer.promise
      },
    },
    computerIndicator: { dispose() {} },
    planQuit: async () => plan, enterBackground: () => calls.push('background'),
    process: Object.assign(signals, { platform, stderr: { write() {} } }),
  }
  sandbox.quitConfirmation = attachQuitConfirmation(app, {
    working: () => sandbox.host?.workingConversations() ?? 0,
    installing: () => installing,
    finishesInBackground: async () => plan === 'finish',
    ask: async () => { calls.push('confirm Quit'); return 0 },
  })
  vm.runInNewContext(`${messageBox}\n${windowEvents}\n${savingMenu}\n${disposal}\n${listeners}\nglobalThis.quitFromUser = quitController.quitFromUser`, sandbox)
  if (withWindow) app.emit('browser-window-created', {}, window)
  return {
    app, calls, sandbox, emitQuit, signals, powerMonitor, questions, dialogParents,
    quitFromUser: sandbox.quitFromUser,
    startUpdate: () => {
      installing = true
      nativeUpdater.emit('before-quit-for-update')
      calls.push('update closes windows')
      return emitQuit('before-quit')
    },
    vetoUnload: () => { vetoUnload = true },
    advance: ms => {
      now += ms
      if (timer && timer.due <= now) timer.run()
    },
  }
}

test('repeating Quit cannot exit before the interrupted turn is saved', async () => {
  const machinesStarted = Promise.withResolvers()
  const machinesDone = Promise.withResolvers()
  const { app, calls, sandbox, quitFromUser } = desk({
    closeMachines: () => { machinesStarted.resolve(); return machinesDone.promise },
  })
  await quitFromUser()
  await machinesStarted.promise
  assert.equal(sandbox.running, null)
  assert.equal(sandbox.host, null)

  try {
    await quitFromUser()
    assert.deepEqual(calls, ['confirm Quit', 'machines'], 'a second Quit must wait for shutdown')
  } finally {
    machinesDone.resolve()
  }
  await once(app, 'exit')
  assert.deepEqual(calls, ['confirm Quit', 'machines', 'server', 'save interrupted turn', 'flush log', 'desk writer', 'exit'])
})

test('one confirmation saves the interrupted turn and quits', async () => {
  const { app, calls } = desk()
  const exited = once(app, 'exit')
  app.quit()
  await exited
  assert.deepEqual(calls, ['confirm Quit', 'machines', 'server', 'save interrupted turn', 'flush log', 'desk writer', 'exit'])
})

test('an update starts saving working turns even with Keep agents running on', async () => {
  const machinesDone = Promise.withResolvers()
  const { app, calls, startUpdate, emitQuit, questions, advance } = desk({ plan: 'finish', closeMachines: () => machinesDone.promise })
  const exited = once(app, 'exit')
  try {
    assert.equal(startUpdate(), true)
    assert.deepEqual(calls, ['update closes windows', 'machines'])
    for (const elapsed of [5_000, 26_000]) {
      advance(elapsed)
      assert.equal(emitQuit('before-quit'), true)
      assert.equal(emitQuit('will-quit'), true)
    }
    assert.deepEqual(calls, ['update closes windows', 'machines'])
    assert.equal(questions.length, 0)
  } finally { machinesDone.resolve() }
  await exited
  assert.deepEqual(calls, ['update closes windows', 'machines', 'server', 'save interrupted turn', 'flush log', 'desk writer', 'exit'])
})

test('a window cannot strand the desk after its interrupted turn was saved', async () => {
  const { app, calls, vetoUnload } = desk()
  vetoUnload()
  app.quit()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, ['confirm Quit', 'machines', 'server', 'save interrupted turn', 'flush log', 'desk writer', 'exit'])
})

test('quitting before the host starts waits for Machines even if Quit is repeated', async () => {
  const machinesDone = Promise.withResolvers()
  const { app, calls } = desk({ withHost: false, closeMachines: () => machinesDone.promise })
  const exited = once(app, 'exit')
  app.quit()
  try {
    app.quit()
    assert.deepEqual(calls, ['machines'])
  } finally {
    machinesDone.resolve()
  }
  await exited
  assert.deepEqual(calls, ['machines', 'flush log', 'exit'])
})

test('shutdown, repeated signals and unidentified quits wait for a stalled save without asking', async () => {
  const machinesDone = Promise.withResolvers()
  const { app, calls, powerMonitor, signals, advance, questions } = desk({ closeMachines: () => machinesDone.promise })
  await app.whenReady()
  const exited = once(app, 'exit')
  signals.emit('SIGTERM')
  try {
    for (const elapsed of [5_000, 26_000]) {
      advance(elapsed)
      signals.emit('SIGTERM')
      signals.emit('SIGINT')
      powerMonitor.emit('shutdown')
      app.quit()
    }
    assert.deepEqual(calls, ['machines'])
    assert.equal(questions.length, 0)
  } finally {
    machinesDone.resolve()
  }
  await exited
  assert.deepEqual(calls, ['machines', 'server', 'save interrupted turn', 'flush log', 'desk writer', 'exit'])
})

test('an explicit Quit gives each save its own thirty seconds and defaults to keep waiting', async () => {
  const machinesDone = Promise.withResolvers()
  const hostStarted = Promise.withResolvers()
  const hostDone = Promise.withResolvers()
  const { app, calls, sandbox, signals, advance, quitFromUser, questions } = desk({ closeMachines: () => machinesDone.promise })
  sandbox.host.dispose = () => { hostStarted.resolve(); return hostDone.promise }
  const exited = once(app, 'exit')
  signals.emit('SIGTERM')
  advance(26_000)
  machinesDone.resolve()
  await hostStarted.promise
  try {
    advance(5_000)
    await quitFromUser()
    advance(25_000)
    await quitFromUser()
    advance(1)
    await settle()
    assert.equal(questions.length, 0)
    assert.deepEqual(calls, ['machines', 'server'])

    const asking = quitFromUser()
    await quitFromUser()
    assert.equal(questions.length, 1, 'a repeated Quit shares the open question')
    const { options, answer } = questions[0]
    assert.deepEqual(options.buttons, ['Quit Anyway', 'Keep Waiting'])
    assert.equal(options.message, 'HarnessDesk is still saving. Quit anyway?')
    assert.equal(options.detail, 'Unsaved work will be lost.')
    assert.equal(options.defaultId, 1)
    assert.equal(options.cancelId, 1)
    answer(options.cancelId)
    await asking
    assert.deepEqual(calls, ['machines', 'server'])
  } finally { hostDone.resolve() }
  await exited
  assert.deepEqual(calls, ['machines', 'server', 'flush log', 'desk writer', 'exit'])
})

test('the tray stays available and a windowless question closes when saving finishes', async () => {
  const flushStarted = Promise.withResolvers()
  const flushed = Promise.withResolvers()
  const { app, calls, signals, sandbox, quitFromUser, advance, questions, dialogParents } = desk({ withWindow: false })
  sandbox.logger.flush = () => { flushStarted.resolve(); return flushed.promise }
  sandbox.tray = {
    setContextMenu() {}, setTitle() {}, setToolTip() {},
    destroy: () => calls.push('destroy tray'),
  }
  const exited = once(app, 'exit')
  signals.emit('SIGTERM')
  await flushStarted.promise
  advance(31_000)
  try {
    const asking = quitFromUser()
    assert.equal(dialogParents[0].shown, true)
    assert.equal(questions[0].parent, dialogParents[0])
    assert.deepEqual(calls, ['machines', 'server', 'save interrupted turn'])
    flushed.resolve()
    await exited
    await asking
    assert.equal(questions[0].options.signal.aborted, true)
    assert.equal(dialogParents[0].destroyed, true)
    assert.deepEqual(calls, ['machines', 'server', 'save interrupted turn', 'destroy tray', 'desk writer', 'exit'])
  } finally { flushed.resolve() }
})

test('a question about a previous step cannot cut short the next save', async () => {
  const machinesDone = Promise.withResolvers()
  const hostStarted = Promise.withResolvers()
  const hostDone = Promise.withResolvers()
  const { app, calls, signals, sandbox, advance, quitFromUser, questions } = desk({ closeMachines: () => machinesDone.promise })
  sandbox.host.dispose = () => { hostStarted.resolve(); return hostDone.promise }
  const exited = once(app, 'exit')
  signals.emit('SIGTERM')
  advance(31_000)
  try {
    const asking = quitFromUser()
    machinesDone.resolve()
    await hostStarted.promise
    assert.equal(questions[0].options.signal.aborted, true)
    questions[0].answer(0)
    await asking
    await quitFromUser()
    assert.equal(questions.length, 1)
    assert.deepEqual(calls, ['machines', 'server'])
  } finally { machinesDone.resolve(); hostDone.resolve() }
  await exited
})

for (const stalledLog of [false, true]) test(`Quit Anyway records the stalled step with ${stalledLog ? 'a one-second limit' : 'no extra wait'}`, async () => {
  const machinesDone = Promise.withResolvers()
  const logWritten = Promise.withResolvers()
  const { app, calls, signals, advance, quitFromUser, questions } = desk({
    closeMachines: () => machinesDone.promise,
    writeLog: () => stalledLog ? logWritten.promise : Promise.resolve(),
  })
  const exited = once(app, 'exit')
  signals.emit('SIGTERM')
  advance(31_000)
  try {
    const asking = quitFromUser()
    questions[0].answer(0)
    if (stalledLog) {
      await settle()
      assert.deepEqual(calls, ['machines', 'log interrupted machines'])
      advance(999)
      await settle()
      assert.deepEqual(calls, ['machines', 'log interrupted machines'])
      advance(1)
    }
    await exited
    await asking
    assert.deepEqual(calls, ['machines', 'log interrupted machines', 'exit'])
  } finally { machinesDone.resolve(); logWritten.resolve() }
  await settle()
  assert.equal(calls.filter(call => call === 'exit').length, 1)
})

test('closing the last window does not cut short a slow transcript save', async () => {
  const machinesDone = Promise.withResolvers()
  const { app, calls, signals, advance } = desk({ platform: 'linux', closeMachines: () => machinesDone.promise })
  const exited = once(app, 'exit')
  signals.emit('SIGTERM')
  try {
    advance(31_000)
    app.emit('window-all-closed')
    assert.deepEqual([...calls], ['machines'])
  } finally {
    machinesDone.resolve()
  }
  await exited
  assert.deepEqual(calls, ['machines', 'server', 'save interrupted turn', 'flush log', 'desk writer', 'exit'])
})

test('a late startup failure does not skip saving a turn already being shut down', async () => {
  const startup = Promise.withResolvers()
  const machinesDone = Promise.withResolvers()
  const { app, calls, signals, advance } = desk({ start: () => startup.promise, closeMachines: () => machinesDone.promise })
  await app.whenReady()
  const exited = once(app, 'exit')
  signals.emit('SIGTERM')
  try {
    advance(31_000)
    startup.reject(new Error('startup failed'))
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual([...calls], ['machines'])
  } finally {
    machinesDone.resolve()
  }
  await exited
  assert.deepEqual(calls, ['machines', 'server', 'save interrupted turn', 'flush log', 'desk writer', 'exit'])
})
