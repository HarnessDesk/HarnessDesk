import { describe, expect, test } from 'vitest'

import { turnId, type AgentItem, type BackgroundTask, type Turn } from '@harnessdesk/protocol'

import {
  activityLabel,
  carryOnAtBoundary,
  effectiveItemStatus,
  describeTurnWork,
  elapsedOf,
  formatElapsed,
  liveActivity,
  stripsCommand,
  splitTurn,
  totalsByFile,
  shellWrittenPaths,
  hasTurnFiles,
  repositoryRootFor,
  runningElapsed,
} from './turn-view'
import { describeGroup } from './group-items'

const item = (type: AgentItem['type'], id: string, extra: Record<string, unknown> = {}): AgentItem =>
  ({ id, type, text: 't', content: [], summary: [], command: 'ls', cwd: '/', origin: 'agent', actions: [], changes: [], tool: 'x', source: { kind: 'builtin' }, args: {}, query: 'q', ...extra }) as unknown as AgentItem

const turn = (items: AgentItem[], extra: Partial<Turn> = {}): Turn => ({ id: turnId('t'), items, status: 'completed', ...extra })

describe('splitTurn', () => {
  test('omits a standalone limit refusal when the turn has the usage failure', () => {
    const refusal = item('assistantMessage', 'refusal', { text: "You've hit your weekly limit · resets 5pm (America/Los_Angeles)" })
    const prior = item('assistantMessage', 'prior', { text: 'I updated the heading.' })
    const items = [prior, refusal]
    expect(splitTurn(turn(items, { status: 'failed', error: { code: 'credits', message: 'Usage limit reached.' } })).answer).toEqual([prior])
    expect(splitTurn(turn(items)).answer).toEqual(items)
  })

  test.each([
    "API Error: Request rejected (429) · This request would exceed your account's rate limit. Please try again later.",
    'API Error: 429 Too Many Requests',
  ])('omits a request the provider refused over a limit: %s', (text) => {
    const refusal = item('assistantMessage', 'refusal', { text })
    const prior = item('assistantMessage', 'prior', { text: 'I updated the heading.' })
    for (const code of ['credits', 'rateLimit']) {
      const view = splitTurn(turn([prior, refusal], { status: 'failed', error: { code, message: 'Refused.' } }))
      expect([...view.work, ...view.answer]).toEqual([prior])
    }
    expect(splitTurn(turn([prior, refusal])).answer).toEqual([prior, refusal])
  })

  test('prompt, then the work, then the final answer', () => {
    const view = splitTurn(
      turn([
        item('userMessage', 'u'),
        item('reasoning', 'r'),
        item('assistantMessage', 'n', { phase: 'commentary' }),
        item('command', 'c'),
        item('fileChange', 'f', { changes: [{ path: '/p/a.txt', kind: { type: 'add' }, diff: 'x\ny\n' }] }),
        item('assistantMessage', 'a', { phase: 'final' }),
        item('error', 'e'),
      ]),
    )
    expect(view.prompt.map((entry) => entry.id)).toEqual(['u'])
    expect(view.work.map((entry) => entry.id)).toEqual(['r', 'n', 'c', 'f'])
    expect(view.answer.map((entry) => entry.id)).toEqual(['a'])
    expect(view.trailing.map((entry) => entry.id)).toEqual(['e'])
    expect(view.changes).toHaveLength(1)
  })

  test('a write still waiting for an answer, or declined, is not a change the turn left (#2355)', () => {
    const change = { changes: [{ path: '/p/a.txt', kind: { type: 'add' }, diff: '+x\n' }] }
    const waiting = splitTurn(turn([item('fileChange', 'f', { ...change, status: 'inProgress' })], { status: 'inProgress' }))
    expect(waiting.changes).toEqual([])
    const declined = splitTurn(turn([item('fileChange', 'f', { ...change, status: 'declined' })]))
    expect(declined.changes).toEqual([])
    const done = splitTurn(turn([item('fileChange', 'f', { ...change, status: 'completed' })], { status: 'inProgress' }))
    expect(done.changes).toHaveLength(1)
  })

  test('a write that reported failure still left its files, so the turn still counts it (#2525)', () => {
    const change = { changes: [{ path: '/p/a.txt', kind: { type: 'update' }, diff: '+x\n' }] }
    const failed = splitTurn(turn([item('fileChange', 'f', { ...change, status: 'failed' })]))
    expect(failed.changes.map((one) => one.path)).toEqual(['/p/a.txt'])
  })

  test('a write a stop cut off is not a change, and one that landed before the stop still is (blind test round 24)', () => {
    const landed = item('fileChange', 'first', { changes: [{ path: '/p/first.txt', kind: { type: 'update' }, diff: '+x\n' }], status: 'completed' })
    const cut = item('fileChange', 'second', { changes: [{ path: '/p/second.txt', kind: { type: 'add' }, diff: '+y\n' }], status: 'inProgress' })
    expect(splitTurn(turn([landed, cut], { status: 'interrupted' })).changes.map(one => one.path)).toEqual(['/p/first.txt'])
    expect(splitTurn(turn([cut], { status: 'interrupted' })).changes).toEqual([])
    expect(splitTurn(turn([cut], { status: 'failed', error: { code: 'interrupted', message: 'Stopped when the app quit.' } })).changes).toEqual([])
  })

  test('a write with a completion time landed, even when its runtime left it marked in flight, so a stop never hides it', () => {
    const landed = item('fileChange', 'w', { changes: [{ path: '/p/w.txt', kind: { type: 'update' }, diff: '+x\n' }], status: 'inProgress', completedAt: 2 })
    expect(splitTurn(turn([landed], { status: 'interrupted' })).changes.map(one => one.path)).toEqual(['/p/w.txt'])
  })

  test('a message without a phase is an answer, so runtimes that do not narrate still answer', () => {
    const view = splitTurn(turn([item('userMessage', 'u'), item('assistantMessage', 'a')]))
    expect(view.work).toEqual([])
    expect(view.answer.map((entry) => entry.id)).toEqual(['a'])
  })

  test('a notice opens its turn, so a turn that is only a notice still shows one', () => {
    const view = splitTurn(turn([item('notice', 'n', { text: 'Set model to Opus 5' })]))
    expect(view.prompt.map((entry) => entry.id)).toEqual(['n'])
    expect(view.work).toEqual([])
  })

  test('a notice before the answer it drew out stands above the work fold', () => {
    const view = splitTurn(turn([item('notice', 'n'), item('command', 'c'), item('assistantMessage', 'a')]))
    expect(view.prompt.map((entry) => entry.id)).toEqual(['n'])
    expect(view.work.map((entry) => entry.id)).toEqual(['c'])
    expect(view.answer.map((entry) => entry.id)).toEqual(['a'])
  })

  test("a review opens on its start and its request, as Codex sends them, and the rest is its work and findings", () => {
    const view = splitTurn(
      turn([
        item('review', 'entered', { phase: 'entered', review: 'current changes' }),
        item('userMessage', 'u'),
        item('command', 'c'),
        item('review', 'exited', { phase: 'exited', review: 'One finding.' }),
        item('assistantMessage', 'a'),
      ]),
    )
    expect(view.prompt.map((entry) => entry.id)).toEqual(['entered', 'u'])
    expect(view.work.map((entry) => entry.id)).toEqual(['c', 'exited'])
    expect(view.answer.map((entry) => entry.id)).toEqual(['a'])
  })

  test('a user message after work began is not the prompt', () => {
    const view = splitTurn(turn([item('userMessage', 'u'), item('command', 'c'), item('userMessage', 'steer')]))
    expect(view.prompt.map((entry) => entry.id)).toEqual(['u'])
    expect(view.work.map((entry) => entry.id)).toEqual(['c', 'steer'])
  })
})

