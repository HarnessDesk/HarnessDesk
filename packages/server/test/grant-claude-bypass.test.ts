import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { findOption, runtimeId, type OptionValue } from '@harnessdesk/protocol'
import type { AccountFactory } from '../src/host.js'
import { phoneSessionValues } from '../src/phone-work.js'
import { start, stop } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/*
 * Claude declares its modes as a permission list, not as a mode list. Bypass permissions is one of them and Auto another.
 * The rules that clear a mode that widens what the agent may do (a chat moved to another account of the same agent asks
 * again, and work the Lead starts never inherits it) read the mark the adapter puts on that mode: high for Bypass, which
 * approves everything, and elevated for Auto, which leaves the approving to the agent. These run Claude's own bridge against
 * its scripted SDK peer, so the mark is looked for on the list Claude really sends.
 */

const BRIDGE = fileURLToPath(new URL('../../../claude-acp/dist/src/main.js', import.meta.url))
const FAKE_CLAUDE = fileURLToPath(new URL('../../../claude-acp/dist/test/fixtures/fake-claude.mjs', import.meta.url))

/** One Claude account: its bridge, on a home of its own. */
const account = (id: string, home: string): AcpRuntime => new AcpRuntime({
  id, name: id, command: process.execPath, args: [BRIDGE],
  env: { HOME: home, CLAUDE_CODE_EXECUTABLE: FAKE_CLAUDE, CLAUDE_CONFIG_DIR: join(home, 'config'), CLAUDE_ACP_STATE_DIR: join(home, 'state'), CLAUDECODE: '' },
})

const AGENT = runtimeId('claude-code')

/** Every runtime on the desk is an account of Claude. */
const accounts: AccountFactory = {
  canAdd: () => false,
  slotOf: info => ({ agent: AGENT, home: null, removable: info.id !== AGENT }),
  add: async () => { throw new Error('unused') },
  remove: async () => { throw new Error('unused') },
}

test('Claude’s bypass mode is not carried to the other account, and its other modes are', async t => {
  const h = await start({ accounts })
  t.after(() => stop(h))
  const mine = account('claude-code', join(h.stateDir, 'first')), other = account('claude-code-2', join(h.stateDir, 'second'))
  h.host.register(mine)
  h.host.register(other)
  const runtime = mine.info.id
  const modeOf = (on: AcpRuntime, id: string): OptionValue | undefined => findOption(h.host.registry.get(on.info.id, id as never)!.live!.options(), 'mode')?.currentValue
  // A new conversation opens on Claude's own mode, which asks, and that is where the other account leaves a chat that was on Bypass.
  for (const [mode, expected] of [['bypassPermissions', 'default'], ['acceptEdits', 'acceptEdits'], ['plan', 'plan']] as const) {
    const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
    await h.host.call('session/options/set', { runtime, sessionId: original.id, optionId: 'mode', value: mode })
    assert.equal(modeOf(mine, String(original.id)), mode, `the chat starts out on ${mode}`)
    const line = await h.host.call('session/switchAgent', { runtime, sessionId: original.id, targetRuntime: other.info.id, attemptId: `claude-${mode}` })
    assert.equal(modeOf(other, String(line.segments[1]!.sessionId)), expected, `a chat on ${mode} opens the other account on ${expected}`)
  }
})

test('a chat the Lead starts does not take Claude’s bypass mode, and the account itself still opens on it when asked', async t => {
  const home = tempDir('grant-claude-lead-')
  const runtime = account('claude-code', home)
  await runtime.start()
  t.after(() => runtime.dispose())
  const resolve: Parameters<typeof phoneSessionValues>[3] = async params => runtime.defaultSessionOptions(params.cwd ?? home, params.values, { fresh: true })
  const id = runtime.info.id
  const bypass = { draftValues: { [id]: { mode: 'bypassPermissions' } } }
  // The saved Bypass is the person's pick for the chats they start at the desk, which do not read it through here. A start
  // resolved here is made away from the desk, so it leaves a saved choice marked high risk behind, cautious or not.
  assert.notEqual((await phoneSessionValues(id, home, bypass, resolve))['mode'], 'bypassPermissions', 'a start made away from the desk does not take what was saved')
  assert.notEqual((await phoneSessionValues(id, home, bypass, resolve, {}, true))['mode'], 'bypassPermissions', 'the Lead’s start does not take it')
  // It is the saved choice that is left behind, not a mode the account cannot be on: asked for outright, the account opens on it.
  assert.equal(findOption(await resolve({ runtime: id, cwd: home, values: { mode: 'bypassPermissions' } }), 'mode')?.currentValue, 'bypassPermissions', 'the account opens on it when asked')
  // Accepting edits is not Bypass, so it is the Lead's to inherit like any other saved choice.
  const edits = { draftValues: { [id]: { mode: 'acceptEdits' } } }
  assert.equal((await phoneSessionValues(id, home, edits, resolve, {}, true))['mode'], 'acceptEdits')
})

