import assert from 'node:assert/strict'
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import { tempDir } from './scratch.js'

import { runtimeId, sessionId, type AgentRuntime, type UsageReport } from '@harnessdesk/protocol'

import { DeskTranscriptTurnsSource, type DeskTranscriptExport } from '../src/ledger/desk-turns.js'
import { Ledger } from '../src/ledger/index.js'
import { Pricing } from '../src/ledger/pricing.js'
import { scanClaudeTranscript, scanCodexRollout, scanGeminiChat, scanQwenTranscript } from '../src/ledger/scan.js'
import { LedgerStore } from '../src/ledger/store.js'
import { TranscriptStore } from '../src/transcripts.js'
import { UsageService } from '../src/usage/service.js'
import type { MeterReading, UsageMeter } from '../src/usage/meter.js'

/**
 * Turns: one person-or-agent prompt answered by the agent, never an API
 * request or a tool call — "Turns", `docs/usage-dashboard.md`. Each scanner's
 * own boundary, the migration that adds the column to an existing ledger,
 * and the aggregation rule that withholds a mixed group's total rather than
 * reading it as a real, if partial, count.
 */

const scratch = (): string => tempDir('hd-ledger-turns-')
const NOON = Date.parse('2026-09-26T12:00:00Z')
const at = new Date(NOON).toISOString()
const line = (record: unknown): string => `${JSON.stringify(record)}\n`

const pricingIn = async (dir: string): Promise<Pricing> => {
  const pricing = new Pricing({
    cachePath: join(dir, 'cache.json'),
    overlayPath: join(dir, 'overlay.json'),
    fetchCatalogue: async () => ({}),
  })
  await pricing.warm()
  return pricing
}

// ---------------------------------------------------------------- Codex

test('a Codex rollout counts one turn per turn_context, never per token_count', async () => {
  const dir = scratch()
  const path = join(dir, 'rollout.jsonl')
  const codexLine = (type: string, payload: Record<string, unknown>): string =>
    line({ timestamp: at, type, payload })
  writeFileSync(
    path,
    codexLine('session_meta', { cwd: '/tmp/project' }) +
      codexLine('turn_context', { model: 'gpt-5.6-sol', cwd: '/tmp/project' }) +
      codexLine('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 100, output_tokens: 10 } } }) +
      codexLine('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 50, output_tokens: 5 } } }) +
      codexLine('turn_context', { model: 'gpt-5.6-sol', cwd: '/tmp/project' }) +
      codexLine('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 20, output_tokens: 2 } } }),
  )
  const result = await scanCodexRollout({ runtime: 'codex', kind: 'codex', path, size: 0, mtime: 0 }, 0)
  assert.equal(result.rows.length, 1, 'one day, one model, one project')
  assert.equal(result.rows[0]?.turns, 2, 'two turn_context events, three token_count events')
})

test('a Codex turn_context right after compacted is not a new turn', async () => {
  const dir = scratch()
  const path = join(dir, 'rollout.jsonl')
  const codexLine = (type: string, payload: Record<string, unknown>): string =>
    line({ timestamp: at, type, payload })
  writeFileSync(
    path,
    codexLine('session_meta', { cwd: '/tmp/project' }) +
      codexLine('turn_context', { model: 'gpt-5.6-sol', cwd: '/tmp/project' }) +
      codexLine('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 100, output_tokens: 10 } } }) +
      // A manual or automatic /compact: not a new turn once it resolves.
      codexLine('compacted', {}) +
      codexLine('turn_context', { model: 'gpt-5.6-sol', cwd: '/tmp/project' }) +
      codexLine('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 5, output_tokens: 1 } } }) +
      // The next real prompt after the compaction still counts.
      codexLine('turn_context', { model: 'gpt-5.6-sol', cwd: '/tmp/project' }) +
      codexLine('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 20, output_tokens: 2 } } }),
  )
  const result = await scanCodexRollout({ runtime: 'codex', kind: 'codex', path, size: 0, mtime: 0 }, 0)
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0]?.turns, 2, 'the first turn and the one after compaction; the compaction\'s own turn_context does not add a third')
})

test('a Codex scan resuming right after a compacted record still withholds the next turn_TurnStart', async () => {
  const dir = scratch()
  const path = join(dir, 'rollout.jsonl')
  const codexLine = (type: string, payload: Record<string, unknown>): string =>
    line({ timestamp: at, type, payload })
  const head = codexLine('session_meta', { cwd: '/tmp/project' }) +
    codexLine('turn_context', { model: 'gpt-5.6-sol', cwd: '/tmp/project' }) +
    codexLine('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 100, output_tokens: 10 } } }) +
    codexLine('compacted', {})
  const tail = codexLine('turn_context', { model: 'gpt-5.6-sol', cwd: '/tmp/project' }) +
    codexLine('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 5, output_tokens: 1 } } })
  writeFileSync(path, head + tail)
  // A scan that starts fresh at the byte right after `compacted` — as a
  // resumed incremental scan would — must still know it just followed one.
  const result = await scanCodexRollout({ runtime: 'codex', kind: 'codex', path, size: 0, mtime: 0 }, Buffer.byteLength(head))
  assert.equal(result.rows.reduce((sum, row) => sum + (row.turns ?? 0), 0), 0, 'the compaction\'s own turn_context is still not a new turn, even read from a cold resume')
})

// ---------------------------------------------------------------- Claude

test('a Claude transcript counts a real user message, never a tool result fed back to the model', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const userTurn = (content: unknown): string =>
    line({ type: 'user', timestamp: at, cwd: '/tmp/project', message: { role: 'user', content } })
  const reply = (id: string): string =>
    line({
      type: 'assistant',
      timestamp: at,
      cwd: '/tmp/project',
      message: { id, model: 'claude-opus-5', usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
    })
  writeFileSync(
    path,
    userTurn('hello, please read this file') +
      reply('m1') +
      // A tool call's result rides back as a user-role message too — never a turn.
      userTurn([{ type: 'tool_result', content: 'file contents' }]) +
      reply('m2') +
      // A content array with real text beside a tool result is still a turn.
      userTurn([{ type: 'tool_result', content: 'ok' }, { type: 'text', text: 'thanks, now do the next part' }]) +
      reply('m3'),
  )
  const result = await scanClaudeTranscript({ runtime: 'claude-code', kind: 'claude', path, size: 0, mtime: 0 }, 0, [])
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0]?.turns, 2, 'the plain message and the mixed one; the pure tool result does not count')
  assert.equal(result.rows[0]?.requests, 3, 'turns never inflate the request count')
})

test('a Claude transcript rejects sidechain, meta, compacted-summary, interrupted and plumbing lines', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const reply = (id: string): string =>
    line({
      type: 'assistant',
      timestamp: at,
      cwd: '/tmp/project',
      message: { id, model: 'claude-opus-5', usage: { input_tokens: 1, output_tokens: 1 } },
    })
  const plainUserLine = (extra: Record<string, unknown>): string =>
    line({ type: 'user', timestamp: at, cwd: '/tmp/project', message: { role: 'user', content: 'not a real prompt' }, ...extra })
  writeFileSync(
    path,
    // A subagent's own line, wherever it is written — never the person's turn.
    plainUserLine({ isSidechain: true }) + reply('m1') +
      // Hook context, a caveat, or a slash command's own expansion.
      plainUserLine({ isMeta: true }) + reply('m2') +
      // The session's own note that it continued from a compaction.
      plainUserLine({ isCompactSummary: true }) + reply('m3') +
      // Claude Code's own marker for a turn nobody finished.
      line({ type: 'user', timestamp: at, cwd: '/tmp/project', message: { role: 'user', content: '[Request interrupted by user]' } }) + reply('m4') +
      // A local command's own echo, and a background task's report.
      line({ type: 'user', timestamp: at, cwd: '/tmp/project', message: { role: 'user', content: '<local-command-stdout>ok</local-command-stdout>' } }) + reply('m5') +
      line({ type: 'user', timestamp: at, cwd: '/tmp/project', message: { role: 'user', content: '<task-notification><summary>done</summary></task-notification>' } }) + reply('m6'),
  )
  const result = await scanClaudeTranscript({ runtime: 'claude-code', kind: 'claude', path, size: 0, mtime: 0 }, 0, [])
  assert.equal(result.rows.reduce((sum, row) => sum + (row.turns ?? 0), 0), 0, 'none of these lines is a person\'s or an agent\'s own prompt')
  assert.equal(result.rows.reduce((sum, row) => sum + row.requests, 0), 6, 'the replies themselves still count as calls')
})

test('a Claude subagent transcript (subagents/*.jsonl) never counts a turn, but its tokens still count', async () => {
  const dir = scratch()
  const subagentsDir = join(dir, 'subagents')
  mkdirSync(subagentsDir, { recursive: true })
  const path = join(subagentsDir, 'agent-1.jsonl')
  writeFileSync(
    path,
    line({ type: 'user', timestamp: at, cwd: '/tmp/project', isSidechain: true, message: { role: 'user', content: 'do the sub-task' } }) +
      line({
        type: 'assistant', timestamp: at, cwd: '/tmp/project', isSidechain: true,
        message: { id: 's1', model: 'claude-opus-5', usage: { input_tokens: 10, output_tokens: 5 } },
      }),
  )
  const result = await scanClaudeTranscript({ runtime: 'claude-code', kind: 'claude', path, size: 0, mtime: 0 }, 0, [])
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0]?.turns ?? 0, 0, "a subagent's own exchange is never the person's turn")
  assert.equal(result.rows[0]?.input, 10, 'its tokens are still counted')
})

test('a Claude local command merges into the next real prompt instead of counting on its own', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const reply = (id: string): string =>
    line({ type: 'assistant', timestamp: at, cwd: '/p', message: { id, model: 'model-a', usage: { input_tokens: 1, output_tokens: 1 } } })
  writeFileSync(
    path,
    // A local command's own line, with no plumbing marker in it (its own
    // shape is opaque to the predicate), immediately followed by the
    // person's real next prompt — no model call between them.
    line({ type: 'user', timestamp: at, cwd: '/p', message: { role: 'user', content: '/model' } }) +
      line({ type: 'user', timestamp: at, cwd: '/p', message: { role: 'user', content: 'now actually do the task' } }) +
      reply('m1'),
  )
  const result = await scanClaudeTranscript({ runtime: 'claude-code', kind: 'claude', path, size: 0, mtime: 0 }, 0, [])
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0]?.turns, 1, 'the two consecutive candidates collapse into the one turn the model actually answered')
})

