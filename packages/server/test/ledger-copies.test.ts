import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs, { cpSync, mkdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import { tempDir } from './scratch.js'

import { Ledger, type LedgerOptions } from '../src/ledger/index.js'
import type { CorpusSpec } from '../src/ledger/scan.js'

/**
 * One usage event is counted once, however many paths it was read from.
 *
 * The ledger keeps rows by the file they came from and keeps them after the
 * file is gone. A home folder renamed, or a history copied to a new Mac, puts
 * the same transcripts under a second path; before events carried their own
 * identity into the store, every total roughly doubled.
 */

const NOON = new Date(2026, 8, 22, 12).getTime()
const at = (minutes: number): string => new Date(NOON - 60 * 60_000 + minutes * 60_000).toISOString()

const claudeTurn = (uuid: string, minutes: number): string =>
  `${JSON.stringify({ type: 'user', uuid, timestamp: at(minutes), cwd: '/tmp/project', message: { role: 'user', content: 'hello' } })}\n`

const claudeCall = (id: string | null, minutes: number, output = 10, model = 'model-a', input = 100, cacheRead = 1_000): string =>
  `${JSON.stringify({
    type: 'assistant', timestamp: at(minutes), cwd: '/tmp/project', requestId: id === null ? undefined : `req_${id}`,
    message: { id: id ?? undefined, model, usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: 0 } },
  })}\n`

/** A session of two prompts and three calls: 3 requests, 3,330 tokens, 2 turns. */
const claudeSession = (): string =>
  claudeTurn('turn-1', 0) + claudeCall('msg_a1', 1) + claudeCall('msg_a1', 1) + claudeCall('msg_a2', 2) +
  claudeTurn('turn-2', 3) + claudeCall('msg_a3', 4)

const codexLine = (type: string, payload: Record<string, unknown>, minutes: number): string =>
  `${JSON.stringify({ timestamp: at(minutes), type, payload })}\n`

const codexCount = (input: number, total: number, minutes: number): string =>
  codexLine('event_msg', {
    type: 'token_count',
    info: {
      total_token_usage: { input_tokens: total, cached_input_tokens: 0, output_tokens: 0 },
      last_token_usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: 5 },
    },
  }, minutes)

/** One turn, two token counts: 2 requests, 310 tokens, 1 turn. */
const codexRollout = (): string =>
  codexLine('session_meta', { id: 'session-0001', cwd: '/tmp/project' }, 0) +
  codexLine('turn_context', { model: 'model-b', cwd: '/tmp/project' }, 1) +
  codexCount(100, 100, 2) +
  codexCount(200, 300, 3)

const claudeRoot = (home: string): string => join(home, '.claude', 'projects')
const codexRoot = (home: string): string => join(home, '.codex', 'sessions')

const write = (path: string, text: string): string => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  return path
}

const open = (dir: string, corpora: readonly CorpusSpec[], onProgress?: LedgerOptions['onProgress']): Ledger => new Ledger({
  stateDir: dir,
  databasePath: join(dir, 'usage.sqlite'),
  corpora,
  turnRuntimes: new Set(corpora.map((corpus) => corpus.runtime)) as never,
  now: () => NOON,
  onProgress,
})

const totalsOf = async (ledger: Ledger): Promise<{ requests: number; tokens: number; turns: number | undefined }> => {
  await ledger.scan()
  const report = ledger.query({ days: 1, groupBy: 'runtime' })
  return { requests: report.totals!.requests, tokens: report.totalTokens ?? 0, turns: report.totals!.turns }
}

const ONE_CLAUDE_SESSION = { requests: 3, tokens: 3_330, turns: 2 }
const ONE_CODEX_ROLLOUT = { requests: 2, tokens: 310, turns: 1 }

test('a Claude transcript read again under a renamed home folder counts once', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const before = join(dir, 'home-a')
  const after = join(dir, 'home-b')
  write(join(claudeRoot(before), '-home-a-project', 'session-0001.jsonl'), claudeSession())

  const first = open(dir, [{ runtime: 'claude-code', kind: 'claude', root: claudeRoot(before) }])
  try {
    assert.deepEqual(await totalsOf(first), ONE_CLAUDE_SESSION)
  } finally { first.close() }

  // The person's home folder is renamed: the same file, a new path, and the
  // folder Claude Code files it under is named for the new path too.
  renameSync(before, after)
  renameSync(join(claudeRoot(after), '-home-a-project'), join(claudeRoot(after), '-home-b-project'))

  const second = open(dir, [{ runtime: 'claude-code', kind: 'claude', root: claudeRoot(after) }])
  try {
    assert.deepEqual(await totalsOf(second), ONE_CLAUDE_SESSION, 'the old path’s rows and the new path’s are one session')
    assert.deepEqual(await totalsOf(second), ONE_CLAUDE_SESSION, 'and stay one on the next scan')
  } finally { second.close() }
})

