import assert from 'node:assert/strict'
import childProcess, { execFileSync, spawn } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'

import { keptTail } from '../src/evidence/records.js'
import { checkEnvironment, runCommand, TAIL_LIMIT } from '../src/evidence/run.js'
import { recordCheckProcess } from '../src/evidence/check-processes.js'
import { tempDir } from './scratch.js'

/*
 * The runner an approved check goes through: its status, the end of what it
 * said, an environment of its own, and its process group stopped with it —
 * the group, and nothing wider.
 */

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
  }

  // kill(pid, 0) still finds a killed child until launchd reaps it, while the
  // run's own kill(-pgid, 0) already skips it (EPERM for a group of only such
  // processes) and counts it gone. Under load it was measured as a zombie (Z),
  // and as `?E 1 <pgid> (sleep)`: E is macOS ps(1)'s "trying to exit". A Z, an
  // X (dead, on Linux) or an E process can never run again, so it is gone.
  try {
    const state = execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim()
    return state.length > 0 && !state.startsWith('Z') && !state.startsWith('X') && !state.includes('E')
  } catch (error) {
    // `ps` exits 1 and prints nothing when the pid is gone, reaped since the
    // kill above. Any other failure (a sandbox, no `ps`) cannot tell a zombie
    // from a live process, so it answers alive: "gone" is what tests assert.
    const { status, stdout } = error as { status?: number; stdout?: string | Buffer }
    return !(status === 1 && String(stdout ?? '').trim() === '')
  }
}