test("a Claude turn is filed under the reply that actually answers it, not the one before it", async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const userTurn = (): string => line({ type: 'user', timestamp: at, cwd: '/p', message: { role: 'user', content: 'go' } })
  const reply = (id: string, model: string): string =>
    line({ type: 'assistant', timestamp: at, cwd: '/p', message: { id, model, usage: { input_tokens: 1, output_tokens: 1 } } })
  // The very first line is a turn, before any model has ever answered.
  writeFileSync(path, userTurn() + reply('m1', 'model-a'))
  const result = await scanClaudeTranscript({ runtime: 'claude-code', kind: 'claude', path, size: 0, mtime: 0 }, 0, [])
  const row = result.rows.find((r) => (r.turns ?? 0) > 0)
  assert.equal(row?.model, 'model-a', 'the turn is filed under the model that answers it, never "unknown"')
})

test('a Claude turn whose reply arrives in the next scan keeps waiting for its model', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const userTurn = line({ type: 'user', timestamp: at, cwd: '/p', message: { role: 'user', content: 'go' } })
  const reply = line({ type: 'assistant', timestamp: at, cwd: '/p', message: { id: 'm1', model: 'model-a', usage: { input_tokens: 1, output_tokens: 1 } } })
  writeFileSync(path, userTurn)
  const first = await scanClaudeTranscript({ runtime: 'claude-code', kind: 'claude', path, size: 0, mtime: 0 }, 0, [])
  assert.equal(first.rows.reduce((sum, row) => sum + (row.turns ?? 0), 0), 0, 'an unanswered turn is not filed as unknown')

  writeFileSync(path, userTurn + reply)
  const next = await scanClaudeTranscript({ runtime: 'claude-code', kind: 'claude', path, size: 0, mtime: 0 }, first.offset, first.tail)
  const row = next.rows.find((entry) => (entry.turns ?? 0) > 0)
  assert.equal(row?.model, 'model-a')
  assert.equal(row?.turns, 1)
})

test('a collapsed Claude prompt run can cross a scan boundary before its reply', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const prompt = (content: string): string =>
    line({ type: 'user', timestamp: at, cwd: '/p', message: { role: 'user', content } })
  const reply = line({
    type: 'assistant', timestamp: at, cwd: '/p', message: { id: 'm1', model: 'model-a', usage: { input_tokens: 1, output_tokens: 1 } },
  })
  writeFileSync(path, prompt('/model') + prompt('do the task'))

  const first = await scanClaudeTranscript({ runtime: 'claude-code', kind: 'claude', path, size: 0, mtime: 0 }, 0, [])
  assert.equal(first.rows.reduce((sum, row) => sum + (row.turns ?? 0), 0), 0)

  writeFileSync(path, prompt('/model') + prompt('do the task') + reply)
  const next = await scanClaudeTranscript({ runtime: 'claude-code', kind: 'claude', path, size: 0, mtime: 0 }, first.offset, first.tail)
  const rows = next.rows.filter((row) => (row.turns ?? 0) > 0)
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.model, 'model-a')
  assert.equal(rows[0]?.turns, 1, 'a run of prompts remains one answered turn across the cursor boundary')
})

