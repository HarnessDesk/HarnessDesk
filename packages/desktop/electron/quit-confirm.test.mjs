import assert from 'node:assert/strict'
import test from 'node:test'

import { EventEmitter } from 'node:events'

import { attachQuitConfirmation, quitChosen, quitPrompt, shouldConfirmQuit } from './quit-confirm.mjs'
import { attachQuitSignals } from './quit-signals.mjs'

test('a quit over running work asks, and over none does not', () => {
  assert.equal(shouldConfirmQuit({ working: 2 }), true)
  assert.equal(shouldConfirmQuit({ working: 0 }), false)
  assert.equal(shouldConfirmQuit({ working: Number.NaN }), false)
})

test('an answered question, a signal and the automation switch quit without asking', () => {
  assert.equal(shouldConfirmQuit({ working: 3, answered: true }), false)
  assert.equal(shouldConfirmQuit({ working: 3, fromSignal: true }), false)
  assert.equal(shouldConfirmQuit({ working: 3, installing: true }), false)
  assert.equal(shouldConfirmQuit({ working: 3, env: { HARNESSDESK_QUIT_WITHOUT_ASKING: '1' } }), false)
  assert.equal(shouldConfirmQuit({ working: 3, env: { HARNESSDESK_QUIT_WITHOUT_ASKING: '0' } }), true)
  assert.equal(shouldConfirmQuit({ working: 3, env: {} }), true)
})

test('the quit prompt warns that a message still being sent may be lost', () => {
  assert.match(quitPrompt(1).message, /^A conversation is still working/)
  assert.match(quitPrompt(4).message, /^4 conversations are still working/)
  assert.equal(quitPrompt(1).detail, 'Quitting stops it. You can continue it when HarnessDesk opens again, but a message still being sent may be lost.')
  assert.equal(quitPrompt(2).detail, 'Quitting stops them. You can continue them when HarnessDesk opens again, but a message still being sent may be lost.')
  assert.deepEqual(quitPrompt(2).buttons, ['Quit', 'Cancel'])
  assert.equal(quitPrompt(2).defaultId, 1)
  assert.equal(quitChosen(0), true)
  assert.equal(quitChosen(1), false)
})

test('the quit prompt says where the first message of a new chat waits', () => {
  assert.deepEqual([quitPrompt(1, 1).message, quitPrompt(1, 1).detail],
    ['A new chat is still starting.', 'Quitting stops it. Its message will be in the Inbox when HarnessDesk opens again.'])
  assert.deepEqual([quitPrompt(2, 2).message, quitPrompt(2, 2).detail],
    ['2 new chats are still starting.', 'Quitting stops them. Their messages will be in the Inbox when HarnessDesk opens again.'])
  assert.deepEqual([quitPrompt(3, 1).message, quitPrompt(3, 1).detail],
    ['3 conversations are still working.', 'Quitting stops them. You can continue them when HarnessDesk opens again, but a message still being sent may be lost. The first message of a new chat will be in the Inbox.'])
})

test('it promises the Inbox only for a message the desk could save', () => {
  assert.deepEqual([quitPrompt(1, 1, false).message, quitPrompt(1, 1, false).detail],
    ['A new chat is still starting.', 'Quitting stops it, and its message may be lost.'])
  assert.deepEqual(quitPrompt(3, 1, false).detail, quitPrompt(3).detail)
})

test('background work is named, and not said to be continued', () => {
  const server = { chats: 1, work: '“npm run dev”', several: false }, both = { chats: 2, work: '“npm run dev” and “Explore”', several: true }
  const words = (...facts) => { const { message, detail } = quitPrompt(...facts); return [message, detail] }
  assert.deepEqual(words(1, 0, true, server), ['“npm run dev” is still running.', 'It stops when HarnessDesk quits.'])
  assert.deepEqual(words(2, 0, true, both), ['“npm run dev” and “Explore” are still running.', 'They stop when HarnessDesk quits.'])
  assert.deepEqual([quitPrompt(1, 0, true, server).buttons, quitPrompt(1, 0, true, server).defaultId], [['Quit', 'Cancel'], 1])
  const goesOn = 'Quitting stops it. You can continue it when HarnessDesk opens again, but a message still being sent may be lost.'
  assert.deepEqual(words(2, 0, true, server), ['A conversation is still working.', `${goesOn} “npm run dev” will not go on.`])
  assert.deepEqual(words(1, 0, true, { ...server, chats: 0 }), ['A conversation is still working.', `${goesOn} “npm run dev” will not go on.`], 'one chat with both')
  assert.deepEqual(words(3, 1, true, server), ['2 conversations are still working.', 'Quitting stops them. You can continue them when HarnessDesk opens again, but a message still being sent may be lost. The first message of a new chat will be in the Inbox. “npm run dev” will not go on.'])
  assert.deepEqual(words(2, 1, true, server), ['A new chat is still starting.', 'Quitting stops it. Its message will be in the Inbox when HarnessDesk opens again. “npm run dev” will not go on.'])
})

