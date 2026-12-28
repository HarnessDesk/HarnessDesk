import assert from 'node:assert/strict'
import test from 'node:test'
import {
  KEEP_AGENTS_RUNNING_PREFERENCE, createFinisher, createQuitController, finishingMenuTemplate, finishingSummary,
  keepsAgentsRunning, quitPlan, windowsToClose,
} from './keep-running.mjs'

test('only the macOS shell keeps agents running, and only when the person turned it on', () => {
  assert.equal(KEEP_AGENTS_RUNNING_PREFERENCE, 'keepAgentsRunning')
  assert.equal(keepsAgentsRunning({ keepAgentsRunning: true }, 'darwin'), true)
  assert.equal(keepsAgentsRunning({ keepAgentsRunning: true }, 'linux'), false)
  assert.equal(keepsAgentsRunning({}, 'darwin'), false)
  assert.equal(keepsAgentsRunning({ keepAgentsRunning: 'yes' }, 'darwin'), false)
  assert.equal(keepsAgentsRunning(undefined, 'darwin'), false)
})

test('Quit finishes in the background only with the switch on and work under way, and never when forced', () => {
  assert.equal(quitPlan({ keepRunning: true, working: 2, forced: false }), 'finish')
  assert.equal(quitPlan({ keepRunning: false, working: 2, forced: false }), 'quit')
  assert.equal(quitPlan({ keepRunning: true, working: 0, forced: false }), 'quit')
  assert.equal(quitPlan({ keepRunning: true, working: 2, forced: true }), 'quit')
  assert.equal(quitPlan({ keepRunning: true, working: Number.NaN, forced: false }), 'quit')
})

test('the menu bar says how many agents are finishing and offers the way back and the way out', () => {
  assert.equal(finishingSummary(1).status, 'Finishing 1 agent…')
  assert.equal(finishingSummary(3).title, '3')
  assert.match(finishingSummary(2).notification.body, /Quit Now/)
  const clicks = []
  const menu = finishingMenuTemplate(2, { open: () => clicks.push('open'), quitNow: () => clicks.push('quit') })
  assert.equal(menu[0].enabled, false)
  menu.filter(item => item.click).forEach(item => item.click())
  assert.deepEqual(clicks, ['open', 'quit'])
})

const fakeTimers = () => {
  const timers = { handlers: new Map(), next: 1 }
  timers.setInterval = (fn) => { const id = timers.next++; timers.handlers.set(id, fn); return id }
  timers.clearInterval = (id) => { timers.handlers.delete(id) }
  timers.fire = () => { for (const fn of [...timers.handlers.values()]) fn() }
  return timers
}

test('the finisher quits once the count reaches zero, and reports each change on the way', () => {
  const timers = fakeTimers()
  let count = 2
  const seen = []
  let quits = 0
  const finisher = createFinisher({ working: () => count, quit: () => { quits++ }, onCount: n => seen.push(n), timers })
  finisher.start()
  assert.equal(finisher.active, true)
  timers.fire()
  count = 1
  timers.fire()
  assert.equal(quits, 0)
  count = 0
  timers.fire()
  timers.fire()
  assert.equal(quits, 1)
  assert.equal(finisher.active, false)
  assert.deepEqual(seen, [2, 1])
})

test('a cancelled finisher never quits, and a host that cannot answer has nothing left to finish', () => {
  const timers = fakeTimers()
  let quits = 0
  const finisher = createFinisher({ working: () => 1, quit: () => { quits++ }, timers })
  finisher.start()
  finisher.cancel()
  timers.fire()
  assert.equal(quits, 0)
  const broken = createFinisher({ working: () => { throw new Error('gone') }, quit: () => { quits++ }, timers })
  broken.start()
  assert.equal(quits, 1)
})

const rig = (plan) => {
  const calls = []
  let host = true
  let decided
  const decision = new Promise(resolve => { decided = resolve })
  const controller = createQuitController({
    hasHost: () => host,
    decide: async () => { calls.push('decide'); return plan ?? decision },
    enterBackground: () => calls.push('background'),
    dispose: async () => { calls.push('dispose'); host = false },
    quit: () => calls.push('quit'),
  })
  const quit = () => {
    let prevented = false
    controller.beforeQuit({ preventDefault: () => { prevented = true } })
    return prevented
  }
  return { calls, controller, quit, decided }
}
const settle = () => new Promise(resolve => setImmediate(resolve))