test('a long unanswered Claude prompt run keeps only the candidate the next reply can answer', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const prompts = Array.from({ length: 500 }, (_, index) =>
    line({ type: 'user', timestamp: at, cwd: '/p', message: { role: 'user', content: `prompt ${index}` } }),
  ).join('')
  writeFileSync(path, prompts)
  const first = await scanClaudeTranscript({ runtime: 'claude-code', kind: 'claude', path, size: 0, mtime: 0 }, 0, [])
  assert.ok(JSON.stringify(first.tail).length < 500, 'the cursor keeps one candidate instead of the full prompt run')
  const reply = line({ type: 'assistant', timestamp: at, cwd: '/p', message: { id: 'm1', model: 'model-a', usage: { input_tokens: 1, output_tokens: 1 } } })
  writeFileSync(path, prompts + reply)
  const next = await scanClaudeTranscript({ runtime: 'claude-code', kind: 'claude', path, size: 0, mtime: 0 }, first.offset, first.tail)
  assert.equal(next.rows.reduce((sum, row) => sum + (row.turns ?? 0), 0), 1)
})

test('a full Claude rescan after a rewrite drops the old pending prompt', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const prompt = line({ type: 'user', timestamp: at, cwd: '/p', message: { role: 'user', content: 'x'.repeat(400) } })
  const reply = line({
    type: 'assistant', timestamp: at, cwd: '/p', message: { id: 'm1', model: 'model-a', usage: { input_tokens: 1, output_tokens: 1 } },
  })
  writeFileSync(path, prompt)
  const first = await scanClaudeTranscript({ runtime: 'claude-code', kind: 'claude', path, size: 0, mtime: 0 }, 0, [])
  assert.equal(first.rows.reduce((sum, row) => sum + (row.turns ?? 0), 0), 0)
  assert.ok(first.offset > reply.length, 'the rewritten file is shorter than the old cursor')

  writeFileSync(path, reply)
  const rewritten = await scanClaudeTranscript({ runtime: 'claude-code', kind: 'claude', path, size: 0, mtime: 0 }, 0, [])
  assert.equal(rewritten.rows.reduce((sum, row) => sum + (row.turns ?? 0), 0), 0, 'a rewrite starts from the new file and cannot answer a removed prompt')
})

test('the ledger shrink reset drops a pending Claude prompt before a rewritten reply', async () => {
  const dir = scratch()
  const corpus = join(dir, 'claude')
  mkdirSync(corpus, { recursive: true })
  const path = join(corpus, 'session.jsonl')
  const prompt = line({ type: 'user', timestamp: at, cwd: '/p', message: { role: 'user', content: 'x'.repeat(400) } })
  const reply = line({
    type: 'assistant', timestamp: at, cwd: '/p', message: { id: 'm1', model: 'model-a', usage: { input_tokens: 1, output_tokens: 1 } },
  })
  writeFileSync(path, prompt)
  const ledger = new Ledger({
    stateDir: dir,
    databasePath: join(dir, 'usage.sqlite'),
    corpora: [{ runtime: 'claude-code', kind: 'claude', root: corpus }],
    turnRuntimes: new Set([runtimeId('claude-code')]),
    pricing: await pricingIn(dir),
    now: () => NOON,
  })

  await ledger.scan()
  assert.equal(ledger.turnsFor(runtimeId('claude-code'), NOON - 86_400_000)?.count, 0)

  // The reply is shorter than the previous cursor offset, so the next scan
  // must take Ledger.#doScan's rewrite path and discard its pending prompt.
  writeFileSync(path, reply)
  await ledger.scan()
  assert.equal(ledger.turnsFor(runtimeId('claude-code'), NOON - 86_400_000)?.count, 0)
  ledger.close()
})

// ---------------------------------------------------------------- Gemini CLI

test('a Gemini CLI chat counts a user prompt once, filed under the reply that answers it', async () => {
  const dir = scratch()
  const project = join(dir, 'tmp', 'proj')
  mkdirSync(join(project, 'chats'), { recursive: true })
  const path = join(project, 'chats', 'session.jsonl')
  writeFileSync(
    path,
    line({ id: 'u1', timestamp: at, type: 'user', content: 'hi' }) +
      line({ id: 'g1', timestamp: at, type: 'gemini', content: 'reply', model: 'gemini-3-flash', tokens: { input: 10, output: 2 } }) +
      line({ id: 'u2', timestamp: at, type: 'user', content: 'again' }) +
      // Replayed once more, as Gemini CLI's own checkpoint does; must not double count.
      line({ $set: { messages: [{ id: 'u2', timestamp: at, type: 'user', content: 'again' }] } }) +
      line({ id: 'g2', timestamp: at, type: 'gemini', content: 'reply', model: 'gemini-3-flash', tokens: { input: 10, output: 2 } }),
  )
  const result = await scanGeminiChat({ runtime: 'gemini', kind: 'gemini', path, size: 1234, mtime: 0 })
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0]?.turns, 2, 'two prompts, the replayed one counted once')
  assert.equal(result.rows[0]?.model, 'gemini-3-flash')
})

test('a Gemini CLI user record whose content is entirely a functionResponse is a tool result, never a turn', async () => {
  const dir = scratch()
  const project = join(dir, 'tmp', 'proj2')
  mkdirSync(join(project, 'chats'), { recursive: true })
  const path = join(project, 'chats', 'session.jsonl')
  writeFileSync(
    path,
    line({ id: 'u1', timestamp: at, type: 'user', content: 'hi' }) +
      line({ id: 'g1', timestamp: at, type: 'gemini', content: 'reply', model: 'gemini-3-flash', tokens: { input: 10, output: 2 } }) +
      // A tool result handed back to the model, filed under the same
      // `type: 'user'` a real prompt uses.
      line({ id: 'u2', timestamp: at, type: 'user', content: [{ functionResponse: { name: 'read_file', response: {} } }] }) +
      line({ id: 'g2', timestamp: at, type: 'gemini', content: 'reply', model: 'gemini-3-flash', tokens: { input: 5, output: 1 } }),
  )
  const result = await scanGeminiChat({ runtime: 'gemini', kind: 'gemini', path, size: 1234, mtime: 0 })
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0]?.turns, 1, 'only the real prompt counts, never the tool result')
})

// ---------------------------------------------------------------- Qwen Code

