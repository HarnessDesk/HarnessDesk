import assert from 'node:assert/strict'
import nodeFsPromises from 'node:fs/promises'
import { appendFileSync, chmodSync, createReadStream, mkdirSync, readdirSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import { tempDir } from './scratch.js'

import { Ledger } from '../src/ledger/index.js'
import { Pricing } from '../src/ledger/pricing.js'
import { listTargets, readLines, scanClaudeTranscript, scanCodexRollout } from '../src/ledger/scan.js'
import { LedgerStore } from '../src/ledger/store.js'

/**
 * The ledger, on the two things it can get wrong in ways nobody notices:
 * counting the same tokens twice, and pricing what it has no price for.
 *
 * Both corpora are written as fixtures rather than mocked, because the formats
 * are what the code is actually about — Codex folds cached tokens into its
 * input count and Claude writes one message on several lines.
 */

const scratch = (): string => tempDir('hd-ledger-test-')

const NOON = Date.parse('2026-08-22T12:00:00Z')
const HOUR_MS = 60 * 60 * 1_000
const DAY_MS = 24 * HOUR_MS

test('balance history records changes and at most one unchanged reading per hour', () => {
  const store = new LedgerStore(':memory:')
  try {
    store.recordBalance('runtime-a', 'account-a', NOON, 10, 'USD')
    store.recordBalance('runtime-a', 'account-a', NOON + HOUR_MS / 4, 10, 'USD')
    assert.equal(store.balanceHistory('runtime-a', 'account-a', NOON).length, 1)

    store.recordBalance('runtime-a', 'account-a', NOON + HOUR_MS / 2, 9, 'USD')
    store.recordBalance('runtime-a', 'account-a', NOON + HOUR_MS - 1, 9, 'USD')
    store.recordBalance('runtime-a', 'account-a', NOON + 3 * HOUR_MS / 2, 9, 'USD')
    assert.deepEqual(store.balanceHistory('runtime-a', 'account-a', NOON).map(({ at, remaining }) => [at, remaining]), [
      [NOON, 10], [NOON + HOUR_MS / 2, 9], [NOON + 3 * HOUR_MS / 2, 9],
    ])
  } finally { store.close() }
})

test('a changed reading with an old or repeated observation time is skipped', () => {
  const store = new LedgerStore(':memory:')
  try {
    store.recordBalance('runtime-a', 'account-a', NOON, 10, 'USD')
    store.recordBalance('runtime-a', 'account-a', NOON, 9, 'USD')
    store.recordBalance('runtime-a', 'account-a', NOON - 1, 8, 'credits')
    assert.deepEqual(store.balanceHistory('runtime-a', 'account-a', NOON - 1).map(({ at, remaining, unit }) => [at, remaining, unit]), [[NOON, 10, 'USD']])
  } finally { store.close() }
})

test('a unit change is recorded even within the hour', () => {
  const store = new LedgerStore(':memory:')
  try {
    store.recordBalance('runtime-a', 'account-a', NOON, 10, 'USD')
    store.recordBalance('runtime-a', 'account-a', NOON + HOUR_MS / 2, 10, 'credits')
    assert.deepEqual(store.balanceHistory('runtime-a', 'account-a', NOON).map(({ at, remaining, unit }) => [at, remaining, unit]), [
      [NOON, 10, 'USD'], [NOON + HOUR_MS / 2, 10, 'credits'],
    ])
  } finally { store.close() }
})

test('balance history is separated by account and pruned beyond 400 days', () => {
  const store = new LedgerStore(':memory:')
  try {
    const oldest = NOON - 401 * DAY_MS
    store.recordBalance('runtime-a', 'account-a', oldest, 10, 'USD')
    store.recordBalance('runtime-a', 'account-b', NOON - 2 * DAY_MS, 20, 'USD')
    store.recordBalance('runtime-a', 'account-a', NOON, 9, 'USD')

    assert.deepEqual(store.balanceHistory('runtime-a', 'account-a', oldest).map(({ at, remaining }) => [at, remaining]), [[NOON, 9]])
    assert.deepEqual(store.balanceHistory('runtime-a', 'account-b', oldest).map(({ at, remaining }) => [at, remaining]), [[NOON - 2 * DAY_MS, 20]])
    assert.deepEqual(store.balanceHistory('runtime-b', 'account-a', oldest), [])
  } finally { store.close() }
})

test('balance pruning runs at most hourly for each store instance', () => {
  const path = join(scratch(), 'usage.sqlite')
  const store = new LedgerStore(path)
  const inspect = new DatabaseSync(path)
  try {
    store.recordBalance('runtime-a', 'account-a', NOON, 10, 'USD', NOON)
    inspect.prepare('INSERT INTO balance_history (runtime, account, at, remaining, unit) VALUES (?, ?, ?, ?, ?)')
      .run('runtime-a', 'account-b', NOON - 401 * DAY_MS, 20, 'USD')

    store.recordBalance('runtime-a', 'account-a', NOON + 2 * 60_000, 10, 'USD', NOON + 2 * 60_000)
    assert.equal(store.balanceHistory('runtime-a', 'account-b', 0).length, 1, 'a frequent write skips the prune')

    store.recordBalance('runtime-a', 'account-a', NOON + HOUR_MS, 10, 'USD', NOON + HOUR_MS)
    assert.equal(store.balanceHistory('runtime-a', 'account-b', 0).length, 0, 'the next hourly prune removes the stale row')
  } finally {
    inspect.close()
    store.close()
  }
})

const codexLine = (
  type: string,
  payload: Record<string, unknown>,
  timestamp = new Date(NOON).toISOString(),
): string => `${JSON.stringify({ timestamp, type, payload })}\n`

const codexTurn = (usage: {
  input: number
  cached: number
  output: number
  reasoning?: number
}): string =>
  codexLine('event_msg', {
    type: 'token_count',
    info: {
      last_token_usage: {
        input_tokens: usage.input,
        cached_input_tokens: usage.cached,
        output_tokens: usage.output,
        reasoning_output_tokens: usage.reasoning ?? 0,
      },
    },
  })

const claudeLine = (id: string, usage: Record<string, number>, model = 'claude-opus-5'): string =>
  `${JSON.stringify({
    type: 'assistant',
    timestamp: new Date(NOON).toISOString(),
    cwd: '/tmp/project',
    message: { id, model, usage },
  })}\n`

test('a Codex rollout counts cached tokens beside input, not inside it', async () => {
  const dir = scratch()
  const path = join(dir, 'rollout.jsonl')
  writeFileSync(
    path,
    codexLine('session_meta', { cwd: '/tmp/project' }) +
      codexLine('turn_context', { model: 'gpt-5.6-sol', cwd: '/tmp/project' }) +
      codexTurn({ input: 1000, cached: 800, output: 50, reasoning: 20 }),
  )
  const result = await scanCodexRollout(
    { runtime: 'codex', kind: 'codex', path, size: 0, mtime: 0 },
    0,
  )
  assert.equal(result.rows.length, 1)
  const row = result.rows[0]
  assert.equal(row?.input, 200, 'the cached share comes out of input')
  assert.equal(row?.cacheRead, 800)
  assert.equal(row?.output, 50)
  assert.equal(row?.reasoning, 20)
  assert.equal(row?.model, 'gpt-5.6-sol')
  assert.equal(result.hours[0]?.tokens, row!.input + row!.output + row!.cacheRead + row!.cacheWrite,
    'the hour total matches the day row total; reasoning is already inside output')
})

test('a Claude transcript counts one message once, however many lines carry it', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const usage = { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 500, cache_creation_input_tokens: 200 }
  writeFileSync(path, claudeLine('msg_1', usage) + claudeLine('msg_1', usage) + claudeLine('msg_2', usage))
  const result = await scanClaudeTranscript(
    { runtime: 'claude-code', kind: 'claude', path, size: 0, mtime: 0 },
    0,
    [],
  )
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0]?.requests, 2, 'two distinct messages, not three lines')
  assert.equal(result.rows[0]?.output, 200)
  assert.equal(result.rows[0]?.cacheRead, 1000)
  assert.deepEqual(result.hours.map(({ requests, tokens }) => [requests, tokens]), [[2, 1620]], 'the duplicate message contributes neither an extra call nor tokens')
})

test('Claude calls are bucketed by their local hour, summing requests and the full token split', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const call = (id: string, at: Date, input: number, output: number, cacheRead: number, cacheWrite: number) => `${JSON.stringify({
    type: 'assistant', timestamp: at.toISOString(), cwd: '/tmp/project',
    message: { id, model: 'claude-opus-5', usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite } },
  })}\n`
  writeFileSync(path,
    call('a', new Date(2026, 8, 22, 9, 15), 10, 3, 4, 1) +
    call('b', new Date(2026, 8, 22, 9, 50), 20, 5, 2, 2) +
    call('c', new Date(2026, 8, 22, 10, 5), 7, 1, 0, 0))
  const result = await scanClaudeTranscript({ runtime: 'claude-code', kind: 'claude', path, size: 0, mtime: 0 }, 0, [])
  assert.deepEqual(result.hours.map((hour) => [hour.hour, hour.requests, hour.tokens]), [[9, 2, 47], [10, 1, 8]])
})

test('the report exposes local weekday-hour buckets for a scanned file corpus', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const at = (hour: number, minute: number) => new Date(2026, 8, 22, hour, minute)
  const line = (id: string, date: Date) => `${JSON.stringify({ type: 'assistant', timestamp: date.toISOString(), cwd: '/tmp/project', message: { id, model: 'm', usage: { input_tokens: 10, output_tokens: 2 } } })}\n`
  writeFileSync(path, line('a', at(9, 15)) + line('b', at(9, 50)) + line('c', at(10, 5)))
  const ledger = new Ledger({
    stateDir: dir,
    databasePath: join(dir, 'usage.sqlite'),
    corpora: [{ runtime: 'claude-code', kind: 'claude', root: dir }],
    now: () => new Date(2026, 8, 22, 12).getTime(),
  })
  try {
    await ledger.scan()
    const report = ledger.query({ days: 1, groupBy: 'runtime' })
    assert.deepEqual(report.coverage.hoursKnownFor, ['claude-code'])
    assert.deepEqual(report.hourly?.map(({ weekday, hour, requests, tokens }) => [weekday, hour, requests, tokens]), [[new Date(2026, 8, 22).getDay(), 9, 2, 24], [new Date(2026, 8, 22).getDay(), 10, 1, 12]])
  } finally { ledger.close() }
})

