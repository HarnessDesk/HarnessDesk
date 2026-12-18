import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'

import {
  runtimeId,
  sessionId,
  turnId,
  type AgentItem,
  type Session,
  type SessionUsage,
  type TurnInsightContext,
  type Turn,
  wrapContext,
  deskContextContent,
  splitContextContent,
} from '@harnessdesk/protocol'

import { plainLine, TranscriptStore } from '../src/transcripts.js'

/**
 * The store exists because backends forget their own steps. The property
 * under test: a read that comes back thinner than what the host watched is
 * filled in from what the host watched — and nothing else changes.
 */

const item = (id: string, type: AgentItem['type']): AgentItem =>
  ({ id, type, text: 'x', command: 'ls', cwd: '/', origin: 'agent', actions: [], status: 'completed', summary: [], content: [] }) as unknown as AgentItem

const turn = (id: string, items: AgentItem[], extra: Partial<Turn> = {}): Turn => ({
  id: turnId(id),
  items,
  status: 'completed',
  ...extra,
})

const session = (turns: Turn[], itemsLoaded = true): Session => ({
  id: sessionId('s1'),
  runtime: runtimeId('codex'),
  cwd: '/repo',
  status: { type: 'idle' },
  createdAt: 1,
  updatedAt: 2,
  turns,
  itemsLoaded,
})

const tokens = { totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 }
const usage: SessionUsage = { total: tokens, last: tokens, contextUsed: 55_200, contextWindow: 272_000 }
const insight = (turn: string): TurnInsightContext => ({
  turn, startedAt: 1, endedAt: null, seat: 'seat-1', cause: { kind: 'person' }, parent: null,
  before: null, after: null, generation: '', observedAt: 1, loaded: null,
})

const stores = new Set<TranscriptStore>()
const storeAt = (...args: ConstructorParameters<typeof TranscriptStore>): TranscriptStore => {
  const store = new TranscriptStore(...args)
  stores.add(store)
  return store
}
const databaseAt = <T>(dir: string, fn: (db: DatabaseSync) => T): T => {
  const db = new DatabaseSync(join(dir, '..', 'sessions.sqlite'))
  try { return fn(db) } finally { db.close() }
}
const stripFacts = (dir: string, id: string, keys: readonly string[]): void => databaseAt(dir, db => {
  const facts = JSON.parse(String(db.prepare('SELECT payload FROM bodies WHERE id=?').get(id)?.payload))
  for (const key of keys) delete facts[key]
  db.prepare('UPDATE bodies SET payload=? WHERE id=?').run(JSON.stringify(facts), id)
})
const withStore = async (fn: (store: TranscriptStore, dir: string) => Promise<void>): Promise<void> => {
  const home = await mkdtemp(join(tmpdir(), 'hd-transcripts-'))
  const dir = join(home, 'transcripts')
  await mkdir(dir)
  try { await fn(storeAt(dir), dir) }
  finally {
    await Promise.all([...stores].map(store => store.close()))
    stores.clear()
    await rm(home, { recursive: true, force: true })
  }
}

test('a replay with fewer steps keeps a single answer when its position-based id changes', async () => {
  await withStore(async store => {
    const prompt = { ...item('question', 'userMessage'), content: [{ type: 'text', text: 'Check the result' }] } as AgentItem
    const command = item('check', 'command')
    const answer = item('answer-2', 'assistantMessage')
    store.record(session([turn('t1', [prompt, command, answer])]), { now: true })
    await store.flush()
    const replay = await store.enrich(session([turn('t1', [prompt, item('answer-1', 'assistantMessage')])]))
    assert.deepEqual(replay.turns[0]?.items.map(one => one.id), ['question', 'check', 'answer-2'])
  })
})

test('a thinner read is filled in from the turns the host recorded', async () => {
  await withStore(async (store) => {
    const full = session([
      turn('t1', [item('u', 'userMessage'), item('r', 'reasoning'), item('c', 'command'), item('a', 'assistantMessage')], {
        durationMs: 100,
      }),
    ])
    store.record(full, { now: true })
    await store.flush()

    const thin = session([turn('t1', [item('u', 'userMessage'), item('a', 'assistantMessage')], { durationMs: 120, diff: 'd' })])
    const enriched = await store.enrich(thin)
    assert.equal(enriched.turns[0]?.items.length, 4)
    // The backend's own facts about the turn win.
    assert.equal(enriched.turns[0]?.durationMs, 120)
    assert.equal(enriched.turns[0]?.diff, 'd')
  })
})

test('a reopened session keeps its stored startedAt and completedAt, never a replay\'s own re-stamp', async () => {
  await withStore(async (store) => {
    const full = session([
      turn('t1', [item('u', 'userMessage'), item('a', 'assistantMessage')], { startedAt: 1_000, completedAt: 1_100 }),
    ])
    store.record(full, { now: true })
    await store.flush()

    // A reopen replays the turn with fewer items and its own fresh
    // timestamps -- exactly the shape an ACP replay's own reconstruction
    // takes (`adapter-acp/src/runtime.ts`): thinner, and re-dated to the
    // moment of the replay rather than the moment the turn actually ran.
    const reopened = session([turn('t1', [item('u', 'userMessage')], { startedAt: 999_999_999, completedAt: null })])
    const enriched = await store.enrich(reopened)
    assert.equal(enriched.turns[0]?.startedAt, 1_000, "the host's own stored time wins, never the replay's")
    assert.equal(enriched.turns[0]?.completedAt, 1_100)
  })
})