test('an account whose own settings open new chats on Bypass receives a chat from Bypass on a mode that asks', async t => {
  const h = await start({ accounts })
  t.after(() => stop(h))
  // This account's settings open every new chat on Bypass, so what it recommends and what it opens on both approve everything.
  const second = join(h.stateDir, 'second')
  mkdirSync(join(second, 'config'), { recursive: true })
  writeFileSync(join(second, 'config', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'bypassPermissions' } }))
  const mine = account('claude-code', join(h.stateDir, 'first')), other = account('claude-code-2', second)
  h.host.register(mine)
  h.host.register(other)
  const runtime = mine.info.id
  // Read on a bridge of its own, so the desk meets the account only when the chat reaches it.
  const probe = account('claude-code-2', second)
  await probe.start()
  const opensOn = findOption(await probe.defaultSessionOptions(h.stateDir, {}, { fresh: true }), 'mode')
  await probe.dispose()
  assert.equal(opensOn?.currentValue, 'bypassPermissions', 'the second account opens a new chat on Bypass')
  assert.equal(opensOn?.recommendedValue, undefined, 'and recommends nothing else')
  const modeOf = (id: string): OptionValue | undefined => findOption(h.host.registry.get(other.info.id, id as never)!.live!.options(), 'mode')?.currentValue
  // A chat that was on Bypass lands on Claude's first mode, which asks. One that was not on it keeps its mode, as it would anywhere.
  for (const [mode, expected] of [['bypassPermissions', 'default'], ['default', 'default'], ['acceptEdits', 'acceptEdits'], ['plan', 'plan']] as const) {
    const original = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir } })
    await h.host.call('session/options/set', { runtime, sessionId: original.id, optionId: 'mode', value: mode })
    const line = await h.host.call('session/switchAgent', { runtime, sessionId: original.id, targetRuntime: other.info.id, attemptId: `bypass-account-${mode}` })
    const landed = modeOf(String(line.segments[1]!.sessionId))
    assert.equal(landed, expected, `a chat on ${mode} lands on ${expected}`)
    assert.notEqual(landed, 'bypassPermissions', 'the new chat does not approve everything')
  }
})

test('a chat the Lead starts on an account whose own settings open new chats on Bypass starts on a mode that asks, and does not fail', async t => {
  const h = await start({ accounts })
  t.after(() => stop(h))
  // The same kind of account as above: its settings open every new chat on Bypass, and it recommends nothing else, so the
  // Lead's start has nothing recommended to take. Its start used to swing between the account's choice and the replacement
  // until it gave up ("New-session choices changed while starting"), or, with no model to choose, come out empty and open on Bypass.
  const second = join(h.stateDir, 'second')
  mkdirSync(join(second, 'config'), { recursive: true })
  writeFileSync(join(second, 'config', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'bypassPermissions' } }))
  const other = account('claude-code-2', second)
  h.host.register(other)
  const runtime = other.info.id
  const resolve: Parameters<typeof phoneSessionValues>[3] = params => h.host.call('runtime/sessionDefaults', { ...params, fresh: true })
  const opensOn = findOption(await resolve({ runtime, cwd: h.stateDir }), 'mode')
  assert.equal(opensOn?.currentValue, 'bypassPermissions', 'the account opens a new chat on Bypass')
  assert.equal(opensOn?.recommendedValue, undefined, 'and recommends nothing else')
  const modeOf = (id: string): OptionValue | undefined => findOption(h.host.registry.get(runtime, id as never)!.live!.options(), 'mode')?.currentValue
  // The Lead's start is sent a mode that asks, and the chat opens on it.
  const values = await phoneSessionValues(runtime, h.stateDir, {}, resolve, {}, true)
  assert.equal(values['mode'], 'default', 'the Lead’s start is sent the first mode that asks')
  const lead = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir, options: values } })
  assert.notEqual(modeOf(String(lead.id)), 'bypassPermissions', 'the Lead’s chat does not open on Bypass')
  assert.equal(modeOf(String(lead.id)), 'default')
  // A person's own start is not held to anything: it opens as the account's own settings say.
  const own = await h.host.call('session/create', { runtime, options: { cwd: h.stateDir, options: await phoneSessionValues(runtime, h.stateDir, {}, resolve) } })
  assert.equal(modeOf(String(own.id)), 'bypassPermissions', 'a person’s own start still opens on what their account is set to')
})

test('Claude’s list marks Bypass high and Auto elevated, and the modes that ask or only accept edits neither', async t => {
  const home = tempDir('grant-claude-marks-')
  const runtime = account('claude-code', home)
  await runtime.start()
  t.after(() => runtime.dispose())
  const mode = findOption(await runtime.defaultSessionOptions(home, {}, { fresh: true }), 'mode')
  assert.equal(mode?.type, 'select')
  const marks = Object.fromEntries(mode?.type === 'select' ? mode.choices.map(choice => [choice.value, choice.risk ?? null]) : [])
  assert.deepEqual(marks, { default: null, acceptEdits: null, plan: null, auto: 'elevated', bypassPermissions: 'high' })
})

test('a chat the Lead starts does not take Claude’s Auto mode either', async t => {
  const home = tempDir('grant-claude-auto-')
  const runtime = account('claude-code', home)
  await runtime.start()
  t.after(() => runtime.dispose())
  const asked: (Readonly<Record<string, OptionValue>> | undefined)[] = []
  const resolve: Parameters<typeof phoneSessionValues>[3] = async params => {
    asked.push(params.values)
    return runtime.defaultSessionOptions(params.cwd ?? home, params.values, { fresh: true })
  }
  const id = runtime.info.id
  // The scripted peer cannot hold Auto, so only the Lead's start is run here: it is the one that must never ask for it.
  const auto = { draftValues: { [id]: { mode: 'auto' } } }
  assert.notEqual((await phoneSessionValues(id, home, auto, resolve, {}, true))['mode'], 'auto', 'the Lead’s start does not take it')
  assert.ok(asked.every(values => values?.['mode'] !== 'auto'), 'and never asks the account for it')
})