test('a scan says it is running the moment it begins, before discovery answers', async () => {
  const dir = scratch()
  const seen: { running: boolean; finishedAt: number | null }[] = []
  const ledger = new Ledger({ stateDir: dir, databasePath: join(dir, 'usage.sqlite'), corpora: [], now: () => NOON,
    onProgress: ({ running, finishedAt }) => { seen.push({ running, finishedAt }) } })
  try {
    // What the first `usage/ledger` answers with: the window must already know a read is under way.
    assert.equal(ledger.begin().running, true)
    assert.deepEqual(seen[0], { running: true, finishedAt: null })
    assert.equal(ledger.query({ days: 1, groupBy: 'runtime' }).scannedAt, null)
    await ledger.scan()
    assert.deepEqual(seen.at(-1), { running: false, finishedAt: NOON })
  } finally { ledger.close() }
})

test('a scan that throws after it began still reports that it stopped', async () => {
  const dir = scratch()
  const seen: { running: boolean; error: string | null }[] = []
  // The clock throws once, at the scan's own end, where it records when it read.
  let calls = 0, armed = false
  const now = () => {
    if (armed && ++calls === 2) throw new Error('clock failed')
    return NOON
  }
  const ledger = new Ledger({ stateDir: dir, databasePath: join(dir, 'usage.sqlite'), corpora: [], now,
    onProgress: ({ running, error }) => { seen.push({ running, error }) } })
  try {
    armed = true
    await assert.rejects(() => ledger.scan(), /clock failed/)
    assert.equal(seen[0]?.running, true)
    assert.equal(seen.at(-1)?.running, false, 'the window must not go on reading transcripts')
    assert.equal(typeof seen.at(-1)?.error, 'string')
  } finally { ledger.close() }
})

test('a corpus added after Ledger construction is hour-known after its scan', async () => {
  const dir = scratch()
  const corpora: { runtime: string; kind: 'claude'; root: string }[] = []
  const ledger = new Ledger({ stateDir: dir, databasePath: join(dir, 'usage.sqlite'), corpora, now: () => new Date(2026, 8, 22, 12).getTime() })
  const root = join(dir, 'late-corpus')
  mkdirSync(root)
  writeFileSync(join(root, 'session.jsonl'), `${JSON.stringify({ type: 'assistant', timestamp: new Date(2026, 8, 22, 9).toISOString(), cwd: '/tmp/project', message: { id: 'late', model: 'm', usage: { input_tokens: 10, output_tokens: 2 } } })}\n`)
  try {
    assert.deepEqual(ledger.query({ days: 1, groupBy: 'runtime' }).coverage.hoursKnownFor, [])
    corpora.push({ runtime: 'late-claude', kind: 'claude', root })
    await ledger.scan()
    const report = ledger.query({ days: 1, groupBy: 'runtime' })
    assert.deepEqual(report.coverage.hoursKnownFor, ['late-claude'])
    assert.deepEqual(report.hourly?.map(({ runtime, requests }) => [runtime, requests]), [['late-claude', 1]])
  } finally { ledger.close() }
})

test('hours remain unknown after skipped corpus discovery and become known after a clean scan', async () => {
  const dir = scratch()
  const valid = join(dir, 'claude-projects')
  mkdirSync(valid)
  writeFileSync(join(valid, 'session.jsonl'), claudeLine('msg_1', { input_tokens: 10, output_tokens: 10 }))
  const loop = join(dir, 'codex-loop')
  symlinkSync(loop, loop)
  const corpora: { runtime: string; kind: 'codex' | 'claude'; root: string }[] = [
    { runtime: 'codex', kind: 'codex', root: loop },
    { runtime: 'claude-code', kind: 'claude', root: valid },
  ]
  const ledger = new Ledger({ stateDir: dir, databasePath: join(dir, 'usage.sqlite'), corpora, now: () => NOON })
  try {
    await ledger.scan()
    assert.equal(ledger.query({ days: 1, groupBy: 'runtime' }).hourly, undefined, 'the failed discovery leaves readiness cleared')
    corpora.splice(0, 1)
    await ledger.scan()
    const clean = ledger.query({ days: 1, groupBy: 'runtime' })
    assert.deepEqual(clean.coverage.hoursKnownFor, ['claude-code'])
    assert.equal(clean.hourly?.[0]?.requests, 1)
  } finally { ledger.close() }
})

test('hours remain unknown after an unreadable file and become known when it is rescanned', async () => {
  const dir = scratch()
  const root = join(dir, 'claude-projects')
  mkdirSync(root)
  const unreadable = join(root, 'a-unreadable.jsonl')
  writeFileSync(unreadable, claudeLine('blocked', { input_tokens: 10, output_tokens: 10 }))
  writeFileSync(join(root, 'b-readable.jsonl'), claudeLine('readable', { input_tokens: 10, output_tokens: 10 }))
  chmodSync(unreadable, 0o000)
  const ledger = new Ledger({
    stateDir: dir,
    databasePath: join(dir, 'usage.sqlite'),
    corpora: [{ runtime: 'claude-code', kind: 'claude', root }],
    now: () => NOON,
  })
  try {
    await ledger.scan()
    assert.equal(ledger.query({ days: 1, groupBy: 'runtime' }).hourly, undefined)
    chmodSync(unreadable, 0o644)
    await ledger.scan()
    assert.equal(ledger.query({ days: 1, groupBy: 'runtime' }).hourly?.[0]?.requests, 2)
  } finally {
    chmodSync(unreadable, 0o644)
    ledger.close()
  }
})

test('a two-day query across spring-forward starts at the previous local midnight', async () => {
  const priorTz = process.env.TZ
  process.env.TZ = 'America/Los_Angeles'
  const dir = scratch()
  const databasePath = join(dir, 'usage.sqlite')
  const store = new LedgerStore(databasePath)
  const row = (file: string, day: number) => ({
    file, day, runtime: 'claude-code', model: 'm', project: '', input: 1, output: 0,
    cacheRead: 0, cacheWrite: 0, reasoning: 0, requests: 1,
  })
  const cursor = (path: string) => ({ path, size: 1, mtime: 1, offset: 1, tail: [] })
  store.commit(cursor('/saturday'), [row('/saturday', new Date(2026, 2, 7).getTime())], 1, true)
  store.commit(cursor('/sunday'), [row('/sunday', new Date(2026, 2, 8).getTime())], 1, true)
  store.close()
  const ledger = new Ledger({ stateDir: dir, databasePath, corpora: [], now: () => new Date(2026, 2, 9, 0, 15).getTime() })
  try {
    const report = ledger.query({ days: 2, groupBy: 'runtime' })
    assert.deepEqual(report.daily.map(({ day }) => day), [new Date(2026, 2, 8).getTime()])
  } finally {
    ledger.close()
    if (priorTz === undefined) delete process.env.TZ
    else process.env.TZ = priorTz
  }
})

test('an old ledger hides hours until local rows have been rescanned', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const at = new Date(2026, 8, 22, 9, 15)
  writeFileSync(path, `${JSON.stringify({ type: 'assistant', timestamp: at.toISOString(), cwd: '/tmp/project', message: { id: 'a', model: 'm', usage: { input_tokens: 10, output_tokens: 2 } } })}\n`)
  const databasePath = join(dir, 'usage.sqlite')
  const old = new DatabaseSync(databasePath)
  old.exec(`CREATE TABLE files (path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime INTEGER NOT NULL, offset INTEGER NOT NULL, tail TEXT NOT NULL DEFAULT '[]', scannedAt INTEGER NOT NULL);
    CREATE TABLE usage (file TEXT NOT NULL, day INTEGER NOT NULL, runtime TEXT NOT NULL, model TEXT NOT NULL, project TEXT NOT NULL,
      input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0, cacheRead INTEGER NOT NULL DEFAULT 0, cacheWrite INTEGER NOT NULL DEFAULT 0,
      reasoning INTEGER NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0, turns INTEGER, vendorCost REAL, vendored INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (file, day, runtime, model, project, vendored));
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO files VALUES ('${path.replaceAll("'", "''")}', 999, 1, 999, '[]', 1);
    INSERT INTO usage (file, day, runtime, model, project, input, output, requests) VALUES ('${path.replaceAll("'", "''")}', ${new Date(at).setHours(0, 0, 0, 0)}, 'claude-code', 'm', '/tmp/project', 100, 100, 1);`)
  old.close()
  const ledger = new Ledger({
    stateDir: dir, databasePath, corpora: [{ runtime: 'claude-code', kind: 'claude', root: dir }],
    now: () => new Date(2026, 8, 22, 12).getTime(),
  })
  try {
    const before = ledger.query({ days: 1, groupBy: 'runtime' })
    assert.equal(before.hourly, undefined)
    assert.deepEqual(before.coverage.hoursKnownFor, [])
    await ledger.scan()
    const after = ledger.query({ days: 1, groupBy: 'runtime' })
    assert.deepEqual(after.coverage.hoursKnownFor, ['claude-code'])
    assert.deepEqual(after.hourly?.map(({ hour, requests }) => [hour, requests]), [[9, 1]])
  } finally { ledger.close() }
})

test('remote source rows do not claim hour coverage', async () => {
  const dir = scratch()
  const ledger = new Ledger({
    stateDir: dir, databasePath: join(dir, 'usage.sqlite'), corpora: [], now: () => NOON,
    remoteSources: [{
      runtime: 'cursor',
      resolveFile: async () => 'remote:cursor',
      sync: async () => ({ rows: [{ file: 'remote:cursor', day: new Date(NOON).setHours(0, 0, 0, 0), runtime: 'cursor', model: 'm', project: '', input: 10, output: 2, cacheRead: 0, cacheWrite: 0, reasoning: 0, requests: 1 }] }),
    }],
  })
  try {
    await ledger.scan()
    const report = ledger.query({ days: 1, groupBy: 'runtime' })
    assert.equal(report.hourly, undefined)
    assert.deepEqual(report.coverage.hoursKnownFor, [])
  } finally { ledger.close() }
})

test('a resumed scan does not re-count the message it stopped on', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const usage = { input_tokens: 1, output_tokens: 10 }
  writeFileSync(path, claudeLine('msg_1', usage))
  const first = await scanClaudeTranscript({ runtime: 'c', kind: 'claude', path, size: 0, mtime: 0 }, 0, [])
  assert.equal(first.rows[0]?.requests, 1)

  // The duplicate line arrives after the first scan stopped.
  appendFileSync(path, claudeLine('msg_1', usage) + claudeLine('msg_2', usage))
  const second = await scanClaudeTranscript(
    { runtime: 'c', kind: 'claude', path, size: 0, mtime: 0 },
    first.offset,
    first.tail,
  )
  assert.equal(second.rows[0]?.requests, 1, 'only the new message counts')
  assert.deepEqual(second.hours.map(({ requests, tokens }) => [requests, tokens]), [[1, 11]], 'the resumed message id is deduplicated in hour buckets too')
})