test('a full replay that carries no times keeps the turn timing the host recorded', async () => {
  await withStore(async (store) => {
    const items = [item('u', 'userMessage'), item('r', 'reasoning'), item('c', 'command'), item('a', 'assistantMessage')]
    const plan = [{ step: 'Run the tests', status: 'completed' as const }]
    store.record(session([turn('t1', items, { startedAt: 1_000, completedAt: 75_000, durationMs: 74_000, plan, diff: 'd' })]), { now: true })
    await store.flush()

    // An ACP load replays every item and no time at all (#2044): the turn
    // comes back as long as the stored one, with `startedAt: null` and no
    // duration. The desk watched it run, so what it measured stands, and so
    // do the plan and diff it recorded on the turn.
    const replayed = await store.enrich(session([turn('t1', items, { startedAt: null })]))
    assert.equal(replayed.turns[0]?.startedAt, 1_000)
    assert.equal(replayed.turns[0]?.completedAt, 75_000)
    assert.equal(replayed.turns[0]?.durationMs, 74_000)
    assert.deepEqual(replayed.turns[0]?.plan, plan)
    assert.equal(replayed.turns[0]?.diff, 'd')
    // A backend that does measure its turns still has the last word on that.
    const measured = await store.enrich(session([turn('t1', items, { startedAt: null, durationMs: 80_000 })]))
    assert.equal(measured.turns[0]?.durationMs, 80_000)
  })
})

test("a stored completion time only fills a gap: the read's own end time stands and a running turn is not ended", async () => {
  await withStore(async (store) => {
    const items = [item('u', 'userMessage'), item('a', 'assistantMessage')]
    store.record(session([turn('t1', items, { startedAt: 1_000, completedAt: 75_000 })]), { now: true })
    await store.flush()

    const own = await store.enrich(session([turn('t1', items, { startedAt: null, completedAt: 90_000 })]))
    assert.equal(own.turns[0]?.completedAt, 90_000, 'a backend that measured the end keeps it')

    const running = await store.enrich(session([turn('t1', items, { startedAt: null, completedAt: null, status: 'inProgress' })]))
    assert.equal(running.turns[0]?.completedAt ?? null, null, 'a turn still running is not given a stale end time')
  })
})

test('reopening a session twice, on two different days, never changes which day its turn counts on', async () => {
  await withStore(async (store) => {
    const full = session([
      turn('t1', [item('u', 'userMessage'), item('a', 'assistantMessage')], { startedAt: 1_000, completedAt: 1_100 }),
    ])
    store.record(full, { now: true })
    await store.flush()

    const firstReopen = await store.enrich(session([turn('t1', [item('u', 'userMessage')], { startedAt: 50_000_000, completedAt: null })]))
    const secondReopen = await store.enrich(session([turn('t1', [item('u', 'userMessage')], { startedAt: 90_000_000, completedAt: null })]))
    assert.equal(firstReopen.turns[0]?.startedAt, 1_000)
    assert.equal(secondReopen.turns[0]?.startedAt, 1_000, 'the same real start time both times, whatever day it is reopened on')
  })
})

/**
 * `enrich` is read through the instant a turn ends, while its write is only
 * *scheduled* — `record`'s own settle timer, or the zero-delay one a
 * completed turn takes (`packages/server/src/host.ts`'s `turn/completed`
 * handling) — not yet done. A backend that has not caught up to its own turn
 * yet (the fake runtime; Cursor; a lossy ACP replay) answers with nothing for
 * it, so a read landing in that gap must still be filled in from what was
 * just recorded — deliberately no `flush()` here, since a flush is the one
 * thing production never does before a read.
 */
test('enrich sees a turn recorded moments ago, before its scheduled write has landed', async () => {
  await withStore(async (store) => {
    const full = session([turn('t1', [item('u', 'userMessage'), item('a', 'assistantMessage')])])
    store.record(full, { now: true })
    // No `store.flush()`: the write behind this turn is only scheduled.
    const cold = session([])
    const enriched = await store.enrich(cold)
    assert.equal(enriched.turns.length, 1, 'the just-recorded turn must be visible before its write lands')
    assert.equal(
      enriched.turns[0]?.items.some((entry) => entry.type === 'assistantMessage'),
      true,
      'the Seat’s answer must be visible before its write lands',
    )
  })
})

/**
 * `recover` and `readInsight` read the stored file the same raw way `enrich`
 * used to: a session closed (`#letGo`) or a runtime restart (`detachAll`)
 * reaches them (host.ts's `#scopedRead` and `#read`'s fallback) the instant
 * after a turn's write was only scheduled, same as `enrich`'s own case above.
 */
test('recover sees a turn recorded moments ago, before its scheduled write has landed', async () => {
  await withStore(async (store) => {
    const full = session([turn('t1', [item('u', 'userMessage'), item('a', 'assistantMessage')])])
    store.record(full, { now: true })
    // No `store.flush()`: the write behind this turn is only scheduled.
    const recovered = await store.recover(full.runtime, full.id)
    assert.notEqual(recovered, null, 'a session recorded moments ago must be recoverable before its write lands')
    assert.equal(recovered?.turns.length, 1)
    assert.equal(
      recovered?.turns[0]?.items.some((entry) => entry.type === 'assistantMessage'),
      true,
    )
  })
})

test('readInsight sees insight recorded moments ago, before its scheduled write has landed', async () => {
  await withStore(async (store) => {
    const full = session([turn('t1', [item('u', 'userMessage')])])
    store.record(full, { now: true, insight: [insight('t1')] })
    // No `store.flush()`: the write behind this turn is only scheduled.
    const read = await store.readInsight(full.runtime, full.id)
    assert.notEqual(read, null, 'insight recorded moments ago must be readable before its write lands')
    assert.equal(read?.length, 1)
  })
})

