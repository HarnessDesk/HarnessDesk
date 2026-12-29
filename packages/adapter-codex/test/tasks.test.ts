import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { AgentEvent, BackgroundTask } from '@harnessdesk/protocol'

import { CodexRuntime } from '../src/index.js'
import { CodexTasks, taskLabel } from '../src/tasks.js'

/**
 * Codex's background terminals as background tasks.
 *
 * The point under test is the join: Codex's list knows only what is *alive*
 * and its item stream knows only what *happened*, so neither alone can answer
 * "what is running, since when, and how did the last one end". The fake plays
 * both halves in the shapes the real app-server uses — a `unifiedExecStartup`
 * item with a `processId`, and a list that simply stops naming a process when
 * it dies.
 */

const FAKE = fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url))

const started = async (t: { after(fn: () => Promise<void>): void }): Promise<CodexRuntime> => {
  const runtime = new CodexRuntime({ binaryPath: FAKE, clientName: 'harnessdesk-test' })
  t.after(() => runtime.dispose())
  await runtime.start()
  return runtime
}

const record = (runtime: CodexRuntime) => {
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  return events
}

const settle = async (
  read: () => Promise<readonly BackgroundTask[]>,
  predicate: (tasks: readonly BackgroundTask[]) => boolean,
  what: string,
  timeoutMs = 5_000,
): Promise<readonly BackgroundTask[]> => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const tasks = await read()
    if (predicate(tasks)) return tasks
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; last was ${JSON.stringify(tasks)}`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

const ask = async (
  session: { send(input: readonly { type: 'text'; text: string }[]): Promise<unknown> },
  text: string,
): Promise<void> => {
  await session.send([{ type: 'text', text }])
  await new Promise((resolve) => setTimeout(resolve, 60))
}

test('the runtime says it keeps a background-task registry', async (t) => {
  const runtime = await started(t)
  assert.equal(runtime.info.capabilities.backgroundTasks, true)
})

test('a shell session the agent leaves running is a task, with what the poll knows about it', async (t) => {
  const runtime = await started(t)
  const events = record(runtime)
  const session = await runtime.createSession({ cwd: '/w' })

  await ask(session, 'bg tail -f server.log')
  const tasks = await settle(
    () => runtime.tasks.list(session.id),
    (list) => list.length === 1,
    'the shell session to be listed',
  )

  const [task] = tasks
  assert.equal(task?.state, 'running')
  assert.equal(task?.kind, 'command')
  assert.equal(task?.label, 'tail -f server.log')
  assert.equal(task?.cwd, '/w')
  assert.equal(task?.stoppable, true)
  // The item stream is where the transcript row comes from; the poll is where
  // the process figures do. Both halves, or the panel is missing one of them.
  assert.equal(task?.itemId, 'call-bg1')
  assert.equal(task?.osPid, 40001)
  assert.equal(task?.rssKb, 20480)
  assert.ok(typeof task?.startedAt === 'number' && task.startedAt > 0)

  // And it was announced, not only answerable — a panel that had to poll would
  // be a panel that is always a few seconds behind.
  const announced = events.filter(
    (event): event is Extract<AgentEvent, { type: 'session/tasks' }> => event.type === 'session/tasks',
  )
  assert.ok(announced.length > 0, 'the runtime announced the list')
  assert.equal(announced[announced.length - 1]?.sessionId, session.id)
})

test('a process that dies is finished, because the list stops naming it', async (t) => {
  const runtime = await started(t)
  const session = await runtime.createSession({ cwd: '/w' })

  await ask(session, 'bg sleep 600')
  const [running] = await settle(() => runtime.tasks.list(session.id), (list) => list.length === 1, 'a running task')

  await ask(session, `endbg ${running!.id}`)
  const finished = await settle(
    () => runtime.tasks.list(session.id),
    (list) => list.every((task) => task.state !== 'running'),
    'the task to be noticed gone',
  )
  assert.equal(finished[0]?.state, 'completed')
  assert.equal(finished[0]?.stoppable, false)
  assert.ok(typeof finished[0]?.endedAt === 'number')
  // Codex forgets the process entirely, so the live figures go with it rather
  // than freezing at whatever the last poll happened to catch.
  assert.equal(finished[0]?.osPid, undefined)
})

// Blind test round 26: Codex opens every command as a shell session, so a
// one-line `rg` that found nothing (exit 1) read as "Background tasks — 1
// failed" after a one-sentence question. A command that ends inside its own
// turn belongs to the transcript, not to the list of work that outlives it.
test('a command that ends inside its own turn is not a background task, even when it failed', async (t) => {
  const runtime = await started(t)
  const session = await runtime.createSession({ cwd: '/w' })

  await ask(session, 'failbg rg -n missing src/main.js')
  await ask(session, 'bg tail -f server.log')
  const tasks = await settle(() => runtime.tasks.list(session.id), (list) => list.length >= 1, 'the shell session')
  assert.deepEqual(tasks.map((task) => [task.label, task.state]), [['tail -f server.log', 'running']])
  // A later poll has nothing to bring back: the failed command is gone, not waiting. `list` runs that poll itself.
  assert.deepEqual((await runtime.tasks.list(session.id)).map((task) => task.label), ['tail -f server.log'])
})

test('a preview server interrupted by the agent is stopped even when its item says failed', async (t) => {
  const runtime = await started(t)
  const session = await runtime.createSession({ cwd: '/w' })
  await ask(session, 'bg pnpm dev --port 5173')
  const [server] = await settle(() => runtime.tasks.list(session.id), list => list[0]?.state === 'running', 'the preview server')
  await ask(session, `stopbg ${server!.id}`)
  const [stopped] = await settle(() => runtime.tasks.list(session.id), list => list[0] !== undefined && list[0].state !== 'running', 'the interrupted server')
  assert.deepEqual([stopped?.state, stopped?.exitCode, stopped?.stoppable], ['stopped', 130, false])
})

test('a session that outlived its turn and then ended badly is failed, with its exit code', async (t) => {
  const runtime = await started(t)
  const session = await runtime.createSession({ cwd: '/w' })

  await ask(session, 'bg ./serve --port 9')
  const [running] = await settle(() => runtime.tasks.list(session.id), (list) => list.length === 1, 'a running task')
  await ask(session, `crashbg ${running!.id}`)
  const [failed] = await settle(
    () => runtime.tasks.list(session.id),
    (list) => list[0]?.state !== 'running',
    'the session to end',
  )
  assert.equal(failed?.state, 'failed')
  assert.equal(failed?.label, './serve --port 9')
  assert.equal(failed?.exitCode, 2)
  assert.equal(failed?.output, 'boom\n')
})

// Codex's schema does not say whether a startup item completes when its
// process exits or as soon as the process is up. Under the second, an item
// that ends inside its turn is a dev server still running, not a finished
// command: the live list decides, and the startup's exit 0 is not the task's.
test('a startup item that completes at once while its process runs on is still a running task', async (t) => {
  const runtime = await started(t)
  const session = await runtime.createSession({ cwd: '/w' })

  await ask(session, 'bgstart pnpm dev')
  const [running] = await settle(() => runtime.tasks.list(session.id), (list) => list.length === 1, 'the running session')
  assert.deepEqual([running?.label, running?.state, running?.exitCode], ['pnpm dev', 'running', undefined])
  // Still the session the item started, not one a later poll found and adopted with nothing known about it.
  assert.equal(running?.itemId, 'call-bg1')
  await ask(session, `endbg ${running!.id}`)
  const [ended] = await settle(() => runtime.tasks.list(session.id), (list) => list[0]?.state !== 'running', 'the session to end')
  assert.equal(ended?.state, 'completed')
})

// After a reconnect or resume the client may never have seen a session start.
// When its item then ends badly, longer ago than the turn running began, it
// failed outside its own turn and is listed rather than dropped.
test('a session whose start was never seen and that then fails is listed as failed', async (t) => {
  const runtime = await started(t)
  const session = await runtime.createSession({ cwd: '/w' })

  // No list read in between: nothing has polled the orphan into view.
  await ask(session, 'orphanbg ./worker --queue jobs')
  await ask(session, 'crashbg 1001')
  const [failed] = await settle(() => runtime.tasks.list(session.id), (list) => list.length === 1 && list[0]?.state !== 'running', 'the failure')
  assert.deepEqual([failed?.label, failed?.state, failed?.exitCode], ['./worker --queue jobs', 'failed', 2])
})

// A session counted into a turn whose end never arrived (a reconnect, a crash) is not hidden for good: a poll that
// finds it alive with no turn running on its thread lists it.
test('a live session counted into a turn that never ended is listed once a poll finds it with no turn running', async () => {
  const alive = new Set<string>()
  const server = { request: async (method: string) => method === 'thread/backgroundTerminals/list'
    ? { data: [...alive].map((processId) => ({ processId, command: 'tail -f server.log', cwd: '/w', osPid: 1, cpuPercent: 0, rssKb: 1 })), nextCursor: null }
    : { terminated: false } } as unknown as ConstructorParameters<typeof CodexTasks>[0]
  const tasks = new CodexTasks(server, () => {})
  const item = (processId: string) => ({ type: 'commandExecution', id: `call-${processId}`, source: 'unifiedExecStartup', processId, command: 'tail -f server.log',
    cwd: '/w', status: 'inProgress', aggregatedOutput: null, exitCode: null, durationMs: null }) as never
  const thread = 'thread-1' as never
  try {
    // Inside a turn the desk saw start, a running session stays the turn's own.
    tasks.noteTurnStarted('thread-1', 'turn-1')
    alive.add('p1')
    tasks.noteItem('thread-1', item('p1'), false, 'turn-1')
    assert.deepEqual((await tasks.list(thread)).map((task) => task.id), [])
    // The turn's end is lost with the connection: once nothing is running on the thread, the poll lists it.
    tasks.forget('thread-1')
    alive.clear(); alive.add('p2')
    tasks.noteItem('thread-1', item('p2'), false)
    assert.deepEqual((await tasks.list(thread)).map((task) => [task.id, task.state]), [['p2', 'running']])
  } finally { tasks.dispose() }
})

test('a session whose process id arrives after its start is dated from the start', async () => {
  const server = { request: async (method: string) => method === 'thread/backgroundTerminals/list'
    ? { data: [{ processId: 'p1', command: 'xcodebuild build', cwd: '/w', osPid: 1, cpuPercent: 0, rssKb: 1 }], nextCursor: null }
    : { terminated: false } } as unknown as ConstructorParameters<typeof CodexTasks>[0]
  const tasks = new CodexTasks(server, () => {})
  const base = { type: 'commandExecution', id: 'call-x', source: 'unifiedExecStartup', command: 'xcodebuild build', cwd: '/w', status: 'inProgress', aggregatedOutput: null, exitCode: null, durationMs: null }
  try {
    tasks.noteItem('thread-1', { ...base, processId: null } as never, false)
    const before = Date.now()
    await new Promise((resolve) => setTimeout(resolve, 60))
    tasks.noteItem('thread-1', { ...base, processId: 'p1' } as never, false)
    const [task] = await tasks.list('thread-1' as never)
    assert.ok(task?.startedAt !== undefined && task.startedAt <= before, `started ${task?.startedAt} should not be after ${before}`)
  } finally { tasks.dispose() }
})

// The person's Stop ends the commands of the turn it stops. Codex tells such a command as failed, after the turn is
// over, and Background tasks listed the person's own Stop as a failure.
test('a command the person’s Stop ended is stopped, not failed', async () => {
  const alive = new Set<string>()
  const server = { request: async (method: string) => method === 'thread/backgroundTerminals/list'
    ? { data: [...alive].map((processId) => ({ itemId: `call-${processId}`, processId, command: 'sleep 60', cwd: '/w', osPid: 1, cpuPercent: 0, rssKb: 1 })), nextCursor: null }
    : { terminated: false } } as unknown as ConstructorParameters<typeof CodexTasks>[0]
  const tasks = new CodexTasks(server, () => {})
  const item = (processId: string, over: object = {}) => ({ type: 'commandExecution', id: `call-${processId}`, source: 'unifiedExecStartup', processId, command: 'sleep 60',
    cwd: '/w', status: 'inProgress', aggregatedOutput: null, exitCode: null, durationMs: null, ...over }) as never
  const ends = (processId: string, exitCode: number) => {
    alive.delete(processId)
    tasks.noteItem('thread-1', item(processId, { status: exitCode === 0 ? 'completed' : 'failed', exitCode, durationMs: 900 }), true, 'turn-2')
  }
  const states = async () => Object.fromEntries((await tasks.list('thread-1' as never)).map((task) => [task.id, [task.state, task.exitCode]]))
  try {
    // Left running by an earlier turn: Stop does not end it, and it can still fail on its own.
    tasks.noteTurnStarted('thread-1', 'turn-1')
    alive.add('earlier')
    tasks.noteItem('thread-1', item('earlier'), false, 'turn-1')
    tasks.noteTurnEnded('thread-1')
    tasks.noteTurnStarted('thread-1', 'turn-2')
    for (const id of ['failed', 'gone', 'finished']) { alive.add(id); tasks.noteItem('thread-1', item(id), false, 'turn-2') }
    // Its process id was not told before the turn was over.
    tasks.noteItem('thread-1', item('late', { processId: null }), false, 'turn-2')
    tasks.noteTurnEnded('thread-1', ['call-failed', 'call-gone', 'call-finished', 'call-late'])
    assert.deepEqual(await states(), { earlier: ['running', undefined], failed: ['running', undefined], gone: ['running', undefined], finished: ['running', undefined] })
    ends('failed', -1)
    ends('late', 143)
    // It came to its own end as Stop was pressed.
    ends('finished', 0)
    // Codex names it no more, and says nothing about how it ended.
    alive.delete('gone')
    ends('earlier', 2)
    assert.deepEqual(await states(), { earlier: ['failed', 2], failed: ['stopped', -1], late: ['stopped', 143], finished: ['completed', 0], gone: ['stopped', undefined] })
  } finally { tasks.dispose() }
})

test('Stop on a running turn lists the command it ended as stopped', async (t) => {
  const runtime = await started(t)
  const session = await runtime.createSession({ cwd: '/w' })
  await ask(session, 'runheld sleep 60')
  const [running] = await settle(() => runtime.tasks.list(session.id), (list) => list.length === 1, 'the running command')
  assert.equal(running?.state, 'running')
  await session.interrupt()
  const [stopped] = await settle(() => runtime.tasks.list(session.id), (list) => list[0]?.state !== 'running', 'the command to end')
  assert.deepEqual([stopped?.label, stopped?.state], ['sleep 60', 'stopped'])
})

test('stopping terminates it; stopping it again says no rather than throwing', async (t) => {
  const runtime = await started(t)
  const session = await runtime.createSession({ cwd: '/w' })

  await ask(session, 'bg pnpm test --watch')
  const [running] = await settle(() => runtime.tasks.list(session.id), (list) => list.length === 1, 'a running task')

  assert.equal(await runtime.tasks.stop(session.id, running!.id), true)
  const stopped = await runtime.tasks.list(session.id)
  assert.equal(stopped[0]?.state, 'stopped')

  assert.equal(await runtime.tasks.stop(session.id, running!.id), false)
  assert.equal(await runtime.tasks.stop(session.id, 'never-existed'), false)
})

test('clearing forgets the finished ones and leaves the running ones alone', async (t) => {
  const runtime = await started(t)
  const session = await runtime.createSession({ cwd: '/w' })

  await ask(session, 'bg one --forever')
  await ask(session, 'bg two --forever')
  const both = await settle(() => runtime.tasks.list(session.id), (list) => list.length === 2, 'two tasks')
  await ask(session, `endbg ${both[0]!.id}`)
  await settle(
    () => runtime.tasks.list(session.id),
    (list) => list.some((task) => task.state !== 'running'),
    'one of them to end',
  )

  await runtime.tasks.clear(session.id)
  const left = await runtime.tasks.list(session.id)
  assert.deepEqual(
    left.map((task) => task.state),
    ['running'],
  )
})

test('a task is titled by its command, without the shell that wraps it', () => {
  // Short commands stay whole, as before.
  assert.equal(taskLabel('tail -f server.log'), 'tail -f server.log')
  assert.equal(taskLabel('/bin/zsh -lc "pnpm dev"'), 'pnpm dev')
  assert.equal(taskLabel("bash -c 'npm run watch'"), 'npm run watch')
  // A leading `cd` says where, not what; the plate still shows it.
  assert.equal(taskLabel('/bin/zsh -lc "cd /work/storefront && pnpm test --watch"'), 'pnpm test --watch')
  // A long one is cut to its program and first argument that is not a flag.
  assert.equal(
    taskLabel('/bin/zsh -lc "rg -n \\"type IntentState\\" /work/storefront/packages/protocol/src /work/storefront/packages/ui/src"'),
    'rg "type IntentState"…',
  )
  assert.equal(taskLabel('NODE_ENV=test /usr/local/bin/node --inspect scripts/very-long-script-name.mjs --flag-one --flag-two'), 'node scripts/very-long-script-name.mjs…')
  // A semicolon inside quotes is part of the word, not a second command.
  assert.equal(taskLabel('sh -c "echo \\"a; b\\""'), 'echo "a; b"')
})

test('a task title never names a command that is not the one running', () => {
  const cutTo48 = (line: string) => `${line.slice(0, 47).trimEnd()}…`
  // A leading `cd` goes only when its directory and the separator after it are read for sure.
  assert.equal(taskLabel('cd /work;pwd;tail -f server.log'), 'pwd;tail -f server.log')
  assert.equal(taskLabel('cd "/work/a\\"; echo pretend" && pnpm dev'), 'pnpm dev')
  assert.equal(taskLabel('cd x'), 'cd x')
  // A directory that expands is not read for sure, so its `cd` stays; the wrapper still goes.
  assert.equal(taskLabel('zsh -lc "cd $HOME/app && pnpm test --watch --reporter verbose"'), 'cd $HOME/app…')
  // A backslash outside quotes joins a word: the assignment stays one word.
  assert.equal(taskLabel('FOO=some\\ value pnpm dev --host 0.0.0.0 --port 3000'), 'pnpm dev…')
  // A separator touching a word still ends the command.
  const long = 'sleep 100 && echo done-with-a-long-enough-tail-to-cut'
  assert.equal(taskLabel(`zsh -c "ls; ${long}"`), 'ls…')
  assert.equal(taskLabel(`a&&b ${long}`), 'a…')
  assert.equal(taskLabel(`x;y ${long}`), 'x…')
  // Only a leading assignment is skipped, and a line with no program left keeps itself.
  const substitution = 'OUTPUT="$(node /work/scripts/a-script-with-a-long-name.mjs --flag)"'
  assert.equal(taskLabel(substitution), cutTo48(substitution))
  const assignments = 'FIRST_VARIABLE=one SECOND_VARIABLE=two THIRD_VARIABLE=three'
  assert.equal(taskLabel(assignments), cutTo48(assignments))
  // A quoted program path is read unquoted before its name is taken.
  assert.equal(taskLabel('"/my path/bin" --a value-that-makes-this-line-long enough-to-cut'), 'bin value-that-makes-this-line-long…')
  // What cannot be read for sure is shown as it came.
  const unterminated = '/bin/zsh -lc "rg -n pattern /work/storefront/packages/ui/src'
  assert.equal(taskLabel(unterminated), cutTo48(unterminated))
  assert.equal(taskLabel('bash -c "x" extra'), 'bash -c "x" extra')
  // A redirection can stand anywhere, before the program too; it is not read, so the line stays.
  const leading = '2>/dev/null pnpm dev --host 0.0.0.0 --port 3000 --strictPort'
  assert.equal(taskLabel(leading), cutTo48(leading))
  const attached = 'pnpm dev --host 0.0.0.0 --port 3000 --strictPort>/tmp/dev.log 2>&1'
  assert.equal(taskLabel(attached), cutTo48(attached))
  assert.equal(taskLabel('/bin/zsh -lc "pnpm dev 2>&1"'), 'pnpm dev 2>&1')
  // A line continuation joins, outside quotes and inside double quotes alike.
  assert.equal(taskLabel('pn\\\npm dev --host 0.0.0.0 --port 3000 --strictPort --open'), 'pnpm dev…')
  assert.equal(taskLabel('/bin/zsh -lc "pn\\\npm dev --host 0.0.0.0 --port 3000 --strictPort --open"'), 'pnpm dev…')
  // A cut counts code points, so an emoji at the edge stays whole.
  const emoji = `echo ${'x'.repeat(41)}🚀🚀🚀 and more after it`
  assert.equal(taskLabel(emoji), `echo ${'x'.repeat(41)}🚀…`)
  for (const label of [substitution, assignments, unterminated, leading, attached].map(taskLabel)) assert.notEqual(label, '…')
})

test('a task title keeps the line when the shell would rewrite the program or not run it', () => {
  const cutTo48 = (line: string) => `${line.slice(0, 47).trimEnd()}…`
  // A glob or a brace in the program word is expanded by the shell, so its name is not read for sure.
  const glob = '/bin/ec[h]o hello from a line long enough to need a cut'
  assert.equal(taskLabel(glob), cutTo48(glob))
  const brace = '/bin/{echo,printf} hello from a line long enough to need a cut'
  assert.equal(taskLabel(brace), cutTo48(brace))
  // Quoted, the same characters are only text.
  assert.equal(taskLabel(`"/bin/ec[h]o" hello from a line long enough to need a cut`), 'ec[h]o hello…')
  // Only a flag that runs the script unwraps it: `-n` only checks it, and an unknown flag is not guessed at.
  assert.equal(taskLabel("bash -nc 'printf ok'"), "bash -nc 'printf ok'")
  assert.equal(taskLabel("bash -Zc 'printf ok'"), "bash -Zc 'printf ok'")
  assert.equal(taskLabel("bash -ec 'printf ok'"), 'printf ok')
})

test('a task title is cut where a person sees a character end, and stays on one line', () => {
  // A joined emoji is several code points; the cut keeps it whole.
  const family = '👨‍👩‍👧'
  const joined = `echo ${'x'.repeat(41)}${family}${family}${family} and more after it`
  assert.equal(taskLabel(joined), `echo ${'x'.repeat(41)}${family}…`)
  // A short command continued onto a second line is shown whole, joined, with no break and no "…".
  assert.equal(taskLabel('pnpm \\\ndev --port 3000'), 'pnpm dev --port 3000')
  // A comment ends at its line, and the command on the next line is the one that runs.
  assert.equal(taskLabel('# start the server\npnpm dev --host 0.0.0.0 --port 3000 --strictPort'), 'pnpm dev --host 0.0.0.0 --port 3000 --strictPort')
  assert.equal(taskLabel('pnpm dev # the port is set in the config'), 'pnpm dev # the port is set in the config')
  // A written `;` before a command is a syntax error, not a line break: the line is kept as it came.
  assert.equal(taskLabel(';printf ok'), ';printf ok')
  assert.equal(taskLabel('cd /tmp;; printf ok'), 'cd /tmp;; printf ok')
  assert.equal(taskLabel('cd /tmp\nprintf ok'), 'printf ok')
  // Blank and comment lines between a `cd`'s separator and its command are skipped; a second `;` or nothing after is not.
  assert.equal(taskLabel('cd /tmp\n\nprintf ok'), 'printf ok')
  assert.equal(taskLabel('cd /tmp\n# c\nprintf ok'), 'printf ok')
  assert.equal(taskLabel('cd /tmp &&\nprintf ok'), 'printf ok')
  assert.equal(taskLabel('cd /tmp;\nprintf ok'), 'printf ok')
  assert.equal(taskLabel('cd /tmp;'), 'cd /tmp;')
  assert.equal(taskLabel('cd /tmp &&'), 'cd /tmp &&')
  // A program word that is only whitespace names nothing: the line is kept, cut.
  const blank = "' ' --flag value-long-enough-to-push-the-line-past-the-limit"
  assert.equal(taskLabel(blank), `${blank.slice(0, 47).trimEnd()}…`)
  const newline = '"\n" --flag value-long-enough-to-push-the-line-past-the-limit'
  assert.notEqual(taskLabel(newline).trim(), '…')
  assert.ok(!taskLabel(newline).startsWith('\n…'), taskLabel(newline))
})

test('a task title reads a quoted continuation and a no-break space as the shell does', () => {
  // A backslash-newline inside double quotes joins, as it does outside them.
  assert.equal(taskLabel('"pr\\\nintf" ok'), '"printf" ok')
  // An escaped backslash before a line break is a backslash and a break, not a continuation.
  assert.equal(taskLabel('echo "a\\\\\nb"'), 'echo "a\\\\ ⏎ b"')
  // U+00A0 is part of a word to the shell, so it neither splits one nor starts a comment.
  assert.equal(taskLabel("printf '%s|' a\u00a0# b\nprintf ok"), "printf '%s|' a\u00a0# b ⏎ printf ok")
  assert.equal(taskLabel('echo\u00a0hello'), 'echo\u00a0hello')
})

test('a task title normalizes non-shell line breaks without splitting words', () => {
  for (const separator of ['\u2028', '\u2029', '\r', '\u0085', '\v', '\f']) {
    const context = JSON.stringify(separator)
    assert.equal(taskLabel(`printf x${separator}y\nprintf ok`), 'printf x y ⏎ printf ok', context)
    assert.equal(taskLabel(`echo x${separator}y`), 'echo x y', context)
    // The separator stays within the word, so the following # cannot start a comment.
    assert.equal(taskLabel(`printf '%s|' a${separator}# b\nprintf ok`), "printf '%s|' a # b ⏎ printf ok", context)
    assert.equal(taskLabel(`/bin/ec${separator}ho --flag value-long-enough-to-need-a-cut`), 'ec ho value-long-enough-to-need-a-cut…', context)
    const fallback = `echo $(printf x${separator}y) --flag value-long-enough-to-need-a-cut`
    assert.equal(taskLabel(fallback), `${fallback.replace(separator, ' ').slice(0, 47).trimEnd()}…`, context)
  }
})