test('a half-written last line is left for the next pass', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const whole = claudeLine('msg_1', { input_tokens: 1, output_tokens: 10 })
  writeFileSync(path, `${whole}{"type":"assistant","mess`)
  const result = await scanClaudeTranscript({ runtime: 'c', kind: 'claude', path, size: 0, mtime: 0 }, 0, [])
  assert.equal(result.offset, Buffer.byteLength(whole, 'utf8'), 'the partial line is not consumed')
  assert.equal(result.rows.length, 1)
})

test('a rewritten file replaces its rows instead of doubling them', async () => {
  const dir = scratch()
  const store = new LedgerStore(join(dir, 'usage.sqlite'))
  const row = {
    file: '/a.jsonl',
    day: NOON,
    runtime: 'codex',
    model: 'm',
    project: '/p',
    input: 10,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    requests: 1,
  }
  const cursor = { path: '/a.jsonl', size: 1, mtime: 1, offset: 1, tail: [] }
  store.commit(cursor, [row], NOON, false)
  store.commit(cursor, [row], NOON, false)
  assert.equal(store.since(0).reduce((sum, entry) => sum + entry.input, 0), 20, 'appends accumulate')
  store.commit(cursor, [row], NOON, true)
  assert.equal(store.since(0).reduce((sum, entry) => sum + entry.input, 0), 10, 'a replace starts over')
  store.close()
})

test('an unpriced model is counted as unpriced, never as nothing', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  writeFileSync(
    path,
    claudeLine('msg_1', { input_tokens: 1_000_000, output_tokens: 1_000_000 }, 'claude-opus-5') +
      claudeLine('msg_2', { input_tokens: 1_000_000, output_tokens: 0 }, 'model-nobody-prices'),
  )
  const pricing = new Pricing({
    cachePath: join(dir, 'cache.json'),
    overlayPath: join(dir, 'overlay.json'),
    fetchCatalogue: async () => ({
      anthropic: { models: { 'claude-opus-5': { id: 'claude-opus-5', cost: { input: 5, output: 25 } } } },
    }),
  })
  await pricing.warm()

  const ledger = new Ledger({
    stateDir: dir,
    databasePath: join(dir, 'usage.sqlite'),
    corpora: [{ runtime: 'claude-code', kind: 'claude', root: dir }],
    pricing,
    now: () => NOON,
  })
  await ledger.scan()
  const report = ledger.query({ days: 30, groupBy: 'model' })

  assert.equal(report.totalCost, 30, '1M in at $5 plus 1M out at $25')
  assert.equal(report.coverage.priced, 1)
  assert.equal(report.coverage.unpriced, 1)
  assert.equal(
    report.provenance,
    'listPrice',
    'an unpriced row is a hole in the coverage, not a second kind of source',
  )
  const unpriced = report.rows.find((entry) => entry.label === 'model-nobody-prices')
  assert.equal(unpriced?.hasUnpriced, true)
  assert.equal(unpriced?.tokens, 1_000_000, 'its tokens still count')
  ledger.close()
})

test('a zero-token row is left unpriced even on a catalogued model — nothing to price is not $0', async () => {
  const dir = scratch()
  const databasePath = join(dir, 'usage.sqlite')
  const store = new LedgerStore(databasePath)
  store.commit(
    { path: 'cursor-events:abc', size: 0, mtime: 0, offset: 0, tail: [] },
    [
      {
        file: 'cursor-events:abc',
        day: new Date(NOON).setHours(0, 0, 0, 0),
        runtime: 'cursor',
        model: 'claude-opus-5',
        project: '',
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
        requests: 1,
        vendorCost: null,
      },
    ],
    NOON,
    false,
  )
  store.close()

  const pricing = new Pricing({
    cachePath: join(dir, 'cache.json'),
    overlayPath: join(dir, 'overlay.json'),
    fetchCatalogue: async () => ({
      anthropic: { models: { 'claude-opus-5': { id: 'claude-opus-5', cost: { input: 5, output: 25 } } } },
    }),
  })
  await pricing.warm()

  const ledger = new Ledger({ stateDir: dir, databasePath, corpora: [], pricing, now: () => NOON })
  const report = ledger.query({ days: 30, groupBy: 'model' })
  assert.equal(
    report.coverage.unpriced,
    1,
    'a zero-token event on a model the catalogue knows would otherwise cost 0 x rates and read as priced',
  )
  assert.equal(report.coverage.priced, 0)
  assert.equal(report.totalCost, null, 'nothing priced at all, so no total cost figure — never a false $0')
  ledger.close()
})

test('the price overlay wins over the catalogue', async () => {
  const dir = scratch()
  writeFileSync(join(dir, 'overlay.json'), JSON.stringify({ 'claude-opus-5': { input: 1, output: 2 } }))
  const pricing = new Pricing({
    cachePath: join(dir, 'cache.json'),
    overlayPath: join(dir, 'overlay.json'),
    fetchCatalogue: async () => ({
      anthropic: { models: { 'claude-opus-5': { id: 'claude-opus-5', cost: { input: 500, output: 900 } } } },
    }),
  })
  await pricing.warm()
  const rates = pricing.rateFor('claude-opus-5')
  assert.equal(rates?.input, 1 / 1_000_000)
  assert.equal(rates?.output, 2 / 1_000_000)
})

test('a dated model id finds its undated price', async () => {
  const dir = scratch()
  const pricing = new Pricing({
    cachePath: join(dir, 'cache.json'),
    overlayPath: join(dir, 'missing.json'),
    fetchCatalogue: async () => ({
      anthropic: {
        models: {
          'claude-haiku-4-5': { id: 'claude-haiku-4-5', cost: { input: 1, output: 5 } },
          'claude-haiku-4': { id: 'claude-haiku-4', cost: { input: 99, output: 99 } },
        },
      },
    }),
  })
  await pricing.warm()
  const rates = pricing.rateFor('claude-haiku-4-5-20251001')
  assert.equal(rates?.input, 1 / 1_000_000, 'a dated id is priced as its undated name, not as a shorter family')
})

test('a model we cannot attribute to a vendor stays unpriced', async () => {
  const dir = scratch()
  const pricing = new Pricing({
    cachePath: join(dir, 'cache.json'),
    overlayPath: join(dir, 'missing.json'),
    fetchCatalogue: async () => ({
      anthropic: { models: { 'claude-opus-5': { id: 'claude-opus-5', cost: { input: 5, output: 25 } } } },
    }),
  })
  await pricing.warm()
  assert.equal(pricing.rateFor('some-local-model'), null)
})

test('a second scan reads only what was appended', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  writeFileSync(path, claudeLine('msg_1', { input_tokens: 1_000_000, output_tokens: 0 }))
  const pricing = new Pricing({
    cachePath: join(dir, 'cache.json'),
    overlayPath: join(dir, 'missing.json'),
    fetchCatalogue: async () => ({
      anthropic: { models: { 'claude-opus-5': { id: 'claude-opus-5', cost: { input: 10, output: 10 } } } },
    }),
  })
  await pricing.warm()
  const ledger = new Ledger({
    stateDir: dir,
    databasePath: join(dir, 'usage.sqlite'),
    corpora: [{ runtime: 'claude-code', kind: 'claude', root: dir }],
    pricing,
    now: () => NOON,
  })
  await ledger.scan()
  assert.equal(ledger.query({ days: 30, groupBy: 'model' }).totalCost, 10)

  appendFileSync(path, claudeLine('msg_2', { input_tokens: 1_000_000, output_tokens: 0 }))
  await ledger.scan()
  assert.equal(ledger.query({ days: 30, groupBy: 'model' }).totalCost, 20, 'the first message is not read again')
  ledger.close()
})

/**
 * A transcript written with `\r\n`, scanned twice.
 *
 * The offset a pass returns is where the next pass starts, so it has to be a
 * byte count of what was actually read. It was `byteLength(line) + 1` — a
 * guess that one `\n` had ended each line, made from a string `readline` had
 * already stripped the terminator from. On a CRLF file the guess is short by
 * a byte per line, and the error accumulates: the next pass starts inside a
 * terminator, reads a fragment, fails to parse it, and breaks. That file then
 * yields nothing ever again, because every later pass restarts from the same
 * bad offset — a ledger that silently stops counting one agent's work.
 */
const crlf = (line: string): string => line.replace(/\n$/, '\r\n')

test('a CRLF transcript is counted, and keeps being counted as it grows', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const usage = { input_tokens: 1, output_tokens: 10 }
  const target = { runtime: 'c', kind: 'claude', path, size: 0, mtime: 0 } as const

  writeFileSync(path, crlf(claudeLine('msg_1', usage)) + crlf(claudeLine('msg_2', usage)))
  const first = await scanClaudeTranscript(target, 0, [])
  assert.equal(first.rows[0]?.requests, 2)
  /* The whole file, to the byte. A short answer here is the defect: it is
     what makes the *next* pass start mid-terminator. */
  assert.equal(first.offset, statSync(path).size, 'the offset is where the file actually ends')

  appendFileSync(path, crlf(claudeLine('msg_3', usage)))
  const second = await scanClaudeTranscript(target, first.offset, first.tail)
  assert.equal(second.rows[0]?.requests, 1, 'the appended line is read')
  assert.equal(second.offset, statSync(path).size)
})

test('an LF transcript is unchanged by the byte counting', async () => {
  // The control: the ordinary case is the whole of what this code is for.
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const usage = { input_tokens: 1, output_tokens: 10 }
  const target = { runtime: 'c', kind: 'claude', path, size: 0, mtime: 0 } as const

  writeFileSync(path, claudeLine('msg_1', usage) + claudeLine('msg_2', usage))
  const first = await scanClaudeTranscript(target, 0, [])
  assert.equal(first.rows[0]?.requests, 2)
  assert.equal(first.offset, statSync(path).size)

  appendFileSync(path, claudeLine('msg_3', usage))
  const second = await scanClaudeTranscript(target, first.offset, first.tail)
  assert.equal(second.rows[0]?.requests, 1)
})

test('a CRLF file whose last line is half-written leaves it for the next pass', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const whole = crlf(claudeLine('msg_1', { input_tokens: 1, output_tokens: 10 }))
  writeFileSync(path, `${whole}{"type":"assistant","mess`)
  const result = await scanClaudeTranscript({ runtime: 'c', kind: 'claude', path, size: 0, mtime: 0 }, 0, [])
  assert.equal(result.offset, Buffer.byteLength(whole, 'utf8'), 'the partial line is not consumed')
})