describe('totalsByFile', () => {
  test.each([null, 'diff --git a/old.ts b/new.ts\nrename from old.ts\nrename to new.ts\n--- a/old.ts\n+++ b/new.ts\n@@ -1 +1 @@\n-a\n+c\n'])('merges edits after a rename into one net row (#2485), diff %s', (diff) => {
    expect(totalsByFile([
      { path: '/p/old.ts', kind: { type: 'update', movePath: '/p/new.ts' }, diff: '@@ -1 +1 @@\n-a\n+b\n' },
      { path: '/p/new.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-b\n+c\n' },
    ], diff, '/p')).toEqual([{ path: '/p/old.ts', kind: 'update', added: 1, removed: 1 }])
  })

  test('adds up per path, counting whole files for adds and deletes', () => {
    const totals = totalsByFile([
      { path: '/p/index.html', kind: { type: 'add' }, diff: 'a\nb\nc\n' },
      { path: '/p/index.html', kind: { type: 'update' }, diff: '@@ -1,2 +1,3 @@\n a\n+z\n b\n' },
      { path: '/p/old.txt', kind: { type: 'delete' }, diff: 'one\ntwo\n' },
    ])
    expect(totals).toEqual([
      { path: '/p/index.html', kind: 'update', added: 4, removed: 0 },
      { path: '/p/old.txt', kind: 'delete', added: 0, removed: 2 },
    ])
  })

  test('a whole file counts every line it draws, blank ones included', () => {
    // Review: these totals filtered blank lines out, and the row's badge does not.
    expect(
      totalsByFile([
        { path: '/p/new.txt', kind: { type: 'add' }, diff: 'one\n\nthree\n' },
        { path: '/p/gone.txt', kind: { type: 'delete' }, diff: 'a\n\nb\n' },
      ]),
    ).toEqual([
      { path: '/p/new.txt', kind: 'add', added: 3, removed: 0 },
      { path: '/p/gone.txt', kind: 'delete', added: 0, removed: 3 },
    ])
  })

  test("a file edited three times shows the turn's net change, not the sum (#2297)", () => {
    const totals = totalsByFile([
      { path: '/p/cart.test.js', kind: { type: 'add' }, diff: 'one\ntwo\nthree\n' },
      { path: '/p/cart.test.js', kind: { type: 'update' }, diff: '@@ -1,3 +1,3 @@\n one\n-two\n+second draft\n three\n' },
      { path: '/p/cart.test.js', kind: { type: 'update' }, diff: '@@ -1,3 +1,3 @@\n one\n-second draft\n+final version\n three\n' },
    ])
    expect(totals).toEqual([{ path: '/p/cart.test.js', kind: 'update', added: 3, removed: 0 }])
  })

  test('an edit taken back leaves no row; lines the agent wrote once count once', () => {
    expect(totalsByFile([
      { path: '/p/a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-const value = 1\n+const value = 2\n' },
      { path: '/p/a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-const value = 2\n+const value = 1\n' },
    ])).toEqual([])
    expect(totalsByFile([
      { path: '/p/b.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-const value = 1\n+const value = 2\n' },
      { path: '/p/b.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-const value = 2\n+const value = 3\n' },
    ])).toEqual([{ path: '/p/b.ts', kind: 'update', added: 1, removed: 1 }])
  })

  test("the turn's own diff, when it has one, gives the counts and the files edits missed (#2297, #2298)", () => {
    const turnDiff = [
      'diff --git a/src/cart.js b/src/cart.js', '--- a/src/cart.js', '+++ b/src/cart.js', '@@ -1 +1,2 @@', ' keep', '+added',
      'diff --git a/scripts/seed.sh b/scripts/seed.sh', 'new file mode 100644', '--- /dev/null', '+++ b/scripts/seed.sh', '@@ -0,0 +1,2 @@', '+echo a', '+echo b',
    ].join('\n')
    const totals = totalsByFile(
      [{ path: '/p/src/cart.js', kind: { type: 'update' }, diff: '@@ -1 +1,9 @@\n keep\n+x\n+x\n+x\n+x\n+x\n+x\n+x\n+x\n' }],
      turnDiff,
      '/p',
    )
    expect(totals).toEqual([
      { path: '/p/src/cart.js', kind: 'update', added: 1, removed: 0 },
      { path: '/p/scripts/seed.sh', kind: 'add', added: 2, removed: 0 },
    ])
  })

  test('an existing file an edit reported as an add is not labelled new (#2379)', () => {
    const edit = { path: '/p/test/cart.test.js', kind: { type: 'add' as const }, diff: '@@ -1,2 +1,2 @@\n-old one\n-old two\n+new one\n+new two\n' }
    // git's aggregate shows it without `new file mode`: it was there before the turn.
    const turnDiff = ['diff --git a/test/cart.test.js b/test/cart.test.js', '--- a/test/cart.test.js', '+++ b/test/cart.test.js', '@@ -1,2 +1,2 @@', '-old one', '-old two', '+new one', '+new two'].join('\n')
    expect(totalsByFile([edit], turnDiff, '/p')).toEqual([{ path: '/p/test/cart.test.js', kind: 'update', added: 2, removed: 2 }])
    // With no aggregate, an add that took lines out contradicts itself, and is drawn as an update.
    expect(totalsByFile([edit])).toEqual([{ path: '/p/test/cart.test.js', kind: 'update', added: 2, removed: 2 }])
    // A file git does show as new stays new.
    const created = ['diff --git a/test/new.test.js b/test/new.test.js', 'new file mode 100644', '--- /dev/null', '+++ b/test/new.test.js', '@@ -0,0 +1 @@', '+one'].join('\n')
    expect(totalsByFile([{ path: '/p/test/new.test.js', kind: { type: 'add' }, diff: 'one\n' }], created, '/p'))
      .toEqual([{ path: '/p/test/new.test.js', kind: 'add', added: 1, removed: 0 }])
  })

  test('a file created and deleted in the same turn is not listed', () => {
    const totals = totalsByFile([
      { path: '/p/scratch.cjs', kind: { type: 'add' }, diff: 'x\n' },
      { path: '/p/scratch.cjs', kind: { type: 'delete' }, diff: 'x\n' },
      { path: '/p/kept.txt', kind: { type: 'add' }, diff: 'y\n' },
    ])
    expect(totals.map((file) => file.path)).toEqual(['/p/kept.txt'])
  })
})

describe('live activity', () => {
  test('names the step in progress, else the thought being had', () => {
    expect(liveActivity([item('command', 'c', { status: 'inProgress', actions: [{ type: 'read', command: 'cat', name: 'SKILL.md', path: '/x' }] })])).toBe(
      'Reading SKILL.md',
    )
    expect(liveActivity([item('command', 'c', { status: 'completed' }), item('reasoning', 'r')])).toBe('Thinking')
    expect(liveActivity([item('reasoning', 'r', { summary: ['Planning the board'] })])).toBe('Planning the board')
    expect(liveActivity([item('command', 'c', { status: 'completed' })])).toBeNull()
    // An edit that names no file yet is never "Editing 0 files".
    expect(liveActivity([item('fileChange', 'f', { status: 'inProgress', changes: [] })], { writing: false })).toBe('Thinking')
    expect(liveActivity([
      item('command', 'c', { status: 'inProgress', actions: [{ type: 'read', command: 'cat', name: 'SKILL.md', path: '/x' }] }),
      item('fileChange', 'f', { status: 'inProgress', changes: [] }),
    ])).toBe('Reading SKILL.md')
  })

  test('between steps, with nothing being written, the agent is thinking rather than gone', () => {
    // A high effort thinks for a minute with nothing to stream; the line
    // must not go blank under a ticking clock.
    expect(liveActivity([item('command', 'c', { status: 'completed' })], { writing: false })).toBe('Thinking')
    expect(liveActivity([], { writing: false })).toBe('Thinking')
    // A step in progress still names itself.
    expect(liveActivity([item('command', 'c', { status: 'inProgress', command: 'npm test' })], { writing: false })).toBe('Running npm test')
    expect(activityLabel(item('command', 'c', { command: "/bin/zsh -lc 'npm test'" }))).toBe('Running npm test')
    // Words, never the name on the wire; a call that runs a command says the command, as its card does.
    expect(activityLabel(item('toolCall', 't', { tool: 'read_file' }))).toBe('Read file')
    expect(activityLabel(item('toolCall', 't', { tool: 'server_start', args: { command: 'python3 -m http.server 8137' } }))).toBe('Running python3 -m http.server 8137')
    expect(activityLabel(item('toolCall', 't', { tool: 'Bash', args: { command: 'npm test', description: 'Run the tests' } }))).toBe('Run the tests')
    // A browser step says what it is doing, as its card does.
    expect(activityLabel(item('toolCall', 't', { tool: 'mcp__harnessdesk__browser_click' }))).toBe('Clicking')
  })
})