test('the same transcripts read from two homes at once count once, turns included', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const original = write(join(claudeRoot(join(dir, 'home-a')), '-home-a-project', 'session-0001.jsonl'), claudeSession())
  write(join(claudeRoot(join(dir, 'home-b')), '-home-b-project', 'session-0001.jsonl'), claudeSession())
  write(join(codexRoot(join(dir, 'home-a')), '2026', '09', '22', 'rollout-0001.jsonl'), codexRollout())
  write(join(codexRoot(join(dir, 'home-b')), '2026', '09', '22', 'rollout-0001.jsonl'), codexRollout())

  const ledger = open(dir, [
    { runtime: 'claude-code', kind: 'claude', root: claudeRoot(join(dir, 'home-a')) },
    { runtime: 'claude-code', kind: 'claude', root: claudeRoot(join(dir, 'home-b')) },
    { runtime: 'codex', kind: 'codex', root: codexRoot(join(dir, 'home-a')) },
    { runtime: 'codex', kind: 'codex', root: codexRoot(join(dir, 'home-b')) },
  ])
  try {
    await ledger.scan()
    const claude = ledger.query({ days: 1, groupBy: 'runtime', runtime: 'claude-code' as never })
    assert.deepEqual(
      { requests: claude.totals!.requests, tokens: claude.totalTokens, turns: claude.totals!.turns },
      ONE_CLAUDE_SESSION,
    )
    const codex = ledger.query({ days: 1, groupBy: 'runtime', runtime: 'codex' as never })
    assert.deepEqual({ requests: codex.totals!.requests, tokens: codex.totalTokens, turns: codex.totals!.turns }, ONE_CODEX_ROLLOUT)

    // The first copy is cleaned up: its events are still counted, once.
    rmSync(original)
    await ledger.scan()
    const later = ledger.query({ days: 1, groupBy: 'runtime', runtime: 'claude-code' as never })
    assert.deepEqual({ requests: later.totals!.requests, tokens: later.totalTokens, turns: later.totals!.turns }, ONE_CLAUDE_SESSION)
  } finally { ledger.close() }
})

test('a transcript whose file was deleted still counts, once', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const root = claudeRoot(join(dir, 'home-a'))
  const path = write(join(root, '-home-a-project', 'session-0001.jsonl'), claudeSession())
  const ledger = open(dir, [{ runtime: 'claude-code', kind: 'claude', root }])
  try {
    assert.deepEqual(await totalsOf(ledger), ONE_CLAUDE_SESSION)
    rmSync(path)
    assert.deepEqual(await totalsOf(ledger), ONE_CLAUDE_SESSION, 'history from a cleaned-up transcript is kept')
  } finally { ledger.close() }
})

test('a copy that is ahead of the gone original counts what is new, and the original once', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const before = join(dir, 'home-a')
  write(join(codexRoot(before), '2026', '09', '22', 'rollout-0001.jsonl'), codexRollout())
  const first = open(dir, [{ runtime: 'codex', kind: 'codex', root: codexRoot(before) }])
  try {
    assert.deepEqual(await totalsOf(first), ONE_CODEX_ROLLOUT)
  } finally { first.close() }

  const after = join(dir, 'home-b')
  cpSync(before, after, { recursive: true })
  rmSync(before, { recursive: true })
  write(join(codexRoot(after), '2026', '09', '22', 'rollout-0001.jsonl'), codexRollout() + codexCount(50, 350, 30))
  const second = open(dir, [{ runtime: 'codex', kind: 'codex', root: codexRoot(after) }])
  try {
    assert.deepEqual(await totalsOf(second), { requests: 3, tokens: 365, turns: 1 })
  } finally { second.close() }
})

test('two distinct events that look alike stay two', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const root = claudeRoot(join(dir, 'home-a'))
  // Same tokens, same minute, same project: only the agent's own ids differ.
  write(join(root, '-home-a-project', 'session-0001.jsonl'), claudeCall('msg_b1', 1))
  write(join(root, '-home-a-project', 'session-0002.jsonl'), claudeCall('msg_b2', 1))
  // A Codex count with no id of its own, repeated with the same figures a minute later.
  const codex = codexRoot(join(dir, 'home-a'))
  write(join(codex, 'rollout-0001.jsonl'),
    codexLine('turn_context', { model: 'model-b', cwd: '/tmp/project' }, 0) + codexCount(100, 100, 1) + codexCount(100, 200, 2))
  const ledger = open(dir, [
    { runtime: 'claude-code', kind: 'claude', root },
    { runtime: 'codex', kind: 'codex', root: codex },
  ])
  try {
    await ledger.scan()
    const report = ledger.query({ days: 1, groupBy: 'runtime' })
    const byRuntime = new Map(report.rows.map((row) => [row.key, row.requests]))
    assert.equal(byRuntime.get('claude-code'), 2)
    assert.equal(byRuntime.get('codex'), 2)
  } finally { ledger.close() }
})

