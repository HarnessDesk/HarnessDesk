import { describe, expect, test } from 'vitest'

import { turnId, type AgentItem, type Turn } from '@harnessdesk/protocol'

import {
  activityLabel,
  carryOnAtBoundary,
  effectiveItemStatus,
  describeTurnWork,
  elapsedOf,
  formatElapsed,
  liveActivity,
  splitTurn,
  totalsByFile,
} from './turn-view'
import { describeGroup } from './group-items'

const item = (type: AgentItem['type'], id: string, extra: Record<string, unknown> = {}): AgentItem =>
  ({ id, type, text: 't', content: [], summary: [], command: 'ls', cwd: '/', origin: 'agent', actions: [], changes: [], tool: 'x', source: { kind: 'builtin' }, args: {}, query: 'q', ...extra }) as unknown as AgentItem

const turn = (items: AgentItem[], extra: Partial<Turn> = {}): Turn => ({ id: turnId('t'), items, status: 'completed', ...extra })

describe('splitTurn', () => {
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
    expect(activityLabel(item('command', 'c', { command: "/bin/zsh -lc 'npm test'" }))).toBe('Running npm test')
    expect(activityLabel(item('toolCall', 't', { tool: 'browser_click' }))).toBe('browser_click')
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
})

test('runtime information after an answer stays visible outside the work fold', () => {
  const answer = item('assistantMessage', 'answer', { text: 'Done', phase: 'final' })
  const notice = item('notice', 'runtime-notice', { kind: 'conversation:compacted', text: 'Context was compacted' })
  const view = splitTurn(turn([item('command', 'work'), answer, notice]))
  expect(view.answer).toEqual([answer])
  expect(view.trailing).toEqual([notice])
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