test('a whole record that ends the file without a newline is still counted', () => {
  /* A regression the first version of the byte counting introduced, and the
     worst shape of it: the caller commits the file's size beside the offset,
     so an unchanged file is skipped from then on and the record is never
     counted — not on the next pass, and not on a full rescan either, because
     the newline it is waiting for is never coming. The old implementation
     took it, and the way it told a whole record from a half-written one was
     to try to parse it. */
  return (async () => {
    const dir = scratch()
    const path = join(dir, 'session.jsonl')
    const usage = { input_tokens: 1, output_tokens: 10 }
    const target = { runtime: 'c', kind: 'claude', path, size: 0, mtime: 0 } as const

    const unterminated = claudeLine('msg_1', usage).replace(/\n$/, '')
    writeFileSync(path, unterminated)
    const result = await scanClaudeTranscript(target, 0, [])
    assert.equal(result.rows[0]?.requests, 1, 'the last record counts')
    assert.equal(result.offset, statSync(path).size, 'and the whole file is consumed')
  })()
})

test('a CRLF file whose last record has no newline is counted too', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const usage = { input_tokens: 1, output_tokens: 10 }
  const target = { runtime: 'c', kind: 'claude', path, size: 0, mtime: 0 } as const

  writeFileSync(path, crlf(claudeLine('msg_1', usage)) + claudeLine('msg_2', usage).replace(/\n$/, '\r'))
  const result = await scanClaudeTranscript(target, 0, [])
  assert.equal(result.rows[0]?.requests, 2)
  assert.equal(result.offset, statSync(path).size)
})

test('a chunk boundary that lands between the CR and the LF is still one line break', async () => {
  /* The CRLF tests above write files small enough to arrive in one chunk, so
     they never exercise the reassembly. This one forces it: a first line long
     enough that the 64KiB default read boundary falls on the `\n` of its
     terminator, with the `\r` in the chunk before. Raised in review as the
     case the PR claimed and did not pin.

     A line ending exactly at the boundary is arranged rather than hoped for —
     the padding is computed from the boundary, so this cannot quietly stop
     testing what it says if the fixture changes shape. */
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const usage = { input_tokens: 1, output_tokens: 10 }
  const target = { runtime: 'c', kind: 'claude', path, size: 0, mtime: 0 } as const

  const BOUNDARY = 64 * 1024
  const base = JSON.parse(claudeLine('msg_1', usage)) as Record<string, unknown>
  /* Pad the cwd so the record *plus its `\r`* is exactly the boundary: the
     `\r` is then the last byte of the first chunk and the `\n` the first
     byte of the second.

     The first version of this arithmetic was a byte short — `${first}\r`
     came to `BOUNDARY - 1`, which puts the `\n` at the last index of the
     first chunk and splits nothing — and the assertion below locked that in.
     Both reviewers found it. Twice now in this change a test of mine has
     asserted its own error, which is why the split is no longer assumed
     below but read off the stream. */
  const bare = JSON.stringify({ ...base, cwd: '/tmp/project' })
  const padding = BOUNDARY - Buffer.byteLength(bare, 'utf8') - 1
  assert.ok(padding > 0, 'the fixture is smaller than the read boundary')
  const first = JSON.stringify({ ...base, cwd: `/tmp/project${'x'.repeat(padding)}` })
  assert.equal(Buffer.byteLength(`${first}\r`, 'utf8'), BOUNDARY)

  writeFileSync(path, `${first}\r\n${crlf(claudeLine('msg_2', usage))}`)

  /* And the premise, proved rather than assumed. A test named for a split
     terminator that quietly stops splitting is worse than no test: it reports
     that the case is covered. This reads the file the way `readLines` does
     and asserts where the chunks actually fall — if Node's default read size
     ever changes, this fails and says so instead of going green on nothing. */
  const chunks: Buffer[] = []
  for await (const chunk of createReadStream(path)) chunks.push(chunk as Buffer)
  assert.ok(chunks.length >= 2, 'the fixture is read in more than one chunk')
  assert.equal(chunks[0]?.at(-1), 0x0d, 'the first chunk ends on the CR')
  assert.equal(chunks[1]?.at(0), 0x0a, 'and the LF opens the second')

  const result = await scanClaudeTranscript(target, 0, [])
  /* Counted across rows: the padded cwd and the plain one are two folders,
     and so two projects. This read `rows[0]` once, and passed only because
     the project memo filed every folder with no repository under the first
     one it saw, which merged the two into a single row. */
  assert.equal(
    result.rows.reduce((sum, row) => sum + row.requests, 0),
    2,
    'both records survive the split terminator',
  )
  assert.equal(result.offset, statSync(path).size)
})

test('an id the catalogue lacks is priced by a dated extension of it, never by a variant', async () => {
  // #32: any catalogue id that extended the asked one matched, and the longest won.
  const dir = scratch()
  const pricing = new Pricing({
    cachePath: join(dir, 'cache.json'),
    overlayPath: join(dir, 'missing.json'),
    fetchCatalogue: async () => ({
      anthropic: {
        models: {
          'claude-opus-5-20260101': { id: 'claude-opus-5-20260101', cost: { input: 5, output: 25 } },
          'claude-opus-5-fast-preview': { id: 'claude-opus-5-fast-preview', cost: { input: 60, output: 300 } },
          'claude-sonnet-5-mini': { id: 'claude-sonnet-5-mini', cost: { input: 0.1, output: 0.5 } },
        },
      },
    }),
  })
  await pricing.warm()
  // The undated name of a dated id is that model.
  assert.equal(pricing.rateFor('claude-opus-5')?.input, 5 / 1_000_000)
  // A variant is another model: no price, rather than its price.
  assert.equal(pricing.rateFor('claude-sonnet-5'), null)
})

test('a resumed Codex scan keeps the model and project it had read', async () => {
  // #33: both are said near the top of a rollout, and a resumed scan starts after them.
  const dir = scratch()
  const path = join(dir, 'rollout.jsonl')
  const line = (record: object): string => `${JSON.stringify(record)}\n`
  const spent = (at: string): string =>
    line({
      type: 'event_msg',
      timestamp: at,
      payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 10, reasoning_output_tokens: 0 } } },
    })
  writeFileSync(
    path,
    line({ type: 'session_meta', timestamp: '2026-09-10T11:00:00Z', payload: { cwd: dir, model: 'gpt-5.5' } }) + spent('2026-09-10T11:01:00Z'),
  )
  const target = { path, runtime: 'codex', kind: 'codex', size: 0, mtime: 0 } as unknown as Parameters<typeof scanCodexRollout>[0]
  const first = await scanCodexRollout(target, 0, [])
  appendFileSync(path, spent('2026-09-10T11:02:00Z'))
  const second = await scanCodexRollout(target, first.offset, first.tail)

  const read = (row: unknown) => row as { model: string; project: string }
  assert.equal(read(first.rows[0]).model, 'gpt-5.5', 'the control: the first scan saw the model')
  assert.notEqual(read(first.rows[0]).project, '')
  assert.equal(second.rows.length, 1, 'only the appended event')
  assert.equal(read(second.rows[0]).model, 'gpt-5.5')
  assert.equal(read(second.rows[0]).project, read(first.rows[0]).project)
})

test('a variant the catalogue lacks is not priced as its base model either', async () => {
  // Round one of #153: the other direction of the same prefix match.
  const dir = scratch()
  const pricing = new Pricing({
    cachePath: join(dir, 'cache.json'),
    overlayPath: join(dir, 'missing.json'),
    fetchCatalogue: async () => ({
      anthropic: { models: { 'claude-opus-5': { id: 'claude-opus-5', cost: { input: 5, output: 25 } } } },
    }),
  })
  await pricing.warm()
  assert.equal(pricing.rateFor('claude-opus-5-fast-preview'), null)
  assert.equal(pricing.rateFor('claude-opus-5-20260101')?.input, 5 / 1_000_000, 'its dated form still is')
})

test('of several dated forms, -latest wins, and then the newest date', async () => {
  const dir = scratch()
  const models = (entries: Record<string, number>) => ({
    anthropic: {
      models: Object.fromEntries(Object.entries(entries).map(([id, input]) => [id, { id, cost: { input, output: input } }])),
    },
  })
  const priced = async (entries: Record<string, number>) => {
    const pricing = new Pricing({
      cachePath: join(dir, `cache-${Object.keys(entries).length}.json`),
      overlayPath: join(dir, 'missing.json'),
      fetchCatalogue: async () => models(entries),
    })
    await pricing.warm()
    return pricing.rateFor('claude-opus-5')?.input
  }
  assert.equal(await priced({ 'claude-opus-5-20260601': 6, 'claude-opus-5-20260101': 5 }), 6 / 1_000_000)
  assert.equal(await priced({ 'claude-opus-5-20260101': 5, 'claude-opus-5-latest': 7, 'claude-opus-5-20260601': 6 }), 7 / 1_000_000)
})

test('a cursor tail that cannot be read resumes without context, and without failing', async () => {
  // Review: a cursor from before this change, or a corrupted one.
  const dir = scratch()
  const path = join(dir, 'rollout.jsonl')
  writeFileSync(
    path,
    `${JSON.stringify({ type: 'event_msg', timestamp: '2026-09-10T11:02:00Z', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 10, reasoning_output_tokens: 0 } } } })}\n`,
  )
  const target = { path, runtime: 'codex', kind: 'codex', size: 0, mtime: 0 } as unknown as Parameters<typeof scanCodexRollout>[0]
  const result = await scanCodexRollout(target, 0, ['not json'])
  assert.equal((result.rows[0] as { model: string }).model, 'unknown')
})

test('a Codex cursor from before the tail carried the context reads it once from what it had counted', async () => {
  // Round 2 of #153: an old cursor has an offset and an empty tail, and resumed reading 'unknown'.
  const dir = scratch()
  const path = join(dir, 'rollout.jsonl')
  const line = (record: object): string => `${JSON.stringify(record)}\n`
  const spent = (at: string): string =>
    line({
      type: 'event_msg',
      timestamp: at,
      payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 10, reasoning_output_tokens: 0 } } },
    })
  writeFileSync(
    path,
    line({ type: 'session_meta', timestamp: '2026-09-10T11:00:00Z', payload: { cwd: dir, model: 'gpt-5.5' } }) +
      spent('2026-09-10T11:01:00Z') +
      // A later turn on another model: the last word before the cursor is the one that holds.
      line({ type: 'turn_context', timestamp: '2026-09-10T11:02:00Z', payload: { cwd: dir, model: 'gpt-5.6' } }) +
      spent('2026-09-10T11:03:00Z'),
  )
  const target = { path, runtime: 'codex', kind: 'codex', size: 0, mtime: 0 } as unknown as Parameters<typeof scanCodexRollout>[0]
  const first = await scanCodexRollout(target, 0, [])
  appendFileSync(path, spent('2026-09-10T11:04:00Z'))
  const legacy = await scanCodexRollout(target, first.offset, [])

  const read = (row: unknown) => row as { model: string; project: string }
  assert.notEqual(read(first.rows[0]).project, '', 'the control: the first scan saw the project')
  assert.equal(legacy.rows.length, 1, 'only the appended event')
  assert.equal(read(legacy.rows[0]).model, 'gpt-5.6')
  assert.equal(read(legacy.rows[0]).project, read(first.rows[0]).project)
  // And from then on the cursor carries it.
  assert.deepEqual(JSON.parse(legacy.tail[0] ?? ''), { model: 'gpt-5.6', project: read(first.rows[0]).project, followsCompaction: false })
})