/** The local usage tables before the store recorded event identities. */
const legacyLedger = (dir: string): DatabaseSync => {
  const old = new DatabaseSync(join(dir, 'usage.sqlite'))
  old.exec(`CREATE TABLE files (path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime INTEGER NOT NULL, offset INTEGER NOT NULL, tail TEXT NOT NULL DEFAULT '[]', scannedAt INTEGER NOT NULL);
    CREATE TABLE usage (file TEXT NOT NULL, day INTEGER NOT NULL, runtime TEXT NOT NULL, model TEXT NOT NULL, project TEXT NOT NULL,
      input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cacheRead INTEGER NOT NULL DEFAULT 0, cacheWrite INTEGER NOT NULL DEFAULT 0,
      reasoning INTEGER NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0, turns INTEGER, vendorCost REAL, vendored INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (file, day, runtime, model, project, vendored));
    CREATE TABLE usage_hours (file TEXT NOT NULL, day INTEGER NOT NULL, hour INTEGER NOT NULL, runtime TEXT NOT NULL,
      requests INTEGER NOT NULL, tokens INTEGER NOT NULL, PRIMARY KEY (file, day, hour, runtime));
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`)
  return old
}

// Event DDL and statements from v0.8.0-beta.6's ledger store.
const betaEventsSchema = `CREATE TABLE event_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL, runtime TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0, UNIQUE (path, runtime)
);
CREATE TABLE usage_events (key INTEGER PRIMARY KEY, source INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX usage_events_source ON usage_events (source);
CREATE TABLE legacy_files (path TEXT PRIMARY KEY);`

const betaEventStatements = (db: DatabaseSync) => ({
  addSource: db.prepare('INSERT INTO event_sources (path, runtime) VALUES (?, ?) ON CONFLICT (path, runtime) DO NOTHING'),
  source: db.prepare('SELECT id FROM event_sources WHERE path = ? AND runtime = ?'),
  setCalls: db.prepare('UPDATE event_sources SET calls = ? WHERE id = ?'),
  addCalls: db.prepare('UPDATE event_sources SET calls = calls + ? WHERE id = ?'),
  claim: db.prepare('INSERT OR IGNORE INTO usage_events (key, source) VALUES (?, ?)'),
  sources: db.prepare(`SELECT s.path AS path, s.runtime AS runtime, s.calls AS calls
    FROM event_sources s JOIN files f ON f.path = s.path`),
})

const betaClaimCalls = (db: DatabaseSync, path: string, calls: number, ids: readonly string[]): void => {
  const beta = betaEventStatements(db)
  beta.addSource.run(path, 'claude-code')
  const { id } = beta.source.get(path, 'claude-code') as { id: number }
  beta.setCalls.run(calls, id)
  for (const call of ids) {
    // The beta hashed the runtime and the scanner's event identity into a signed SQLite key.
    const hash = createHash('sha256').update(`claude-code\u0000claude:${call}`).digest('hex').slice(0, 16)
    beta.claim.run(BigInt.asIntN(64, BigInt(`0x${hash}`)), id)
  }
}

test('the earlier beta can read and update the event ledger after an upgrade', async () => {
  const dir = tempDir('hd-ledger-copies-')
  legacyLedger(dir).close()
  const root = claudeRoot(dir)
  const path = write(join(root, 'session-0001.jsonl'), claudeSession())
  const ledger = open(dir, [{ runtime: 'claude-code', kind: 'claude', root }])
  try {
    assert.deepEqual(await totalsOf(ledger), ONE_CLAUDE_SESSION)
  } finally { ledger.close() }

  const db = new DatabaseSync(join(dir, 'usage.sqlite'))
  try {
    const beta = betaEventStatements(db)
    const { id } = beta.source.get(path, 'claude-code') as { id: number }
    beta.setCalls.run(3, id)
    beta.addCalls.run(1, id)
    assert.equal(beta.sources.get()?.calls, 4)
    beta.addSource.run('another-session.jsonl', 'claude-code')
    const appended = beta.source.get('another-session.jsonl', 'claude-code') as { id: number }
    beta.addCalls.run(1, appended.id)
    assert.equal(beta.claim.run(123n, appended.id).changes, 1)
  } finally { db.close() }
})