test('with nothing to finish, Quit disposes the host and then lets the app go', async () => {
  const { calls, controller, quit } = rig('quit')
  assert.equal(quit(), true)
  await settle()
  assert.deepEqual(calls, ['decide', 'dispose', 'quit'])
  assert.equal(controller.state, 'exiting')
  assert.equal(quit(), false, 'completed shutdown lets a quit through')
})

test('with work under way, Quit goes to the background, and a second Quit stays there', async () => {
  const { calls, controller, quit } = rig('finish')
  quit()
  await settle()
  assert.equal(controller.state, 'finishing')
  quit()
  await settle()
  assert.deepEqual(calls, ['decide', 'background'])
  await controller.finished()
  assert.deepEqual(calls, ['decide', 'background', 'dispose', 'quit'])
})

test('Quit Now while finishing stops the agents without asking again', async () => {
  const { calls, controller, quit } = rig('finish')
  quit()
  await settle()
  controller.force()
  quit()
  await settle()
  assert.deepEqual(calls, ['decide', 'background', 'dispose', 'quit'])
})

test('a signal during the decision wins over keeping agents running', async () => {
  const { calls, controller, quit, decided } = rig()
  quit()
  controller.force()
  quit()
  decided('finish')
  await settle()
  assert.deepEqual(calls, ['decide', 'dispose', 'quit'])
})

test('a second Quit while finishing is not a quit under way: a signal after it still stops the agents', async () => {
  // Wired as main.mjs wires them: the controller's listener first, then the
  // signals', which counts a quit the controller ignores as held.
  const { EventEmitter } = await import('node:events')
  const { attachQuitSignals } = await import('./quit-signals.mjs')
  const app = new EventEmitter()
  const signals = new EventEmitter()
  const calls = []
  let host = true
  let quitSignals
  const controller = createQuitController({
    hasHost: () => host,
    decide: async () => 'finish',
    enterBackground: () => { calls.push('background'); quitSignals.rearm() },
    dispose: async () => { calls.push('dispose'); host = false },
    quit: () => app.quit(),
  })
  app.quit = () => app.emit('before-quit', { preventDefault() {} })
  app.on('before-quit', (event) => controller.beforeQuit(event))
  quitSignals = attachQuitSignals(app, signals, { onSignal: () => controller.force(), held: () => controller.ignoring })
  app.quit()
  await settle()
  app.quit()
  await settle()
  assert.deepEqual(calls, ['background'], 'the second Quit stays in the background')
  signals.emit('SIGTERM')
  await settle()
  assert.deepEqual(calls, ['background', 'dispose'])
})

test('opening the window while finishing makes the app open again, and the finisher cannot quit it', async () => {
  const { calls, controller, quit } = rig('finish')
  quit()
  await settle()
  assert.equal(controller.reopen(), true)
  assert.equal(controller.state, 'open')
  await controller.finished()
  assert.deepEqual(calls, ['decide', 'background'])
  assert.equal(controller.reopen(), false)
})

test('a decision that fails quits as before', async () => {
  const calls = []
  let host = true
  const controller = createQuitController({
    hasHost: () => host,
    decide: async () => { throw new Error('host gone') },
    enterBackground: () => calls.push('background'),
    dispose: async () => { calls.push('dispose'); host = false },
    quit: () => calls.push('quit'),
  })
  controller.beforeQuit({ preventDefault() {} })
  await settle()
  assert.deepEqual(calls, ['dispose', 'quit'])
})

test('finishing in the background closes the app windows and leaves an indicator to its lease', () => {
  const window = (name, destroyed = false) => ({ name, isDestroyed: () => destroyed })
  const main = window('main'), about = window('about'), indicator = window('indicator'), gone = window('gone', true)
  const kept = new Set([indicator])
  assert.deepEqual(windowsToClose([main, indicator, about, gone], (w) => kept.has(w)).map((w) => w.name), ['main', 'about'])
  assert.deepEqual(windowsToClose([main], () => false).map((w) => w.name), ['main'])
})