describe('a step another surface already says', () => {
  test('says nothing for it, rather than thinking or the same command twice', () => {
    const running = item('command', 'c', { status: 'inProgress', command: 'npm install' })
    const strip = (step: AgentItem) => stripsCommand(step, [])
    expect(liveActivity([running], { writing: false, shownElsewhere: strip })).toBeNull()
    expect(liveActivity([running], { writing: false })).toBe('Running npm install')
    // Only the strip's own commands: an edit in flight still names itself.
    const edit = item('fileChange', 'f', { status: 'inProgress', changes: [{ path: '/p/a.ts', kind: { type: 'update' }, diff: '' }] })
    expect(liveActivity([edit], { shownElsewhere: strip })).toBe('Editing a.ts')
  })

  test('the strip lists a running command no background task has taken over', () => {
    const running = item('command', 'c', { status: 'inProgress' })
    expect(stripsCommand(running, undefined)).toBe(true)
    expect(stripsCommand(item('command', 'c', { status: 'completed' }), undefined)).toBe(false)
    expect(stripsCommand(running, [{ itemId: running.id } as BackgroundTask])).toBe(false)
    expect(stripsCommand(item('reasoning', 'r'), undefined)).toBe(false)
  })
})

describe('elapsed', () => {
  test('formats like a person says it', () => {
    expect(formatElapsed(39_000)).toBe('39s')
    expect(formatElapsed(74_000)).toBe('1m 14s')
    expect(formatElapsed(822_000)).toBe('13m 42s')
    expect(formatElapsed(3_780_000)).toBe('1h 3m')
  })

  test('measures a running turn from its start, and trusts the runtime once done', () => {
    const started = Date.UTC(2026, 7, 24, 5, 0, 0)
    expect(elapsedOf(turn([], { status: 'inProgress', startedAt: started }), started + 12_000)).toBe(12_000)
    expect(
      elapsedOf(
        turn([], { status: 'completed', startedAt: started, completedAt: started + 4000, durationMs: 3900 }),
        started + 99_000,
      ),
    ).toBe(3900)
    expect(
      elapsedOf(turn([], { status: 'completed', startedAt: started, completedAt: started + 4000 }), started + 99_000),
    ).toBe(4000)
    expect(elapsedOf(turn([], { status: 'completed' }), started)).toBeNull()
  })

  test('a stamp that is not a clock reading buys no duration', () => {
    const now = Date.UTC(2026, 7, 24, 5, 0, 0)
    // A fixture's sentinel: "Working for 496541h 26m" was this, times a thousand.
    expect(elapsedOf(turn([], { status: 'inProgress', startedAt: 1 }), now)).toBeNull()
    // Seconds where milliseconds were expected — the same 56 years, from a real runtime.
    expect(elapsedOf(turn([], { status: 'inProgress', startedAt: Math.floor(now / 1000) }), now)).toBeNull()
    // Milliseconds multiplied a second time land in the year 58000.
    expect(elapsedOf(turn([], { status: 'inProgress', startedAt: now * 1000 }), now)).toBeNull()
    // A completed turn whose end is nonsense still measures from a good start.
    expect(elapsedOf(turn([], { status: 'completed', startedAt: now - 5000, completedAt: 6 }), now)).toBe(5000)
  })
})