test('a Qwen Code transcript counts the person’s own prompt, not the assistant’s reply', async () => {
  const dir = scratch()
  const path = join(dir, 'projects', 'p1', 'chats', 'session.jsonl')
  mkdirSync(join(dir, 'projects', 'p1', 'chats'), { recursive: true })
  writeFileSync(
    path,
    line({ uuid: 'u1', type: 'user', timestamp: at, cwd: '/work/qwen-project' }) +
      line({
        uuid: 'c1', type: 'assistant', timestamp: at, cwd: '/work/qwen-project', model: 'qwen3-coder-plus',
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 },
      }),
  )
  const result = await scanQwenTranscript({ runtime: 'qwen-code', kind: 'qwen', path, size: 0, mtime: 0 }, 0, [])
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0]?.turns, 1)
  assert.equal(result.rows[0]?.requests, 1)
})

test('a Qwen Code turn whose reply arrives in the next scan keeps waiting for its model', async () => {
  const dir = scratch()
  const path = join(dir, 'projects', 'p1', 'chats', 'session.jsonl')
  mkdirSync(join(dir, 'projects', 'p1', 'chats'), { recursive: true })
  const prompt = line({ uuid: 'u1', type: 'user', timestamp: at, cwd: '/work/qwen-project' })
  const reply = line({
    uuid: 'c1', type: 'assistant', timestamp: at, cwd: '/work/qwen-project', model: 'qwen3-coder-plus',
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 },
  })
  writeFileSync(path, prompt)
  const first = await scanQwenTranscript({ runtime: 'qwen-code', kind: 'qwen', path, size: 0, mtime: 0 }, 0, [])
  assert.equal(first.rows.reduce((sum, row) => sum + (row.turns ?? 0), 0), 0, 'an unanswered turn is not filed as unknown')

  writeFileSync(path, prompt + reply)
  const next = await scanQwenTranscript({ runtime: 'qwen-code', kind: 'qwen', path, size: 0, mtime: 0 }, first.offset, first.tail)
  const row = next.rows.find((entry) => (entry.turns ?? 0) > 0)
  assert.equal(row?.model, 'qwen3-coder-plus')
  assert.equal(row?.turns, 1)
})

test('a long unanswered Qwen run stores per-day counts without losing projects or reply model', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  const nextDay = new Date(NOON + 86_400_000).toISOString()
  const prompts = Array.from({ length: 500 }, (_, index) =>
    line({ uuid: `u${index}`, type: 'user', timestamp: index < 250 ? at : nextDay, cwd: index % 2 === 0 ? '/work/one' : '/work/two' }),
  ).join('')
  writeFileSync(path, prompts)
  const first = await scanQwenTranscript({ runtime: 'qwen-code', kind: 'qwen', path, size: 0, mtime: 0 }, 0, [])
  assert.ok(JSON.stringify(first.tail).length < 1000, 'the cursor keeps daily project counts instead of every prompt')
  const morePrompts = line({ uuid: 'u500', type: 'user', timestamp: nextDay, cwd: '/work/one' }) +
    line({ uuid: 'u501', type: 'user', timestamp: nextDay, cwd: '/work/two' })
  writeFileSync(path, prompts + morePrompts)
  const second = await scanQwenTranscript({ runtime: 'qwen-code', kind: 'qwen', path, size: 0, mtime: 0 }, first.offset, first.tail)
  assert.ok(JSON.stringify(second.tail).length < 1000, 'another unanswered scan keeps the compact state')
  const reply = line({ uuid: 'c1', type: 'assistant', timestamp: nextDay, cwd: '/work/one', model: 'model-a', usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } })
  writeFileSync(path, prompts + morePrompts + reply)
  const next = await scanQwenTranscript({ runtime: 'qwen-code', kind: 'qwen', path, size: 0, mtime: 0 }, second.offset, second.tail)
  assert.equal(next.rows.reduce((sum, row) => sum + (row.turns ?? 0), 0), 502)
  assert.equal(next.rows.filter((row) => row.turns).length, 4)
  assert.ok(next.rows.every((row) => row.model === 'model-a'))
})

test('a Qwen cursor written before pending-count compaction still resumes every turn', async () => {
  const dir = scratch()
  const path = join(dir, 'session.jsonl')
  writeFileSync(path, line({ uuid: 'c1', type: 'assistant', timestamp: at, cwd: '/work/one', model: 'model-a', usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } }))
  const legacyTail = [`\u0000pending-turns:${JSON.stringify([
    { kind: 'turn', at: NOON, project: '/work/one' },
    { kind: 'turn', at: NOON, project: '/work/one' },
  ])}`]
  const resumed = await scanQwenTranscript({ runtime: 'qwen-code', kind: 'qwen', path, size: 0, mtime: 0 }, 0, legacyTail)
  assert.equal(resumed.rows.reduce((sum, row) => sum + (row.turns ?? 0), 0), 2)
  assert.equal(resumed.rows.find((row) => row.turns)?.model, 'model-a')
})

// ---------------------------------------------------------------- migration

test('a ledger from before turns were counted gains the column as unknown, never a false zero', () => {
  const dir = scratch()
  const path = join(dir, 'usage.sqlite')
  const old = new DatabaseSync(path)
  old.exec(`CREATE TABLE usage (file TEXT NOT NULL, day INTEGER NOT NULL, runtime TEXT NOT NULL, model TEXT NOT NULL,
    project TEXT NOT NULL, input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
    cacheRead INTEGER NOT NULL DEFAULT 0, cacheWrite INTEGER NOT NULL DEFAULT 0, reasoning INTEGER NOT NULL DEFAULT 0,
    requests INTEGER NOT NULL DEFAULT 0, vendorCost REAL, vendored INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (file, day, runtime, model, project, vendored));
    INSERT INTO usage (file, day, runtime, model, project, input, requests, vendored) VALUES ('/a', 1, 'codex', 'm', '', 5, 1, 0);`)
  old.close()

  const store = new LedgerStore(path)
  const [row] = store.since(0)
  assert.equal(row?.input, 5)
  assert.equal(row?.turns, null, 'an existing row never counted a turn, and reads that as unknown, never a real zero')

  // The NULL-aware sum: an existing NULL merges with a real count as if it
  // were 0, and stops being NULL once it has.
  store.commit(
    { path: '/a', size: 1, mtime: 1, offset: 1, tail: [] },
    [{ file: '/a', day: 1, runtime: 'codex', model: 'm', project: '', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, requests: 0, turns: 4 }],
    1,
    false,
  )
  const rescanned = store.since(0).find((entry) => entry.file === '/a')
  assert.equal(rescanned?.turns, 4, 'NULL merges as 0 against a real count, never staying NULL or being lost')

  store.commit(
    { path: '/b', size: 1, mtime: 1, offset: 1, tail: [] },
    [{ file: '/b', day: 1, runtime: 'codex', model: 'm', project: '', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, requests: 0, turns: 3 }],
    1,
    true,
  )
  store.commit(
    { path: '/b', size: 2, mtime: 2, offset: 2, tail: [] },
    [{ file: '/b', day: 1, runtime: 'codex', model: 'm', project: '', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, requests: 0, turns: 2 }],
    2,
    false,
  )
  const merged = store.since(0).find((entry) => entry.file === '/b')
  assert.equal(merged?.turns, 5, 'two real counts still sum on conflict, exactly like every other counter')
  store.close()

  // Reopened, the column is still there and nothing was lost.
  const again = new LedgerStore(path)
  assert.equal(again.since(0).length, 2)
  again.close()
})