test('the newest dated form with no price gives way to the newest one that has one', async () => {
  // Round 2 of #153: the newest entry was taken whatever it carried, and one with no cost priced nothing.
  const dir = scratch()
  const pricing = new Pricing({
    cachePath: join(dir, 'cache.json'),
    overlayPath: join(dir, 'missing.json'),
    fetchCatalogue: async () => ({
      anthropic: {
        models: {
          'claude-opus-5-20260101': { id: 'claude-opus-5-20260101', cost: { input: 5, output: 25 } },
          'claude-opus-5-20260601': { id: 'claude-opus-5-20260601' },
        },
      },
    }),
  })
  await pricing.warm()
  assert.equal(pricing.rateFor('claude-opus-5')?.input, 5 / 1_000_000)
})

test('a date written with an @ is a date too, either way round', async () => {
  // Round 2 of #153: `DATED` takes `@20240620` as well as `-20240620`, and nothing pinned it.
  const dir = scratch()
  const pricing = new Pricing({
    cachePath: join(dir, 'cache.json'),
    overlayPath: join(dir, 'missing.json'),
    fetchCatalogue: async () => ({
      anthropic: {
        models: {
          'claude-sonnet-4@20250514': { id: 'claude-sonnet-4@20250514', cost: { input: 3, output: 15 } },
          'claude-opus-5': { id: 'claude-opus-5', cost: { input: 5, output: 25 } },
        },
      },
    }),
  })
  await pricing.warm()
  assert.equal(pricing.rateFor('claude-sonnet-4')?.input, 3 / 1_000_000, 'asked undated, catalogued dated')
  assert.equal(pricing.rateFor('claude-opus-5@20260101')?.input, 5 / 1_000_000, 'asked dated, catalogued undated')
})

test('an exact id with no price gives way to a dated form that has one (review of #153)', async () => {
  const dir = scratch()
  const pricing = new Pricing({
    cachePath: join(dir, 'cache.json'),
    overlayPath: join(dir, 'missing.json'),
    fetchCatalogue: async () => ({
      anthropic: {
        models: {
          'claude-opus-5': { id: 'claude-opus-5' },
          'claude-opus-5-20260101': { id: 'claude-opus-5-20260101', cost: { input: 5, output: 5 } },
        },
      },
    }),
  })
  await pricing.warm()
  assert.equal(pricing.rateFor('claude-opus-5')?.input, 5 / 1_000_000)
})

test('a dated id carries a real date: -99991301 is not one (review of #153)', async () => {
  const dir = scratch()
  const pricing = new Pricing({
    cachePath: join(dir, 'cache.json'),
    overlayPath: join(dir, 'missing.json'),
    fetchCatalogue: async () => ({
      anthropic: {
        models: {
          'claude-opus-5-99991301': { id: 'claude-opus-5-99991301', cost: { input: 9, output: 9 } },
          'claude-sonnet-5-20261231': { id: 'claude-sonnet-5-20261231', cost: { input: 3, output: 3 } },
        },
      },
    }),
  })
  await pricing.warm()
  assert.equal(pricing.rateFor('claude-opus-5'), null)
  assert.equal(pricing.rateFor('claude-sonnet-5')?.input, 3 / 1_000_000, 'the control: a real date is one')
})

test('a cursor tail that cannot be read, past the start of the file, reads the context from what it had counted (review of #153)', async () => {
  // The same path as an empty tail, which was pinned; the malformed one was pinned at offset 0 only.
  const dir = scratch()
  const path = join(dir, 'rollout.jsonl')
  const line = (record: object): string => `${JSON.stringify(record)}\n`
  const spent = (at: string): string =>
    line({
      type: 'event_msg',
      timestamp: at,
      payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 10, reasoning_output_tokens: 0 } } },
    })
  writeFileSync(path, line({ type: 'session_meta', timestamp: '2026-09-10T11:00:00Z', payload: { cwd: dir, model: 'gpt-5.5' } }) + spent('2026-09-10T11:01:00Z'))
  const target = { path, runtime: 'codex', kind: 'codex', size: 0, mtime: 0 } as unknown as Parameters<typeof scanCodexRollout>[0]
  const first = await scanCodexRollout(target, 0, [])
  appendFileSync(path, spent('2026-09-10T11:02:00Z'))
  const resumed = await scanCodexRollout(target, first.offset, ['not json'])
  assert.equal(resumed.rows.length, 1, 'only the appended event')
  assert.equal((resumed.rows[0] as { model: string }).model, 'gpt-5.5')
})

test('a dated id carries a date that exists, in either spelling (review of #238, round 1)', async () => {
  const dir = scratch()
  const pricing = new Pricing({
    cachePath: join(dir, 'cache.json'),
    overlayPath: join(dir, 'missing.json'),
    fetchCatalogue: async () => ({
      anthropic: {
        models: {
          'claude-opus-5-20260231': { id: 'claude-opus-5-20260231', cost: { input: 9, output: 9 } },
          'claude-opus-4-20250229': { id: 'claude-opus-4-20250229', cost: { input: 9, output: 9 } },
          'claude-sonnet-5-2024-11-20': { id: 'claude-sonnet-5-2024-11-20', cost: { input: 3, output: 3 } },
          'claude-haiku-5-20240229': { id: 'claude-haiku-5-20240229', cost: { input: 1, output: 1 } },
        },
      },
    }),
  })
  await pricing.warm()
  assert.equal(pricing.rateFor('claude-opus-5'), null, 'the thirty-first of February is no date')
  assert.equal(pricing.rateFor('claude-opus-4'), null, 'nor the twenty-ninth, in a year that has none')
  assert.equal(pricing.rateFor('claude-sonnet-5')?.input, 3 / 1_000_000, 'the hyphenated spelling is a date')
  assert.equal(pricing.rateFor('claude-haiku-5')?.input, 1 / 1_000_000, 'the control: a leap day is one')
})

/*
 * A folder of transcripts that cannot be opened is not an agent that did no work.
 *
 * The walk answered every folder it could not open with nothing, so a mode or
 * a bad mount stopped one agent's usage being counted with nothing said: the
 * scan finished, the numbers froze where they were, and nothing on screen or
 * in the log told them apart from a quiet week. These are the agents' own
 * folders, not the desk's, so one that is not there — an agent never run —
 * is nothing, and must stay silent. One that will not open is passed over
 * for the rest, and said.
 */

const quietLedger = (dir: string, corpora: { runtime: string; kind: 'codex' | 'claude'; root: string }[], logged: string[]) =>
  new Ledger({
    stateDir: dir,
    databasePath: join(dir, 'usage.sqlite'),
    corpora,
    pricing: new Pricing({
      cachePath: join(dir, 'cache.json'),
      overlayPath: join(dir, 'missing.json'),
      fetchCatalogue: async () => ({}),
    }),
    now: () => NOON,
    log: (message, details) => logged.push(`${message} ${JSON.stringify(details ?? {})}`),
  })

/*
 * Background diagnostic boundary inventory:
 *
 * - Ledger discovery warnings cover transcript-root walks plus missing and
 *   non-file database sources. They retain operation, corpus kind, a failure
 *   category and a cumulative count; never the source path or raw error.
 * - Ledger target-read warnings cover every scanner, including SQLite snapshot
 *   failures. They retain the same safe context and never the database error.
 * - Pricing refresh and overlay warnings share this log boundary. They retain
 *   their operation and a failure category, never cache/overlay paths or raw
 *   errors.
 * - The only ledger event sink is ScanProgress. Its terminal discovery error
 *   is fixed text, so usage/scanProgress cannot carry a source path or error.
 */
test('background ledger diagnostics retain safe scan context without corpus paths or database errors', async () => {
  const dir = scratch()
  const marker = 'agent-owned-corpus-DO-NOT-LOG'
  const transcriptRoot = join(dir, `${marker}-transcript-root`)
  writeFileSync(transcriptRoot, 'a file where a transcript root should be')
  const missingDatabase = join(dir, `${marker}-missing.db`)
  const nonFileDatabase = join(dir, `${marker}-database-directory`)
  mkdirSync(nonFileDatabase)
  const targetDatabase = join(dir, `${marker}-target.db`)
  const header = Buffer.alloc(20)
  header.write('SQLite format 3\0', 0, 'latin1')
  header[18] = 2
  header[19] = 2
  writeFileSync(targetDatabase, header)
  // A WAL path that is a directory makes the foreign database reader expose
  // its raw EISDIR copy error unless the Ledger log boundary removes it.
  mkdirSync(`${targetDatabase}-wal`)

  const logged: { message: string; details: Record<string, unknown> | undefined }[] = []
  const ledger = new Ledger({
    stateDir: dir,
    databasePath: join(dir, 'usage.sqlite'),
    corpora: [
      { runtime: 'transcript-root', kind: 'codex', root: transcriptRoot },
      { runtime: 'missing-database', kind: 'opencode', root: missingDatabase },
      { runtime: 'non-file-database', kind: 'cline', root: nonFileDatabase },
      { runtime: 'target-read', kind: 'opencode', root: targetDatabase },
    ],
    pricing: new Pricing({
      cachePath: join(dir, 'cache.json'),
      overlayPath: join(dir, 'missing-overlay.json'),
      fetchCatalogue: async () => ({}),
    }),
    log: (message, details) => logged.push({ message, details }),
  })
  try {
    await ledger.scan()
    const rendered = JSON.stringify(logged)
    assert.ok(!rendered.includes(marker), 'agent-owned corpus paths never enter a background diagnostic')
    assert.ok(!rendered.includes('EISDIR'), 'the raw SQLite snapshot error never enters a background diagnostic')
    assert.deepEqual(logged, [
      {
        message: 'a folder of transcripts could not be read, so the usage in it was not counted',
        details: { operation: 'corpus-discovery', kind: 'codex', failures: 1, failure: 'not-a-directory' },
      },
      {
        message: 'a folder of transcripts could not be read, so the usage in it was not counted',
        details: { operation: 'corpus-discovery', kind: 'opencode', failures: 2, failure: 'missing' },
      },
      {
        message: 'a folder of transcripts could not be read, so the usage in it was not counted',
        details: { operation: 'corpus-discovery', kind: 'cline', failures: 3, failure: 'not-a-file' },
      },
      {
        message: 'a transcript could not be read',
        details: { operation: 'transcript-read', kind: 'opencode', failures: 1, failure: 'read-failed' },
      },
    ])
  } finally {
    ledger.close()
  }
})