describe('describeTurnWork', () => {
  const started = Date.UTC(2026, 7, 24, 5, 0, 0)
  const done = (items: AgentItem[], extra: Partial<Turn> = {}): Turn =>
    turn(items, { status: 'completed', startedAt: started, durationMs: 25_000, ...extra })

  test('a folded turn keeps what it did, not only how long it took', () => {
    const work = [
      item('command', 'r1', { actions: [{ type: 'read', command: 'sed', name: 'a.ts', path: '/p/a.ts' }] }),
      item('command', 'r2', { actions: [{ type: 'read', command: 'sed', name: 'b.ts', path: '/p/b.ts' }] }),
      item('command', 'c1', { actions: [{ type: 'unknown', command: 'pnpm test' }] }),
      item('fileChange', 'f', { changes: [{ path: '/p/a.ts', kind: { type: 'update' }, diff: '' }] }),
    ]
    const described = describeTurnWork(done(work), work, started)
    expect(described.head).toBe('Worked for 25s')
    expect(described.receipt).toBe('edited 1 file, ran 1 command, read 2 files')
    expect(described.trouble).toBe(false)
  })

  test('labels the recorded duration as elapsed turn time, which includes approval waits', () => {
    const work = [item('command', 'approved', { status: 'completed' })]
    expect(describeTurnWork(done(work), work, started)).toMatchObject({ head: 'Worked for 25s', headTitle: 'Elapsed turn time, including any waits for approval.' })
  })

  test.each(['direct', 'wrapped', 'serialized'] as const)('keeps the full %s browser address on hover and shortens the middle in the heading', shape => {
    const url = 'https://example.com/' + 'section/'.repeat(12) + 'destination'
    const input = { url }
    const args = shape === 'direct' ? input : { tool_input: shape === 'serialized' ? JSON.stringify(input) : input }
    const work = [item('toolCall', 'page', { tool: 'new_page', args, status: 'declined' })]
    const line = describeTurnWork(done(work, { status: 'failed', error: { message: 'Stopped', code: 'interrupted' } }), work, started)
    expect(line.head).toMatch(/^You declined New page · example\.com\/.*….*destination$/)
    expect(line.headTitle).toBe(url)
  })

  test('a turn cut off by a quit reads as stopped, and its pending step is not counted as a failure', () => {
    const work = [item('command', 'c1', { status: 'failed', actions: [{ type: 'unknown', command: 'sleep 60' }] })]
    const cut = done(work, { status: 'failed', interruptedItems: ['c1'], error: { message: 'Stopped before it finished.', code: 'interrupted' } })
    const described = describeTurnWork(cut, work, started)
    expect(described.head).toBe('Stopped after 25s')
    expect(described.failed).toBe(0)
    expect(described.trouble).toBe(false)
    // An ordinary failed turn is unchanged.
    const failed = done(work, { status: 'failed', error: { message: 'boom', code: 'unknown' } })
    expect(describeTurnWork(failed, work, started).failed).toBe(1)
  })

  test('a step the person\'s Stop cut reads as stopped, not as a failure (#2370)', () => {
    const work = [
      item('toolCall', 'earlier', { status: 'failed', error: 'Request failed' }),
      item('toolCall', 'cut', { status: 'failed' }),
    ]
    const stopped = done(work, { status: 'interrupted', interruptedItems: ['cut'] })
    expect(describeTurnWork(stopped, work, started)).toMatchObject({ head: 'Stopped after 25s', failed: 1 })
    expect(describeTurnWork(done(work.slice(1), { status: 'interrupted', interruptedItems: ['cut'] }), work.slice(1), started)).toMatchObject({ failed: 0, trouble: false })
  })

  test('a cut-off retry preserves earlier failures and declines (#2486)', () => {
    const work = [
      item('command', 'failed', { status: 'failed', exitCode: 1 }),
      item('command', 'declined', { status: 'declined' }),
      item('toolCall', 'error', { status: 'failed', error: 'Request failed' }),
      item('command', 'retry', { status: 'failed' }),
    ]
    const cut = done(work, { status: 'failed', interruptedItems: ['retry'], error: { message: 'Stopped before it finished.', code: 'interrupted' } })
    expect(describeTurnWork(cut, work, started)).toMatchObject({ failed: 2, declined: 1, trouble: true, head: 'Stopped after 25s' })
  })

  // Blind test K28, UX round 12-15: a turn the agent ended on a decline read "Stopped", the person's own word.
  test('a turn the agent ended on a decline says what was declined, and where it was going', () => {
    const ended = (items: AgentItem[]) => done(items, { status: 'failed', error: { message: 'Agent A ended its turn when a request was declined. Send a message to continue.', code: 'interrupted' } })
    const page = [item('toolCall', 'page', { status: 'declined', tool: 'new_page', args: { url: 'http://127.0.0.1:5173/' } })]
    expect(describeTurnWork(ended(page), page, started)).toMatchObject({ head: 'You declined New page · 127.0.0.1:5173', declined: 1, trouble: true })
    const run = [item('command', 'run', { status: 'declined', command: 'npm run dev', actions: [{ type: 'unknown', command: 'npm run dev' }] })]
    expect(describeTurnWork(ended(run), run, started).head).toBe('You declined npm run dev')
    // A quit after an earlier decline is still a stop.
    const later = [...page, item('command', 'retry', { status: 'failed' })]
    expect(describeTurnWork({ ...ended(later), interruptedItems: ['retry'] }, later, started).head).toBe('Stopped after 25s')
  })

  test('a cut-off tool retry preserves an earlier failure without a result (#2486)', () => {
    const work = [item('toolCall', 'failed', { status: 'failed' }), item('toolCall', 'retry', { status: 'failed' })]
    const cut = done(work, { status: 'failed', interruptedItems: ['retry'], error: { message: 'Stopped before it finished.', code: 'interrupted' } })
    expect(describeTurnWork(cut, work, started)).toMatchObject({ failed: 1, trouble: true })
  })

  test('rewriting the task list is the plan changing, said once, never a tool call', () => {
    const todos = { todos: [{ content: 'Plan', status: 'completed' }, { content: 'Read', status: 'completed' }] }
    const work = [
      item('toolCall', 'p1', { tool: 'todo_write', args: todos, result: [{ type: 'json', value: { output: '', isError: false } }] }),
      item('toolCall', 'x', { tool: 'lookup', args: { q: 'a' }, result: [] }),
      item('toolCall', 'p2', { tool: 'todo_write', args: todos, result: [{ type: 'json', value: { output: '', isError: false } }] }),
    ]
    expect(describeTurnWork(done(work), work, started).receipt).toBe('called 1 tool, updated the plan')
  })

  test('a list under some other key is a tool, a cleared plan is still the plan, and a failed write is neither', () => {
    const work = [
      item('toolCall', 'i', { tool: 'triage', args: { issues: [{ title: 'Bug', status: 'open' }] }, result: [] }),
      item('toolCall', 'c', { tool: 'todo_write', args: { todos: [] }, result: [] }),
    ]
    expect(describeTurnWork(done(work), work, started).receipt).toBe('called 1 tool, updated the plan')
    const failed = [item('toolCall', 'f', { tool: 'todo_write', status: 'failed', args: { todos: [{ content: 'a', status: 'pending' }] }, result: [] })]
    expect(describeTurnWork(done(failed), failed, started).receipt).not.toContain('updated the plan')
  })

  test('a read dressed as a shell command is a read, not a command', () => {
    const work = [
      item('command', 'a', { actions: [{ type: 'read', command: 'sed', name: 'a', path: '/a' }] }),
      item('command', 'b', { actions: [{ type: 'search', command: 'rg', query: 'x' }] }),
      item('command', 'c', { actions: [{ type: 'listFiles', command: 'ls' }] }),
    ]
    expect(describeTurnWork(done(work), work, started).receipt).toBe('ran 1 command, read 1 file, searched 1 time')
  })

  /* Three of the four agents HarnessDesk ships speak ACP, which flattens
     every step to `toolCall`. Counting by item type alone, the folded line
     said "called 47 tools" over a body that said "ran 44 commands, read 3
     files" — the header contradicting the thing it heads.
     No `description` on the fixture: a call that carries one is *described*
     now — the sentence the agent wrote stands in the receipt rather than
     being tallied — which is its own, separately pinned path just above and
     below this test. This one is about the templated remainder, so it stays
     templated. */
  test("an ACP turn's fold line says what its own body says", () => {
    const bash = (id: string, command: string) =>
      item('toolCall', id, { tool: `\`${command}\``, args: { command } })
    const work = [
      bash('b1', 'pnpm test'),
      bash('b2', 'git status'),
      item('toolCall', 'r', { tool: 'Read src/a.ts', args: { file_path: '/p/a.ts' } }),
      item('toolCall', 'g', { tool: 'Grep for x', args: { pattern: 'x' } }),
      item('toolCall', 'e', { tool: 'Edit src/b.ts', args: { file_path: '/p/b.ts', old_string: 'a', content: 'b' } }),
      item('toolCall', 't', { tool: 'mcp__chrome__navigate', args: { url: 'https://x' } }),
    ]
    const described = describeTurnWork(done(work), work, started)
    expect(described.receipt).toBe('edited 1 file, ran 2 commands, read 1 file, searched 1 time, called 1 tool')
    /* The body of that same turn. It orders by weight rather than by kind, so
       what is pinned is the agreement: every phrase the fold line uses is a
       phrase the body uses, and neither calls a command a tool. */
    const body = describeGroup(work).toLowerCase()
    for (const phrase of described.receipt.split(', ')) expect(body).toContain(phrase)
  })

  /* Reviewed by Opus 5, GPT-5.6 Sol and Gemini 3.8 Flash, who all found the
     same thing: the fix above made the receipt count files by path and left
     the group header counting calls, so the two disagreed in both directions
     at once — the exact defect this branch exists to remove, reintroduced one
     function away from where it was removed. */
  test('the fold line and its body count files the same way, both directions', () => {
    const twice = [
      item('toolCall', 'e1', { tool: 'Edit a.ts', args: { file_path: '/p/a.ts', old_string: 'a', content: 'b' } }),
      item('toolCall', 'e2', { tool: 'Edit a.ts', args: { file_path: '/p/a.ts', old_string: 'b', content: 'c' } }),
    ]
    expect(describeTurnWork(done(twice), twice, started).receipt).toBe('edited 1 file')
    expect(describeGroup(twice)).toBe('Edited 1 file')

    const three = [
      item('fileChange', 'f', { changes: [
        { path: '/p/a.ts', kind: { type: 'update' }, diff: '' },
        { path: '/p/b.ts', kind: { type: 'update' }, diff: '' },
        { path: '/p/c.ts', kind: { type: 'update' }, diff: '' },
      ] }),
    ]
    expect(describeTurnWork(done(three), three, started).receipt).toBe('edited 3 files')
    expect(describeGroup(three)).toBe('Edited 3 files')
  })

  test("a turn's own ACP plan says so in the fold line, once, with no tool call to hang it on", () => {
    // ACP's `plan` update is a session/update, never a tool call, so there is
    // no item here for the loop to count — without `planWithNoToolCall` a
    // turn that only ever set its plan folded to "Worked for 25s" and said
    // nothing happened.
    const work = [item('command', 'c1', { actions: [{ type: 'unknown', command: 'pnpm test' }] })]
    const plan = [{ step: 'read the file', status: 'completed' as const }]
    expect(describeTurnWork(done(work, { plan }), work, started).receipt).toBe('ran 1 command, updated the plan')
  })

  test('a matching plan tool call already says "updated the plan"; turn.plan beside it says it once, not twice', () => {
    // The loop inside `tally` finds `w` itself (`planned`), so
    // `planWithNoToolCall` — computed against the whole turn, not just what
    // `tally` sees — is false: the two flags cannot both fire for the same
    // call, and the phrase appears exactly once either way.
    const write = item('toolCall', 'w', { tool: 'TodoWrite', args: { todos: [{ content: 'read the file', status: 'completed' }] } })
    const plan = [{ step: 'read the file', status: 'completed' as const }]
    const receipt = describeTurnWork(done([write], { plan }), [write], started).receipt
    expect(receipt).toBe('updated the plan')
    expect(receipt.match(/updated the plan/g)?.length).toBe(1)
  })

  test('a plan-shaped call and a turn.plan that has nothing to do with it: still said once', () => {
    // Both flags could in principle disagree about *which* update to credit,
    // but never about whether to say it at all — a plan-shaped call anywhere
    // in the turn is enough, whatever `turn.plan` itself holds.
    const write = item('toolCall', 'w', { tool: 'TodoWrite', args: { todos: [{ content: 'a', status: 'pending' }] } })
    const other = item('toolCall', 'x', { tool: 'lookup', args: { q: 'a' } })
    const plan = [{ step: 'a completely different plan', status: 'pending' as const }]
    const receipt = describeTurnWork(done([write, other], { plan }), [write, other], started).receipt
    expect(receipt).toBe('called 1 tool, updated the plan')
    expect(receipt.match(/updated the plan/g)?.length).toBe(1)
  })

  test('a plan that never got anywhere — an empty one — says nothing extra', () => {
    const work = [item('command', 'c1', { actions: [{ type: 'unknown', command: 'pnpm test' }] })]
    expect(describeTurnWork(done(work, { plan: [] }), work, started).receipt).toBe('ran 1 command')
  })

  test('a step still running is not yet something the turn did', () => {
    // `runsOf` in turn-summary.ts has always skipped one. Counting it here
    // put "ran 1 command" over a summary row that had nothing to show.
    const running = item('toolCall', 'p', { tool: '`sleep 9`', args: { command: 'sleep 9' }, status: 'inProgress' })
    expect(describeTurnWork(done([running], { status: 'interrupted' }), [running], started).receipt).toBe(
      'nothing was written',
    )
  })

  test('a successful turn counts a non-zero command without marking the turn as trouble', () => {
    // The failed command stays in the receipt without judging the completed turn.
    const work = [item('command', 'c', { command: 'pnpm test', status: 'completed', exitCode: 1, actions: [] })]
    const line = describeTurnWork(done(work), work, started)
    expect(line.trouble).toBe(false)
    expect(line.receipt).toBe('ran 1 command')
    expect(line.failed).toBe(1)
  })

  test('the same file edited twice is one file', () => {
    const work = [
      item('fileChange', 'f1', { changes: [{ path: '/p/a.ts', kind: { type: 'update' }, diff: '' }] }),
      item('fileChange', 'f2', { changes: [{ path: '/p/a.ts', kind: { type: 'update' }, diff: '' }] }),
      item('fileChange', 'f3', { changes: [{ path: '/p/b.ts', kind: { type: 'update' }, diff: '' }] }),
    ]
    expect(describeTurnWork(done(work), work, started).receipt).toBe('edited 2 files')
  })

  test('an ACP edit normalized to a file change reaches the diff and the work receipt', () => {
    // ACP keeps the peer's call id and projects diff content into this shape.
    const edit = item('fileChange', 'acp-edit', { status: 'completed', changes: [
      { path: '/p/app.js', kind: { type: 'update' }, diff: '@@ -1,1 +1,1 @@\n-return a - b\n+return a + b\n' },
    ] })
    const view = splitTurn(done([edit]))
    expect(view.changes.map(change => change.path)).toEqual(['/p/app.js'])
    expect(describeTurnWork(done([edit]), view.work, started).receipt).toBe('edited 1 file')
  })

  test('reports declined and failed steps apart from the ordinary receipt', () => {
    const work = [
      item('command', 'a', { status: 'declined', actions: [{ type: 'unknown', command: 'curl' }] }),
      item('toolCall', 'b', { status: 'completed', error: 'no network' }),
    ]
    const line = describeTurnWork(done(work), work, started)
    expect(line.trouble).toBe(false)
    // The declined command never ran, so only its own count says it; the
    // failed call did start, so it stays in the receipt and in `failed`.
    expect(line.receipt).toBe('called 1 tool')
    expect(line.declined).toBe(1)
    expect(line.failed).toBe(1)
  })

  test('a failed turn is trouble even when every step it took went fine', () => {
    const work = [item('command', 'a', { status: 'completed', actions: [{ type: 'unknown', command: 'ls' }] })]
    expect(describeTurnWork(done(work, { status: 'failed' }), work, started).trouble).toBe(true)
  })

  test('an interrupted turn says so, and says whether anything was written', () => {
    const bare = describeTurnWork(done([], { status: 'interrupted', durationMs: 12_000 }), [], started)
    expect(bare.head).toBe('Stopped after 12s')
    expect(bare.receipt).toBe('nothing was written')

    const work = [item('fileChange', 'f', { changes: [{ path: '/p/a.ts', kind: { type: 'update' }, diff: '' }] })]
    const wrote = describeTurnWork(done(work, { status: 'interrupted', durationMs: 12_000 }), work, started)
    expect(wrote.receipt).toBe('edited 1 file')
  })

  test('a turn of described steps reads back as the sentences, and stands rather than folds', () => {
    // Claude Code's shell calls carry the sentence the agent wrote for them,
    // and for a research turn those sentences are the record. Codex folds a
    // two-minute turn to a duration and a count; this line keeps the words,
    // and the flag says the rows stay on screen.
    const shell = (id: string, description: string): AgentItem =>
      item('toolCall', id, { tool: 'Bash', args: { command: 'x', description } })
    const work = [
      shell('a', 'Read the limiter and its refill arithmetic'),
      item('toolCall', 'r1', { tool: 'Read', args: { file_path: '/p/a.ts' } }),
      item('toolCall', 'r2', { tool: 'Read', args: { file_path: '/p/b.ts' } }),
      shell('b', 'Measure the refill rate over one millisecond'),
    ]
    const line = describeTurnWork(done(work), work, started)
    expect(line.informative).toBe(true)
    expect(line.stands).toBe(true)
    expect(line.receipt).toBe(
      'Read the limiter and its refill arithmetic · Measure the refill rate over one millisecond · read 2 files',
    )
  })

  describe('a long described turn', () => {
    const shell = (id: string, description: string, extra: Record<string, unknown> = {}): AgentItem =>
      item('toolCall', id, { tool: 'Bash', args: { command: 'x', description }, status: 'completed', ...extra })
    const sentences = [
      'Run the tests',
      'Check the cart module',
      'Read the total rule',
      'Run the tests again',
      'Run only the cart tests',
      'Run the whole suite',
    ]
    const build = (count: number): AgentItem[] => [
      ...sentences.slice(0, count).map((sentence, index) => shell(`s${index}`, sentence)),
      item('toolCall', 'r1', { tool: 'Read', args: { file_path: '/shop/src/cart.js' }, status: 'completed' }),
      item('toolCall', 'e1', { tool: 'Edit', args: { file_path: '/shop/src/cart.js', old_string: 'a', new_string: 'b' }, status: 'completed' }),
    ]

    test('folds once finished, and its receipt is the count of everything rather than every sentence', () => {
      const work = build(6)
      const line = describeTurnWork(done(work), work, started)
      expect(line.informative).toBe(true)
      expect(line.stands).toBe(false)
      // Every step counted by what it did, the described ones included; no
      // sentence on the line — they are one click away, in the rows.
      expect(line.receipt).toBe('edited 1 file, ran 6 commands, read 1 file')
      expect(line.receipt).not.toContain('Run the tests')
    })

    test('a few sentences still stand: three stand, a fourth folds', () => {
      const three = build(3)
      const four = build(4)
      expect(describeTurnWork(done(three), three, started).stands).toBe(true)
      expect(describeTurnWork(done(four), four, started).stands).toBe(false)
    })

    test('two described steps stand, and read back as their sentences', () => {
      const work = build(2)
      const line = describeTurnWork(done(work), work, started)
      expect(line.stands).toBe(true)
      expect(line.receipt).toBe('Run the tests · Check the cart module · edited 1 file, read 1 file')
    })

    test('a running one does not decide a posture: its live steps are the component’s to show', () => {
      const work = build(6)
      const line = describeTurnWork(turn(work, { status: 'inProgress', startedAt: started }), work, started + 18_000)
      expect(line.stands).toBe(false)
      expect(line.informative).toBe(true)
      expect(line.receipt).toBe('')
    })

    test('failed and declined counts survive the fold', () => {
      const work = [
        ...build(5),
        shell('f1', 'Run the tests once more', { result: [{ type: 'json', value: { commandLine: 'npm test', combinedOutput: '1 failing', exitCode: 1 } }] }),
        shell('d1', 'Delete the build folder', { status: 'declined' }),
      ]
      const line = describeTurnWork(done(work, { status: 'failed' }), work, started)
      expect(line.stands).toBe(false)
      expect(line.failed).toBe(1)
      expect(line.declined).toBe(1)
      expect(line.trouble).toBe(true)
      // The failed run started, so it is one of the six that ran; the declined
      // one never did, so "ran" does not count it — it is said by `declined`.
      expect(line.receipt).toBe('edited 1 file, ran 6 commands, read 1 file')
    })

    test('at exactly four, the receipt is the count', () => {
      const work = build(4)
      const line = describeTurnWork(done(work), work, started)
      expect(line.stands).toBe(false)
      expect(line.receipt).toBe('edited 1 file, ran 4 commands, read 1 file')
    })

    test('an interrupted long turn folds too, in its warning posture', () => {
      const work = build(6)
      const line = describeTurnWork(done(work, { status: 'interrupted' }), work, started)
      expect(line.head).toBe('Stopped after 25s')
      expect(line.stands).toBe(false)
      expect(line.receipt).toBe('edited 1 file, ran 6 commands, read 1 file')
    })

    test('a described plan write does not count toward the limit', () => {
      const plan = item('toolCall', 'p1', {
        tool: 'TodoWrite',
        status: 'completed',
        args: { description: 'Plan the fix', todos: [{ content: 'Fix the total', status: 'in_progress' }] },
      })
      const work = [...build(3), plan]
      const line = describeTurnWork(done(work), work, started)
      expect(line.stands).toBe(true)
    })
  })

  test('a declined step is not counted as run, in the receipt or a group’s line', () => {
    const work = [
      item('command', 'c1', { status: 'completed', actions: [{ type: 'unknown', command: 'npm test' }] }),
      item('command', 'c2', { status: 'completed', actions: [{ type: 'unknown', command: 'npm run lint' }] }),
      item('command', 'c3', { status: 'declined', actions: [{ type: 'unknown', command: 'rm -rf build' }] }),
    ]
    const line = describeTurnWork(done(work), work, started)
    expect(line.receipt).toBe('ran 2 commands')
    expect(line.declined).toBe(1)
    expect(describeGroup(work)).toBe('Ran 2 commands, 1 declined')
  })

  test('a turn of templated steps is not informative, and its tool calls count by what they did', () => {
    // ACP flattens every step to a tool call; "called 5 tools" is a shrug
    // where the arguments already say three were commands and two were reads.
    const work = [
      item('toolCall', 'c1', { tool: 'shell', args: { command: 'ls' } }),
      item('toolCall', 'c2', { tool: 'shell', args: { command: 'pwd' } }),
      item('toolCall', 'r1', { tool: 'Read', args: { file_path: '/p/a.ts' } }),
      item('toolCall', 'e1', { tool: '/p/a.ts', args: { file_path: '/p/a.ts', old_string: 'x', new_string: 'y' } }),
      item('toolCall', 'g1', { tool: 'grep', args: { pattern: 'foo' } }),
    ]
    const line = describeTurnWork(done(work), work, started)
    expect(line.informative).toBe(false)
    expect(line.receipt).toBe('edited 1 file, ran 2 commands, read 1 file, searched 1 time')
  })

  test('a running turn counts nothing: the live line already says what is happening', () => {
    const work = [item('command', 'a', { status: 'inProgress', actions: [{ type: 'unknown', command: 'ls' }] })]
    const line = describeTurnWork(turn(work, { status: 'inProgress', startedAt: started }), work, started + 18_000)
    expect(line.head).toBe('Working for 18s')
    expect(line.receipt).toBe('')
    expect(line.trouble).toBe(false)
  })
})

