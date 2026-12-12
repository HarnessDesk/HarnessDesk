import assert from 'node:assert/strict'
import { test } from 'node:test'

import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Logger, rotatedLogName } from '../src/log.js'

/**
 * A console that has gone away must not become the caller's problem.
 *
 * The desk is routinely started detached, and when its parent exits the pipe
 * behind stdout breaks. `write` then raises EPIPE at whatever line asked for
 * a log — and the one line that logs unconditionally is the shell's
 * `uncaughtException` handler, which is how a broken pipe became a loop that
 * wrote 267,665 crash files and 1.0 GB of disk in six minutes (2026-09-13).
 */
const withBrokenConsole = (run: () => void): { calls: number } => {
  const stdout = process.stdout.write.bind(process.stdout)
  const stderr = process.stderr.write.bind(process.stderr)
  let calls = 0
  const broken = (): never => {
    calls += 1
    throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE', errno: -32, syscall: 'write' })
  }
  process.stdout.write = broken as typeof process.stdout.write
  process.stderr.write = broken as typeof process.stderr.write
  try {
    run()
  } finally {
    process.stdout.write = stdout
    process.stderr.write = stderr
  }
  return { calls }
}

test('a broken stdout does not throw out of the logger', () => {
  const logger = new Logger('test', { level: 'debug', file: null, console: true })
  const { calls } = withBrokenConsole(() => {
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      assert.doesNotThrow(() => logger[level](`a ${level} line`), `${level} threw out of the logger`)
    }
  })
  // The control: all four really did reach a stream that refused them.
  assert.equal(calls, 4)
})

test('a broken stdout does not stop the details being formatted, or the next line', () => {
  const logger = new Logger('test', { level: 'debug', file: null, console: true })
  withBrokenConsole(() => {
    assert.doesNotThrow(() => logger.error('with details', { a: 1, b: [2, 3] }))
  })
  // And the logger still works once the console comes back.
  const lines: string[] = []
  const stderr = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((chunk: string) => {
    lines.push(String(chunk))
    return true
  }) as typeof process.stderr.write
  try {
    logger.error('after the pipe came back')
  } finally {
    process.stderr.write = stderr
  }
  assert.equal(lines.length, 1)
  assert.match(lines[0] as string, /after the pipe came back/)
})

/**
 * The two tests above fake the broken pipe with a `write` that throws, and a
 * real one does not throw: on a pipe, Node dispatches the write, and the
 * EPIPE arrives afterwards as an `error` event on the stream. Nobody listened
 * for that event, so it became an uncaught exception; the shell's handler
 * logged it through the same console, which raised it again, until the storm
 * guard exited the app. Measured 2026-09-23 on a desk whose launcher had
 * exited: the first refused request after that — any refusal, since a refused
 * request is logged as a warning — took the whole app down with exit code 1
 * and 26 crash files in 3 ms.
 *
 * So this uses a real pipe and really closes it, in a child process, because
 * the process that dies is the one under test.
 */
test('a console pipe that closes under a running process does not take it down', async () => {
  const { spawn } = await import('node:child_process')
  const { mkdtemp, readFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'hd-log-pipe-'))
  const file = join(dir, 'host.ndjson')
  const log = new URL('../src/log.js', import.meta.url).href
  const script = `
    import { Logger } from ${JSON.stringify(log)}
    const logger = new Logger('pipe', { level: 'debug', file: ${JSON.stringify(file)}, console: true })
    logger.info('the console is there')
    process.stdin.once('data', async () => {
      for (let n = 0; n < 50; n += 1) {
        logger.warn('method failed', { n })
        logger.error('an error line', { n })
        await new Promise((resolve) => setTimeout(resolve, 2))
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
      logger.info('still here')
      await logger.flush()
      process.exit(0)
    })
  `
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['pipe', 'pipe', 'pipe'] })
  try {
    // Wait until the console really carried a line, so the pipe is proven open first.
    await new Promise<void>((resolve, reject) => {
      child.stdout.once('data', () => resolve())
      child.once('exit', (code) => reject(new Error(`the child exited early with ${code}`)))
    })
    // A launcher that exits closes the read ends; this is that, without the exit.
    child.stdout.destroy()
    child.stderr.destroy()
    child.stdin.write('go\n')
    const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) =>
      child.once('exit', (exitCode, exitSignal) => resolve([exitCode, exitSignal])))
    assert.deepEqual({ code, signal }, { code: 0, signal: null }, 'a closed console pipe took the process down')
    const records = (await readFile(file, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { message: string })
    // The file sink still has every line, and says the console went away.
    assert.equal(records.filter((one) => one.message === 'method failed').length, 50)
    assert.ok(records.some((one) => one.message === 'still here'))
    assert.ok(records.some((one) => /console .*went away/.test(one.message)),
      'the log does not say its console went away')
  } finally {
    child.kill()
    await rm(dir, { recursive: true, force: true })
  }
})

/*
 * Last in this file on purpose: it retires this process's stderr, and a
 * console that has gone stays gone.
 */
test('a console-only logger does not use up the note that the console went away', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'hd-log-note-'))
  const file = join(dir, 'host.ndjson')
  const stderr = process.stderr.write.bind(process.stderr)
  process.stderr.write = (() => true) as typeof process.stderr.write
  try {
    const consoleOnly = new Logger('console-only', { level: 'debug', file: null, console: true })
    const withFile = new Logger('with-file', { level: 'debug', file, console: true })
    consoleOnly.warn('the console is there')
    process.stderr.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
    consoleOnly.warn('after the console went away')
    withFile.warn('a line for the file')
    await withFile.flush()
    const records = (await readFile(file, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { message: string })
    assert.ok(records.some((one) => /console behind stderr went away/.test(one.message)),
      'the console-only logger used up the note, so no file ever said it')
  } finally {
    process.stderr.write = stderr
    await rm(dir, { recursive: true, force: true })
  }
})