test('the current scanner can resume a ledger with the earlier beta event tables', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const root = claudeRoot(dir)
  const path = write(join(root, 'session-0001.jsonl'), claudeCall('msg_a1', 1))
  const old = legacyLedger(dir)
  try {
    old.exec(betaEventsSchema)
    const { size, mtimeMs } = statSync(path)
    old.prepare(`INSERT INTO files VALUES (?, ?, ?, ?, '["msg_a1"]', ?)`).run(path, size, mtimeMs, size, NOON)
    old.prepare(`INSERT INTO usage (file, day, runtime, model, project, input, output, cacheRead, requests)
      VALUES (?, ?, 'claude-code', 'model-a', '/tmp/project', 100, 10, 1000, 1)`).run(path, day)
    old.prepare("INSERT INTO usage_hours VALUES (?, ?, ?, 'claude-code', 1, 1110)").run(path, day, new Date(at(1)).getHours())
    betaClaimCalls(old, path, 1, ['msg_a1'])
  } finally { old.close() }

  write(path, claudeCall('msg_a1', 1) + claudeCall('msg_a2', 2, 20))
  const ledger = open(dir, [{ runtime: 'claude-code', kind: 'claude', root }])
  try {
    assert.equal((await ledger.scan()).error, null)
    assertUsage(ledger, 2_230, 2, [{ tokens: 2_230, requests: 2 }])
  } finally { ledger.close() }
})

const day = new Date(NOON).setHours(0, 0, 0, 0)

const legacyTranscript = (
  dir: string,
  models: readonly { model: string; requests: number; input: number; output: number; cacheRead?: number }[],
  hours: readonly { minute: number; requests: number; tokens: number }[],
  tail: readonly string[] = [],
  homes: readonly string[] = ['home-a'],
): CorpusSpec => {
  const name = 'session-0001.jsonl'
  const old = legacyLedger(dir)
  for (const home of homes) {
    const before = join(claudeRoot(join(dir, home)), name)
    old.prepare('INSERT INTO files VALUES (?, 100, ?, 100, ?, ?)').run(before, NOON, JSON.stringify(tail), NOON)
    for (const { model, requests, input, output, cacheRead = requests * 1_000 } of models) {
      old.prepare(`INSERT INTO usage (file, day, runtime, model, project, input, output, cacheRead, requests)
        VALUES (?, ?, 'claude-code', ?, '/tmp/project', ?, ?, ?, ?)`).run(before, day, model, input, output, cacheRead, requests)
    }
    for (const { minute, requests, tokens } of hours) {
      old.prepare("INSERT INTO usage_hours VALUES (?, ?, ?, 'claude-code', ?, ?)")
        .run(before, day, new Date(at(minute)).getHours(), requests, tokens)
    }
  }
  old.close()
  const root = claudeRoot(join(dir, 'home-b'))
  mkdirSync(root, { recursive: true })
  return { runtime: 'claude-code', kind: 'claude', root }
}

test('resuming a shorter backup counts the new call and keeps the call missing from the backup', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const corpus = legacyTranscript(dir, [{ model: 'model-a', requests: 2, input: 200, output: 30, cacheRead: 0 }],
    [{ minute: 1, requests: 2, tokens: 230 }], ['msg_a', 'msg_b'])
  const call = (id: string, minutes: number, output: number): string => claudeCall(id, minutes, output, 'model-a', 100, 0)
  const copy = write(join(corpus.root, 'session-0001.jsonl'), call('msg_a', 1, 10))
  const ledger = open(dir, [corpus])
  try {
    assert.equal((await ledger.scan()).error, null)
    assertUsage(ledger, 230, 2, [{ requests: 2, tokens: 230 }])
    write(copy, call('msg_a', 1, 10) + call('msg_c', 3, 30))
    for (const full of [false, true]) {
      assert.equal((await ledger.scan({ full })).error, null)
      assertUsage(ledger, 360, 3, [{ requests: 3, tokens: 360 }])
    }
    write(copy, call('msg_a', 1, 10) + call('msg_b', 2, 20) + call('msg_c', 3, 30))
    assert.equal((await ledger.scan()).error, null)
    assertUsage(ledger, 360, 3, [{ requests: 3, tokens: 360 }])
  } finally { ledger.close() }
  const saved = new DatabaseSync(join(dir, 'usage.sqlite'), { readOnly: true })
  try {
    assert.equal(saved.prepare('SELECT COUNT(*) AS count FROM legacy_transcript_calls').get()?.count, 0)
  } finally { saved.close() }
})

const assertUsage = (ledger: Ledger, tokens: number, requests: number, hours: readonly { requests: number; tokens: number }[]): void => {
  const report = ledger.query({ days: 1, groupBy: 'runtime' })
  assert.equal(report.totalTokens, tokens)
  assert.equal(report.totals!.requests, requests)
  assert.deepEqual(report.hourly?.map(({ requests, tokens }) => ({ requests, tokens })), hours)
}

const seedBetaScan = (dir: string, ids: readonly string[], transcript: string): void => {
  const path = write(join(claudeRoot(join(dir, 'home-a')), 'session-0001.jsonl'), transcript)
  const db = new DatabaseSync(join(dir, 'usage.sqlite'))
  try {
    // The in-place beta scan of this unchanged file kept the 0.7.3 tallies
    // and recorded claims only for the calls that had IDs.
    db.exec(betaEventsSchema)
    const { size, mtimeMs } = statSync(path)
    db.prepare('UPDATE files SET size = ?, mtime = ?, offset = ? WHERE path = ?').run(size, mtimeMs, size, path)
    betaClaimCalls(db, path, 2, ids)
  } finally { db.close() }
  rmSync(path)
}