describe('effectiveItemStatus', () => {
  const toolCall = (value: unknown): AgentItem =>
    ({ id: 't', type: 'toolCall', source: { kind: 'builtin' }, status: 'completed', tool: 'run', args: {}, result: [{ type: 'json', value }] }) as unknown as AgentItem

  test('a completed call whose command record exited non-zero reads as failed', () => {
    expect(effectiveItemStatus(toolCall({ commandLine: 'pnpm test', combinedOutput: 'x', exitCode: 1 }))).toBe('failed')
    expect(effectiveItemStatus(toolCall({ commandLine: 'pnpm test', combinedOutput: 'x', exitCode: 0 }))).toBe('completed')
  })

  test('a completed call whose own result says it is an error reads as failed', () => {
    expect(effectiveItemStatus(toolCall({ output: 'connection refused', isError: true }))).toBe('failed')
    expect(effectiveItemStatus(toolCall({ content: [{ type: 'text', text: 'denied' }], isError: true }))).toBe('failed')
    expect(effectiveItemStatus(toolCall({ output: 'ok', isError: false }))).toBe('completed')
  })

  test('a browser call the person turned down reads as declined, and only the desk\'s own words say so', () => {
    const call = (tool: string, text: string, status = 'failed') =>
      ({ id: 't', type: 'toolCall', source: { kind: 'mcp', server: 'harnessdesk' }, status, tool, args: {}, result: [{ type: 'text', text }] }) as unknown as AgentItem
    const refused = 'The person did not allow developer access on example.com. If the task needs it, ask them in chat.'
    expect(effectiveItemStatus(call('mcp__harnessdesk__browser_run', refused))).toBe('declined')
    expect(effectiveItemStatus(call('browser_open', `Error: ${refused}`))).toBe('declined')
    expect(effectiveItemStatus(call('browser_open', 'The person does not allow example.com.'))).toBe('declined')
    expect(effectiveItemStatus(call('browser_open', 'The page did not load.'))).toBe('failed')
    // A page that happens to say it, and another tool that does, are what they report.
    expect(effectiveItemStatus(call('browser_read', refused, 'completed'))).toBe('completed')
    expect(effectiveItemStatus(call('deploy', refused))).toBe('failed')
  })
})