test('a task title falls back to the command when shortening leaves only whitespace', () => {
  const command = `/bin/${'\u00a0'.repeat(48)}echo`
  const label = taskLabel(command)
  assert.equal(label, '/bin/…')
  assert.ok(label.trim() && label.trim() !== '…')
  // A display break the shell keeps inside a word is blank on screen too.
  assert.equal(taskLabel(`${'\u0085'.repeat(48)}echo`), 'echo')
})

test('a task title is always one line', () => {
  const lines = [
    "echo 'a\nb'",
    'printf "first\nsecond" --then-a-flag value-long-enough-to-need-a-cut',
    '"\n" --flag value-long-enough-to-push-the-line-past-the-limit',
    "' ' --flag 'a\nb' value-long-enough-to-push-the-line-past-the-limit",
    'zsh -lc "rg -n pattern\n" unterminated "quote',
    'echo one\necho two',
    '\n',
  ]
  for (const line of lines) assert.ok(!taskLabel(line).includes('\n'), JSON.stringify(taskLabel(line)))
  // A command that fits is shown whole, its quoted break as ⏎ and no "…".
  assert.equal(taskLabel("echo 'a\nb'"), "echo 'a ⏎ b'")
  assert.equal(taskLabel('echo one\necho two'), 'echo one ⏎ echo two')
  // An argument that keeps a quoted break keeps it as ⏎ when the line is cut to it.
  assert.equal(taskLabel('printf "first\nsecond" --then-a-flag value-long-enough-to-need-a-cut'), 'printf "first ⏎ second"…')
})