test('Quit and Restart to Update both name background work, and a quit that lets it finish does not', async () => {
  const left = { chats: 1, work: '“npm run dev”', several: false }
  const make = (options) => {
    const app = new EventEmitter(), prompts = []
    app.quit = () => {}
    const confirmation = attachQuitConfirmation(app, { working: () => 1, left: () => left, ask: async (prompt) => { prompts.push(prompt); return 1 }, ...options })
    return { app, confirmation, prompts }
  }
  const quits = make({}), finishes = make({ working: () => 2, starting: () => 1, finishesInBackground: async () => true })
  for (const { app } of [quits, finishes]) app.emit('before-quit', { preventDefault() {} })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(quits.prompts, [quitPrompt(1, 0, true, left)])
  assert.equal(quits.prompts[0].message, '“npm run dev” is still running.')
  assert.deepEqual(finishes.prompts, [quitPrompt(1, 1)])
  await quits.confirmation.askToRestart()
  assert.deepEqual(quits.prompts.at(-1), { ...quitPrompt(1, 0, true, left), buttons: ['Restart to Update', 'Cancel'] })
})

/** The handlers in main.mjs's order: the question, then disposal, then the signals. */
const wire = ({ working = 2, starting = 0, answer = () => Promise.resolve(0), installing = () => false, finishesInBackground } = {}) => {
  const app = new EventEmitter(), signals = new EventEmitter()
  const log = { quits: 0, prompts: 0, disposals: 0 }
  let busy = working, onTheirWay = starting
  const confirmation = attachQuitConfirmation(app, {
    working: () => busy, starting: () => onTheirWay, env: {}, installing, ...(finishesInBackground ? { finishesInBackground } : {}),
    ask: (prompt) => { log.prompts += 1; log.prompt = prompt; return answer(prompt) },
  })
  // Disposal, as main.mjs has it: stands down while the question is open,
  // otherwise takes the quit over with preventDefault and finishes later.
  let disposing = null
  app.on('before-quit', (event) => {
    if (event.defaultPrevented) return
    if (disposing === 'done') return
    event.preventDefault()
    if (disposing) return
    log.disposals += 1
    busy = 0
    disposing = new Promise((resolve) => setTimeout(resolve, 5)).then(() => { disposing = 'done'; app.quit() })
  })
  attachQuitSignals(app, signals, { onSignal: () => confirmation.signalled(), held: () => confirmation.asking() })
  app.quit = () => { log.quits += 1; const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }; app.emit('before-quit', event); return event }
  return { app, signals, log, confirmation, setWorking: (count) => { busy = count }, setStarting: (count) => { onTheirWay = count }, settled: () => new Promise((resolve) => setTimeout(resolve, 30)) }
}

test('a signal during disposal does not quit a second time', async () => {
  const { app, signals, log, settled } = wire({ working: 0 })
  app.quit()
  assert.equal(log.disposals, 1)
  signals.emit('SIGTERM')
  assert.equal(log.quits, 1, 'the signal waits for the disposal already running')
  await settled()
  assert.equal(log.disposals, 1)
})

test('Cancel leaves no quit under way, so a later signal still quits without asking', async () => {
  const { app, signals, log, settled } = wire({ answer: () => Promise.resolve(1) })
  app.quit()
  await settled()
  assert.equal(log.prompts, 1)
  assert.equal(log.disposals, 0, 'disposal stood down while asking and after Cancel')
  signals.emit('SIGTERM')
  assert.equal(log.quits, 2)
  assert.equal(log.prompts, 1, 'a signal never asks')
  await settled()
  assert.equal(log.disposals, 1)
})

test('a signal while the question is open does not wait on it', async () => {
  let release
  const { app, signals, log, settled } = wire({ answer: () => new Promise((resolve) => { release = resolve }) })
  app.quit()
  signals.emit('SIGTERM')
  assert.equal(log.quits, 2)
  // The question opens once the quit's plan is read; a signal before then means it never opens.
  release?.(1)
  await settled()
  assert.equal(log.disposals, 1)
})

test('Quit answers once and goes on to dispose', async () => {
  const { app, log, settled } = wire()
  app.quit()
  await settled()
  assert.deepEqual([log.prompts, log.disposals], [1, 1])
})

test('a reply that settles while Quit is being decided needs no question', async () => {
  const { app, log, setWorking, settled } = wire({ finishesInBackground: async () => false })
  app.quit()
  setWorking(0)
  await settled()
  assert.deepEqual([log.prompts, log.disposals], [0, 1])
})

test('Keep agents running still asks about a first message only its window can bring to the agent', async () => {
  const { app, log, settled } = wire({ working: 3, starting: 1, finishesInBackground: async () => true })
  app.quit()
  await settled()
  // The two others go on in the menu bar, so the question is not about them.
  assert.deepEqual(log.prompt, quitPrompt(1, 1))
  assert.deepEqual([log.prompts, log.disposals], [1, 1], 'Quit goes on after the answer')
})