test('flush keeps pending Insight context during shutdown', async () => {
  await withStore(async (store, dir) => {
    store.record(session([turn('t1', [item('u', 'userMessage')])]), {
      insight: [{
        turn: 't1', startedAt: 1, endedAt: null, seat: 'seat-1', cause: { kind: 'person' }, parent: null,
        before: null, after: null, generation: '', observedAt: 1, loaded: null,
      }],
    })
    await store.flush()
    const stored = (await store.exportAll())[0]!.data as { insight?: readonly { readonly turn: string }[] }
    assert.deepEqual(stored.insight, [{
      turn: 't1', startedAt: 1, endedAt: null, seat: 'seat-1', cause: { kind: 'person' }, parent: null,
      before: null, after: null, generation: '', observedAt: 1, loaded: null,
    }])
  })
})

test('a turn the backend no longer lists is not brought back', async () => {
  await withStore(async (store) => {
    store.record(session([turn('t1', [item('u', 'userMessage'), item('c', 'command')]), turn('t2', [item('u2', 'userMessage')])]), {
      now: true,
    })
    await store.flush()
    const rolledBack = session([turn('t1', [item('u', 'userMessage')])])
    const enriched = await store.enrich(rolledBack)
    assert.equal(enriched.turns.length, 1)
    assert.equal(enriched.turns[0]?.items.length, 2)
  })
})

/**
 * A publication is the host's own item: no backend read ever carries one.
 * So the rule that a read which knows as much is returned untouched has one
 * exception — the host's rows are put back where they stood, whichever list
 * stands. The control below it is the same read without a publication,
 * which is still returned untouched.
 */
test('a publication the host recorded is carried into a read that already knows as much', async () => {
  await withStore(async (store) => {
    const publication = {
      ...item('p', 'publication'),
      reference: { kind: 'pullRequest', repo: 'acme/widgets', number: 7, url: 'https://github.com/acme/widgets/pull/7', via: 'gh' },
    } as unknown as AgentItem
    store.record(session([turn('t1', [item('u', 'userMessage'), publication, item('a', 'assistantMessage')])]), { now: true })
    await store.flush()
    // The backend knows three items too — one of them a step it stored and never streamed.
    const asMuch = session([turn('t1', [item('u', 'userMessage'), item('a', 'assistantMessage'), item('x', 'reasoning')])])
    const enriched = await store.enrich(asMuch)
    assert.deepEqual(
      enriched.turns[0]?.items.map((entry) => entry.type),
      ['userMessage', 'publication', 'assistantMessage', 'reasoning'],
      'the backend’s list, with the host’s row put back at its place',
    )
    // The control: without a publication, as much is as much.
    store.record(session([turn('t2', [item('u2', 'userMessage'), item('a2', 'assistantMessage')])]), { now: true })
    await store.flush()
    const plain = session([turn('t2', [item('u2', 'userMessage'), item('a2', 'assistantMessage')])])
    assert.equal(await store.enrich(plain), plain)
  })
})

test('a read that already knows as much is returned untouched', async () => {
  await withStore(async (store) => {
    const full = session([turn('t1', [item('u', 'userMessage'), item('c', 'command')])])
    store.record(full, { now: true })
    await store.flush()
    const same = session([turn('t1', [item('u', 'userMessage'), item('c', 'command')])])
    assert.equal(await store.enrich(same), same)
    const unknown = session([turn('t9', [item('u', 'userMessage')])])
    assert.equal(await store.enrich(unknown), unknown)
  })
})

test('a cold fuller read keeps the host-recorded notice classification', async () => {
  await withStore(async (store) => {
    store.record(session([turn('t1', [{ ...item('opening', 'notice'), kind: 'agentBrief' } as AgentItem])]), { now: true })
    await store.flush()

    const cold = session([
      turn('t1', [item('opening', 'userMessage'), item('answer', 'assistantMessage')]),
    ])
    const enriched = await store.enrich(cold)
    assert.deepEqual(enriched.turns[0]?.items.map((entry) => entry.type), ['notice', 'assistantMessage'])
    assert.equal((enriched.turns[0]?.items[0] as { kind?: string }).kind, 'agentBrief')
  })
})

test('nothing is written for sessions without loaded items, and writes settle', async () => {
  await withStore(async (store, dir) => {
    store.record(session([], false))
    store.record(session([turn('t1', [])]))
    await store.flush()
    await assert.rejects(readdir(join(dir, 'codex')))

    store.record(session([turn('t1', [item('u', 'userMessage')])]))
    store.record(session([turn('t1', [item('u', 'userMessage'), item('c', 'command')])]))
    await store.flush()
    assert.deepEqual((await store.exportAll()).map(row => row.id), ['s1'])
    const enriched = await store.enrich(session([turn('t1', [item('u', 'userMessage')])]))
    assert.equal(enriched.turns[0]?.items.length, 2)
  })
})

/**
 * Every adapter keeps its usage on the live session handle, which a restart
 * takes with it — and no backend answers a read with the tokens it reported
 * earlier. The host's own record is the only thing left, so it carries them.
 */

test('the last tokens are remembered across a restart, whichever agent reported them', async () => {
  await withStore(async (store) => {
    const watched = { ...session([turn('t1', [item('u', 'userMessage'), item('a', 'assistantMessage')])]), usage }
    store.record(watched, { now: true })
    await store.flush()

    // A cold read: the process that heard the tokens is gone, and the backend
    // says nothing about them.
    const cold = session([turn('t1', [item('u', 'userMessage')])])
    assert.equal(cold.usage, undefined)
    assert.deepEqual((await store.enrich(cold)).usage, usage)
  })
})

test('a runtime that still has the figures is never argued with', async () => {
  await withStore(async (store) => {
    store.record({ ...session([turn('t1', [item('u', 'userMessage')])]), usage }, { now: true })
    await store.flush()

    const fresher: SessionUsage = { ...usage, contextUsed: 61_000 }
    const live = { ...session([turn('t1', [item('u', 'userMessage')])]), usage: fresher }
    assert.deepEqual((await store.enrich(live)).usage, fresher)
  })
})