test('a command of only comments and breaks is never titled empty', () => {
  for (const line of ['# only a comment\n# another', '# c\n# d\n', 'zsh -lc "# c\n# d"', '\\\n#c ', '#first\n#second']) {
    const label = taskLabel(line)
    assert.ok(label.trim() && !/^[\s⏎…]*$/.test(label), JSON.stringify([line, label]))
    assert.ok(!label.includes('\n'), JSON.stringify(label))
  }
})

test('a line with nothing visible in it is titled by its kind, never blank or a bare ellipsis', () => {
  // `String.prototype.trim` removes neither NEL (U+0085) nor a line that has
  // already been flattened, so a command of nothing but display breaks walks
  // through the whole of the title logic looking as if it had text in it. It
  // has not: what a title has to carry is something a person can see, and a
  // `command` task's noun is "Shell".
  const nothing = [
    '', '   ', '\t\t', '\n\n', '\r\n', '\u00a0\u00a0',
    '\u0085'.repeat(3), '\u0085'.repeat(60),
    // Characters that draw nothing at all, which no trim and no shell blank covers.
    '\u00ad', '\u200b\u200b', '\u200d', '\u2060',
    // A run of NEL and then an unterminated quote: the tokenizer gives up.
    `${'\u0085'.repeat(50)}'abc`,
    // A shell wrapper whose whole script is NEL.
    `zsh -lc "${'\u0085'.repeat(60)}"`,
    // A program word that is only NEL, with arguments after it.
    `${'\u0085'.repeat(60)} --flag value-long-enough-to-need-a-cut`,
  ]
  for (const command of nothing) {
    const context = JSON.stringify(command)
    const label = taskLabel(command)
    assert.equal(label, 'Shell', context)
    assert.ok(!label.includes('\n'), context)
  }
})