test('pricing diagnostics share the ledger privacy boundary', async () => {
  const dir = scratch()
  const marker = 'agent-owned-pricing-DO-NOT-LOG'
  const overlay = join(dir, `${marker}-overlay.json`)
  writeFileSync(overlay, '{ this is not JSON')
  const logged: { message: string; details: Record<string, unknown> | undefined }[] = []
  const pricing = new Pricing({
    cachePath: join(dir, `${marker}-cache.json`),
    overlayPath: overlay,
    fetchCatalogue: async () => { throw new Error(`${marker} raw catalogue database error`) },
    log: (message, details) => logged.push({ message, details }),
  })

  await pricing.warm()

  assert.ok(!JSON.stringify(logged).includes(marker), 'pricing paths and raw refresh errors never enter diagnostics')
  assert.deepEqual(logged, [
    { message: 'the price overlay could not be read', details: { operation: 'price-overlay-read', failure: 'read-failed' } },
    { message: 'the model price catalogue could not be refreshed', details: { operation: 'price-catalogue-refresh', failure: 'read-failed' } },
  ])
})

test('pricing diagnostics retain errno categories without raw error text', async () => {
  const dir = scratch()
  const marker = 'agent-owned-pricing-errno-must-not-log'
  const overlay = join(dir, 'overlay.json')
  writeFileSync(overlay, '{ intentionally malformed')
  const logged: { message: string; details: Record<string, unknown> | undefined }[] = []
  const parse = JSON.parse
  const denied = Object.assign(new Error(marker), { code: 'EACCES' })
  Object.defineProperty(JSON, 'parse', {
    configurable: true,
    value: ((raw: string) => {
      if (raw === '{ intentionally malformed') throw denied
      return parse(raw)
    }) as typeof JSON.parse,
  })
  try {
    const pricing = new Pricing({
      cachePath: join(dir, 'cache.json'),
      overlayPath: overlay,
      fetchCatalogue: async () => { throw Object.assign(new Error(marker), { code: 'EPERM' }) },
      log: (message, details) => logged.push({ message, details }),
    })
    await pricing.warm()
  } finally {
    Object.defineProperty(JSON, 'parse', { configurable: true, value: parse })
  }

  assert.ok(!JSON.stringify(logged).includes(marker), 'pricing diagnostics never retain the raw error')
  assert.deepEqual(logged, [
    { message: 'the price overlay could not be read', details: { operation: 'price-overlay-read', failure: 'access-denied' } },
    { message: 'the model price catalogue could not be refreshed', details: { operation: 'price-catalogue-refresh', failure: 'access-denied' } },
  ])
})

test('an unreadable price overlay is diagnosed without retaining its path or error text', async () => {
  const dir = scratch()
  const marker = 'agent-owned-pricing-overlay-must-not-log'
  const overlay = join(dir, `${marker}-overlay.json`)
  const logged: { message: string; details: Record<string, unknown> | undefined }[] = []
  const pricing = new Pricing({
    cachePath: join(dir, `${marker}-cache.json`),
    overlayPath: overlay,
    readText: async (path) => {
      if (path === overlay) throw Object.assign(new Error(marker), { code: 'EACCES' })
      throw Object.assign(new Error(marker), { code: 'ENOENT' })
    },
    fetchCatalogue: async () => ({}),
    log: (message, details) => logged.push({ message, details }),
  })
  await pricing.warm()

  assert.ok(!JSON.stringify(logged).includes(marker), 'the inaccessible overlay path never reaches diagnostics')
  assert.deepEqual(logged, [
    { message: 'the price overlay could not be read', details: { operation: 'price-overlay-read', failure: 'access-denied' } },
  ])
})

test('an agent’s folder that cannot be opened is said, and the other agents are still counted', async () => {
  const dir = scratch()
  const claude = join(dir, 'claude-projects')
  mkdirSync(claude)
  writeFileSync(join(claude, 'session.jsonl'), claudeLine('msg_1', { input_tokens: 10, output_tokens: 10 }))
  // A folder that points at itself: ELOOP for any user, root included.
  const codex = join(dir, 'codex-sessions')
  symlinkSync(codex, codex)
  const logged: string[] = []
  const ledger = quietLedger(
    dir,
    [
      { runtime: 'codex', kind: 'codex', root: codex },
      { runtime: 'claude-code', kind: 'claude', root: claude },
    ],
    logged,
  )
  await ledger.scan()
  assert.equal(ledger.progress.filesDone, 1, 'the agent whose folder opened was counted')
  assert.ok(
    logged.some((line) => line.includes('"kind":"codex"') && line.includes('"failure":"read-failed"') && !line.includes(codex)),
    'and the one whose folder did not is counted under a safe failure category',
  )
  ledger.close()
})

test('a folder inside an agent’s transcripts that cannot be opened is said, and the rest is counted', async (t) => {
  const dir = scratch()
  const root = join(dir, 'claude-projects')
  mkdirSync(join(root, 'open'), { recursive: true })
  mkdirSync(join(root, 'locked'), { recursive: true })
  writeFileSync(join(root, 'open', 'a.jsonl'), claudeLine('msg_1', { input_tokens: 10, output_tokens: 10 }))
  writeFileSync(join(root, 'locked', 'b.jsonl'), claudeLine('msg_2', { input_tokens: 10, output_tokens: 10 }))
  chmodSync(join(root, 'locked'), 0o000)
  try {
    let readable = true
    try {
      readdirSync(join(root, 'locked'))
    } catch {
      readable = false
    }
    // Modes do not apply to root, so there is no refusal here to observe.
    if (readable) return t.skip('this user can read a directory with mode 000')

    const logged: string[] = []
    const ledger = quietLedger(dir, [{ runtime: 'claude-code', kind: 'claude', root }], logged)
    await ledger.scan()
    assert.equal(ledger.progress.filesDone, 1, 'the folder that opened was counted')
    assert.ok(
      logged.some((line) => line.includes('"kind":"claude"') && line.includes('"failure":"access-denied"') && !line.includes(join(root, 'locked'))),
      'and the folder that did not is counted under a safe failure category',
    )
    ledger.close()
  } finally {
    chmodSync(join(root, 'locked'), 0o700)
  }
})

test('a file where an agent’s transcripts folder goes is said, not read as an agent never run', async () => {
  /* ENOENT is the one silence at a corpus root, because that folder is the
     agent's own and has to be a folder. A file at it, or at any folder above
     it, is a broken home rather than an idle agent: nothing can have been
     written there, and a view that shows nothing is the silent answer this
     walk exists to stop giving. (Review of #765.) */
  const dir = scratch()
  const claude = join(dir, 'claude-projects')
  mkdirSync(claude)
  writeFileSync(join(claude, 'session.jsonl'), claudeLine('msg_1', { input_tokens: 10, output_tokens: 10 }))
  const file = join(dir, 'sessions-is-a-file')
  writeFileSync(file, 'somebody touched this instead of making it\n')
  const home = join(dir, 'codex-home-is-a-file')
  writeFileSync(home, 'and this one\n')
  const under = join(home, 'sessions')
  const logged: string[] = []
  const ledger = quietLedger(
    dir,
    [
      { runtime: 'codex', kind: 'codex', root: file },
      { runtime: 'codex-work', kind: 'codex', root: under },
      { runtime: 'claude-code', kind: 'claude', root: claude },
    ],
    logged,
  )
  await ledger.scan()
  assert.equal(ledger.progress.filesDone, 1, 'the agent whose folder opened was still counted')
  for (const root of [file, under]) {
    assert.ok(
      logged.some((line) => line.includes('"kind":"codex"') && line.includes('"failure":"not-a-directory"') && !line.includes(root)),
      `${root} is counted without recording its path`,
    )
  }
  ledger.close()
})

test('an agent that has never been run has no folder, and that is not worth a line', async () => {
  // The control for the two above: this passes against the old catch-all too.
  const dir = scratch()
  const claude = join(dir, 'claude-projects')
  mkdirSync(claude)
  writeFileSync(join(claude, 'session.jsonl'), claudeLine('msg_1', { input_tokens: 10, output_tokens: 10 }))
  const logged: string[] = []
  const ledger = quietLedger(
    dir,
    [
      { runtime: 'codex', kind: 'codex', root: join(dir, 'never-made') },
      { runtime: 'claude-code', kind: 'claude', root: claude },
    ],
    logged,
  )
  await ledger.scan()
  assert.equal(ledger.progress.filesDone, 1)
  assert.deepEqual(logged, [])
  ledger.close()
})

test('inclusive 7 and 30 day queries agree with daily subsets and name covered days', () => {
  const dir = scratch(), databasePath = join(dir, 'usage.sqlite')
  const now = new Date(2026, 9, 11, 0, 15).getTime()
  const store = new LedgerStore(databasePath)
  for (let i = 0; i < 90; i++) {
    if (i % 5 === 1) continue
    const day = new Date(2026, 9, 11 - i).getTime(), file = `/fixture/day-${i}`
    store.commit({ path: file, size: 1, mtime: 1, offset: 1, tail: [] }, [{ file, day, runtime: 'fixture', model: 'unpriced', project: '', input: 1, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, requests: 1, ...(i % 4 === 0 ? {} : { vendorCost: i / 100 }) }], 1, true)
  }
  store.close()
  const ledger = new Ledger({ stateDir: dir, databasePath, corpora: [], now: () => now })
  try {
    const wide = ledger.query({ days: 90, groupBy: 'runtime' })
    for (const days of [7, 30]) {
      const selected = ledger.query({ days, groupBy: 'runtime' })
      const from = new Date(2026, 9, 12 - days).getTime()
      assert.ok(Math.abs((selected.totalCost ?? 0) - wide.daily.filter(row => row.day >= from).reduce((sum, row) => sum + row.cost, 0)) < 1e-8)
      assert.deepEqual((selected.coverage as typeof selected.coverage & {coveredDays?: readonly number[]}).coveredDays, [...new Set(selected.daily.map(row => row.day))])
      assert.ok(selected.coverage.unpriced > 0)
    }
  } finally { ledger.close() }
})

