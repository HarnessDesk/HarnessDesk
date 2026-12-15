import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { prepareConfig } from '../src/bridge.js'

/**
 * The user's editor config is mirrored into the bridge's private one on every
 * turn, and their editor may have Max mode on. cursor-agent honours a
 * mirrored `maxMode: true` — with no `model` block of its own it builds the
 * `--model` selection in Max mode — and Cursor bills Max mode by the token.
 * Measured 2026-09-11: the same one-word turn was one flat request from a
 * plain `cursor-agent -p` and a fraction of a request, `isTokenBasedCall`,
 * through the bridge. So the flag must say what the session chose.
 */
const withHomes = (userConfig: Record<string, unknown>): { state: string; read: () => Record<string, unknown> } => {
  const user = mkdtempSync(join(tmpdir(), 'cursor-user-'))
  const state = mkdtempSync(join(tmpdir(), 'cursor-acp-state-'))
  mkdirSync(join(user, 'chats'), { recursive: true })
  writeFileSync(join(user, 'cli-config.json'), JSON.stringify(userConfig))
  process.env['CURSOR_CONFIG_DIR'] = user
  process.env['CURSOR_ACP_STATE_DIR'] = state
  return {
    state,
    read: () => JSON.parse(readFileSync(join(state, 'cli-config', 'cli-config.json'), 'utf8')) as Record<string, unknown>,
  }
}

test("the editor's Max mode is not inherited: an ordinary turn runs with maxMode off and no mirrored model block", () => {
  const { read } = withHomes({
    version: 1,
    maxMode: true,
    maxModeAutoEnabled: true,
    model: { modelId: 'default', displayModelId: 'auto', maxMode: true },
    selectedModel: { modelId: 'default', parameters: [] },
    modelParameters: { 'gemini-3.8-flash': [{ id: 'reasoning_effort', value: 'high' }] },
    approvalMode: 'unrestricted',
  })
  prepareConfig(null)
  const written = read()
  assert.equal(written['maxMode'], false)
  assert.equal(written['maxModeAutoEnabled'], false)
  assert.equal(written['model'], undefined)
  assert.equal(written['selectedModel'], undefined)
  /* The rest of the editor's settings still travel: that is what the mirror is for. */
  assert.equal(written['approvalMode'], 'unrestricted')
  assert.deepEqual(written['modelParameters'], { 'gemini-3.8-flash': [{ id: 'reasoning_effort', value: 'high' }] })
})

test('a session that asked for the wide window runs with maxMode on and its selection in place', () => {
  const { read } = withHomes({ version: 1, maxMode: false, model: { modelId: 'default', maxMode: false } })
  const selection = { modelId: 'claude-opus-4-6', parameters: [{ id: 'context', value: '1m' }] }
  prepareConfig(selection)
  const written = read()
  assert.equal(written['maxMode'], true)
  assert.equal(written['model'], undefined)
  assert.deepEqual(written['selectedModel'], selection)
})

test('concurrent prepareConfig calls for different sessions write to isolated directories and do not overwrite each other (#414)', () => {
  const { state } = withHomes({ version: 1, maxMode: false })
  const selectionA = { modelId: 'claude-3-5-sonnet', parameters: [{ id: 'context', value: '200k' }] }
  const selectionB = { modelId: 'gpt-4o', parameters: [{ id: 'context', value: '128k' }] }

  const dirA = prepareConfig(selectionA, 'chat-session-a')
  const dirB = prepareConfig(selectionB, 'chat-session-b')

  assert.notEqual(dirA, dirB, 'session directories must be distinct')
  assert.equal(dirA, join(state, 'cli-config', 'chat-session-a'))
  assert.equal(dirB, join(state, 'cli-config', 'chat-session-b'))

  const writtenA = JSON.parse(readFileSync(join(dirA, 'cli-config.json'), 'utf8'))
  const writtenB = JSON.parse(readFileSync(join(dirB, 'cli-config.json'), 'utf8'))

  assert.deepEqual(writtenA['selectedModel'], selectionA)
  assert.deepEqual(writtenB['selectedModel'], selectionB)
  assert.equal(writtenA['maxMode'], true)
  assert.equal(writtenB['maxMode'], true)
})

test('concurrent standard turn does not overwrite Max mode turn configuration (#414)', () => {
  withHomes({ version: 1, maxMode: false })
  const maxSelection = { modelId: 'claude-opus-4-6', parameters: [{ id: 'context', value: '1m' }] }

  const dirMax = prepareConfig(maxSelection, 'session-max')
  const dirStd = prepareConfig(null, 'session-standard')

  assert.notEqual(dirMax, dirStd)
  const writtenMax = JSON.parse(readFileSync(join(dirMax, 'cli-config.json'), 'utf8'))
  const writtenStd = JSON.parse(readFileSync(join(dirStd, 'cli-config.json'), 'utf8'))

  assert.equal(writtenMax['maxMode'], true)
  assert.deepEqual(writtenMax['selectedModel'], maxSelection)

  assert.equal(writtenStd['maxMode'], false)
  assert.equal(writtenStd['selectedModel'], undefined)
})


/**
 * A Cursor login that has never chatted from the CLI has no `chats` store
 * yet. Linking to it anyway left a dangling link, and cursor-agent's mkdir of
 * a new chat through that link failed every turn while the runtime read Ready.
 */
test('a missing chats store is made before it is linked, so a first turn has somewhere to write', () => {
  const user = mkdtempSync(join(tmpdir(), 'cursor-user-'))
  const state = mkdtempSync(join(tmpdir(), 'cursor-acp-state-'))
  writeFileSync(join(user, 'cli-config.json'), JSON.stringify({ version: 1 }))
  process.env['CURSOR_CONFIG_DIR'] = user
  process.env['CURSOR_ACP_STATE_DIR'] = state
  const dir = prepareConfig(null, '11111111-2222-4333-8444-555555555555')
  assert.ok(statSync(join(dir, 'chats')).isDirectory())
  mkdirSync(join(dir, 'chats', 'abc', 'new-chat'), { recursive: true })
  assert.ok(existsSync(join(user, 'chats', 'abc', 'new-chat')), 'the chat lands in the real store')
})

test('a link left dangling by an earlier turn is mended rather than kept', () => {
  const user = mkdtempSync(join(tmpdir(), 'cursor-user-'))
  const state = mkdtempSync(join(tmpdir(), 'cursor-acp-state-'))
  writeFileSync(join(user, 'cli-config.json'), JSON.stringify({ version: 1 }))
  process.env['CURSOR_CONFIG_DIR'] = user
  process.env['CURSOR_ACP_STATE_DIR'] = state
  const chatId = '66666666-7777-4888-9999-000000000000'
  const dir = join(state, 'cli-config', chatId)
  mkdirSync(dir, { recursive: true })
  symlinkSync(join(user, 'chats'), join(dir, 'chats'))
  assert.equal(existsSync(join(dir, 'chats')), false, 'dangling before the turn')
  prepareConfig(null, chatId)
  assert.ok(statSync(join(dir, 'chats')).isDirectory())
})