test('a child that has exited but is not yet reaped is gone, though kill(pid, 0) still finds it', async (t) => {
  try {
    execFileSync('python3', ['--version'], { stdio: 'ignore' })
  } catch {
    t.skip('python3 is not on PATH')
    return
  }

  const parent = spawn('python3', [
    '-c',
    'import os, time\npid = os.fork()\nif pid == 0:\n    os._exit(0)\nwhile os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT) is None:\n    time.sleep(0.01)\nprint(pid, flush=True)\ntime.sleep(30)',
  ], { stdio: ['ignore', 'pipe', 'ignore'] })
  t.after(() => {
    try {
      process.kill(parent.pid!, 'SIGKILL')
    } catch {
      // Gone already.
    }
  })

  let output = ''
  const pidLine = new Promise<string>((resolve, reject) => {
    parent.stdout!.setEncoding('utf8')
    parent.stdout!.on('data', (chunk: string) => {
      output += chunk
      const newline = output.indexOf('\n')
      if (newline !== -1) resolve(output.slice(0, newline))
    })
    parent.once('error', reject)
    parent.once('exit', (code) => reject(new Error(`python3 exited before printing a child pid (${code})`)))
  })
  const zombie = Number(await pidLine)
  assert.ok(Number.isInteger(zombie) && zombie > 0, 'python3 printed the forked child pid')

  const deadline = Date.now() + 5_000
  let state = ''
  while (Date.now() < deadline) {
    try {
      state = execFileSync('ps', ['-o', 'stat=', '-p', String(zombie)], { encoding: 'utf8' }).trim()
    } catch {
      t.skip('ps cannot run here, so a zombie cannot be told from a live process')
      return
    }
    if (state.startsWith('Z')) break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.ok(state.startsWith('Z'), `ps reports the unreaped child as a zombie; got ${JSON.stringify(state)}`)
  assert.doesNotThrow(() => process.kill(zombie, 0), 'kill(pid, 0) still succeeds for this zombie')
  assert.equal(alive(zombie), false, 'a zombie is gone even though kill(pid, 0) found it')
})

test('a process the test may not signal is not taken for gone', (t) => {
  let code: string | undefined
  try {
    process.kill(1, 0)
  } catch (error) {
    code = (error as NodeJS.ErrnoException).code
  }
  if (code !== 'EPERM') {
    t.skip('this user may signal pid 1, so EPERM cannot be shown here')
    return
  }
  assert.equal(alive(1), true, 'only ESRCH proves a process is gone')
})

test('a live process is still alive when `ps` cannot run to tell it from a zombie', (t) => {
  const live = spawn('sleep', ['30'], { stdio: 'ignore' })
  const path = process.env['PATH']
  t.after(() => {
    if (path === undefined) delete process.env['PATH']
    else process.env['PATH'] = path
    live.kill('SIGKILL')
  })
  // An empty PATH is what a sandbox without `ps` looks like to the helper.
  process.env['PATH'] = ''
  assert.equal(alive(live.pid!), true, 'a check that cannot run never makes "gone" true')
})

test('a command exits with its status and the end of what it printed, both streams', async () => {
  const cwd = tempDir('hd-run-')
  assert.deepEqual(await runCommand("printf 'one\\n'; echo two >&2; exit 3", { cwd, timeoutSec: 10 }), {
    exit: 3,
    timedOut: false,
    tail: 'one\ntwo\n',
  })
  assert.equal((await runCommand('true', { cwd, timeoutSec: 10 })).exit, 0)
})

test('a command that runs past its time is stopped, with everything it started', async () => {
  const cwd = tempDir('hd-run-')
  const run = await runCommand('sleep 30 & echo $! > child.pid; wait', { cwd, timeoutSec: 1 })
  assert.equal(run.exit, null)
  assert.equal(run.timedOut, true)
  assert.match(run.tail, /It ran past 1s and was stopped\.$/)
  const child = Number(await readFile(join(cwd, 'child.pid'), 'utf8'))
  assert.equal(alive(child), false, 'the run does not answer until the child it started is gone')
})

test('a child still holding its output after the shell exits does not hold the check open', async () => {
  const cwd = tempDir('hd-run-')
  const started = Date.now()
  const run = await runCommand('sleep 30 & echo $! > child.pid; exit 0', { cwd, timeoutSec: 20 })
  assert.equal(run.exit, 0)
  assert.ok(Date.now() - started < 5_000, 'it answered once the shell was done, not when the child was')
  assert.equal(alive(Number(await readFile(join(cwd, 'child.pid'), 'utf8'))), false, 'the held pipe is closed and its child is gone')
})

test('a command that could not start says why, and has no status', async () => {
  const run = await runCommand('true', { cwd: join(tempDir('hd-run-'), 'not-here'), timeoutSec: 5 })
  assert.equal(run.exit, null)
  assert.equal(run.timedOut, false)
  assert.match(run.tail, /^It did not start: /)
})

test('only the last of a long output is kept, and without its colour codes', async () => {
  const cwd = tempDir('hd-run-')
  const script = "i=0; while [ $i -lt 3000 ]; do echo line-$i; i=$((i+1)); done; printf '\\033[31mcolour-sentinel\\033[0m\\n'"
  const run = await runCommand(script, { cwd, timeoutSec: 20 })
  assert.equal(run.exit, 0)
  // The last 4,000 characters, less the line the cut fell in: a record never begins in the middle of a line.
  assert.ok(run.tail.length <= TAIL_LIMIT && run.tail.length > TAIL_LIMIT - 12, String(run.tail.length))
  assert.match(run.tail.split('\n')[0]!, /^line-\d{4}$/)
  assert.ok(run.tail.includes('colour-sentinel'))
  assert.equal(run.tail.includes('\x1b'), false)
})

test('output cut before its colour codes are taken out still begins with a whole line, however short it ends up', async () => {
  const cwd = tempDir('hd-run-')
  // Each line is mostly colour codes: 21,000 characters as printed, about 3,000 once they are gone. The runner keeps
  // the last 16,000 as printed, so its cut falls inside a line, and what is left of that line has lost its start.
  await writeFile(join(cwd, 'coloured.cjs'), "for (let i = 0; i < 200; i++) process.stdout.write('START-' + i + '\\x1b[31m\\x1b[0m'.repeat(10) + '-END\\n')\n")
  const run = await runCommand('node coloured.cjs', { cwd, timeoutSec: 20 })
  assert.equal(run.exit, 0)
  const lines = run.tail.trimEnd().split('\n')
  assert.ok(run.tail.length < TAIL_LIMIT && lines.length > 100, `${run.tail.length} characters, ${lines.length} lines`)
  assert.deepEqual(lines.filter(line => !/^START-\d+-END$/.test(line)), [], 'every line kept is a whole one')
})

test('the kept end of a text is whole lines: cut, it loses the line the cut fell in', () => {
  assert.equal(keptTail('one\ntwo\nthree', 100), 'one\ntwo\nthree', 'not cut: as it is')
  assert.equal(keptTail('one\ntwo\nthree', 7), 'three', 'cut inside "two"')
  assert.equal(keptTail('one\ntwo\nthree', 9), 'two\nthree', 'cut exactly at a line’s start keeps that line')
  assert.equal(keptTail('one long line with no end', 8), '', 'nothing whole is left')
  assert.equal(keptTail('ne\ntwo', 100, true), 'two', 'cut before it got here: its first line is not to be trusted')
  assert.equal(keptTail('', 10), '')
})

test('the retained tail has no Unicode C1, string, or incomplete terminal controls', async () => {
  const cwd = tempDir('hd-run-')
  await writeFile(
    join(cwd, 'controls.cjs'),
    "process.stdout.write('left\\u009b31mred\\u009b0m\\x1b]0;title\\x07 right\\x1b[31')\n",
  )
  const run = await runCommand(`${JSON.stringify(process.execPath)} controls.cjs`, { cwd, timeoutSec: 10 })
  assert.equal(run.tail, 'leftred right')
  assert.doesNotMatch(run.tail, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/)
})

test('a check the desk stops is stopped at once, with everything it started', async () => {
  const cwd = tempDir('hd-run-')
  const stop = new AbortController()
  const running = runCommand('sleep 30 & echo $! > child.pid; wait', { cwd, timeoutSec: 60, signal: stop.signal })
  await new Promise((resolve) => setTimeout(resolve, 300))
  stop.abort()
  const run = await running
  assert.equal(run.exit, null)
  assert.equal(run.timedOut, false)
  assert.match(run.tail, /It was stopped: the desk closed\.$/)
  assert.equal(alive(Number(await readFile(join(cwd, 'child.pid'), 'utf8'))), false, 'the stop does not answer before the child is gone')
})

test("a check's environment is built from a short list of names: nothing else of the desk's reaches it", () => {
  const desk = {
    PATH: '/usr/bin:/bin',
    HOME: '/home/alice',
    LANG: 'en_GB.UTF-8',
    TERM: 'xterm-256color',
    HARNESSDESK_HOME: '/home/alice/.harnessdesk',
    HARNESSDESK_PORT: '4870',
    GITHUB_TOKEN: 'ghp_secret',
    GH_TOKEN: 'gho_secret',
    ANTHROPIC_API_KEY: 'sk-ant-secret',
    OPENAI_API_KEY: 'sk-secret',
    NODE_OPTIONS: '--require /tmp/x.js',
    ELECTRON_RUN_AS_NODE: '1',
    CLAUDECODE: '1',
  }
  assert.deepEqual(checkEnvironment(desk), { TERM: 'dumb', PATH: '/usr/bin:/bin', HOME: '/home/alice', LANG: 'en_GB.UTF-8' })
})

for (const advisory of [true, false]) {
  test(`a Flow command without a launch journal receives its advisory flag (${advisory})`, async () => {
    const where = { cwd: tempDir('hd-run-advisory-'), timeoutSec: 5, flowAdvisory: advisory }
    const result = await runCommand('printf "%s" "$HARNESSDESK_FLOW_ADVISORY"', where)
    assert.equal(result.exit, 0)
    assert.equal(result.tail, advisory ? '1' : '0')
  })
}

test("the command itself sees only that environment: a secret in the desk's is not there", async (t) => {
  const names = ['HARNESSDESK_HOME', 'HARNESSDESK_CORRELATION', 'HARNESSDESK_FLOW_ADVISORY', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY', 'NODE_OPTIONS']
  const before = Object.fromEntries(names.map((name) => [name, process.env[name]]))
  t.after(() => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })
  for (const name of names) process.env[name] = name === 'NODE_OPTIONS' ? '--no-warnings' : `canary-${name}`
  const run = await runCommand('env', { cwd: tempDir('hd-run-'), timeoutSec: 10 })
  assert.equal(run.exit, 0)
  const seen = new Set(run.tail.split('\n').map((line) => line.split('=')[0]))
  for (const name of names) assert.equal(seen.has(name), false, `${name} reached the check`)
  assert.equal(run.tail.includes('canary-'), false)
  assert.ok(seen.has('PATH') && seen.has('HOME'), 'what a command needs to find its tools is there')
  assert.match(run.tail, /^TERM=dumb$/m)
})

test('a process that leaves the group is not stopped with it: the guarantee is the group, and nothing wider', async (t) => {
  const cwd = tempDir('hd-run-')
  // A daemon: a process in a session of its own, which a group kill does not reach.
  await writeFile(
    join(cwd, 'escape.cjs'),
    `const { spawn } = require('node:child_process')
const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { detached: true, stdio: 'ignore' })
require('node:fs').writeFileSync('escaped.pid', String(child.pid))
child.unref()
`,
  )
  const run = await runCommand(`${JSON.stringify(process.execPath)} escape.cjs; sleep 30`, { cwd, timeoutSec: 1 })
  assert.equal(run.timedOut, true)
  const escaped = Number(await readFile(join(cwd, 'escaped.pid'), 'utf8'))
  t.after(() => {
    try {
      process.kill(escaped, 'SIGKILL')
    } catch {
      // Gone already.
    }
  })
  assert.equal(alive(escaped), true, 'this is the documented limit, not a promise: a daemon outlives its check')
})

test('a check asked to start after the desk has begun closing never starts', async () => {
  const cwd = tempDir('hd-run-')
  const stop = new AbortController()
  stop.abort()
  const run = await runCommand('touch started', { cwd, timeoutSec: 10, signal: stop.signal })
  assert.deepEqual(run, { exit: null, timedOut: false, tail: 'It was stopped: the desk closed.' })
  await assert.rejects(readFile(join(cwd, 'started')))
})

test('a durable check launch records its pgid before running the command and announces launch before exit', async () => {
  const dir = tempDir('hd-check-launch-')
  const controller = new AbortController()
  let announced = false
  const where = {
    cwd: dir, timeoutSec: 30, signal: controller.signal,
    processDir: join(dir, 'processes'),
    onStarted: () => { announced = true },
  }
  const running = runCommand('sleep 30', where)
  try {
    const deadline = Date.now() + 1000
    while (!announced && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(announced, true, 'launch is acknowledged without waiting for exit')
    const { readdir } = await import('node:fs/promises')
    const records = await readdir(where.processDir)
    assert.equal(records.length, 1, 'the exact group is durably recoverable')
    const saved = JSON.parse(await readFile(join(where.processDir, records[0]!), 'utf8')) as { pgid: number }
    assert.ok(saved.pgid > 1)
    assert.doesNotThrow(() => process.kill(-saved.pgid, 0), 'that group exists')
  } finally {
    controller.abort()
    await running
  }
})

test('a durable launch preserves the command’s nonzero status and cannot execute if its journal cannot be saved', async () => {
  const dir = tempDir('hd-check-status-')
  const result = await runCommand('exit 7', { cwd: dir, timeoutSec: 5, processDir: join(dir, 'processes') })
  assert.equal(result.exit, 7, 'the waiting shell must preserve its child’s status')
  await writeFile(join(dir, 'not-a-directory'), 'staged storage fault')
  let started = false
  const refused = await runCommand('touch forbidden', { cwd: dir, timeoutSec: 5, processDir: join(dir, 'not-a-directory', 'processes'), onStarted: () => { started = true } })
  assert.equal(started, false)
  assert.equal(refused.exit, null)
  await assert.rejects(readFile(join(dir, 'forbidden')))
})

test('journal admission allows sibling cards but refuses a second check on the same recorded card', async () => {
  const cwd = tempDir('hd-check-sibling-')
  const processDir = join(cwd, 'processes')
  const controller = new AbortController()
  const tasks: Promise<unknown>[] = []
  try {
    for (const card of [3, 4]) {
      let launched!: () => void
      const launch = new Promise<void>((resolve) => { launched = resolve })
      tasks.push(runCommand('sleep 30', { cwd, timeoutSec: 30, processDir, processOwner: { board: 'goal-1', card }, signal: controller.signal, onStarted: launched }))
      await launch
    }
    assert.equal((await readdir(processDir)).length, 2)
    await assert.rejects(runCommand('touch duplicate', { cwd, timeoutSec: 5, processDir, processOwner: { board: 'goal-1', card: 3 } }), /cleanup/)
    await assert.rejects(readFile(join(cwd, 'duplicate')))
  } finally {
    controller.abort()
    await Promise.all(tasks)
  }
})

test('a mismatched recorded leader never blocks or signals an unrelated live process group', async (t) => {
  const cwd = tempDir('hd-check-reused-leader-')
  const processDir = join(cwd, 'processes')
  const owner = { board: 'goal-1', card: 3 }
  const other = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' })
  t.after(() => other.kill('SIGKILL'))
  await new Promise<void>((resolve) => other.once('spawn', resolve))
  recordCheckProcess(processDir, other.pid!, owner)
  const [file] = await readdir(processDir)
  const path = join(processDir, file!)
  const recorded = JSON.parse(await readFile(path, 'utf8')) as { identity: string }
  await writeFile(path, JSON.stringify({ ...recorded, identity: '0'.repeat(64) }))
  const kill = process.kill.bind(process)
  const signals: unknown[] = []
  t.mock.method(process, 'kill', (pid: number, signal?: NodeJS.Signals | number) => {
    if (pid === -other.pid! && signal !== 0) signals.push(signal)
    return kill(pid, signal)
  })
  assert.equal((await runCommand('true', { cwd, timeoutSec: 5, processDir, processOwner: owner })).exit, 0)
  assert.deepEqual(signals, [])
  assert.doesNotThrow(() => kill(other.pid!, 0))
})

for (const ending of ['completion', 'timeout'] as const) {
  for (const members of ['live', 'unreadable', 'gone'] as const) {
    test(`live ${ending} cleanup under EPERM keeps its journal unless the group is proven gone (${members})`, async (t) => {
      const dir = tempDir('hd-check-live-probe-')
      const processDir = join(dir, 'processes')
      const kill = process.kill.bind(process)
      const ps = childProcess.execFileSync
      let pgid = 0
      t.mock.method(process, 'kill', (pid: number, signal?: NodeJS.Signals | number) => {
        if (pgid && pid === -pgid && signal === 0) throw Object.assign(new Error('staged permission refusal'), { code: 'EPERM' })
        return kill(pid, signal)
      })
      // A different-uid member may remain after an otherwise successful group
      // signal. Stage that process-table observation around a real launch/kill.
      const table = t.mock.method(childProcess, 'execFileSync', (...args: Parameters<typeof ps>) => {
        if (args[0] === 'ps' && args[1]?.[0] === '-axo') {
          if (members === 'unreadable') throw new Error('staged process table failure')
          return `${pgid} ${members === 'live' ? 'S' : 'Z'}\n`
        }
        return ps(...args)
      })
      syncBuiltinESMExports()
      try {
        const where = {
          cwd: dir, timeoutSec: ending === 'completion' ? 5 : 1, processDir,
          processOwner: { board: 'goal-1', card: 3 },
          onStarted: () => {
            const [file] = readdirSync(processDir)
            pgid = (JSON.parse(readFileSync(join(processDir, file!), 'utf8')) as { pgid: number }).pgid
          },
        }
        const running = runCommand(ending === 'completion' ? 'true' : 'exec sleep 30', where)
        if (members === 'gone') {
          const result = await running
          assert.equal(result.exit, ending === 'completion' ? 0 : null)
          assert.equal(result.timedOut, ending === 'timeout')
          assert.deepEqual(await readdir(processDir), [])
        } else {
          await assert.rejects(running, /process group.*not.*(?:confirm|prove)|cleanup.*not/i)
          assert.equal((await readdir(processDir)).length, 1, 'uncertain cleanup retains the durable launch record')
          let startedAgain = false
          await assert.rejects(runCommand('touch duplicate', { ...where, onStarted: () => { startedAgain = true } }), /cleanup|previous check/i)
          assert.equal(startedAgain, false, 'a matching retry cannot launch while cleanup is unresolved')
          await assert.rejects(readFile(join(dir, 'duplicate')))
          assert.equal((await readdir(processDir)).length, 1, 'the retry leaves the original record intact')
        }
      } finally {
        table.mock.restore()
        syncBuiltinESMExports()
        if (pgid) { try { kill(-pgid, 'SIGKILL') } catch { /* Gone. */ } }
      }
    })
  }
}