test("the same migration resets a local corpus file's cursor and its rows, so the next scan is a full one", () => {
  const dir = scratch()
  const path = join(dir, 'usage.sqlite')
  const filePath = join(dir, 'rollout.jsonl')
  const old = new DatabaseSync(path)
  old.exec(`CREATE TABLE usage (file TEXT NOT NULL, day INTEGER NOT NULL, runtime TEXT NOT NULL, model TEXT NOT NULL,
    project TEXT NOT NULL, input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
    cacheRead INTEGER NOT NULL DEFAULT 0, cacheWrite INTEGER NOT NULL DEFAULT 0, reasoning INTEGER NOT NULL DEFAULT 0,
    requests INTEGER NOT NULL DEFAULT 0, vendorCost REAL, vendored INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (file, day, runtime, model, project, vendored));
    CREATE TABLE files (path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime INTEGER NOT NULL, offset INTEGER NOT NULL, tail TEXT NOT NULL DEFAULT '[]', scannedAt INTEGER NOT NULL);`)
  old.prepare('INSERT INTO usage (file, day, runtime, model, project, input, requests, vendored) VALUES (?, 1, ?, ?, ?, ?, ?, 0)')
    .run(filePath, 'codex', 'gpt-5.6-sol', '', 500, 3)
  old.prepare('INSERT INTO files (path, size, mtime, offset, tail, scannedAt) VALUES (?, ?, ?, ?, ?, ?)')
    .run(filePath, 999, 1, 999, '[]', 1)
  old.close()

  const store = new LedgerStore(path)
  // The file this corpus row belongs to had a cursor: the migration purges
  // both, since a stale input total under a false-zero turns count is worse
  // than a brief gap the next scan fills honestly.
  assert.equal(store.since(0).length, 0, 'the local-corpus row is gone, not left at a wrong total')
  assert.equal(store.cursor(filePath), null, 'its cursor is gone too, so the next scan reads it from the start')
  store.close()
})

// ---------------------------------------------------------------- ledger aggregation