test('a ledger keeps daily tokens whose records carry no time of day beside its hourly subset', () => {
  const store = new LedgerStore(':memory:')
  const day = new Date(2026, 9, 11).getTime()
  try {
    for (const [file, tokens, timed] of [['/fixture/timed', 100, true], ['/fixture/day-only', 200, false]] as const) {
      store.commit({ path: file, size: 1, mtime: 1, offset: 1, tail: [] }, [{ file, day, runtime: 'hour-fixture', model: 'fixture', project: '/work/storefront',
        input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, requests: 1 }], day, true,
      timed ? [{ file, day, runtime: 'hour-fixture', hour: 10, requests: 1, tokens }] : [])
    }
    assert.equal(store.since(day).reduce((sum, row) => sum + row.input + row.output + row.cacheRead + row.cacheWrite, 0), 300)
    assert.equal(store.hourly(day, day + 86_400_000).reduce((sum, row) => sum + row.tokens, 0), 100)
  } finally { store.close() }
})

/** Every record a file holds, read a few bytes at a time, and where the read stopped. */
const readSplit = async (text: string | Buffer, chunkBytes: number) => {
  const path = join(scratch(), 'split.jsonl')
  writeFileSync(path, text)
  const records: unknown[] = []
  const { offset } = await readLines(path, 0, (record) => { records.push(record) }, undefined, undefined, chunkBytes)
  return { records, offset, size: statSync(path).size }
}

test('a character of several bytes split between two reads is read whole', async () => {
  // "é" is two bytes and the emoji four; three-byte reads cut through both.
  const { records, offset, size } = await readSplit('{"t":"héllo 🙂"}\n{"t":"ok"}\n', 3)
  assert.deepEqual(records, [{ t: 'héllo 🙂' }, { t: 'ok' }])
  assert.equal(offset, size)
})

test('CRLF lines are read as lines, their bytes all counted', async () => {
  const { records, offset, size } = await readSplit('{"a":1}\r\n{"a":2}\r\n', 4)
  assert.deepEqual(records, [{ a: 1 }, { a: 2 }])
  assert.equal(offset, size)
})

test('a final record with no newline, spread over several reads, is taken', async () => {
  const { records, offset, size } = await readSplit('{"a":1}\n{"a":2,"b":"xxxxxxxxxxxxxxxx"}', 4)
  assert.deepEqual(records, [{ a: 1 }, { a: 2, b: 'xxxxxxxxxxxxxxxx' }])
  assert.equal(offset, size)
})

test('a long line that starts in the leftover of an earlier read is joined whole', async () => {
  // The first read ends `{"a":1}\n{"`: what follows waits through many
  // newline-free reads before its end arrives.
  const long = 'x'.repeat(100)
  const { records, offset, size } = await readSplit(`{"a":1}\n{"b":"${long}"}\n{"c":3}\n`, 10)
  assert.deepEqual(records, [{ a: 1 }, { b: long }, { c: 3 }])
  assert.equal(offset, size)
})

test('a pasted image of megabytes is read whole, beside the turns around it', async () => {
  const dir = scratch()
  const path = join(dir, 'pasted-image.jsonl')
  const image = `${JSON.stringify({ type: 'user', timestamp: new Date(NOON).toISOString(), message: { content: [{ type: 'image', source: { data: 'A'.repeat(4 * 1024 * 1024) } }] } })}\n`
  writeFileSync(path, claudeLine('before', { input_tokens: 10, output_tokens: 2 }) + image + claudeLine('after', { input_tokens: 5, output_tokens: 1 }))
  const size = statSync(path).size
  const result = await scanClaudeTranscript({ runtime: 'c', kind: 'claude', path, size, mtime: 0 }, 0, [])
  assert.equal(result.offset, size)
  assert.equal(result.rows.reduce((sum, row) => sum + row.input + row.output, 0), 18)
})

test('a first scan reads the newest transcripts first, so recent days are counted before old ones', async () => {
  const dir = scratch()
  const root = join(dir, 'projects', 'p')
  mkdirSync(root, { recursive: true })
  const now = new Date(2026, 8, 22, 12).getTime()
  const old = new Date(now - 200 * DAY_MS)
  const line = (id: string, at: Date) => `${JSON.stringify({ type: 'assistant', timestamp: at.toISOString(), cwd: '/tmp/project', message: { id, model: 'm', usage: { input_tokens: 10, output_tokens: 2 } } })}\n`
  // Twenty old sessions that list first, and today's, which lists last.
  for (let index = 0; index < 20; index++) {
    const path = join(root, `a${String(index).padStart(2, '0')}.jsonl`)
    writeFileSync(path, line(`old-${index}`, old))
    utimesSync(path, old, old)
  }
  writeFileSync(join(root, 'z.jsonl'), line('today', new Date(2026, 8, 22, 9)))
  let todayAtFirstReport: number | null | undefined
  const ledger: Ledger = new Ledger({ stateDir: dir, databasePath: join(dir, 'usage.sqlite'), corpora: [{ runtime: 'claude-code', kind: 'claude', root: join(dir, 'projects') }], now: () => now,
    onProgress: ({ running, filesDone }) => {
      if (running && filesDone > 0 && todayAtFirstReport === undefined) todayAtFirstReport = ledger.query({ days: 1, groupBy: 'runtime' }).totalTokens
    } })
  try {
    await ledger.scan()
    assert.equal(todayAtFirstReport, 12, 'today was counted before the history behind it')
  } finally { ledger.close() }
})

test('a scan reports each of its first files, so the count moves off 0 at once', async () => {
  const dir = scratch()
  const root = join(dir, 'projects', 'p')
  mkdirSync(root, { recursive: true })
  const now = new Date(2026, 8, 22, 12).getTime()
  const line = (id: string) => `${JSON.stringify({ type: 'assistant', timestamp: new Date(2026, 8, 22, 9).toISOString(), cwd: '/tmp/project', message: { id, model: 'm', usage: { input_tokens: 10, output_tokens: 2 } } })}\n`
  for (let index = 0; index < 25; index++) writeFileSync(join(root, `s${String(index).padStart(2, '0')}.jsonl`), line(`m-${index}`))
  const reported: number[] = []
  const ledger: Ledger = new Ledger({ stateDir: dir, databasePath: join(dir, 'usage.sqlite'), corpora: [{ runtime: 'claude-code', kind: 'claude', root: join(dir, 'projects') }], now: () => now,
    onProgress: ({ running, filesDone }) => { if (running) reported.push(filesDone) } })
  try {
    await ledger.scan()
    assert.deepEqual([...new Set(reported)].slice(0, 21), Array.from({ length: 21 }, (_, n) => n), 'the opening 0, then every one of the first twenty files')
    assert.equal(reported.at(-1), 25, 'and the last')
  } finally { ledger.close() }
})

test('a first scan says a window is whole once it has read back past the window’s start', async () => {
  const dir = scratch()
  const root = join(dir, 'projects', 'p')
  mkdirSync(root, { recursive: true })
  const now = new Date(2026, 8, 22, 12).getTime()
  const old = new Date(now - 200 * DAY_MS)
  const line = (id: string, at: Date) => `${JSON.stringify({ type: 'assistant', timestamp: at.toISOString(), cwd: '/tmp/project', message: { id, model: 'm', usage: { input_tokens: 10, output_tokens: 2 } } })}\n`
  for (let index = 0; index < 30; index++) {
    const path = join(root, `a${String(index).padStart(2, '0')}.jsonl`)
    writeFileSync(path, line(`old-${index}`, old))
    utimesSync(path, old, old)
  }
  writeFileSync(join(root, 'z.jsonl'), line('today', new Date(2026, 8, 22, 9)))
  let firstReport: { readonly month: boolean; readonly year: boolean; readonly monthTokens: number | null } | undefined
  const ledger: Ledger = new Ledger({ stateDir: dir, databasePath: join(dir, 'usage.sqlite'), corpora: [{ runtime: 'claude-code', kind: 'claude', root: join(dir, 'projects') }], now: () => now,
    onProgress: ({ running, filesDone }) => {
      if (!running || filesDone === 0 || firstReport !== undefined) return
      const month = ledger.query({ days: 30, groupBy: 'runtime' })
      const year = ledger.query({ days: 365, groupBy: 'runtime' })
      firstReport = { month: month.windowRead === true, year: year.windowRead === true, monthTokens: month.totalTokens }
    } })
  try {
    await ledger.scan()
    assert.deepEqual(firstReport, { month: true, year: false, monthTokens: 12 }, 'the last thirty days are whole while last year is still being read')
    assert.equal(ledger.query({ days: 30, groupBy: 'runtime' }).windowRead, undefined, 'a finished scan says so with scannedAt instead')
  } finally { ledger.close() }
})

test('a window holding a transcript the scan could not read is never said to be whole', async (t) => {
  if (process.getuid?.() === 0) return t.skip('root reads an unreadable file')
  const dir = scratch()
  const root = join(dir, 'projects', 'p')
  mkdirSync(root, { recursive: true })
  const now = new Date(2026, 8, 22, 12).getTime()
  const old = new Date(now - 200 * DAY_MS)
  const line = (id: string, at: Date) => `${JSON.stringify({ type: 'assistant', timestamp: at.toISOString(), cwd: '/tmp/project', message: { id, model: 'm', usage: { input_tokens: 10, output_tokens: 2 } } })}\n`
  for (let index = 0; index < 30; index++) {
    const path = join(root, `a${String(index).padStart(2, '0')}.jsonl`)
    writeFileSync(path, line(`old-${index}`, old))
    utimesSync(path, old, old)
  }
  writeFileSync(join(root, 'z.jsonl'), line('today', new Date(2026, 8, 22, 9)))
  const unread = join(root, 'y.jsonl')
  const yesterday = new Date(now - DAY_MS)
  writeFileSync(unread, line('yesterday', yesterday))
  utimesSync(unread, yesterday, yesterday)
  chmodSync(unread, 0o000)
  const whole: boolean[] = []
  const ledger: Ledger = new Ledger({ stateDir: dir, databasePath: join(dir, 'usage.sqlite'), corpora: [{ runtime: 'claude-code', kind: 'claude', root: join(dir, 'projects') }], now: () => now,
    onProgress: ({ running, filesDone }) => {
      if (running && filesDone > 0) whole.push(ledger.query({ days: 30, groupBy: 'runtime' }).windowRead === true)
    } })
  try {
    await ledger.scan()
    assert.ok(whole.length > 0)
    assert.deepEqual(whole.filter(Boolean), [], 'yesterday could not be read, so the last thirty days are never final')
  } finally {
    chmodSync(unread, 0o644)
    ledger.close()
  }
})