const smallCall = (id: string | null, minute: number, output: number): string => claudeCall(id, minute, output, 'model-a', 100, 0)

test('a move preserves older calls without IDs after an intermediate beta scan', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const corpus = legacyTranscript(dir, [{ model: 'model-a', requests: 2, input: 200, output: 610, cacheRead: 0 }],
    [{ minute: 1, requests: 2, tokens: 810 }], ['msg_a'])
  const a = smallCall('msg_a', 1, 10)
  seedBetaScan(dir, ['msg_a'], a + smallCall(null, 2, 600))
  write(join(corpus.root, 'session-0001.jsonl'), a)

  const ledger = open(dir, [corpus])
  try {
    assert.equal((await ledger.scan({ full: true })).error, null)
    assertUsage(ledger, 810, 2, [{ requests: 2, tokens: 810 }])
  } finally { ledger.close() }
})

test('a shorter backup appearing during a rescan leaves the earlier usage intact', async (t) => {
  const dir = tempDir('hd-ledger-copies-')
  const corpus = legacyTranscript(dir, [{ model: 'model-a', requests: 2, input: 200, output: 30, cacheRead: 0 }],
    [{ minute: 1, requests: 2, tokens: 230 }], ['msg_a', 'msg_b'])
  const a = smallCall('msg_a', 1, 10)
  const intact = a + smallCall('msg_b', 2, 20)
  seedBetaScan(dir, ['msg_a', 'msg_b'], intact)
  const moved = write(join(corpus.root, 'session-0001.jsonl'), intact)
  const createReadStream = fs.createReadStream
  let reads = 0
  t.mock.method(fs, 'createReadStream', (...args: Parameters<typeof createReadStream>) => {
    if (args[0] === moved && ++reads === 2) write(moved, a)
    return createReadStream(...args)
  })

  const ledger = open(dir, [corpus])
  try {
    await ledger.scan({ full: true })
    assert.equal(reads, 2)
    assertUsage(ledger, 230, 2, [{ requests: 2, tokens: 230 }])
    const saved = new DatabaseSync(join(dir, 'usage.sqlite'), { readOnly: true })
    try {
      assert.equal(saved.prepare('SELECT path FROM files WHERE path = ?').get(moved), undefined)
    } finally { saved.close() }

    write(moved, intact)
    assert.equal((await ledger.scan()).error, null)
    assertUsage(ledger, 230, 2, [{ requests: 2, tokens: 230 }])
  } finally { ledger.close() }
})

test('a moved transcript counts once when two earlier copies had both been recorded', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const corpus = legacyTranscript(dir, [{ model: 'model-a', requests: 2, input: 200, output: 30, cacheRead: 0 }],
    [{ minute: 1, requests: 2, tokens: 230 }], ['msg_a', 'msg_b'], ['home-a', 'home-c'])
  write(join(corpus.root, 'session-0001.jsonl'), smallCall('msg_a', 1, 10) + smallCall('msg_b', 2, 20))
  const ledger = open(dir, [corpus])
  try {
    for (const full of [false, true]) {
      assert.equal((await ledger.scan({ full })).error, null)
      assertUsage(ledger, 230, 2, [{ requests: 2, tokens: 230 }])
    }
  } finally { ledger.close() }
})

for (const tail of [[], ['msg_a']]) {
  test(`a backup with ${tail.length === 0 ? 'no' : 'incomplete'} saved call IDs keeps the earlier usage`, async () => {
    const dir = tempDir('hd-ledger-copies-')
    const corpus = legacyTranscript(dir, [{ model: 'model-a', requests: 2, input: 200, output: 30, cacheRead: 0 }],
      [{ minute: 1, requests: 2, tokens: 230 }], tail)
    write(join(corpus.root, 'session-0001.jsonl'), claudeCall('msg_a', 1, 10, 'model-a', 100, 0) + claudeCall('msg_c', 3, 30, 'model-a', 100, 0))
    const ledger = open(dir, [corpus])
    try {
      assert.equal((await ledger.scan()).error, null)
      assertUsage(ledger, 470, 4, [{ requests: 4, tokens: 470 }])
    } finally { ledger.close() }
  })
}

for (const late of [false, true]) {
  test(`a two-hour transcript counts once after a ${late ? 'late restore' : 'move'}`, async () => {
    const dir = tempDir('hd-ledger-copies-')
    const hours = [{ minute: 1, requests: 1, tokens: 110 }, { minute: 61, requests: 1, tokens: 120 }]
    const corpus = legacyTranscript(dir, [{ model: 'model-a', requests: 2, input: 200, output: 30, cacheRead: 0 }], hours,
      ['msg_a', 'msg_b', '\u0000pending-turns:[]'])
    if (late) {
      const first = open(dir, [corpus])
      try {
        assert.equal((await first.scan()).filesTotal, 0)
      } finally { first.close() }
    }
    write(join(corpus.root, 'session-0001.jsonl'), claudeCall('msg_a', 1, 10, 'model-a', 100, 0) + claudeCall('msg_b', 61, 20, 'model-a', 100, 0))
    const ledger = open(dir, [corpus])
    try {
      for (const full of [false, true]) {
        assert.equal((await ledger.scan({ full })).error, null)
        assertUsage(ledger, 230, 2, [{ requests: 1, tokens: 110 }, { requests: 1, tokens: 120 }])
      }
    } finally { ledger.close() }
  })
}