test('runtime information after an answer stays visible outside the work fold', () => {
  const answer = item('assistantMessage', 'answer', { text: 'Done', phase: 'final' })
  const notice = item('notice', 'runtime-notice', { kind: 'conversation:compacted', text: 'Context was compacted' })
  const view = splitTurn(turn([item('command', 'work'), answer, notice]))
  expect(view.answer).toEqual([answer])
  expect(view.trailing).toEqual([notice])
})

test('a plain line after the answer, such as background work that stopped with the app, does not fold the answer away', () => {
  const step = item('command', 'c'), said = item('assistantMessage', 'said', { text: 'Starting it.' }), answer = item('assistantMessage', 'a', { text: 'The server runs.' })
  const line = item('notice', 'n', { text: '“Keep a server running” stopped when HarnessDesk quit.' }), second = item('notice', 'n2', { text: 'Interrupted' })
  const view = splitTurn(turn([item('userMessage', 'u'), said, step, answer, line, second]))
  expect(view.work).toEqual([said, step])
  expect(view.answer).toEqual([answer])
  expect(view.trailing).toEqual([line, second])
  // With no answer under the work, or work after it, the line stays where it was among the steps.
  expect(splitTurn(turn([item('userMessage', 'u'), step, line])).work).toEqual([step, line])
  const later = item('command', 'c2'), went = splitTurn(turn([item('userMessage', 'u'), said, line, later]))
  expect(went.work).toEqual([said, line, later])
  expect(went.answer).toEqual([])
  // Between two answers it is a step of the turn, as before.
  const between = splitTurn(turn([item('userMessage', 'u'), said, line, answer]))
  expect(between.work).toEqual([said, line])
  expect(between.answer).toEqual([answer])
})

test('gateway publications remain visible outside the work fold and do not hide a final answer', () => {
  const publication = item('publication', 'p')
  const answer = item('assistantMessage', 'a', { phase: 'final' })
  const view = splitTurn(turn([item('command', 'c'), answer, publication]))
  expect(view.work.map(one => one.id)).toEqual(['c'])
  expect(view.answer).toEqual([answer])
  expect(view.trailing).toEqual([publication])
})

test('final Running row uses the same unwrapping as steering for escaped login commands', () => {
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"
  const script = ['git', 'push', 'origin', 'fix/checkout-retry'].map(quote).join(' ')
  expect(activityLabel(item('command', 'c', { command: '/bin/zsh -l -c ' + quote(script) }))).toBe('Running git push origin fix/checkout-retry')
})