test('tokens from before a conversation moved on elsewhere are not shown', async () => {
  await withStore(async (store) => {
    store.record({ ...session([turn('t1', [item('u', 'userMessage'), item('a', 'assistantMessage')])]), usage }, {
      now: true,
    })
    await store.flush()

    // Continued in Codex Desktop or the Claude CLI while HarnessDesk was shut:
    // the stored figure describes a context that no longer exists.
    const movedOn = session([
      turn('t1', [item('u', 'userMessage')]),
      turn('t2', [item('u2', 'userMessage')]),
    ])
    assert.equal((await store.enrich(movedOn)).usage, undefined)
    // The transcript is still enriched — only the number is withheld.
    assert.equal((await store.enrich(movedOn)).turns[0]?.items.length, 2)
  })
})

test('a transcript written before usage was stored still reads as a transcript', async () => {
  await withStore(async (store) => {
    store.record(session([turn('t1', [item('u', 'userMessage'), item('c', 'command')])]), { now: true })
    await store.flush()
    const enriched = await store.enrich(session([turn('t1', [item('u', 'userMessage')])]))
    assert.equal(enriched.turns[0]?.items.length, 2)
    assert.equal(enriched.usage, undefined)
  })
})

/**
 * The search half: one store, every agent, the words themselves. What is
 * pinned is the scope — spoken words only, tool noise never — and that a hit
 * introduces itself well enough to be a result row on its own.
 */

const said = (id: string, type: 'userMessage' | 'assistantMessage', text: string): AgentItem =>
  (type === 'assistantMessage'
    ? { id, type, text }
    : { id, type, content: [{ type: 'text', text }] }) as unknown as AgentItem

const talk = (
  runtime: string,
  id: string,
  lines: [('userMessage' | 'assistantMessage'), string][],
  extra: Partial<Session> = {},
): Session => ({
  id: sessionId(id),
  runtime: runtimeId(runtime),
  cwd: `/repo/${id}`,
  title: `About ${id}`,
  status: { type: 'idle' },
  createdAt: 1,
  updatedAt: 100,
  turns: [turn('t1', lines.map(([type, text], index) => said(`i${index}`, type, text)))],
  itemsLoaded: true,
  ...extra,
})

