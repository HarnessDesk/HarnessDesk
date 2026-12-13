import assert from 'node:assert/strict'
import { cpSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import { tempDir } from './scratch.js'

import { Ledger } from '../src/ledger/index.js'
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

const claudeCall = (id: string, minutes: number, output = 10): string =>
  `${JSON.stringify({
    type: 'assistant', timestamp: at(minutes), cwd: '/tmp/project', requestId: `req_${id}`,
    message: { id, model: 'model-a', usage: { input_tokens: 100, output_tokens: output, cache_read_input_tokens: 1_000, cache_creation_input_tokens: 0 } },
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

const open = (dir: string, corpora: readonly CorpusSpec[]): Ledger => new Ledger({
  stateDir: dir,
  databasePath: join(dir, 'usage.sqlite'),
  corpora,
  turnRuntimes: new Set(corpora.map((corpus) => corpus.runtime)) as never,
  now: () => NOON,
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

test('a ledger that already holds both copies is corrected by its next scan, and keeps a gone transcript nothing copied', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const root = claudeRoot(join(dir, 'home-b'))
  const present = write(join(root, '-home-b-project', 'session-0001.jsonl'), claudeSession())
  // A store written before events had identities: the session counted at the
  // old home's path (gone now) and again at the new one, plus one session
  // only the old home ever had.
  const gone = join(dir, 'home-a', '.claude', 'projects', '-home-a-project', 'session-0001.jsonl')
  const goneAlone = join(dir, 'home-a', '.claude', 'projects', '-home-a-project', 'session-0009.jsonl')
  const day = new Date(NOON).setHours(0, 0, 0, 0)
  const databasePath = join(dir, 'usage.sqlite')
  const old = new DatabaseSync(databasePath)
  const quote = (text: string): string => `'${text.replaceAll("'", "''")}'`
  old.exec(`CREATE TABLE files (path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime INTEGER NOT NULL, offset INTEGER NOT NULL, tail TEXT NOT NULL DEFAULT '[]', scannedAt INTEGER NOT NULL);
    CREATE TABLE usage (file TEXT NOT NULL, day INTEGER NOT NULL, runtime TEXT NOT NULL, model TEXT NOT NULL, project TEXT NOT NULL,
      input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cacheRead INTEGER NOT NULL DEFAULT 0, cacheWrite INTEGER NOT NULL DEFAULT 0,
      reasoning INTEGER NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0, turns INTEGER, vendorCost REAL, vendored INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (file, day, runtime, model, project, vendored));
    CREATE TABLE usage_hours (file TEXT NOT NULL, day INTEGER NOT NULL, hour INTEGER NOT NULL, runtime TEXT NOT NULL,
      requests INTEGER NOT NULL, tokens INTEGER NOT NULL, PRIMARY KEY (file, day, hour, runtime));
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`)
  const { size, mtimeMs } = statSync(present)
  for (const [path, project, requests, turns] of [
    [gone, '/home-a/project', 3, 2],
    [present, '/tmp/project', 3, 2],
    [goneAlone, '/home-a/project', 1, 1],
  ] as const) {
    old.exec(`INSERT INTO files VALUES (${quote(path)}, ${size}, ${mtimeMs}, ${size}, '[]', 1);
      INSERT INTO usage (file, day, runtime, model, project, input, output, cacheRead, cacheWrite, requests, turns)
      VALUES (${quote(path)}, ${day}, 'claude-code', 'model-a', ${quote(project)}, ${100 * requests}, ${10 * requests}, ${1_000 * requests}, 0, ${requests}, ${turns});`)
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

test('an agent database moved to a new home counts its sessions once, at their newest totals', async () => {
  const dir = tempDir('hd-ledger-copies-')
  const database = (path: string, sessions: readonly (readonly [string, number])[]): void => {
    mkdirSync(dirname(path), { recursive: true })
    const db = new DatabaseSync(path)
    db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, model TEXT, cost REAL, tokens_input INTEGER,
      tokens_output INTEGER, tokens_reasoning INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER, time_updated INTEGER)`)
    for (const [id, input] of sessions) {
      db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, '/tmp/project', 'model-c', null, input, 0, 0, 0, 0, NOON - 60_000)
    }
    db.close()
  }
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