test('Cancel keeps that message going, and a second Quit during the question does not ask twice', async () => {
  let answer
  const { app, log, settled } = wire({ working: 1, starting: 1, finishesInBackground: async () => true, answer: () => new Promise((resolve) => { answer = resolve }) })
  app.quit()
  await settled()
  app.quit()
  await settled()
  assert.equal(log.prompts, 1)
  answer(1)
  await settled()
  assert.equal(log.disposals, 0)
  app.quit()
  await settled()
  assert.equal(log.prompts, 2, 'a later Quit asks again')
})

test('Keep agents running asks nothing once the message has reached its agent, and a signal is not asked either', async () => {
  const arrived = wire({ working: 1, starting: 1, finishesInBackground: async () => { arrived.setStarting(0); return true } })
  arrived.app.quit()
  await arrived.settled()
  assert.deepEqual([arrived.log.prompts, arrived.log.disposals], [0, 1])
  let plan
  const { app, signals, log, settled } = wire({ working: 1, starting: 1, finishesInBackground: () => new Promise((resolve) => { plan = resolve }) })
  app.quit()
  await settled()
  signals.emit('SIGTERM')
  plan(true)
  await settled()
  assert.deepEqual([log.prompts, log.disposals], [0, 1])
})

test('an update install under way quits without asking', async () => {
  const { app, log, settled } = wire({ installing: () => true })
  app.quit()
  await settled()
  assert.deepEqual([log.prompts, log.disposals], [0, 1])
})

test('the last window closing quits without asking', async () => {
  const { app, log, confirmation, settled } = wire()
  confirmation.skip()
  app.quit()
  await settled()
  assert.deepEqual([log.prompts, log.disposals], [0, 1])
})

test('a quit that leaves the agents finishing in the menu bar goes ahead without asking', async () => {
  const { app, log, settled } = wire({ finishesInBackground: async () => true })
  app.quit()
  await settled()
  assert.deepEqual([log.prompts, log.disposals], [0, 1])
})

test('a quit whose plan cannot be read asks, as one that stops the agents', async () => {
  const { app, log, settled } = wire({ finishesInBackground: async () => { throw new Error('host gone') } })
  app.quit()
  await settled()
  assert.deepEqual([log.prompts, log.disposals], [1, 1])
})

test('after the app is opened again, the next quit over running work asks again', async () => {
  const { app, log, confirmation, settled } = wire({ answer: () => Promise.resolve(1) })
  confirmation.skip()
  confirmation.reset()
  app.quit()
  await settled()
  assert.deepEqual([log.prompts, log.disposals], [1, 0])
})

test('a signal while the question is on screen does not wait on it', async () => {
  let release
  const { app, signals, log, settled } = wire({ answer: () => new Promise((resolve) => { release = resolve }) })
  app.quit()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(log.prompts, 1)
  signals.emit('SIGTERM')
  assert.equal(log.quits, 2)
  release(1)
  await settled()
  assert.equal(log.disposals, 1)
})

test('every quit but an install’s own is told, and one the person says no to is told again', async () => {
  for (const [name, options, expected] of [
    ['Cancel', { working: () => 1, ask: async () => 1 }, 2],
    ['Quit', { working: () => 1, ask: async () => 0 }, 1],
    ['nothing working', { working: () => 0, ask: async () => assert.fail('nothing to ask') }, 1],
    ['the install’s own', { working: () => 1, ask: async () => assert.fail('asks nothing'), installing: () => true }, 0],
  ]) {
    const app = new EventEmitter()
    let told = 0
    app.quit = () => {}
    attachQuitConfirmation(app, { ...options, onStay: () => { told += 1 } })
    app.emit('before-quit', { preventDefault() {} })
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(told, expected, name)
  }
})

test('before a restart the quit question is asked over chats at work, and its answer told', async () => {
  const make = (options) => attachQuitConfirmation(new EventEmitter(), { working: () => 2, ...options })
  for (const [response, goes] of [[0, true], [1, false]]) {
    const prompts = []
    const confirmation = make({ ask: async (prompt) => { prompts.push(prompt); return response } })
    assert.equal(await confirmation.askToRestart(), goes)
    assert.deepEqual(prompts, [{ ...quitPrompt(2), buttons: ['Restart to Update', 'Cancel'] }])
    assert.equal(confirmation.asking(), false)
  }
  assert.equal(make({ working: () => 0, ask: () => assert.fail('nothing to ask') }).askToRestart(), true)
})

test('a restart question that fails leaves nothing standing, and nothing restarts', async () => {
  for (const ask of [() => { throw new Error('synthetic') }, () => Promise.reject(new Error('synthetic'))]) {
    const confirmation = attachQuitConfirmation(new EventEmitter(), { working: () => 1, ask })
    const answer = confirmation.askToRestart()
    assert.equal(confirmation.askToRestart(), false, 'one question at a time')
    await assert.rejects(answer, /synthetic/)
    assert.equal(confirmation.asking(), false)
  }
})