test('two branches of a transcript keep their usage when the models differ by hour', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const corpus = legacyTranscript(dir, [
    { model: 'model-a', requests: 1, input: 100, output: 10 },
    { model: 'model-b', requests: 1, input: 100, output: 10 },
  ], [{ minute: 1, requests: 1, tokens: 1_110 }, { minute: 61, requests: 1, tokens: 1_110 }])
  write(join(corpus.root, 'session-0001.jsonl'), claudeCall('msg_b1', 1, 10, 'model-b') + claudeCall('msg_b2', 61))
  const ledger = open(dir, [corpus])
  try {
    assert.equal((await totalsOf(ledger)).tokens, 4_440)
  } finally { ledger.close() }
})

test('an earlier tally that counted a repeated line keeps its recorded usage', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const corpus = legacyTranscript(dir, [{ model: 'model-a', requests: 67, input: 6_700, output: 670 }],
    [{ minute: 1, requests: 67, tokens: 74_370 }])
  const calls = Array.from({ length: 66 }, (_, index) => claudeCall(`msg_${index}`, 1))
  write(join(corpus.root, 'session-0001.jsonl'), calls.join('') + calls[0])
  const ledger = open(dir, [corpus])
  try {
    assert.equal((await totalsOf(ledger)).tokens, 147_630)
  } finally { ledger.close() }
})

test('an interrupted scan keeps a restored transcript counted once across restart', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const corpus = legacyTranscript(dir, [{ model: 'model-a', requests: 1, input: 100, output: 10 }],
    [{ minute: 1, requests: 1, tokens: 1_110 }], ['msg_a1'])
  write(join(corpus.root, 'session-0001.jsonl'), claudeCall('msg_a1', 1))
  const first = open(dir, [corpus], (progress) => {
    if (progress.running && progress.filesDone === 1) throw new Error('Interrupted after reading the transcript')
  })
  try {
    await assert.rejects(first.scan(), /Interrupted after reading the transcript/)
  } finally { first.close() }

  const second = open(dir, [corpus])
  try {
    assert.equal(second.query({ days: 1, groupBy: 'runtime' }).totalTokens, 1_110)
    assert.equal((await second.scan()).filesTotal, 0)
    assert.equal(second.query({ days: 1, groupBy: 'runtime' }).totalTokens, 1_110)
  } finally { second.close() }
})

test('a ledger that already holds both copies is corrected by its next scan, and keeps a gone transcript nothing copied', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const root = claudeRoot(join(dir, 'home-b'))
  const present = write(join(root, '-home-b-project', 'session-0001.jsonl'), claudeSession())
  // A store written before events had identities: the session counted at the
  // old home's path (gone now) and again at the new one, plus one session
  // only the old home ever had.
  const gone = join(dir, 'home-a', '.claude', 'projects', '-home-a-project', 'session-0001.jsonl')
  const goneAlone = join(dir, 'home-a', '.claude', 'projects', '-home-a-project', 'session-0009.jsonl')
  const old = legacyLedger(dir)
  const { size, mtimeMs } = statSync(present)
  for (const [path, project, requests, turns] of [
    [gone, '/home-a/project', 3, 2],
    [present, '/tmp/project', 3, 2],
    [goneAlone, '/home-a/project', 1, 1],
  ] as const) {
    const ids = requests === 3 ? ['msg_a1', 'msg_a2', 'msg_a3'] : ['msg_a9']
    old.prepare('INSERT INTO files VALUES (?, ?, ?, ?, ?, 1)').run(path, size, mtimeMs, size, JSON.stringify(ids))
    old.prepare(`INSERT INTO usage (file, day, runtime, model, project, input, output, cacheRead, requests, turns)
      VALUES (?, ?, 'claude-code', 'model-a', ?, ?, ?, ?, ?, ?)`)
      .run(path, day, project, 100 * requests, 10 * requests, 1_000 * requests, requests, turns)
  }
  old.close()

  const ledger = open(dir, [{ runtime: 'claude-code', kind: 'claude', root }])
  try {
    assert.deepEqual(await totalsOf(ledger), {
      requests: ONE_CLAUDE_SESSION.requests + 1,
      tokens: ONE_CLAUDE_SESSION.tokens + 1_110,
      turns: ONE_CLAUDE_SESSION.turns + 1,
    })
  } finally { ledger.close() }
})

