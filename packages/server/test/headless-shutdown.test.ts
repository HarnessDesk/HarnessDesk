import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'

import { managedHomeInUse } from '../src/managed-host.js'
import { tempDir } from './scratch.js'

const bin = new URL('../src/bin.js', import.meta.url).href

// Run the real entry point and lease with a scripted host that can pause during a save.
const script = `
  import fs from 'node:fs/promises'
  import { registerHooks, syncBuiltinESMExports } from 'node:module'
  import { join } from 'node:path'
  const bin = ${JSON.stringify(bin)}
  const home = process.env.HARNESSDESK_HOME
  globalThis.drain = phase => new Promise(resolve => {
    const message = command => {
      if (command === 'check') {
        setTimeout(() => process.send({ phase, interrupt: process.listenerCount('SIGINT'), terminate: process.listenerCount('SIGTERM') }), 50)
      }
      if (command === 'finish') { process.off('message', message); resolve() }
    }
    process.on('message', message)
    process.send(phase)
  })
  globalThis.save = async () => {
    await drain('saving')
    await fs.writeFile(join(home, 'saved.txt'), 'Saved conversation')
  }
  const remove = fs.rm
  fs.rm = async (path, ...args) => {
    if (path === join(home, 'desk-writer.lock')) await drain('releasing')
    return remove(path, ...args)
  }
  syncBuiltinESMExports()
  const modules = {
    './bootstrap.js': 'export const createDefaultHost = () => ({ host: { start() {}, call() {}, dispose: globalThis.save }, logger: { flush() {}, error() {} }, extensions: { dispose() {} } }); export const loadBuiltinPlugins = () => {}',
    './server.js': 'export const serve = () => ({ url: "http://127.0.0.1:1", port: 1, token: "a".repeat(64), close() {} })',
    './client-door.js': 'export const openClientDoor = () => ({ close() {} })',
  }
  registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL === bin && Object.hasOwn(modules, specifier)) {
      return { url: 'data:text/javascript,' + encodeURIComponent(modules[specifier]), shortCircuit: true }
    }
    return next(specifier, context)
  } })
  process.argv.splice(1, 0, bin)
  const detached = process.argv.includes('__managed-serve')
  // The fake server has no socket to keep the process alive while it waits for a signal.
  const serving = setInterval(() => {}, 60_000)
  await import(bin)
  if (detached) { clearInterval(serving); if (process.connected) process.disconnect() }
  else process.send('ready')
`

for (const mode of ['foreground', 'background']) {
  test(`repeated signals let the ${mode} host save its conversation and release the home`, { skip: process.platform === 'win32' }, async () => {
    const home = tempDir('hd-headless-quit-')
    await writeFile(join(home, 'index.html'), 'Test interface')
    const args = mode === 'background' ? ['__managed-serve'] : []
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, '--', '--ui', home, ...args], {
      env: { HOME: home, HARNESSDESK_HOME: home, PATH: process.env.PATH },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    })
    const exited = once(child, 'exit')
    const next = () => Promise.race([
      exited,
      once(child, 'message', { signal: AbortSignal.timeout(5000) }).then(([message]) => message),
    ])
    const repeat = async (phase: string, signal: NodeJS.Signals) => {
      const checking = next()
      assert.ok(child.kill(signal))
      child.send('check', () => {})
      assert.deepEqual(await checking, { phase, interrupt: 1, terminate: 1 })
    }
    try {
      assert.equal(await next(), 'ready')
      const saving = next()
      assert.ok(child.kill('SIGTERM'))
      assert.equal(await saving, 'saving')
      await repeat('saving', 'SIGTERM')

      const releasing = next()
      child.send('finish')
      assert.equal(await releasing, 'releasing')
      await repeat('releasing', 'SIGINT')

      const completed = once(child, 'exit', { signal: AbortSignal.timeout(5000) })
      child.send('finish')
      assert.deepEqual(await completed, [0, null])
      assert.equal(await readFile(join(home, 'saved.txt'), 'utf8'), 'Saved conversation')
      await assert.rejects(stat(join(home, 'desk-writer.lock')), { code: 'ENOENT' })
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await exited
    }
  })
}

