import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('./main.mjs', import.meta.url), 'utf8')
// The disposal every non-finishing quit ends in; when it runs is
// `createQuitController`'s decision, tested in keep-running.test.mjs.
const handler = `${source.slice(source.indexOf('const disposeAndQuit = async () => {'), source.indexOf("/** Counts the host's work"))}
globalThis.quit = disposeAndQuit`
const run = sandbox => { sandbox.finisher = null; vm.runInNewContext(handler, sandbox); return sandbox.quit }

for (const failing of ['machines', 'client door', 'server', 'host', 'extensions', 'log flush', 'tray']) {
  test(`quit finishes without a rejected handler when ${failing} fails`, async () => {
    const calls = [], failures = []
    const step = name => () => {
      calls.push(name)
      if (name === failing) throw new Error(`${name} failed: unsaved history`)
    }
    const sandbox = {
      app: { quit: step('quit') },
      machines: { close: step('machines') },
      clientDoor: { close: step('client door') },
      running: { close: step('server') }, host: { dispose: step('host') },
      extensions: { dispose: step('extensions') }, tray: { destroy: step('tray') },
      logger: { flush: step('log flush'), error: (message, detail) => failures.push({ message, detail }) },
    }
    const quit = run(sandbox)
    await assert.doesNotReject(() => quit())
    assert.deepEqual(calls, ['machines', 'client door', 'server', 'host', 'extensions', 'tray', 'log flush', 'quit'])
    assert.equal(failures.length, 1)
    assert.match(failures[0].message, new RegExp(failing))
    assert.match(failures[0].detail.error, /failed: unsaved history/)
    assert.equal(sandbox.host, null, 'the next before-quit finds no host and lets the app go')
    assert.equal(sandbox.running, null)
  })
}

test('quit waits for host drain before disposing extensions and quitting', async () => {
  const calls = []
  let enteredHostDrain
  let releaseHostDrain
  const hostDrainEntered = new Promise(resolve => { enteredHostDrain = resolve })
  const hostDrain = new Promise(resolve => { releaseHostDrain = resolve })
  const sandbox = {
    app: { quit: () => calls.push('quit') },
    machines: { close: () => calls.push('machines') },
    clientDoor: { close: () => calls.push('client door') },
    running: { close: () => calls.push('server') },
    host: { dispose: () => { calls.push('host'); enteredHostDrain(); return hostDrain } },
    extensions: { dispose: () => calls.push('extensions') },
    tray: { destroy: () => calls.push('tray') },
    logger: { flush: () => calls.push('log flush') },
  }
  const quitting = run(sandbox)()
  await hostDrainEntered
  assert.deepEqual(calls, ['machines', 'client door', 'server', 'host'])

  releaseHostDrain()
  await quitting
  assert.deepEqual(calls, ['machines', 'client door', 'server', 'host', 'extensions', 'tray', 'log flush', 'quit'])
})


test('flush includes a tray shutdown failure before the app quits', async () => {
  const entries = [], flushed = []
  const sandbox = {
    app: { quit() {} },
    machines: { close() {} },
    clientDoor: null, running: { close() {} }, host: null, extensions: null,
    tray: { destroy() { throw new Error('Tray unavailable') } },
    logger: { error(message) { entries.push(message) }, flush() { flushed.push(...entries) } },
  }
  await run(sandbox)()
  assert.deepEqual(flushed, ['Shutdown tray failed'])
})