test('a transcript restored after an empty upgrade scan counts once', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const root = claudeRoot(join(dir, 'home-b'))
  mkdirSync(root, { recursive: true })
  const name = 'session-0001.jsonl'
  const transcript = claudeCall('msg_a1', 1)
  const before = write(join(claudeRoot(join(dir, 'home-a')), '-home-a-project', name), transcript)
  const { size, mtimeMs } = statSync(before)
  const old = legacyLedger(dir)
  old.prepare("INSERT INTO files VALUES (?, ?, ?, ?, '[\"msg_a1\"]', 1)").run(before, size, mtimeMs, size)
  old.prepare(`INSERT INTO usage (file, day, runtime, model, project, input, output, cacheRead, requests)
    VALUES (?, ?, 'claude-code', 'model-a', '/tmp/project', 100, 10, 1000, 1)`).run(before, day)
  old.prepare("INSERT INTO usage_hours VALUES (?, ?, ?, 'claude-code', 1, 1110)")
    .run(before, day, new Date(at(1)).getHours())
  old.close()

  const corpus: CorpusSpec = { runtime: 'claude-code', kind: 'claude', root }
  const first = open(dir, [corpus])
  try {
    const scan = await first.scan()
    assert.equal(scan.error, null)
    assert.equal(scan.filesTotal, 0)
    assert.equal(first.query({ days: 1, groupBy: 'runtime' }).totalTokens, 1_110)
  } finally { first.close() }

  renameSync(before, join(root, name))
  const second = open(dir, [corpus])
  try {
    for (const full of [false, true]) {
      assert.equal((await second.scan({ full })).error, null)
      const report = second.query({ days: 1, groupBy: 'runtime' })
      assert.equal(report.totalTokens, 1_110)
      assert.equal(report.totals!.requests, 1)
      assert.deepEqual(report.hourly?.map(({ requests, tokens }) => ({ requests, tokens })), [{ requests: 1, tokens: 1_110 }])
    }
  } finally { second.close() }
})