test('a title drops the blank a display break leaves at its edge', () => {
  // A break the shell kept inside a word is blank on screen, so a word that
  // ends or begins with one leaves nothing at that edge of the title.
  assert.equal(taskLabel('echo\u0085'), 'echo')
  assert.equal(taskLabel('\u0085echo'), 'echo')
  // The same where the line could not be read for sure and is shown as it came.
  assert.equal(taskLabel('\u0085echo $(node build.mjs)'), 'echo $(node build.mjs)')
  // …and where the title was cut to the program and its first argument.
  assert.equal(
    taskLabel('\u0085echo --flag value-long-enough-to-need-a-cut-here'),
    'echo value-long-enough-to-need-a-cut-here…',
  )
  // A mark that draws nothing at all is not text either, at either end.
  assert.equal(taskLabel('\u200becho'), 'echo')
  assert.equal(taskLabel('echo\u200b'), 'echo')
  // A break with nothing on one side of it goes with the blanks at the edge.
  assert.equal(taskLabel('echo a\n\u200b'), 'echo a')
})

test('a carriage return inside a word does not double the space around a break', () => {
  // The shell keeps the `\r` in the word and ends the line at the `\n`; on
  // screen the two are one break, with one space either side of the mark.
  assert.equal(taskLabel('printf a\r\nb'), 'printf a ⏎ b')
  assert.equal(taskLabel('printf a\r\nprintf b'), 'printf a ⏎ printf b')
  // Inside quotes the pair is already one break, and stays one.
  assert.equal(taskLabel('echo "a\r\nb"'), 'echo "a ⏎ b"')
})

test('a cut lands on a character boundary of the line after normalization', () => {
  // The break becomes " ⏎ " before characters are counted, which moves the
  // 48-character edge onto the emoji; the emoji is kept whole.
  const command = `${'x'.repeat(43)}\n🚀🚀 $(node build.mjs)`
  const label = taskLabel(command)
  assert.equal(label, `${'x'.repeat(43)} ⏎ 🚀…`)
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(label), JSON.stringify(label))
  assert.ok(!/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(label), JSON.stringify(label))
})