test('search reads every agent’s transcripts and says where the words were', async () => {
  await withStore(async (store) => {
    store.record(talk('codex', 'a', [['userMessage', 'please fix the flaky websocket test']]), { now: true })
    store.record(talk('claude', 'b', [['assistantMessage', 'The WebSocket reconnect had a race.']]), { now: true })
    store.record(talk('claude', 'c', [['userMessage', 'rename the settings page']]), { now: true })
    await store.flush()

    const hits = await store.search('websocket')
    assert.equal(hits.length, 2)
    assert.deepEqual(new Set(hits.map((hit) => String(hit.summary.runtime))), new Set(['codex', 'claude']))
    for (const hit of hits) {
      assert.match(hit.line.slice(hit.start, hit.end).toLowerCase(), /^websocket$/)
      assert.notEqual(hit.summary.title, null)
      assert.match(hit.summary.cwd, /^\/repo\//)
      assert.equal(hit.summary.updatedAt, 100)
    }
  })
})

test('search and its preview use typed words after a composed hand-off packet', async () => {
  await withStore(async (store) => {
    const packet = deskContextContent(wrapContext('Handed off from Claude Code', '## Goal\ncontext-only-index-marker'))
    const user = {
      id: 'handoff-user',
      type: 'userMessage',
      content: [packet, { type: 'text', text: 'Continue from the hand-off.' }],
    } as unknown as AgentItem
    store.record(session([turn('t1', [user])]), { now: true })
    await store.flush()

    assert.deepEqual(await store.search('context-only-index-marker'), [])
    const [hit] = await store.search('Continue from the hand-off')
    assert.ok(hit)
    assert.equal(hit.line, 'Continue from the hand-off.')
    assert.equal(hit.summary.preview, 'Continue from the hand-off.')
  })
})

test('tool output and reasoning are not the conversation', async () => {
  await withStore(async (store) => {
    const noisy: Session = {
      ...talk('codex', 'noisy', [['userMessage', 'run the suite']]),
      turns: [
        turn('t1', [
          said('u', 'userMessage', 'run the suite'),
          { id: 'r', type: 'reasoning', text: 'zanzibar appears in my thoughts' } as unknown as AgentItem,
          { id: 'c', type: 'command', command: 'echo zanzibar', output: 'zanzibar' } as unknown as AgentItem,
        ]),
      ],
    }
    store.record(noisy, { now: true })
    await store.flush()
    assert.deepEqual(await store.search('zanzibar'), [])
    assert.equal((await store.search('suite')).length, 1)
  })
})

test('a long line is clipped around the match, offsets recomputed', async () => {
  await withStore(async (store) => {
    const line = `${'x'.repeat(300)} the treasure is buried here ${'y'.repeat(300)}`
    store.record(talk('codex', 'long', [['assistantMessage', line]]), { now: true })
    await store.flush()
    const [hit] = await store.search('treasure')
    assert.ok(hit)
    assert.ok(hit.line.length < 220)
    assert.equal(hit.line.slice(hit.start, hit.end), 'treasure')
    assert.match(hit.line, /^…/)
    assert.match(hit.line, /…$/)
  })
})

test('search survives an empty store, an empty query, and a corrupt file', async () => {
  await withStore(async (store, dir) => {
    assert.deepEqual(await store.search('anything'), [])
    store.record(talk('codex', 'good', [['userMessage', 'a fine conversation']]), { now: true })
    await store.flush()
    assert.deepEqual(await store.search('   '), [])
    const { writeFile: write } = await import('node:fs/promises')
    await mkdir(join(dir, 'codex'), { recursive: true })
    await write(join(dir, 'codex', 'bad.json'), 'not json at all')
    const hits = await store.search('fine conversation')
    assert.equal(hits.length, 1)
  })
})

test('a transcript stamped by a newer format is never overwritten', async t => {
  for (const action of ['record', 'restore']) await t.test(action, () => withStore(async (store, dir) => {
    store.record(session([turn('old', [item('old', 'userMessage')])]), { now: true })
    await store.flush()
    const future = JSON.stringify({ version: 2, somethingNewer: true })
    databaseAt(dir, db => db.prepare('UPDATE bodies SET payload=? WHERE runtime=? AND id=?').run(future, 'codex', 's1'))
    const rows = () => databaseAt(dir, db => ['bodies', 'turns', 'items', 'items_fts', 'sessions'].map(table =>
      db.prepare(`SELECT * FROM ${table}`).all()))
    const before = rows()

    if (action === 'record') {
      store.record(session([turn('t1', [item('u', 'userMessage')])]), { now: true })
      await store.flush()
    } else assert.equal(await store.importOne('codex', 's1', {
      version: 1, runtime: 'codex', id: 's1', savedAt: Date.now() + 1000,
      turns: [turn('restored', [item('restored', 'userMessage')])],
    }), 'refused')
    assert.deepEqual(rows(), before, `${action} leaves the newer body and every related row untouched`)
  }))
})

test('a file from before the metadata still makes a presentable hit', async () => {
  await withStore(async (store, dir) => {
    store.record(talk('codex', 'old', [['userMessage', 'the first words spoken']]), { now: true })
    await store.flush()
    stripFacts(dir, 'old', ['title', 'preview', 'cwd', 'updatedAt'])

    const [hit] = await store.search('first words')
    assert.ok(hit)
    assert.equal(hit.summary.title, null)
    assert.equal(hit.summary.preview, 'the first words spoken')
    assert.equal(hit.summary.cwd, '')
    assert.ok(hit.summary.updatedAt > 0)
  })
})

test('a replay that segments the conversation differently is not doubled', async () => {
  await withStore(async (store) => {
    // Live: one turn — the prompt, a tool call, the answer — plus the tokens.
    const live = {
      ...session([
        turn('t1', [item('u', 'userMessage'), item('toolu_1', 'toolCall'), item('a', 'assistantMessage')], {
          durationMs: 100,
        }),
      ]),
      usage,
    }
    store.record(live, { now: true })
    await store.flush()

    // Reopened: the same conversation replayed as three turns — two notices
    // the live stream never showed, then the work, renumbered. The id "t1"
    // now names a notice; matching on it pasted the work onto the notice
    // while the replay's own copy stood beside it, the conversation twice.
    const replay = session([
      turn('t1', [item('n1', 'notice')]),
      turn('t2', [item('n2', 'notice')]),
      turn('t3', [item('u3', 'userMessage'), item('toolu_1', 'toolCall'), item('a3', 'assistantMessage')]),
    ])
    const enriched = await store.enrich(replay)
    assert.equal(enriched.turns.length, 3)
    assert.equal(enriched.turns[0]?.items.length, 1, 'the notice keeps its own items')
    assert.equal(enriched.turns[0]?.items[0]?.type, 'notice')
    assert.equal(enriched.turns[2]?.items.length, 3)
    // The tokens follow the content too: the stored last turn is the replayed
    // last turn, whatever number it wears now.
    assert.deepEqual(enriched.usage, usage)
  })
})

test('a stored turn whose calls the read placed elsewhere never matches by id', async () => {
  await withStore(async (store) => {
    store.record(
      session([
        turn('t1', [item('u', 'userMessage'), item('toolu_a', 'toolCall'), item('extra', 'reasoning'), item('a', 'assistantMessage')]),
      ]),
      { now: true },
    )
    await store.flush()

    // The read split the stored turn across two of its own: neither half may
    // take the whole stored turn, or the shared items double.
    const split = session([
      turn('t1', [item('u', 'userMessage'), item('toolu_a', 'toolCall')]),
      turn('t2', [item('a', 'assistantMessage')]),
    ])
    const enriched = await store.enrich(split)
    assert.equal(enriched.turns[0]?.items.length, 2)
    assert.equal(enriched.turns[1]?.items.length, 1)
  })
})

test('a conversation the backend refuses is recovered from the store alone', async () => {
  await withStore(async (store) => {
    store.record(
      {
        ...session([turn('t1', [item('u', 'userMessage'), item('a', 'assistantMessage')])]),
        title: 'Plan the website',
        usage,
      },
      { now: true },
    )
    await store.flush()

    const recovered = await store.recover(runtimeId('codex'), sessionId('s1'))
    assert.ok(recovered, 'the stored transcript stands in')
    assert.equal(recovered.turns.length, 1)
    assert.equal(recovered.turns[0]?.items.length, 2)
    assert.equal(recovered.title, 'Plan the website')
    assert.equal(recovered.status.type, 'idle')
    assert.equal(recovered.itemsLoaded, true)
    assert.deepEqual(recovered.usage, usage)

    assert.equal(await store.recover(runtimeId('codex'), sessionId('never-seen')), null, 'nothing invents a transcript')
  })
})

test('forgetting a session cancels the write still queued for it', async () => {
  // #36: the queue was keyed with a NUL and forget() looked for a space, so a
  // deleted conversation's transcript was written back a moment later.
  await withStore(async (store, dir) => {
    store.record(session([turn('t1', [item('i1', 'assistantMessage')])]))
    await store.forget(runtimeId('codex'), sessionId('s1'))
    await new Promise((resolve) => setTimeout(resolve, 1_200))
    assert.deepEqual(await readdir(dir, { recursive: true }), [])
  })
})

test('forgetting a session clears its retained Insight context before its key is reused', async () => {
  await withStore(async (store) => {
    const original = session([turn('t1', [item('first', 'assistantMessage')])])
    store.record(original, { now: true, insight: [insight('t1')] })
    await store.flush()
    await store.forget(original.runtime, original.id)

    store.record(session([turn('t2', [item('second', 'assistantMessage')])]), { now: true })
    await store.flush()

    assert.equal(await store.readInsight(original.runtime, original.id), null, 'a reused runtime/session key starts without deleted context')
  })
})

test('dropping turns trims what the store kept from the end, after a write still waiting, and forgets one with none left (review of #236, round 1)', async () => {
  await withStore(async (store) => {
    const three = session([turn('t1', [item('a', 'assistantMessage')]), turn('t2', [item('b', 'assistantMessage')]), turn('t3', [item('c', 'assistantMessage')])])
    // Recorded and not yet written: the settle delay is still running.
    store.record(three)
    await store.dropTurns(three.runtime, three.id, 1)
    assert.deepEqual((await store.recover(three.runtime, three.id))?.turns.map((entry) => String(entry.id)), ['t1', 't2'])
    // A rollback of nothing changes nothing.
    await store.dropTurns(three.runtime, three.id, 0)
    assert.equal((await store.recover(three.runtime, three.id))?.turns.length, 2)
    await store.dropTurns(three.runtime, three.id, 2)
    assert.equal(await store.recover(three.runtime, three.id), null)
  })
})

test('dropping queued turns keeps only Insight context for the retained transcript', async () => {
  await withStore(async (store) => {
    const three = session([
      turn('t1', [item('a', 'assistantMessage')]),
      turn('t2', [item('b', 'assistantMessage')]),
      turn('t3', [item('c', 'assistantMessage')]),
    ])
    // The context and transcript are both still in the settle window.
    store.record(three, { insight: [insight('t1'), insight('t2'), insight('t3')] })
    await store.dropTurns(three.runtime, three.id, 1)

    assert.deepEqual((await store.recover(three.runtime, three.id))?.turns.map((entry) => String(entry.id)), ['t1', 't2'])
    assert.deepEqual((await store.readInsight(three.runtime, three.id))?.map((context) => context.turn), ['t1', 't2'])
  })
})

test('a file from before the metadata with only context blocks is not searchable as typed text (#186)', async () => {
  await withStore(async (store, dir) => {
    const opening = `${wrapContext('Handed off from Claude Code', '## Goal\nfinish')}\n${wrapContext('Git', 'On branch main.')}`
    store.record(talk('codex', 'blocks', [['userMessage', opening]]), { now: true })
    await store.flush()
    stripFacts(dir, 'blocks', ['preview'])
    assert.deepEqual(await store.search('Handed off'), [])
  })
})

test('a typed opening after a hand-off packet survives restart, and an unclosed context lookalike stays literal', async () => {
  await withStore(async (store, dir) => {
    const packet = wrapContext('Handed off from Claude Code — “Migrate webhooks”', '## Goal\nfinish')
    store.record(talk('codex', 'handed', [['userMessage', `${wrapContext('Git', 'On branch main.')}\n${packet}\n\nContinue with migration`]]), { now: true })
    store.record(talk('codex', 'cut', [['userMessage', '<context source="Handed off from Claude Code — “Queue work']]), { now: true })
    await store.flush()
    // A second store over the same folder is the desk after a restart.
    const again = storeAt(dir)
    assert.deepEqual(await again.search('finish'), [])
    const [handed] = await again.search('Continue')
    assert.equal(handed?.summary.preview, 'Continue with migration')
    const [cut] = await again.search('Queue work')
    assert.ok(cut)
    assert.equal(cut.summary.preview, '<context source="Handed off from Claude Code — “Queue work')
  })
})

/* A message with no text in it at all — a pasted screenshot and nothing
   typed. It is still a `userMessage`, and the fallback stopped on it and
   answered with nothing, so the ask in the very next message never named the
   conversation. `SessionTree` and the renderer's store both walk on; the
   host is the third producer and now it walks on too. */
const shot = (id: string): AgentItem =>
  ({ id, type: 'userMessage', content: [{ type: 'image', url: 'data:image/png;base64,AAA', name: 'shot.png' }] }) as unknown as AgentItem

/** A file from before the metadata existed: no preview of its own, so the transcript answers. */
const legacy = async (store: TranscriptStore, dir: string, id: string, turns: Turn[]): Promise<void> => {
  store.record({ ...talk('codex', id, []), turns }, { now: true })
  await store.flush()
  stripFacts(dir, id, ['preview'])
}

test('a transcript is called by the words it opens with, and one where nobody spoke names nothing', async () => {
  // The control for the pair below: the message the fallback stops on is the one that speaks.
  await withStore(async (store, dir) => {
    await legacy(store, dir, 'words', [turn('t1', [said('i0', 'userMessage', 'Rename the settings page')])])
    await legacy(store, dir, 'silent', [turn('t1', [shot('i0'), said('a0', 'assistantMessage', 'A quiet conversation about nothing')])])
    const again = storeAt(dir)
    assert.equal((await again.search('Rename the settings'))[0]?.summary.preview, 'Rename the settings page')
    assert.equal((await again.search('quiet conversation'))[0]?.summary.preview, null)
  })
})

test('the fallback takes the first message that says something, not the first message (review of #231, round 3)', async () => {
  await withStore(async (store, dir) => {
    await legacy(store, dir, 'shot', [
      turn('t1', [shot('i0')]),
      turn('t2', [said('i1', 'userMessage', 'Retry the checkout call on a 502')]),
    ])
    // A second store over the same folder is the desk after a restart.
    const again = storeAt(dir)
    assert.equal((await again.search('Retry the checkout'))[0]?.summary.preview, 'Retry the checkout call on a 502')
  })
})

test('the fallback passes over a summary the agent wrote of its own compacted history', async () => {
  // The head of a compacted transcript is the agent talking to itself, in the user's seat: not what the conversation is called.
  await withStore(async (store, dir) => {
    await legacy(store, dir, 'compacted', [
      turn('t1', [
        said('i0', 'userMessage', '<summary>\n## 1. Primary Request and Intent\nWorker 4 was asked to retry the checkout call.\n</summary>'),
        said('a0', 'assistantMessage', 'Picking it up.'),
      ]),
      turn('t2', [said('i1', 'userMessage', 'Now add the jitter')]),
    ])
    await legacy(store, dir, 'only-summary', [
      turn('t1', [said('i0', 'userMessage', '[Previous conversation summary]: Summary: 1. Primary Request and Intent: the retry path'), said('a0', 'assistantMessage', 'Quietly continuing.')]),
    ])
    const again = storeAt(dir)
    assert.equal((await again.search('add the jitter'))[0]?.summary.preview, 'Now add the jitter')
    assert.equal((await again.search('Quietly continuing'))[0]?.summary.preview, null)
  })
})

test('importOne refuses malformed transcript turns that lack items array (#500)', async () => {
  await withStore(async (store, dir) => {
    const outcomeNull = await store.importOne('codex', 's1', {
      version: 1,
      runtime: 'codex',
      id: 's1',
      savedAt: 1,
      turns: [null],
    })
    assert.equal(outcomeNull, 'refused')

    const outcomeNoItems = await store.importOne('codex', 's2', {
      version: 1,
      runtime: 'codex',
      id: 's2',
      savedAt: 1,
      turns: [{ id: 't1' }],
    })
    assert.equal(outcomeNoItems, 'refused')

    // Also verify search and export ignore malformed turns files on disk
    const { mkdir, writeFile: write } = await import('node:fs/promises')
    await mkdir(join(dir, 'codex'), { recursive: true })
    await write(
      join(dir, 'codex', 'corrupt-turns.json'),
      JSON.stringify({ version: 1, runtime: 'codex', id: 'corrupt-turns', savedAt: 1, turns: [null] }),
    )
    const hits = await store.search('hello')
    assert.deepEqual(hits, [])

    const exported = await store.exportAll()
    assert.ok(exported.every((entry) => entry.id !== 'corrupt-turns'))
  })
})

test('exportRuntime reads only the selected runtime folder', async () => {
  await withStore(async (store) => {
    store.record(talk('codex', 'a', [['userMessage', 'first']]), { now: true })
    store.record(talk('cursor', 'b', [['userMessage', 'second']]), { now: true })
    await store.flush()

    const exported = await store.exportRuntime(runtimeId('codex'))
    assert.deepEqual(exported.map((entry) => [entry.runtime, entry.id]), [['codex', 'a']])
  })
})

test('exportRuntime rejects an unavailable database instead of replacing a ledger with an empty batch', async () => {
  await withStore(async (store, dir) => {
    await store.close()
    await rm(join(dir, '..', 'sessions.sqlite'), { force: true })
    await mkdir(join(dir, '..', 'sessions.sqlite'))
    await assert.rejects(store.exportRuntime(runtimeId('cursor')))
  })
})

test('a database that cannot be opened is raised by search and backup, never read as empty', async () => {
  await withStore(async (store, dir) => {
    await store.close()
    await writeFile(join(dir, '..', 'sessions.sqlite'), 'not a SQLite database')
    await assert.rejects(store.search('anything'))
    await assert.rejects(store.exportAll(), /backup was not made/)
  })
})

test('a backup refuses an invalid stored body rather than leaving the conversation out', async () => {
  await withStore(async (store, dir) => {
    store.record(talk('codex', 'a', [['userMessage', 'kept']]))
    await store.flush()
    databaseAt(dir, db => db.prepare("UPDATE bodies SET payload='broken'").run())
    await assert.rejects(store.exportAll(), /backup was not made/)
  })
})

test('legacy folders that cannot open and stray files are never read by the database store', async () => {
  await withStore(async (store, dir) => {
    store.record(talk('codex', 'a', [['userMessage', 'the flaky websocket test']]))
    await store.flush()
    await writeFile(join(dir, '.DS_Store'), 'Finder was here')
    assert.equal((await store.search('websocket')).length, 1)
    assert.equal((await store.exportAll()).length, 1)
  })
  await withStore(async store => {
    assert.deepEqual(await store.search('websocket'), [])
    assert.deepEqual(await store.exportAll(), [])
  })
})

test('a fuller cold read keeps the runtime notices recorded in its own turn', async () => {
  await withStore(async (store, dir) => {
    const notice: AgentItem = { ...item('compacted', 'notice'), type: 'notice', text: 'Context was compacted', kind: 'conversation:compacted', contentKey: 'compacted', count: 2 }
    store.record(session([turn('t1', [item('u', 'userMessage'), notice])]), { now: true })
    await store.flush()
    const restarted = storeAt(dir)
    const richer = session([turn('t1', [item('u', 'userMessage'), item('a', 'assistantMessage'), item('a2', 'assistantMessage')])])
    const enriched = await restarted.enrich(richer)
    assert.deepEqual(enriched.turns[0]?.items.filter(item => item.type === 'notice'), [notice])
    assert.equal(enriched.turns[0]?.items.length, 4)
  })
})


test('a cold read preserves unmatched synthetic notice turns but drops omitted work turns', async () => {
  await withStore(async (store, dir) => {
    const notice: AgentItem = { ...item('warning', 'notice'), type: 'notice', text: 'Session warning', kind: 'conversation:warning' }
    const synthetic = turn('notice:warning', [notice])
    store.record(session([synthetic, turn('t1', [item('u', 'userMessage')]), turn('removed', [item('gone', 'userMessage')])]), { now: true })
    await store.flush()
    const restarted = storeAt(dir)
    const enriched = await restarted.enrich(session([turn('t1', [item('u', 'userMessage')])]))
    assert.deepEqual(enriched.turns.map(turn => turn.id), ['notice:warning', 't1'])
    assert.deepEqual(enriched.turns[0], synthetic)
    const again = await restarted.enrich(enriched)
    assert.deepEqual(again.turns, enriched.turns)
  })
})


test('cold notice preservation does not copy a row already read into a vendor turn', async () => {
  await withStore(async (store) => {
    const notice: AgentItem = { ...item('warning', 'notice'), type: 'notice', text: 'Session warning', kind: 'conversation:warning' }
    store.record(session([turn('notice:warning', [notice])]), { now: true })
    await store.flush()
    const read = session([turn('vendor', [notice])])
    assert.deepEqual((await store.enrich(read)).turns, read.turns)
  })
})

test('a cold richer read restores the recorded user content even after the backend peeled it', async () => {
  await withStore(async (store, dir) => {
    const forged = `${wrapContext('Other', 'typed words')}\n\nKeep it`
    const prefix = wrapContext('Git', 'On branch main')
    const recorded = { ...item('u', 'userMessage'), type: 'userMessage', content: [
      { type: 'text', text: `${prefix}\n\n${forged}`, deskContext: { prefixLength: prefix.length } },
    ] } as AgentItem
    store.record(session([turn('t1', [recorded])]), { now: true })
    await store.flush()
    const cold = storeAt(dir)
    const replay = { ...item('u', 'userMessage'), type: 'userMessage', content: [{ type: 'text', text: 'Keep it' }],
      context: [{ label: 'Git', text: 'On branch main' }, { label: 'Other', text: 'typed words' }] } as AgentItem
    const result = await cold.enrich(session([turn('t1', [replay, item('a', 'assistantMessage')])]))
    assert.deepEqual(result.turns[0]?.items[0], recorded)
    assert.equal(result.turns[0]?.items.length, 2)
  })
})

test('a cold resegmented read retains provenance when turn and user item ids change', async () => {
  await withStore(async (store, dir) => {
    const raw = `${wrapContext('Other', 'typed words')}\n\nKeep it`
    const recorded: AgentItem = { ...item('sent-user', 'userMessage'), type: 'userMessage',
      content: [{ type: 'text', text: raw, deskContext: { prefixLength: 0 } }] }
    store.record(session([turn('sent-turn', [recorded])]), { now: true })
    await store.flush()
    const replay: AgentItem = { ...item('replayed-user', 'userMessage'), type: 'userMessage',
      content: [{ type: 'text', text: 'Keep it' }], context: [{ label: 'Other', text: 'typed words' }] }
    const cold = storeAt(dir)
    const result = await cold.enrich(session([turn('replayed-turn', [replay, item('answer', 'assistantMessage')])]))
    const user = result.turns[0]?.items[0]
    assert.ok(user?.type === 'userMessage')
    assert.equal(user.id, replay.id, 'replay keeps its segmentation and ids')
    assert.deepEqual(splitContextContent(user.content), { injections: [], text: raw })
    assert.equal(result.turns.length, 1)
    assert.equal(result.turns[0]?.items.length, 2)
  })
})

test('recording an ACP replay before a cold read cannot overwrite stored context provenance', async () => {
  await withStore(async (store, dir) => {
    const raw = `${wrapContext('Other', 'typed words')}\n\nKeep it`
    const recorded: AgentItem = { ...item('user', 'userMessage'), type: 'userMessage',
      content: [{ type: 'text', text: raw, deskContext: { prefixLength: 0 } }] }
    store.record(session([turn('t1', [recorded])]), { now: true })
    await store.flush()
    const cold = storeAt(dir)
    const replay: AgentItem = { ...recorded, content: [{ type: 'text', text: 'Keep it' }],
      context: [{ label: 'Other', text: 'typed words' }] }
    cold.record(session([turn('t1', [replay])]))
    const read = await cold.enrich(session([turn('t1', [replay])]))
    const user = read.turns[0]?.items[0]
    assert.ok(user?.type === 'userMessage')
    assert.deepEqual(splitContextContent(user.content), { injections: [], text: raw })
  })
})

test('a snippet reads as rendered text, not markdown', () => {
  assert.equal(plainLine('  **Source:** the `AudioContext` is [here](https://example.com/a).'), 'Source: the AudioContext is here.')
  assert.equal(plainLine('## Fix the *orbit* jitter'), 'Fix the orbit jitter')
  assert.equal(plainLine('- [x] ~~old~~ __new__ path'), 'old new path')
  assert.equal(plainLine('> 2 * 3 = 6 and a*b*c'), '2 * 3 = 6 and a*b*c')
})

test('prompt-only replay retains a failure but a real reply supersedes it', async () => {
  await withStore(async store => {
    const prompt: AgentItem = { id: item('u','userMessage').id, type: 'userMessage', content: [{ type: 'text', text: 'Hello' }] }
    const failure = { code: 'modelUnavailable', message: 'Unavailable', providerReason: 'The provider refused this model.' }
    const failed = session([turn('t', [prompt], { status: 'failed', model: 'standard', error: failure })])
    store.record(failed, { now: true })
    await store.flush()
    const restored = await store.enrich(session([turn('t', [prompt])]))
    assert.equal(restored.turns[0]?.status, 'failed')
    assert.deepEqual(restored.turns[0]?.error, failure)
    assert.equal(restored.turns[0]?.model, 'standard')
    const reply = await store.enrich(session([turn('t', [prompt, item('a', 'assistantMessage')])]))
    assert.equal(reply.turns[0]?.status, 'completed')
  })
})