/**
 * The file sink is set aside once it passes its limit, keeping two older
 * files and nothing beyond them, so a long-running desk's log stops growing
 * (measured 2026-11-21: one `host.ndjson` had reached 89 MB).
 */
const messages = async (path: string): Promise<string[]> =>
  (await readFile(path, 'utf8').catch(() => ''))
    .split('\n')
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as { message: string }).message)

const keptInOrder = async (file: string): Promise<string[]> => [
  ...(await messages(rotatedLogName(file, 2))),
  ...(await messages(rotatedLogName(file, 1))),
  ...(await messages(file)),
]

/** The kept lines are an unbroken run ending at the newest one: nothing split, lost or reordered. */
const assertTail = (kept: string[], total: number): void => {
  assert.equal(kept.at(-1), `line ${total - 1}`)
  const first = Number(kept[0]!.split(' ')[1])
  assert.ok(first > 0, 'the oldest lines are gone')
  assert.deepEqual(kept, Array.from({ length: total - first }, (_, i) => `line ${first + i}`))
}

test('the log file is set aside at its limit, and only two older files are kept', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-log-rotate-'))
  try {
    const file = join(dir, 'host.ndjson')
    const log = new Logger('host', { file, console: false, fileLimitBytes: 400 })
    for (let i = 0; i < 40; i += 1) log.info(`line ${i}`)
    await log.flush()

    assert.deepEqual((await readdir(dir)).sort(), ['host.1.ndjson', 'host.2.ndjson', 'host.ndjson'])
    assertTail(await keptInOrder(file), 40)
    for (const name of [file, rotatedLogName(file, 1), rotatedLogName(file, 2)]) {
      assert.ok((await readFile(name)).byteLength <= 400, `${name} stays within its limit`)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('child loggers share the file, its count and its order', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-log-child-'))
  try {
    const file = join(dir, 'host.ndjson')
    const root = new Logger('host', { file, console: false, fileLimitBytes: 600 })
    const children = [root.child('a'), root.child('b'), root.child('c')]
    for (let i = 0; i < 30; i += 1) children[i % 3]!.info(`line ${i}`)
    // Flushing the root waits for the lines its children queued.
    await root.flush()

    assertTail(await keptInOrder(file), 30)
    assert.ok((await readFile(file)).byteLength <= 600)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a file already past its limit is set aside on the first write', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-log-existing-'))
  try {
    const file = join(dir, 'host.ndjson')
    await writeFile(file, `${JSON.stringify({ message: 'from before' })}\n`.repeat(20))
    const log = new Logger('host', { file, console: false, fileLimitBytes: 200 })
    log.info('after')
    await log.flush()

    assert.deepEqual(await messages(file), ['after'])
    assert.equal((await messages(rotatedLogName(file, 1))).length, 20)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('history reaches into the set-aside files right after a rotation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-log-history-'))
  try {
    const file = join(dir, 'host.ndjson')
    const log = new Logger('host', { file, console: false, fileLimitBytes: 400 })
    for (let i = 0; i < 40; i += 1) log.info(`line ${i}`)
    await log.flush()

    const read = async (lines: number): Promise<string[]> =>
      (await log.history(lines))
        .split('\n')
        .filter(Boolean)
        .map((line) => (JSON.parse(line) as { message: string }).message)
    // Asking for more than the current file holds brings in older files, oldest first.
    const recent = await read(500)
    assert.deepEqual(recent, await keptInOrder(file))
    // Asking for a few stops at the current file once it has enough.
    const current = await messages(file)
    assert.deepEqual(await read(1), current)
    assert.equal(await new Logger('console-only', { console: false }).history(), '')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('history taken while appends are still rotating sees each line once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-log-history-race-'))
  try {
    const file = join(dir, 'host.ndjson')
    const log = new Logger('host', { file, console: false, fileLimitBytes: 400 })
    for (let i = 0; i < 40; i += 1) log.info(`line ${i}`)
    // Asked before any append has finished: it waits its turn behind them.
    const pending = log.history(500)
    for (let i = 40; i < 60; i += 1) log.info(`line ${i}`)
    const seen = (await pending)
      .split('\n')
      .filter(Boolean)
      .map((line) => (JSON.parse(line) as { message: string }).message)
    assert.equal(new Set(seen).size, seen.length, 'no line is read twice')
    assertTail(seen, 40)
    await log.flush()
    assertTail(await keptInOrder(file), 60)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('one record larger than the limit is cut down, not written whole', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-log-oversized-'))
  try {
    const file = join(dir, 'host.ndjson')
    const log = new Logger('host', { file, console: false, fileLimitBytes: 2000 })
    log.info('before')
    log.error('x'.repeat(10_000), { blob: 'y'.repeat(10_000) })
    log.info('after')
    await log.flush()

    assert.ok((await readFile(file)).byteLength <= 2000, 'the file stays within its limit')
    const records = (await keptInOrder(file)).length
    assert.equal(records, 3)
    const cut = (await readFile(file, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { level: string; message: string; truncated?: number; details?: unknown })
      .find((record) => record.level === 'error')!
    assert.ok(cut.truncated! > 20_000, 'it says how large the record was')
    assert.ok(cut.message.startsWith('xxx') && cut.message.length < 2000)
    assert.equal(cut.details, undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