test('turns are honest across the ledger: known per runtime, withheld the moment a group mixes in one that is not', async () => {
  const dir = scratch()
  const codexDir = join(dir, 'codex')
  mkdirSync(codexDir, { recursive: true })
  const codexPath = join(codexDir, 'rollout.jsonl')
  const codexLine = (type: string, payload: Record<string, unknown>): string => line({ timestamp: at, type, payload })
  writeFileSync(
    codexPath,
    codexLine('session_meta', { cwd: '/work/shared' }) +
      codexLine('turn_context', { model: 'gpt-5.6-sol', cwd: '/work/shared' }) +
      codexLine('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 100, output_tokens: 10 } } }),
  )

  const openCodeDir = join(dir, 'opencode')
  mkdirSync(openCodeDir, { recursive: true })
  const openCodePath = join(openCodeDir, 'opencode.db')
  const oc = new DatabaseSync(openCodePath)
  oc.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, model TEXT, cost REAL, tokens_input INTEGER,
      tokens_output INTEGER, tokens_reasoning INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER,
      time_created INTEGER, time_updated INTEGER)`)
  oc.prepare('INSERT INTO session VALUES (?,?,?,?,?,?,?,?,?,?,?)').run('s1', '/work/shared', 'gpt', 1, 100, 10, 0, 0, 0, NOON - 1000, NOON)
  oc.close()

  const ledger = new Ledger({
    stateDir: dir,
    databasePath: join(dir, 'usage.sqlite'),
    corpora: [
      { runtime: 'codex', kind: 'codex', root: codexDir },
      { runtime: 'opencode', kind: 'opencode', root: openCodePath },
    ],
    turnRuntimes: new Set([runtimeId('codex')]),
    pricing: await pricingIn(dir),
    now: () => NOON,
  })
  await ledger.scan()

  const byRuntime = ledger.query({ days: 7, groupBy: 'runtime' })
  const codexRow = byRuntime.rows.find((r) => r.key === 'codex')
  const opencodeRow = byRuntime.rows.find((r) => r.key === 'opencode')
  assert.equal(codexRow?.turns, 1, 'codex alone is turn-known')
  assert.equal(opencodeRow?.turns, undefined, 'opencode was never told it has a real turn count')
  assert.deepEqual(byRuntime.coverage.turnsKnownFor, ['codex'])

  // Grouped by project, both runtimes land in the SAME row (they share a
  // cwd) — and the mix withholds the count entirely, never a partial one.
  const byProject = ledger.query({ days: 7, groupBy: 'project' })
  assert.equal(byProject.rows.length, 1)
  assert.equal(byProject.rows[0]?.turns, undefined, 'a row mixing a turn-known runtime and one that is not stays unknown')
  assert.equal(byProject.totals?.turns, undefined, 'the whole window mixes both, so the total is withheld too')

  const codexOnly = ledger.query({ days: 7, runtime: runtimeId('codex'), groupBy: 'project' })
  assert.equal(codexOnly.totals?.turns, 1, 'scoped to the one turn-known runtime, the total is real')

  assert.equal(ledger.turnsFor(runtimeId('codex'), NOON - 7 * 86_400_000)?.count, 1)
  assert.equal(ledger.turnsFor(runtimeId('opencode'), NOON - 7 * 86_400_000), null, 'never a zero for a runtime this ledger was never told about')
  assert.equal(ledger.requestsFor(runtimeId('codex'), NOON - 7 * 86_400_000), 1)

  ledger.close()
})

// ---------------------------------------------------------------- desk-transcript fallback

test('the desk’s own transcript counts a stored session’s turns for a runtime with no scanner of its own', async () => {
  const dir = scratch()
  const reader = {
    exportRuntime: async (runtime: string) => [
      {
        runtime: 'cursor',
        id: 'session-1',
        data: {
          cwd: '/work/proj',
          turns: [
            { startedAt: NOON - 1000, status: 'completed', items: [{ type: 'userMessage', content: [] }] },
            { startedAt: NOON - 500, status: 'completed', items: [{ type: 'userMessage', content: [] }] },
          ],
        },
      },
      // A different runtime's session must never be counted here.
      { runtime: 'claude-code', id: 'x', data: { cwd: '/work/proj', turns: [{ startedAt: NOON, status: 'completed', items: [{ type: 'userMessage', content: [] }] }] } },
    ].filter((entry) => entry.runtime === runtime),
  }
  const source = new DeskTranscriptTurnsSource('cursor', reader)
  const file = await source.resolveFile()
  assert.equal(file, 'desk-transcript:cursor')
  const result = await source.sync({ from: NOON - 86_400_000, to: NOON + 1 }, file!)
  assert.equal(result?.rows.length, 1)
  assert.equal(result?.rows[0]?.turns, 2)
  assert.equal(result?.rows[0]?.runtime, 'cursor')
  assert.equal(result?.rows[0]?.input, 0, 'the desk watched a turn happen, never what it cost')

  // Through the ledger, wired the way the host wires a runtime with no
  // corpus of its own: turns only, via `remoteSources`, marked desk-sourced.
  const ledger = new Ledger({
    stateDir: dir,
    databasePath: join(dir, 'usage.sqlite'),
    corpora: [],
    remoteSources: [source],
    turnRuntimes: new Set([runtimeId('cursor')]),
    deskTurnRuntimes: new Set([runtimeId('cursor')]),
    pricing: await pricingIn(dir),
    now: () => NOON,
  })
  await ledger.scan()
  const known = ledger.turnsFor(runtimeId('cursor'), NOON - 86_400_000)
  assert.equal(known?.count, 2)
  assert.equal(known?.source, 'desk')
  const report = ledger.query({ days: 7, runtime: runtimeId(source.runtime), groupBy: 'project' })
  assert.equal(report.totalTokens, null, 'turn-only records do not report token totals')
  assert.equal(report.rows[0]?.requests, undefined)
  assert.equal(report.rows[0]?.tokens, null)
  assert.equal(report.rows[0]?.turns, 2)
  assert.equal(report.daily[0]?.requests, undefined)
  ledger.close()
})

test('ledger accounting keeps recorded zeroes and qualifies mixed days and projects', async t => {
  const dir = scratch()
  const databasePath = join(dir, 'usage.sqlite')
  const store = new LedgerStore(databasePath)
  const midnight = new Date(NOON)
  midnight.setHours(0, 0, 0, 0)
  const today = midnight.getTime()
  const yesterday = midnight.setDate(midnight.getDate() - 1)
  const earlier = midnight.setDate(midnight.getDate() - 1)
  const runtime = runtimeId('fixture')
  const base = { day: today, runtime, model: 'demo', project: '/work/demo', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, requests: 0 }
  const calls = 'calls.jsonl'
  const turns = 'turns.jsonl'
  store.commit({ path: calls, size: 1, mtime: 1, offset: 1, tail: [] }, [
    { ...base, day: earlier, file: calls },
    { ...base, day: yesterday, file: calls, input: 120, requests: 2 },
  ], NOON, true)
  store.commit({ path: turns, size: 1, mtime: 1, offset: 1, tail: [] }, [
    { ...base, day: yesterday, file: turns, turns: 1 },
    { ...base, file: turns, turns: 1 },
  ], NOON, true)
  store.close()
  const ledger = new Ledger({ stateDir: dir, databasePath, corpora: [], pricing: await pricingIn(dir), now: () => NOON })
  t.after(() => ledger.close())
  const report = ledger.query({ days: 3, runtime, groupBy: 'project' })
  assert.equal(report.accounting, 'partial')
  assert.equal(report.totalTokens, 120)
  assert.equal(report.rows[0]?.requests, 2)
  assert.equal(report.rows[0]?.accounting, 'partial')
  assert.deepEqual(report.daily.map(day => [day.tokens, day.requests, day.accounting]), [
    [0, 0, undefined], [120, 2, 'partial'], [0, undefined, 'unreported'],
  ])
})

test('a completed desk scan restates the cached UsageReport turns and emits usage/updated data', async () => {
  const dir = scratch()
  const sessions: DeskTranscriptExport[] = []
  const reader = { exportRuntime: async (runtime: string) => sessions.filter((session) => session.runtime === runtime) }
  const source = new DeskTranscriptTurnsSource('cursor', reader)
  const pushed: UsageReport[] = []
  let meterReads = 0
  let usage: UsageService | null = null
  let settled = Promise.resolve()
  const ledger = new Ledger({
    stateDir: dir,
    databasePath: join(dir, 'usage.sqlite'),
    corpora: [],
    remoteSources: [source],
    turnRuntimes: new Set([runtimeId('cursor')]),
    deskTurnRuntimes: new Set([runtimeId('cursor')]),
    pricing: await pricingIn(dir),
    now: () => NOON,
    onProgress: (progress) => {
      if (!progress.running && progress.finishedAt !== null && usage) settled = usage.settleLedger()
    },
  })
  const agent = {
    info: { id: runtimeId('cursor'), name: 'Demo agent', capabilities: { metered: true }, presentation: { name: 'Demo agent' } },
    health: () => ({ state: 'ready' }),
    getRateLimits: async () => null,
    getAccount: async () => ({ accounts: [], signInMethods: [] }),
  } as unknown as AgentRuntime
  const meter: UsageMeter = {
    id: 'demo-meter',
    source: { kind: 'file', label: 'synthesized reading' },
    read: async (): Promise<MeterReading> => {
      meterReads += 1
      return {
        lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 40, windowMinutes: 10_080, resetsAt: null }],
        plan: 'Demo', account: 'Jane Doe', credits: null, reached: null, fetchedAt: NOON, staleAfterMs: 60_000,
      }
    },
    watchPaths: () => [],
  }
  usage = new UsageService({
    runtimes: () => [agent],
    meters: new Map([[runtimeId('cursor'), meter]]),
    spend: {
      spendFor: (runtime) => ledger.spendFor(runtime),
      turnsFor: (runtime, since) => ledger.turnsFor(runtime, since),
      requestsFor: (runtime, since) => ledger.requestsFor(runtime, since),
      valueFor: (runtime, since) => ledger.valueFor(runtime, since),
    },
    onReport: (report) => pushed.push(report),
    now: () => NOON,
  })

  const first = (await usage.reports())[0]
  assert.equal(first?.turns, undefined, 'the cached report predates the desk transcript')
  sessions.push({
    runtime: 'cursor', id: 'session-1',
    data: { cwd: '/work/proj', turns: [{ startedAt: NOON - 1000, status: 'completed', items: [{ type: 'userMessage', content: [] }] }] },
  })

  await ledger.scan()
  await settled
  assert.equal(ledger.turnsFor(runtimeId('cursor'), NOON - 86_400_000)?.count, 1)
  const current = usage.cached(runtimeId('cursor'))
  const emitted = pushed.at(-1)
  assert.equal(current?.turns?.count, 1)
  assert.equal(emitted?.turns?.count, 1, 'the report callback that host publishes carries the new desk count')
  assert.deepEqual(emitted?.spend, ledger.spendFor(runtimeId('cursor')), 'the same ledger completion carries current spend')
  assert.deepEqual(current?.lanes, first?.lanes, 'the cached lane reading remains untouched')
  assert.equal(current?.fetchedAt, first?.fetchedAt, 'the cached meter reading keeps its timestamp')
  assert.equal(meterReads, 1, 'the local ledger restatement does not re-read the meter')
  usage.dispose()
  ledger.close()
})

test('the desk’s own transcript skips a turn nobody asked for: a bare notice with no reply, never a userMessage or an answered notice', async () => {
  const dir = scratch()
  const reader = {
    exportRuntime: async (runtime: string) => [
      {
        runtime: 'cursor',
        id: 'session-1',
        data: {
          cwd: '/work/proj',
          turns: [
            // A real prompt.
            { startedAt: NOON - 4000, status: 'completed', items: [{ type: 'userMessage', content: [] }] },
            // `recordAs: 'notice'` -- a real prompt, answered, just not shown
            // as the person's own words.
            { startedAt: NOON - 3000, status: 'completed', items: [{ type: 'notice', text: 'sent' }, { type: 'assistantMessage', text: 'ok' }] },
            // A notice with no reply at all -- nobody asked anything.
            { startedAt: NOON - 2000, status: 'interrupted', items: [{ type: 'notice', text: 'Interrupted' }] },
            // A queued message that was cancelled before it ever ran would
            // have no Turn object at all; nothing here represents that case
            // on purpose.
          ],
        },
      },
    ].filter((entry) => entry.runtime === runtime),
  }
  const source = new DeskTranscriptTurnsSource('cursor', reader)
  const result = await source.sync({ from: NOON - 86_400_000, to: NOON + 1 }, 'desk-transcript:cursor')
  assert.equal(result?.rows[0]?.turns, 2, 'the real prompt and the answered notice count; the bare, unanswered notice does not')
})

test('desk transcript turn counts sync again on the next scan inside the remote hourly window', async () => {
  const dir = scratch()
  let now = NOON
  let exports = 0
  const reader = {
    exportRuntime: async (runtime: string) => {
      exports += 1
      return [{
        runtime: 'cursor',
        id: 'session-1',
        data: {
          cwd: '/work/proj',
          turns: Array.from({ length: exports }, (_, index) => ({
            startedAt: NOON + index * 1000,
            status: 'completed',
            items: [{ type: 'userMessage' }],
          })),
        },
      }].filter((entry) => entry.runtime === runtime)
    },
  }
  const source = new DeskTranscriptTurnsSource('cursor', reader)
  const ledger = new Ledger({
    stateDir: dir,
    databasePath: join(dir, 'usage.sqlite'),
    corpora: [],
    remoteSources: [source],
    turnRuntimes: new Set([runtimeId('cursor')]),
    deskTurnRuntimes: new Set([runtimeId('cursor')]),
    pricing: await pricingIn(dir),
    now: () => now,
  })

  await ledger.scan()
  assert.equal(exports, 1)
  now += 60_000
  await ledger.scan()
  assert.equal(exports, 2, 'a local transcript is not held to the hourly remote-source interval')
  assert.equal(ledger.turnsFor(runtimeId('cursor'), NOON - 86_400_000)?.count, 2)
  ledger.close()
})

test('a desk scan replaces yesterday after a late overnight turn becomes countable', async () => {
  const dir = scratch()
  const midnight = new Date(NOON)
  midnight.setHours(0, 0, 0, 0)
  const yesterday = midnight.getTime() - 3_600_000
  let turns: { startedAt: number; status: string; items: { type: string }[] }[] = []
  const reader = {
    exportRuntime: async () => [{ runtime: 'cursor', id: 'session-1', data: { cwd: '/work/proj', turns } }],
  }
  const ledger = new Ledger({
    stateDir: dir,
    databasePath: join(dir, 'usage.sqlite'),
    corpora: [],
    remoteSources: [new DeskTranscriptTurnsSource('cursor', reader)],
    turnRuntimes: new Set([runtimeId('cursor')]),
    deskTurnRuntimes: new Set([runtimeId('cursor')]),
    pricing: await pricingIn(dir),
    now: () => NOON,
  })
  await ledger.scan()
  assert.equal(ledger.turnsFor(runtimeId('cursor'), yesterday - 1)?.count, 0)

  turns = [{ startedAt: yesterday, status: 'completed', items: [{ type: 'userMessage' }] }]
  await ledger.scan()
  assert.equal(ledger.turnsFor(runtimeId('cursor'), yesterday - 1)?.count, 1, 'a turn that completes after the first scan belongs to its start day')

  turns = []
  await ledger.scan()
  assert.equal(ledger.turnsFor(runtimeId('cursor'), yesterday - 1)?.count, 0, 'a corrected transcript replaces the same prior-day window')
  ledger.close()
})

const deskBody = (id: string) => ({ version: 1, runtime: 'cursor', id, savedAt: NOON, updatedAt: NOON, cwd: '/work/proj',
  turns: [{ id: `${id}-turn`, startedAt: NOON, status: 'completed', items: [{ type: 'userMessage' }] }] })
const editDeskDatabase = (home: string, change: (db: DatabaseSync) => void): void => {
  const db = new DatabaseSync(join(home, 'sessions.sqlite'))
  try { change(db) } finally { db.close() }
}

test('a broken transcript database preserves the previous desk turn count', async t => {
  const dir = scratch()
  const transcripts = new TranscriptStore(join(dir, 'transcripts'))
  t.after(() => transcripts.close())
  await transcripts.importOne('cursor', 'session-1', deskBody('session-1'))
  let now = NOON
  const ledger = new Ledger({
    stateDir: dir, databasePath: join(dir, 'usage.sqlite'), corpora: [],
    remoteSources: [new DeskTranscriptTurnsSource('cursor', transcripts)],
    turnRuntimes: new Set([runtimeId('cursor')]), deskTurnRuntimes: new Set([runtimeId('cursor')]),
    pricing: await pricingIn(dir), now: () => now,
  })
  await ledger.scan()
  assert.equal(ledger.turnsFor(runtimeId('cursor'), NOON - 86_400_000)?.count, 1)
  editDeskDatabase(dir, db => db.exec('DROP TABLE bodies'))
  now += 60_000
  await ledger.scan()
  assert.equal(ledger.turnsFor(runtimeId('cursor'), NOON - 86_400_000)?.count, 1)
  ledger.close()
})

test('malformed or unsupported database rows preserve all prior desk rows in the replacement window', async t => {
  const dir = scratch()
  const transcripts = new TranscriptStore(join(dir, 'transcripts'))
  t.after(() => transcripts.close())
  for (const id of ['session-1', 'session-2']) await transcripts.importOne('cursor', id, deskBody(id))
  const ledger = new Ledger({
    stateDir: dir, databasePath: join(dir, 'usage.sqlite'), corpora: [],
    remoteSources: [new DeskTranscriptTurnsSource('cursor', transcripts)],
    turnRuntimes: new Set([runtimeId('cursor')]), deskTurnRuntimes: new Set([runtimeId('cursor')]),
    pricing: await pricingIn(dir), now: () => NOON,
  })
  await ledger.scan()
  assert.equal(ledger.turnsFor(runtimeId('cursor'), NOON - 1)?.count, 2)
  editDeskDatabase(dir, db => db.prepare("UPDATE turns SET payload='{' WHERE id='session-2'").run())
  await ledger.scan()
  assert.equal(ledger.turnsFor(runtimeId('cursor'), NOON - 1)?.count, 2, 'a malformed row cannot erase the last good count')
  editDeskDatabase(dir, db => db.prepare("UPDATE turns SET payload=? WHERE id='session-2'").run(JSON.stringify({ version: 2 })))
  await ledger.scan()
  assert.equal(ledger.turnsFor(runtimeId('cursor'), NOON - 1)?.count, 2, 'an unsupported transcript cannot erase the last good count')
  editDeskDatabase(dir, db => db.exec('DROP TABLE items'))
  await ledger.scan()
  assert.equal(ledger.turnsFor(runtimeId('cursor'), NOON - 1)?.count, 2, 'a partial export cannot erase the last good count')
  ledger.close()
})

test('an unavailable runtime store preserves prior desk rows but a retained empty store clears them', async t => {
  const dir = scratch()
  const transcripts = new TranscriptStore(join(dir, 'transcripts'))
  t.after(() => transcripts.close())
  const warnings: string[] = []
  const ledger = new Ledger({
    stateDir: dir, databasePath: join(dir, 'usage.sqlite'), corpora: [],
    remoteSources: [new DeskTranscriptTurnsSource('cursor', transcripts)],
    turnRuntimes: new Set([runtimeId('cursor')]), deskTurnRuntimes: new Set([runtimeId('cursor')]),
    pricing: await pricingIn(dir), now: () => NOON, log: message => warnings.push(message),
  })
  await ledger.scan()
  assert.equal(ledger.turnsFor(runtimeId('cursor'), NOON - 1)?.count, 0)
  assert.deepEqual(warnings, [])
  await transcripts.importOne('cursor', 'session-1', deskBody('session-1'))
  await ledger.scan()
  assert.equal(ledger.turnsFor(runtimeId('cursor'), NOON - 1)?.count, 1)
  editDeskDatabase(dir, db => db.prepare("DELETE FROM meta WHERE key='transcripts:runtime:cursor'").run())
  await ledger.scan()
  assert.equal(ledger.turnsFor(runtimeId('cursor'), NOON - 1)?.count, 1, 'an absent runtime is not a successful empty export')
  assert.equal(warnings.length, 1)
  editDeskDatabase(dir, db => db.prepare("INSERT INTO meta VALUES('transcripts:runtime:cursor','1')").run())
  await transcripts.forget(runtimeId('cursor'), sessionId('session-1'))
  await ledger.scan()
  assert.equal(ledger.turnsFor(runtimeId('cursor'), NOON - 1)?.count, 0, 'a present empty runtime intentionally replaces the window')
  ledger.close()
})

// ---------------------------------------------------------------- readiness

test('a turn-capable runtime reads as unknown between the migration and the first scan that follows it, never a stale low count', async () => {
  const dir = scratch()
  const dbPath = join(dir, 'usage.sqlite')
  const codexDir = join(dir, 'codex')
  mkdirSync(codexDir, { recursive: true })
  const filePath = join(codexDir, 'rollout.jsonl')
  const codexLine = (type: string, payload: Record<string, unknown>): string => line({ timestamp: at, type, payload })
  writeFileSync(
    filePath,
    codexLine('session_meta', { cwd: '/work/shared' }) +
      codexLine('turn_context', { model: 'gpt-5.6-sol', cwd: '/work/shared' }) +
      codexLine('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 100, output_tokens: 10 } } }) +
      codexLine('turn_context', { model: 'gpt-5.6-sol', cwd: '/work/shared' }) +
      codexLine('event_msg', { type: 'token_count', info: { last_token_usage: { input_tokens: 20, output_tokens: 2 } } }),
  )
  const stat = statSync(filePath)

  // A pre-migration ledger: a cursor and a row for this same file, as a real
  // machine would have from before turns existed.
  const old = new DatabaseSync(dbPath)
  old.exec(`CREATE TABLE usage (file TEXT NOT NULL, day INTEGER NOT NULL, runtime TEXT NOT NULL, model TEXT NOT NULL,
    project TEXT NOT NULL, input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
    cacheRead INTEGER NOT NULL DEFAULT 0, cacheWrite INTEGER NOT NULL DEFAULT 0, reasoning INTEGER NOT NULL DEFAULT 0,
    requests INTEGER NOT NULL DEFAULT 0, vendorCost REAL, vendored INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (file, day, runtime, model, project, vendored));
    CREATE TABLE files (path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime INTEGER NOT NULL, offset INTEGER NOT NULL, tail TEXT NOT NULL DEFAULT '[]', scannedAt INTEGER NOT NULL);`)
  old.prepare('INSERT INTO usage (file, day, runtime, model, project, input, requests, vendored) VALUES (?, 1, ?, ?, ?, ?, ?, 0)')
    .run(filePath, 'codex', 'gpt-5.6-sol', '/work/shared', 40, 2)
  old.prepare('INSERT INTO files (path, size, mtime, offset, tail, scannedAt) VALUES (?, ?, ?, ?, ?, ?)')
    .run(filePath, stat.size, Math.round(stat.mtimeMs), stat.size, '[]', 1)
  old.close()

  const ledger = new Ledger({
    stateDir: dir,
    databasePath: dbPath,
    corpora: [{ runtime: 'codex', kind: 'codex', root: codexDir }],
    turnRuntimes: new Set([runtimeId('codex')]),
    pricing: await pricingIn(dir),
    now: () => NOON,
  })

  // The migration already ran (opening the store above), but no scan has —
  // 'codex' is configured as turn-capable, yet its count is still unknown.
  assert.equal(ledger.turnsFor(runtimeId('codex'), NOON - 7 * 86_400_000), null, 'not ready until a scan completes')

  await ledger.scan()

  // The cursor and the row were reset, so this scan read the file from byte
  // zero and found both turn_context events — the real count, not the 0 a
  // stale reading of the migrated-at-zero row would have given before #1047.
  const known = ledger.turnsFor(runtimeId('codex'), NOON - 7 * 86_400_000)
  assert.equal(known?.count, 2, 'a full rescan recovers the real count, not a stale zero')
  assert.equal(known?.source, 'agent')
  ledger.close()
})