const claudeLineAt = (id: string, at: number): string =>
  `${JSON.stringify({ type: 'assistant', timestamp: new Date(at).toISOString(), cwd: '/tmp/project', message: { id, model: 'claude-opus-5', usage: { input_tokens: 10, output_tokens: 10 } } })}\n`

test('a complete scan records the days it read through, so a scanned empty day is told from an unscanned one (#1580)', async () => {
  const dir = scratch()
  const claude = join(dir, 'claude-projects')
  mkdirSync(claude)
  // Usage four days ago and two days ago; nothing three days ago, which the scan still read through.
  writeFileSync(join(claude, 'session.jsonl'), claudeLineAt('msg_1', NOON - 4 * DAY_MS) + claudeLineAt('msg_2', NOON - 2 * DAY_MS))
  const logged: string[] = []
  const ledger = quietLedger(dir, [{ runtime: 'claude-code', kind: 'claude', root: claude }], logged)
  try {
    await ledger.scan()
    const report = ledger.query({ days: 30, groupBy: 'runtime' })
    const rowDays = new Set(report.daily.map(row => row.day))
    const scanned = new Set(report.coverage.scannedDays)
    const dayOf = (back: number) => { const at = new Date(NOON - back * DAY_MS); return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() }
    assert.ok(rowDays.has(dayOf(4)) && rowDays.has(dayOf(2)))
    assert.equal(rowDays.has(dayOf(3)), false)
    assert.ok(scanned.has(dayOf(3)), 'the empty day between two days with usage was scanned')
    assert.ok(scanned.has(dayOf(0)) && scanned.has(dayOf(7)), 'a scan vouches for the last week')
    assert.equal(scanned.has(dayOf(8)), false, 'and no further back: older transcripts may already be gone')
    assert.deepEqual(new Set(ledger.spendFor('claude-code' as never, 30)?.coverage?.scannedDays), scanned)
  } finally { ledger.close() }
})

test('a runtime with a source that files whole sessions on one day records no scanned days (#1580)', async () => {
  const dir = scratch()
  const claude = join(dir, 'claude-projects')
  mkdirSync(claude)
  writeFileSync(join(claude, 'session.jsonl'), claudeLineAt('msg_1', NOON - DAY_MS))
  const ledger = new Ledger({
    stateDir: dir,
    databasePath: join(dir, 'usage.sqlite'),
    corpora: [
      { runtime: 'claude-code', kind: 'claude', root: claude },
      // A session-total source puts a multi-day session on its last day, so an empty day there proves nothing.
      { runtime: 'claude-code', kind: 'opencode', root: join(dir, 'opencode.db') },
    ],
    pricing: new Pricing({ cachePath: join(dir, 'cache.json'), overlayPath: join(dir, 'missing.json'), fetchCatalogue: async () => ({}) }),
    now: () => NOON,
    log: () => undefined,
  })
  try {
    await ledger.scan()
    assert.deepEqual(ledger.query({ days: 30, groupBy: 'runtime' }).coverage.scannedDays, [])
  } finally { ledger.close() }
})

test('a configured runtime with no scanned dates keeps every rowless day unknown in the overall report (#1580)', () => {
  const dir = scratch(), databasePath = join(dir, 'usage.sqlite')
  const now = new Date(2026, 9, 11, 12).getTime()
  const today = new Date(2026, 9, 11).getTime(), yesterday = new Date(2026, 9, 10).getTime()
  const store = new LedgerStore(databasePath)
  store.markScanned('alpha', [yesterday, today])
  store.close()
  const corpora = [{ runtime: 'alpha', kind: 'claude' as const, root: join(dir, 'a') }, { runtime: 'beta', kind: 'codex' as const, root: join(dir, 'b') }]
  const both = new Ledger({ stateDir: dir, databasePath, corpora, now: () => now })
  try {
    // beta could not be read, so it has neither rows nor scanned dates: it must not drop out of the question.
    assert.deepEqual(both.query({ days: 7, groupBy: 'runtime' }).coverage.scannedDays, [])
  } finally { both.close() }
  const alone = new Ledger({ stateDir: dir, databasePath, corpora: corpora.slice(0, 1), now: () => now })
  try {
    assert.deepEqual(alone.query({ days: 7, groupBy: 'runtime' }).coverage.scannedDays, [yesterday, today])
  } finally { alone.close() }
})

test('a remote source counts toward the overall scanned days only once it has synced (#1580)', async () => {
  const dir = scratch()
  const claude = join(dir, 'claude-projects')
  mkdirSync(claude)
  writeFileSync(join(claude, 'session.jsonl'), claudeLineAt('msg_1', NOON - DAY_MS))
  const dayOf = (back: number) => { const at = new Date(NOON - back * DAY_MS); return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() }
  let signedIn = false
  const ledger = new Ledger({
    stateDir: dir, databasePath: join(dir, 'usage.sqlite'), now: () => NOON,
    corpora: [{ runtime: 'claude-code', kind: 'claude', root: claude }],
    remoteSources: [{ runtime: 'cursor', syncEveryScan: true, resolveFile: async () => signedIn ? 'remote:cursor' : null, sync: async () => ({ rows: [] }) }],
    pricing: new Pricing({ cachePath: join(dir, 'cache.json'), overlayPath: join(dir, 'missing.json'), fetchCatalogue: async () => ({}) }),
  })
  try {
    await ledger.scan()
    assert.deepEqual(ledger.query({ days: 7, groupBy: 'runtime' }).coverage.scannedDays, [], 'a signed-out remote source has not answered for any day')
    signedIn = true
    await ledger.scan()
    assert.ok(new Set(ledger.query({ days: 7, groupBy: 'runtime' }).coverage.scannedDays).has(dayOf(3)))
  } finally { ledger.close() }
})

test('a runtime with two remote sources is vouched for only where both answered (#1580)', async () => {
  const dir = scratch()
  const dayOf = (back: number) => { const at = new Date(NOON - back * DAY_MS); return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() }
  let apiSignedIn = false
  const ledger = new Ledger({
    stateDir: dir, databasePath: join(dir, 'usage.sqlite'), now: () => NOON,
    corpora: [],
    remoteSources: [
      { runtime: 'cursor', syncEveryScan: true, resolveFile: async () => apiSignedIn ? 'remote:cursor-api' : null, sync: async () => ({ rows: [] }) },
      { runtime: 'cursor', syncEveryScan: true, resolveFile: async () => 'remote:cursor-turns', sync: async () => ({ rows: [] }) },
    ],
    pricing: new Pricing({ cachePath: join(dir, 'cache.json'), overlayPath: join(dir, 'missing.json'), fetchCatalogue: async () => ({}) }),
  })
  try {
    await ledger.scan()
    assert.deepEqual(ledger.query({ days: 7, groupBy: 'runtime' }).coverage.scannedDays, [], 'the desk transcripts alone do not vouch for the account-wide usage source')
    apiSignedIn = true
    await ledger.scan()
    assert.ok(new Set(ledger.query({ days: 7, groupBy: 'runtime' }).coverage.scannedDays).has(dayOf(3)))
  } finally { ledger.close() }
})

test('a source that counts only desk turns never vouches for a day, and does not hold the others back (#1580)', async () => {
  const dir = scratch()
  const claude = join(dir, 'claude-projects')
  mkdirSync(claude)
  writeFileSync(join(claude, 'session.jsonl'), claudeLineAt('msg_1', NOON - DAY_MS))
  const dayOf = (back: number) => { const at = new Date(NOON - back * DAY_MS); return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() }
  const turns = { runtime: 'copilot', syncEveryScan: true, accounting: false as const, resolveFile: async () => 'desk-transcript:copilot', sync: async () => ({ rows: [] }) }
  const pricing = () => new Pricing({ cachePath: join(dir, 'cache.json'), overlayPath: join(dir, 'missing.json'), fetchCatalogue: async () => ({}) })
  const alone = new Ledger({ stateDir: dir, databasePath: join(dir, 'alone.sqlite'), now: () => NOON, corpora: [], remoteSources: [turns], pricing: pricing() })
  try {
    await alone.scan()
    assert.deepEqual(alone.query({ days: 7, groupBy: 'runtime' }).coverage.scannedDays, [], 'turn counts are not a reading of tokens or cost')
  } finally { alone.close() }
  const beside = new Ledger({
    stateDir: dir, databasePath: join(dir, 'beside.sqlite'), now: () => NOON,
    corpora: [{ runtime: 'claude-code', kind: 'claude', root: claude }], remoteSources: [turns], pricing: pricing(),
  })
  try {
    await beside.scan()
    assert.ok(new Set(beside.query({ days: 7, groupBy: 'runtime' }).coverage.scannedDays).has(dayOf(3)), 'a turns-only runtime has no say in the overall days')
  } finally { beside.close() }
})

test('a corpus walk cut short at its file limit says so (#1580)', async () => {
  const dir = scratch()
  for (const name of ['a.jsonl', 'b.jsonl', 'c.jsonl']) writeFileSync(join(dir, name), '')
  const cut: string[] = []
  const corpus = { runtime: 'claude-code', kind: 'claude' as const, root: dir }
  await listTargets([corpus], { limit: 2, truncated: one => cut.push(one.runtime) })
  assert.deepEqual(cut, ['claude-code'])
  cut.length = 0
  await listTargets([corpus], { limit: 10, truncated: one => cut.push(one.runtime) })
  assert.deepEqual(cut, [])
})

test('a transcript the walk lists but cannot stat is reported unreadable, a vanished one is not (#1580)', async t => {
  const dir = scratch()
  for (const name of ['denied.jsonl', 'gone.jsonl', 'fine.jsonl']) writeFileSync(join(dir, name), '')
  const realStat = nodeFsPromises.stat
  t.mock.method(nodeFsPromises, 'stat', (async (path: string, ...rest: unknown[]) => {
    const fail = (code: string) => Object.assign(new Error(code), { code })
    if (String(path).endsWith('denied.jsonl')) throw fail('EACCES')
    if (String(path).endsWith('gone.jsonl')) throw fail('ENOENT')
    return (realStat as (...args: unknown[]) => unknown)(path, ...rest)
  }) as typeof nodeFsPromises.stat)
  const unread: string[] = []
  const targets = await listTargets([{ runtime: 'claude-code', kind: 'claude', root: dir }], { unreadable: path => unread.push(path) })
  assert.deepEqual(unread.map(path => path.slice(dir.length + 1)), ['denied.jsonl'])
  assert.deepEqual(targets.map(target => target.path.slice(dir.length + 1)), ['fine.jsonl'])
})