describe('carry-on markers', () => {
  const marker = (id: string, phase: string) => item('carryOn', id, { phase, cause: 'credits', from: { name: 'Agent', account: 'work' } })

  test('a marker recorded into the turn that hit the limit closes it, below the failure', () => {
    const left = marker('left', 'left')
    const view = splitTurn(turn([item('userMessage', 'u'), item('command', 'c'), left], { status: 'failed' }))
    expect(view.prompt.map(one => one.id)).toEqual(['u'])
    expect(view.work.map(one => one.id)).toEqual(['c'])
    expect(view.trailing).toEqual([])
    expect(view.closing).toEqual([left])
  })

  test('a switch recorded into the continuing turn is hoisted to its top, above the continue prompt', () => {
    const switched = marker('switched', 'switched')
    const view = splitTurn(turn([item('userMessage', 'u'), switched, item('command', 'c'), item('assistantMessage', 'a', { phase: 'final' })], { status: 'inProgress' }))
    expect(view.prompt.map(one => one.id)).toEqual(['switched', 'u'])
    expect(view.work.map(one => one.id)).toEqual(['c'])
    expect(view.answer.map(one => one.id)).toEqual(['a'])
    expect(view.closing).toEqual([])
  })

  test('a continuing turn that fails at its own limit keeps its switch on top and its stop at the bottom', () => {
    const view = splitTurn(turn([item('userMessage', 'u'), marker('switched', 'switched'), item('error', 'e'), marker('exhausted', 'exhausted')], { status: 'failed' }))
    expect(view.prompt.map(one => one.id)).toEqual(['switched', 'u'])
    expect(view.trailing.map(one => one.id)).toEqual(['e'])
    expect(view.closing.map(one => one.id)).toEqual(['exhausted'])
  })

  test('the first turn of a handed-over conversation opens on its arrival marker', () => {
    const view = splitTurn(turn([marker('arrived', 'arrived'), item('userMessage', 'u'), item('assistantMessage', 'a')]))
    expect(view.prompt.map(one => one.id)).toEqual(['arrived', 'u'])
    expect(view.answer.map(one => one.id)).toEqual(['a'])
  })

  test('a marker after the answer never ends the answer run or enters the work fold', () => {
    const view = splitTurn(turn([item('userMessage', 'u'), item('command', 'c'), item('assistantMessage', 'a', { phase: 'final' }), marker('waiting', 'waiting')], { status: 'failed' }))
    expect(view.work.map(one => one.id)).toEqual(['c'])
    expect(view.answer.map(one => one.id)).toEqual(['a'])
    expect(view.closing.map(one => one.id)).toEqual(['waiting'])
  })

  test('a marker at a turn boundary is the only rule there', () => {
    const plain = turn([item('userMessage', 'u'), item('assistantMessage', 'a')])
    const opens = turn([marker('switched', 'switched'), item('userMessage', 'u2')])
    const closes = turn([item('userMessage', 'u3'), marker('stopped', 'stopped')], { status: 'failed' })
    expect(carryOnAtBoundary(plain, plain)).toBe(false)
    expect(carryOnAtBoundary(plain, opens)).toBe(true)
    expect(carryOnAtBoundary(closes, plain)).toBe(true)
    // A turn that opens on a marker but closed the one before with none: still one rule.
    expect(carryOnAtBoundary(undefined, opens)).toBe(true)
    // A closing marker in this turn does not stand at its top boundary.
    expect(carryOnAtBoundary(plain, closes)).toBe(false)
  })
})

describe('shellWrittenPaths', () => {
  const turnWith = (command: string) => ({
    id: 't', status: 'completed', items: [item('command', 'c', { command })],
  }) as never
  const dirty = ['src/a.js', 'out.txt', 'notes.md', 'old.ts']
  test.each([
    'cat old.ts && echo x > out.txt',
    'cat old.ts > out.txt',
    'cat old.ts | tee out.txt',
    'cp old.ts out.txt',
    'sed -i "" s/old.ts/x/ out.txt',
    'touch out.txt && cat old.ts',
    'git apply old.ts',
    'echo "touch old.ts" > out.txt',
  ])('counts write operands without charging read operands (#2485): %s', (command) => {
    expect(shellWrittenPaths(turnWith(command), dirty)).toEqual(command === 'git apply old.ts' ? [] : ['out.txt'])
  })
  test('counts only dirty paths a writing command names, not the rest of the tree', () => {
    expect(shellWrittenPaths(turnWith("cat > src/a.js <<'EOF'\nx\nEOF"), dirty)).toEqual(['src/a.js'])
    expect(shellWrittenPaths(turnWith('pnpm test > out.txt'), dirty)).toEqual(['out.txt'])
    expect(shellWrittenPaths(turnWith('printf x &> ./out.txt'), dirty)).toEqual(['out.txt'])
    expect(shellWrittenPaths(turnWith('git checkout -- old.ts'), dirty)).toEqual(['old.ts'])
    expect(shellWrittenPaths(turnWith('sed -i "" s/a/b/ src/a.js'), dirty)).toEqual(['src/a.js'])
  })
  test('a command that writes elsewhere charges the turn with none of the earlier dirt', () => {
    expect(shellWrittenPaths(turnWith('rm tmp.log'), dirty)).toEqual([])
    expect(shellWrittenPaths(turnWith('pnpm test > /tmp/log.txt'), dirty)).toEqual([])
    expect(shellWrittenPaths(turnWith('ls > /dev/null'), dirty)).toEqual([])
  })
  test('reads and a path that only ends like a dirty one are not writes', () => {
    expect(shellWrittenPaths(turnWith('cat src/a.js'), dirty)).toEqual([])
    expect(shellWrittenPaths(turnWith('cat > lib/src/a.js'), dirty)).toEqual([])
  })
})

describe('shellWrittenPaths, directories and descriptors', () => {
  const ran = (command: string, cwd: string) => ({
    id: 't', status: 'completed', items: [item('command', 'c', { command, cwd })],
  }) as never
  test('resolves a path from the command’s own directory against the repository root', () => {
    const dirty = ['packages/app/generated.ts', 'other.ts']
    expect(shellWrittenPaths(ran('cat > generated.ts', '/repo/packages/app'), dirty, '/repo')).toEqual(['packages/app/generated.ts'])
    expect(shellWrittenPaths(ran('cat > ../../other.ts', '/repo/packages/app'), dirty, '/repo')).toEqual(['other.ts'])
    expect(shellWrittenPaths(ran('cat > /repo/other.ts', '/repo/packages/app'), dirty, '/repo')).toEqual(['other.ts'])
    expect(shellWrittenPaths(ran('cat > generated.ts', '/elsewhere'), dirty, '/repo')).toEqual([])
  })
  test('a redirect from a numbered descriptor writes, a duplication does not', () => {
    const dirty = ['errors.log', 'output.txt']
    expect(shellWrittenPaths(ran('pnpm test 2> errors.log', '/'), dirty)).toEqual(['errors.log'])
    expect(shellWrittenPaths(ran('tool 1>> output.txt', '/'), dirty)).toEqual(['output.txt'])
    expect(shellWrittenPaths(ran('tool 2>&1 | cat', '/'), dirty)).toEqual([])
  })
})

describe('totalsByFile, a move inside one patch', () => {
  test('keeps +1 −1 when one patch moves a line, and the row survives', () => {
    const totals = totalsByFile([
      { path: '/p/a.ts', kind: { type: 'update' }, diff: '@@ -1,3 +1,3 @@\n-const moved = compute(1)\n keep\n+const moved = compute(1)\n' },
    ])
    expect(totals).toEqual([{ path: '/p/a.ts', kind: 'update', added: 1, removed: 1 }])
  })
})