const database = (path: string, sessions: readonly (readonly [string, number, (number | null)?])[]): void => {
  mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, model TEXT, cost REAL, tokens_input INTEGER,
    tokens_output INTEGER, tokens_reasoning INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER, time_updated INTEGER)`)
  for (const [id, input, cost = null] of sessions) {
    db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, '/tmp/project', 'model-c', cost, input, 0, 0, 0, 0, NOON - 60_000)
  }
  db.close()
}

const legacyDatabaseUsage = (dir: string, path: string): void => {
  const { size, mtimeMs } = statSync(path)
  const old = legacyLedger(dir)
  const updatedDay = new Date(NOON - 60_000).setHours(0, 0, 0, 0)
  old.prepare("INSERT INTO files VALUES (?, ?, ?, ?, '[]', ?)").run(path, size, mtimeMs, size, NOON)
  old.prepare(`INSERT INTO usage (file, day, runtime, model, project, input, requests, vendorCost, vendored)
    VALUES (?, ?, 'opencode', 'model-c', '/tmp/project', 700, 1, 7, 1)`).run(path, updatedDay)
  old.close()
}

/** Scans four times, the last one whole, as a desk does over a day: the totals after each, and what could not be read. */
const scansOf = async (dir: string, corpus: CorpusSpec): Promise<{ totals: { requests: number; tokens: number }[]; failed: string[] }> => {
  const failed: string[] = []
  const ledger = new Ledger({ stateDir: dir, databasePath: join(dir, 'usage.sqlite'), corpora: [corpus], turnRuntimes: new Set(['claude-code']) as never,
    now: () => NOON, log: (message, details) => { failed.push(`${message}: ${String((details as { error?: unknown } | undefined)?.error)}`) } })
  const totals: { requests: number; tokens: number }[] = []
  try {
    for (const full of [false, false, false, true]) {
      await ledger.scan({ full })
      const report = ledger.query({ days: 1, groupBy: 'runtime' })
      totals.push({ requests: report.totals!.requests, tokens: report.totalTokens ?? 0 })
    }
  } finally { ledger.close() }
  return { totals, failed }
}

for (const first of ['the fork', 'the original'] as const) {
  test(`history moved to a new home counts once beside a fork with the same calls, with ${first} read first`, async () => {
    const dir = tempDir('hd-ledger-moved-fork-')
    const corpus = legacyTranscript(dir, [{ model: 'model-a', requests: 2, input: 200, output: 30, cacheRead: 0 }],
      [{ minute: 1, requests: 2, tokens: 230 }], ['msg_a', 'msg_b'])
    const shared = smallCall('msg_a', 1, 10) + smallCall('msg_b', 2, 20)
    // Both went on after the fork. The newest file is read first.
    const original = write(join(corpus.root, 'session-0001.jsonl'), shared + smallCall('msg_c', 3, 30))
    const fork = write(join(corpus.root, 'session-0002.jsonl'), shared + smallCall('msg_d', 4, 40))
    const newer = NOON / 1000, older = newer - 600
    utimesSync(original, first === 'the original' ? newer : older, first === 'the original' ? newer : older)
    utimesSync(fork, first === 'the fork' ? newer : older, first === 'the fork' ? newer : older)
    // 110 + 120 shared, 130 more in the original, 140 more in the fork.
    assert.deepEqual(await scansOf(dir, corpus), { totals: Array(4).fill({ requests: 4, tokens: 500 }), failed: [] })
  })
}

test('a shorter restored transcript that goes on counts its new call beside two older copies', async () => {
  const dir = tempDir('hd-ledger-two-older-')
  const corpus = legacyTranscript(dir, [{ model: 'model-a', requests: 3, input: 300, output: 60, cacheRead: 0 }],
    [{ minute: 1, requests: 3, tokens: 360 }], ['msg_a', 'msg_b', 'msg_c'])
  const shorter = join(claudeRoot(join(dir, 'home-c')), 'session-0001.jsonl')
  const db = new DatabaseSync(join(dir, 'usage.sqlite'))
  db.prepare('INSERT INTO files VALUES (?, 100, ?, 100, ?, ?)').run(shorter, NOON, JSON.stringify(['msg_a', 'msg_b']), NOON)
  db.prepare(`INSERT INTO usage (file, day, runtime, model, project, input, output, requests)
    VALUES (?, ?, 'claude-code', 'model-a', '/tmp/project', 200, 30, 2)`).run(shorter, day)
  db.close()
  write(join(corpus.root, 'session-0001.jsonl'), smallCall('msg_a', 1, 10) + smallCall('msg_b', 2, 20) + smallCall('msg_d', 4, 40))
  // The longer older copy keeps its 360 (it alone has msg_c); the shorter one, all of it in the longer, counts no more; msg_d adds 140.
  assert.deepEqual(await scansOf(dir, corpus), { totals: Array(4).fill({ requests: 4, tokens: 500 }), failed: [] })
})

test('historical spend survives an upgrade when a different database has the same name', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const before = join(dir, 'home-a', 'opencode', 'opencode.db')
  const after = join(dir, 'home-b', 'opencode', 'opencode.db')
  database(before, [['session-original', 700, 7]])
  legacyDatabaseUsage(dir, before)
  database(after, [['session-unrelated', 100, 1]])

  const corpus: CorpusSpec = { runtime: 'opencode', kind: 'opencode', root: after }
  const ledger = open(dir, [corpus])
  try {
    assert.equal(ledger.query({ days: 1, groupBy: 'runtime' }).totalTokens, 700)
    for (const full of [false, false, true]) {
      assert.equal((await ledger.scan({ full })).error, null)
      const report = ledger.query({ days: 1, groupBy: 'runtime' })
      assert.equal(report.totalTokens, 800)
      assert.equal(report.totalCost, 8)
      assert.equal(report.totals!.requests, 2)
    }
  } finally { ledger.close() }
  const saved = new DatabaseSync(join(dir, 'usage.sqlite'), { readOnly: true })
  try {
    assert.equal(saved.prepare('SELECT COUNT(*) AS count FROM legacy_transcript_calls').get()?.count, 0)
  } finally { saved.close() }
})

test('the database at its original path refreshes recorded spend once on upgrade', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const path = join(dir, 'opencode', 'opencode.db')
  database(path, [['session-original', 700, 7]])
  legacyDatabaseUsage(dir, path)
  rmSync(path)
  database(path, [['session-original', 900, 9]])

  const ledger = open(dir, [{ runtime: 'opencode', kind: 'opencode', root: path }])
  try {
    assert.equal((await ledger.scan()).error, null)
    const report = ledger.query({ days: 1, groupBy: 'runtime' })
    assert.equal(report.totalTokens, 900)
    assert.equal(report.totalCost, 9)
    assert.equal(report.totals!.requests, 1)
  } finally { ledger.close() }
})

test('an agent database moved to a new home counts its sessions once, at their newest totals', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const before = join(dir, 'home-a', 'opencode.db')
  database(before, [['session-1', 100], ['session-2', 200]])
  const first = open(dir, [{ runtime: 'opencode', kind: 'opencode', root: before }])
  try {
    assert.equal((await totalsOf(first)).tokens, 300)
  } finally { first.close() }

  rmSync(join(dir, 'home-a'), { recursive: true })
  const after = join(dir, 'home-b', 'opencode.db')
  // The same sessions, one of them continued since, and one new.
  database(after, [['session-1', 100], ['session-2', 250], ['session-3', 40]])
  const second = open(dir, [{ runtime: 'opencode', kind: 'opencode', root: after }])
  try {
    const totals = await totalsOf(second)
    assert.equal(totals.tokens, 390)
    assert.equal(totals.requests, 3)
  } finally { second.close() }
})