test('stopping at the passphrase prompt ends the command and releases the home without opening it', {
  skip: process.platform === 'win32',
}, async () => {
  const home = tempDir('hd-headless-unlock-stop-')
  await writeFile(join(home, 'index.html'), 'Test interface')
  const launcher = spawn(process.execPath, ['--input-type=module', '-e', `
    const encoding = process.stdin.setEncoding
    process.stdin.setEncoding = function(...args) {
      process.send('asking')
      return encoding.apply(this, args)
    }
    const bin = ${JSON.stringify(bin)}
    process.argv.splice(1, 0, bin)
    await import(bin)
  `, '--', 'start', '--unlock', '--ui', home], {
    env: { HOME: home, HARNESSDESK_HOME: home, PATH: process.env.PATH },
    stdio: ['pipe', 'ignore', 'ignore', 'ipc'],
  })
  const exited = once(launcher, 'exit')
  let pid: number | undefined
  try {
    assert.equal((await once(launcher, 'message', { signal: AbortSignal.timeout(5000) }))[0], 'asking')
    const writer = join(home, 'desk-writer.lock')
    pid = Number(JSON.parse(await readFile(writer, 'utf8')).pid)
    assert.ok(pid > 1)
    assert.equal(managedHomeInUse(home), true)
    process.kill(pid, 'SIGTERM')
    await wait(30)
    try { process.kill(pid, 'SIGTERM') } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
    const answer = await Promise.race([exited, wait(1500, 'passphrase prompt stayed open')])
    assert.deepEqual(answer, [1, null])
    assert.equal(managedHomeInUse(home), false)
    await assert.rejects(stat(writer), { code: 'ENOENT' })
    await assert.rejects(stat(join(home, 'host-key.json')), { code: 'ENOENT' })
    await assert.rejects(stat(join(home, 'sessions.sqlite')), { code: 'ENOENT' })
  } finally {
    if (launcher.exitCode === null && launcher.signalCode === null) launcher.kill('SIGKILL')
    await exited
    if (pid !== undefined && managedHomeInUse(home)) process.kill(pid, 'SIGKILL')
  }
})

test('stop acknowledges shutdown only after the writer is released', { skip: process.platform === 'win32' }, async () => {
  const home = tempDir('hd-headless-stop-')
  await writeFile(join(home, 'index.html'), 'Test interface')
  const env = { HOME: home, HARNESSDESK_HOME: home, PATH: process.env.PATH }
  const host = spawn(process.execPath, ['--input-type=module', '-e', script, '--', '--ui', home, '__managed-serve'], {
    env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const hostExit = once(host, 'exit')
  let stop: ReturnType<typeof spawn> | undefined
  let stopExit: Promise<unknown[]> | undefined
  let restart: ReturnType<typeof spawn> | undefined
  let restartExit: Promise<unknown[]> | undefined
  try {
    const next = () => once(host, 'message', { signal: AbortSignal.timeout(5000) })
    assert.equal((await next())[0], 'ready')
    const saving = next()
    stop = spawn(process.execPath, ['--input-type=module', '-e', `
      const { managedHostCommand } = await import(${JSON.stringify(new URL('../src/managed-host.js', import.meta.url).href)})
      globalThis.fetch = async () => {
        process.kill(Number(process.argv[1]), 'SIGTERM')
        return { status: 204 }
      }
      process.exitCode = await managedHostCommand({ command: 'stop', home: process.env.HARNESSDESK_HOME })
    `, String(host.pid)], { env, stdio: ['ignore', 'ignore', 'inherit'] })
    stopExit = once(stop, 'exit')
    assert.equal((await saving)[0], 'saving')
    const releasing = next()
    host.send('finish')
    assert.equal((await releasing)[0], 'releasing')
    assert.equal(await Promise.race([stopExit, wait(500, 'waiting')]), 'waiting')
    assert.equal(managedHomeInUse(home), true)
    host.send('finish')
    assert.deepEqual(await stopExit, [0, null])
    await assert.rejects(stat(join(home, 'desk-writer.lock')), { code: 'ENOENT' })

    const nextHost = spawn(process.execPath, ['--input-type=module', '-e', script, '--', '--ui', home, '__managed-serve', '--unlock'], {
      env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    })
    restart = nextHost
    restartExit = once(nextHost, 'exit')
    const nextRestart = () => once(nextHost, 'message', { signal: AbortSignal.timeout(5000) })
    assert.equal((await nextRestart())[0], 'passphrase wanted')
    const ready = nextRestart()
    restart.send({ passphrase: 'placeholder passphrase' })
    assert.equal((await ready)[0], 'ready')
    const savingAgain = nextRestart()
    restart.kill('SIGTERM')
    assert.equal((await savingAgain)[0], 'saving')
    const releasingAgain = nextRestart()
    restart.send('finish')
    assert.equal((await releasingAgain)[0], 'releasing')
    restart.send('finish')
    assert.deepEqual(await restartExit, [0, null])
    assert.equal(managedHomeInUse(home), false)
  } finally {
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL')
    if (stop?.exitCode === null && stop.signalCode === null) stop.kill('SIGKILL')
    if (restart?.exitCode === null && restart.signalCode === null) restart.kill('SIGKILL')
    await hostExit
    await stopExit
    await restartExit
  }
})