describe('totalsByFile, other turn-diff shapes', () => {
  const diffOf = (...parts: string[]) => parts.join('\n')
  test('a rename is one row, and a suffix collision is not a match', () => {
    const turnDiff = diffOf(
      'diff --git a/src/old.ts b/src/new.ts', 'similarity index 90%', 'rename from src/old.ts', 'rename to src/new.ts', '--- a/src/old.ts', '+++ b/src/new.ts', '@@ -1 +1 @@', '-a', '+b',
      'diff --git a/b/a/index.ts b/b/a/index.ts', '--- a/b/a/index.ts', '+++ b/b/a/index.ts', '@@ -1 +1 @@', '-x', '+y',
    )
    const totals = totalsByFile([
      { path: '/p/src/old.ts', kind: { type: 'update', movePath: '/p/src/new.ts' }, diff: '@@ -1 +1 @@\n-a\n+b\n' },
      { path: '/p/a/index.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-q\n+r\n' },
    ], turnDiff, '/p')
    expect(totals.map((row) => row.path)).toEqual(['/p/src/old.ts', '/p/a/index.ts', '/p/b/a/index.ts'])
  })
  test('a binary file has no counts', () => {
    const turnDiff = diffOf('diff --git a/logo.png b/logo.png', 'index 1..2 100644', 'Binary files a/logo.png and b/logo.png differ')
    expect(totalsByFile([], turnDiff, '/p')).toEqual([{ path: '/p/logo.png', kind: 'update', added: 0, removed: 0, binary: true }])
  })
  test('CRLF and LF edits of one line net out', () => {
    expect(totalsByFile([
      { path: '/p/a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\r\n-const a = 1\r\n+const a = 2\r\n' },
      { path: '/p/a.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-const a = 2\n+const a = 1\n' },
    ])).toEqual([])
  })
})

describe('totalsByFile, the same line twice in one file', () => {
  test('a later removal of an older copy of a line an edit added is a move, not the edit taken back', () => {
    const totals = totalsByFile([
      { path: '/p/a.ts', kind: { type: 'update' }, diff: '@@ -1,2 +1,3 @@\n marker\n+const same = 1\n tail\n' },
      { path: '/p/a.ts', kind: { type: 'update' }, diff: '@@ -9,3 +9,2 @@\n before\n-const same = 1\n after\n' },
    ])
    expect(totals).toEqual([{ path: '/p/a.ts', kind: 'update', added: 1, removed: 1 }])
  })
  test('a line written back somewhere else is a move too', () => {
    const totals = totalsByFile([
      { path: '/p/a.ts', kind: { type: 'update' }, diff: '@@ -9,3 +9,2 @@\n before\n-const same = 1\n after\n' },
      { path: '/p/a.ts', kind: { type: 'update' }, diff: '@@ -1,2 +1,3 @@\n marker\n+const same = 1\n tail\n' },
    ])
    expect(totals).toEqual([{ path: '/p/a.ts', kind: 'update', added: 1, removed: 1 }])
  })
  test('the very line an edit added, taken out again after the lines above it moved, still nets out', () => {
    expect(totalsByFile([
      { path: '/p/a.ts', kind: { type: 'update' }, diff: '@@ -5,2 +5,3 @@\n marker\n+const same = 1\n tail\n' },
      { path: '/p/a.ts', kind: { type: 'update' }, diff: '@@ -1,1 +1,3 @@\n top\n+import a from "a"\n+import b from "b"\n' },
      { path: '/p/a.ts', kind: { type: 'update' }, diff: '@@ -7,3 +7,2 @@\n marker\n-const same = 1\n tail\n' },
    ])).toEqual([{ path: '/p/a.ts', kind: 'update', added: 2, removed: 0 }])
  })
})

describe('repositoryRootFor', () => {
  test('a conversation below the root is read from the root, in its own spelling', () => {
    expect(repositoryRootFor('/repo/pkg', { root: '/repo', resolvedRoot: '/repo/pkg' })).toBe('/repo')
    expect(repositoryRootFor('/tmp/repo/pkg', { root: '/private/tmp/repo', resolvedRoot: '/private/tmp/repo/pkg' })).toBe('/tmp/repo')
    expect(repositoryRootFor('/tmp/repo', { root: '/private/tmp/repo', resolvedRoot: '/private/tmp/repo' })).toBe('/tmp/repo')
  })
  test('without Git, the folder; without the admitted folder, Git’s root', () => {
    expect(repositoryRootFor('/repo/pkg', null)).toBe('/repo/pkg')
    expect(repositoryRootFor('/repo/pkg', { root: '/repo' })).toBe('/repo')
  })
  test('an aggregate-only file in a subdirectory conversation is named from the repository root', () => {
    const turnDiff = 'diff --git a/pkg/generated.ts b/pkg/generated.ts\nnew file mode 100644\n--- /dev/null\n+++ b/pkg/generated.ts\n@@ -0,0 +1 @@\n+x\n'
    const root = repositoryRootFor('/repo/pkg', { root: '/repo', resolvedRoot: '/repo/pkg' })
    expect(totalsByFile([], turnDiff, root)).toEqual([{ path: '/repo/pkg/generated.ts', kind: 'add', added: 1, removed: 0 }])
  })
})

describe('hasTurnFiles', () => {
  test('a turn whose only change is its own diff still has the card', () => {
    expect(hasTurnFiles([], { diff: 'diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+b\n' })).toBe(true)
    expect(hasTurnFiles([], { diff: '  ' })).toBe(false)
    expect(hasTurnFiles([], { diff: null })).toBe(false)
  })
})

test('a walkthrough turn keeps its readable reply and leaves the reserved payload in Review', () => {
  const ask = item('userMessage', 'ask', { content: [{ type: 'text', text: 'Write a walkthrough of this change.' }],
    context: [{ label: 'Walkthrough request', text: 'Captured diff' }] })
  const response = item('assistantMessage', 'reply', { text: 'Start with the retry path.\n\n```walkthrough\n[{"title":"Retry"}]\n```' })
  expect(splitTurn(turn([ask, response])).answer).toEqual([{ ...response, text: 'Start with the retry path.' }])
  expect(splitTurn(turn([response])).answer).toEqual([response])
})

describe('a turn that was without a connection', () => {
  const T0 = Date.UTC(2026, 11, 30, 12)
  const MIN = 60_000
  const gaps = [{ wentAt: T0 + MIN, backAt: T0 + 5 * MIN }]
  const over: Turn = { id: turnId('offline'), items: [], status: 'completed', startedAt: T0, completedAt: T0 + 6 * MIN, durationMs: 6 * MIN }

  test('says the time it worked, and the wait beside it', () => {
    expect(describeTurnWork(over, [], T0).head).toBe('Worked for 6m 0s')
    const described = describeTurnWork({ ...over, connectionGaps: gaps }, [], T0)
    expect(described.head).toBe('Worked for 2m 0s · 4m 0s without a connection')
    expect(described.headTitle).toBe('Elapsed turn time, including any waits for approval, not counting time without a connection.')
    expect(describeTurnWork({ ...over, status: 'interrupted', connectionGaps: gaps }, [], T0).head).toBe('Stopped after 2m 0s · 4m 0s without a connection')
  })

  test('says nothing of a blip', () => {
    expect(describeTurnWork({ ...over, connectionGaps: [{ wentAt: T0 + MIN, backAt: T0 + MIN + 4_000 }] }, [], T0).head).toBe('Worked for 5m 56s')
  })

  test('does not count the wait while it runs', () => {
    const out: Turn = { id: turnId('out'), items: [], status: 'inProgress', startedAt: T0, connectionGaps: [{ wentAt: T0 + MIN }] }
    expect(describeTurnWork(out, [], T0 + 3 * MIN).head).toBe('Working for 1m 0s · 2m 0s without a connection')
    expect(describeTurnWork(out, [], T0 + 5 * MIN).head).toBe('Working for 1m 0s · 4m 0s without a connection')
    // The same clock for the surfaces that count from the turn's start: a Team's live line and an agent's card.
    expect(runningElapsed(out, T0 + 5 * MIN)).toBe(MIN)
  })

  test('says only the wait where the turn did no work that can be timed', () => {
    const gaveUp: Turn = { ...over, status: 'failed', durationMs: 4 * MIN, completedAt: T0 + 4 * MIN, connectionGaps: [{ wentAt: T0, endedAt: T0 + 4 * MIN }] }
    expect(describeTurnWork(gaveUp, [], T0).head).toBe('Worked · 4m 0s without a connection')
  })
})
