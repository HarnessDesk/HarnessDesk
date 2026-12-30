import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { NOT_RUN_BESIDE_DECLINE, type AgentEvent } from '@harnessdesk/protocol'

import { AcpRuntime } from '../src/index.js'

// A stopped or ended turn closes the permission requests it left open, as the
// Codex adapter does; a question (AskUserQuestion, a form) stays the desk's, as
// docs/decisions.md says every stopped turn's question does.

const FAKE = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url))

const rig = async (t: TestContext, trustsBridgeProvenance = false) => {
  const sequence = join(mkdtempSync(join(tmpdir(), 'acp-stopped-')), 'sequence.log')
  const runtime = new AcpRuntime({
    trustsBridgeProvenance, id: 'fake-acp', name: 'Fake ACP Agent', command: process.execPath, args: [FAKE], env: { FAKE_ACP_SEQUENCE: sequence },
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  const events: AgentEvent[] = []
  runtime.subscribe((event) => events.push(event))
  const until = async (predicate: (event: AgentEvent) => boolean, timeoutMs = 5000): Promise<AgentEvent> => {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const found = events.find(predicate)
      if (found) return found
      if (Date.now() > deadline) throw new Error(`timed out; saw ${events.map((e) => e.type).join(', ')}`)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  const lines = () => (existsSync(sequence) ? readFileSync(sequence, 'utf8').split('\n').filter(Boolean) : [])
  return { runtime, events, until, lines }
}

const requested = (event: AgentEvent) => (event as Extract<AgentEvent, { type: 'approval/requested' }>).approval

test('a stop closes the turn’s open permission request before the turn ends, and a late answer does nothing', async (t) => {
  const { runtime, events, until } = await rig(t)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  await session.send([{ type: 'text', text: 'use the tool' }])
  const approval = requested(await until((event) => event.type === 'approval/requested'))
  await session.interrupt()
  const resolved = await until((event) => event.type === 'approval/resolved')
  assert.ok(resolved.type === 'approval/resolved' && resolved.approvalId === approval.id)
  assert.equal(resolved.type === 'approval/resolved' && resolved.resolution.outcome, 'abandoned')
  const completed = await until((event) => event.type === 'turn/completed')
  assert.ok(events.indexOf(resolved) < events.indexOf(completed), 'the card closes before the turn is told ended')
  // The agent heard `cancelled`, not an allow: the tool never ran.
  const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
  const tool = turn.items.find((item) => item.type === 'toolCall')
  assert.ok(tool && tool.type === 'toolCall' && tool.status === 'failed', JSON.stringify(tool))
  await session.respondToApproval(approval.id, { type: 'option', optionId: 'yes' })
  assert.equal(events.filter((event) => event.type === 'approval/resolved').length, 1, 'a late answer resolves nothing')
})

test('a turn that ends with a permission request still open closes it, and the agent hears cancelled', async (t) => {
  const { runtime, events, until, lines } = await rig(t)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  await session.send([{ type: 'text', text: 'ask and move on' }])
  const approval = requested(await until((event) => event.type === 'approval/requested'))
  const completed = await until((event) => event.type === 'turn/completed')
  const resolved = events.find((event) => event.type === 'approval/resolved')
  assert.ok(resolved && resolved.type === 'approval/resolved' && resolved.approvalId === approval.id)
  assert.equal(resolved.type === 'approval/resolved' && resolved.resolution.outcome, 'expired')
  assert.ok(events.indexOf(resolved) < events.indexOf(completed))
  const deadline = Date.now() + 2_000
  while (!lines().includes('permission cancelled') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20))
  assert.ok(lines().includes('permission cancelled'), lines().join('\n'))
})

test('a stopped turn’s question stays on the desk, unanswered, so a late answer is still heard', async (t) => {
  const { runtime, events, until } = await rig(t)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  await session.send([{ type: 'text', text: 'ask me' }])
  const approval = requested(await until((event) => event.type === 'approval/requested'))
  assert.equal(approval.type, 'userInput')
  await session.interrupt()
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(events.some((event) => event.type === 'approval/resolved'), false, 'the question was not closed')
  await session.respondToApproval(approval.id, { type: 'answers', answers: { q: ['answer-1'] } })
  const resolved = await until((event) => event.type === 'approval/resolved')
  assert.equal(resolved.type === 'approval/resolved' && resolved.resolution.outcome, 'decided')
})

test('a permission request asked between turns is not closed by the next turn’s end', async (t) => {
  const { runtime, events, until, lines } = await rig(t)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  await session.send([{ type: 'text', text: 'ask after the turn' }])
  await until((event) => event.type === 'turn/completed')
  const approval = requested(await until((event) => event.type === 'approval/requested'))
  const before = events.filter((event) => event.type === 'turn/completed').length
  await session.send([{ type: 'text', text: 'hello there' }])
  await until(() => events.filter((event) => event.type === 'turn/completed').length > before)
  assert.equal(events.some((event) => event.type === 'approval/resolved'), false, 'another turn’s end left it open')
  await session.respondToApproval(approval.id, { type: 'option', optionId: 'yes' })
  const resolved = await until((event) => event.type === 'approval/resolved')
  assert.equal(resolved.type === 'approval/resolved' && resolved.resolution.outcome, 'decided')
  const deadline = Date.now() + 2_000
  while (!lines().includes('permission yes') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20))
  assert.ok(lines().includes('permission yes'), lines().join('\n'))
})

test('a step the Stop cuts is recorded as stopped, without the agent\'s model-facing refusal as its output (#2370)', async (t) => {
  const { runtime, until } = await rig(t)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  await session.send([{ type: 'text', text: 'run a step until stopped' }])
  await until((event) => event.type === 'item/started' && event.item.type === 'toolCall')
  await session.interrupt()
  const completed = await until((event) => event.type === 'turn/completed')
  const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
  assert.equal(turn.status, 'interrupted')
  const tool = turn.items.find((item) => item.type === 'toolCall')
  assert.ok(tool && tool.type === 'toolCall', JSON.stringify(turn.items))
  assert.deepEqual(turn.interruptedItems, [tool.id])
  assert.equal(tool.result, undefined, 'the refusal written for the model is not the step\'s output')
})

test('a step that fails before Stop is pressed stays failed', async (t) => {
  const { runtime, until } = await rig(t)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  await session.send([{ type: 'text', text: 'use the tool' }])
  const approval = requested(await until((event) => event.type === 'approval/requested'))
  await session.respondToApproval(approval.id, { type: 'option', optionId: 'no' })
  const completed = await until((event) => event.type === 'turn/completed')
  const turn = (completed as Extract<AgentEvent, { type: 'turn/completed' }>).turn
  assert.equal(turn.interruptedItems, undefined)
})

for (const [trusted, prompt, expected] of [
  [true, 'sandbox site', { host: 'example.com' }],
  [true, 'sandbox site port', { host: 'example.com', port: 8443 }],
  [false, 'sandbox site', undefined],
  [true, 'sandbox site unrelated', undefined],
] as const) test(`only a trusted sandbox request names the site: ${prompt}, trusted=${trusted}`, async t => {
  const { runtime, until } = await rig(t, trusted)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  await session.send([{ type: 'text', text: prompt }])
  const approval = requested(await until(event => event.type === 'approval/requested'))
  assert.equal(approval.type, 'permission')
  assert.deepEqual(approval.networkAccess, expected)
  assert.deepEqual(approval.options.map(option => option.id), ['yes', 'no'])
  await session.respondToApproval(approval.id, { type: 'option', optionId: 'yes' })
  const done = await until(event => event.type === 'turn/completed')
  assert.ok(done.type === 'turn/completed')
  if (expected) assert.ok(done.turn.items.some(item => item.type === 'toolCall' && item.networkAccess?.host === expected.host && item.status === 'completed'))
})

test('a failed command expires its second request before turn end and ignores a late choice', async t => {
  const { runtime, events, until } = await rig(t, true)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  await session.send([{ type: 'text', text: 'sandbox site command expires' }])
  const command = requested(await until(event => event.type === 'approval/requested'))
  await session.respondToApproval(command.id, { type: 'option', optionId: 'yes' })
  const site = requested(await until(event => event.type === 'approval/requested' && event.approval.id !== command.id))
  const resolved = await until(event => event.type === 'approval/resolved' && event.approvalId === site.id)
  assert.ok(resolved.type === 'approval/resolved' && resolved.resolution.outcome === 'expired')
  const done = await until(event => event.type === 'turn/completed')
  assert.ok(done.type === 'turn/completed' && done.turn.items.some(item => item.type === 'command' && item.status === 'failed'))
  await session.respondToApproval(site.id, { type: 'option', optionId: 'yes' })
  assert.equal(events.filter(event => event.type === 'approval/resolved' && event.approvalId === site.id).length, 1)
})

for (const [name, prompt, answer, wait, beside, desk] of [
  ['dropped as the edit beside it was declined', 'an edit beside a command', 'no', 0, true],
  ['that ran out although the edit was allowed', 'an edit beside a command', 'yes', 0, false],
  ['that ran out after the agent had gone on', 'an edit beside a command later', 'no', 0, false],
  ['that ran out long after the edit was declined', 'an edit beside a command', 'no', 60_000, false],
  ['dropped as the desk declined the edit by itself', 'an edit beside a command', 'no', 0, false, true],
] as const) test(`a command's request ${name} says ${beside ? 'why the command was not run' : 'it expired'}`, async t => {
  const { runtime, until } = await rig(t)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  await session.send([{ type: 'text', text: prompt }])
  const asked = (id: string) => until(event => event.type === 'approval/requested' && String(event.approval.itemId) === id).then(requested)
  const [edit, command] = [await asked('tc-edit'), await asked('tc-beside')]
  await session.respondToApproval(edit.id, { type: 'option', optionId: answer }, { person: !desk })
  if (wait) t.mock.timers.enable({ apis: ['Date'], now: Date.now() + wait })
  const resolved = await until(event => event.type === 'approval/resolved' && event.approvalId === command.id)
  t.mock.timers.reset()
  assert.deepEqual(resolved.type === 'approval/resolved' && resolved.resolution, { outcome: 'expired', ...(beside ? { besideDecline: true } : {}) })
  const done = await until(event => event.type === 'turn/completed')
  const row = done.type === 'turn/completed' ? done.turn.items.find(item => String(item.id) === 'tc-beside') : undefined
  assert.ok(row && 'status' in row, JSON.stringify(row))
  assert.equal(row.status, beside ? 'declined' : 'failed')
  assert.equal(JSON.stringify(row).includes(NOT_RUN_BESIDE_DECLINE), beside, JSON.stringify(row))
  assert.equal(JSON.stringify(row).includes('The tool use was cancelled.'), !beside)
})

test('a request still open when its turn ends is said to have expired, also beside a declined one', async t => {
  const { runtime, until } = await rig(t)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  await session.send([{ type: 'text', text: 'an edit beside a command left open' }])
  const asked = (id: string) => until(event => event.type === 'approval/requested' && String(event.approval.itemId) === id).then(requested)
  const [edit, command] = [await asked('tc-edit'), await asked('tc-beside')]
  await session.respondToApproval(edit.id, { type: 'option', optionId: 'no' }, { person: true })
  const resolved = await until(event => event.type === 'approval/resolved' && event.approvalId === command.id)
  assert.deepEqual(resolved.type === 'approval/resolved' && resolved.resolution, { outcome: 'expired' })
  await until(event => event.type === 'turn/completed')
})

test('a site request the Stop withdraws is recorded as stopped, not failed', async t => {
  const { runtime, until } = await rig(t, true)
  const session = await runtime.createSession({ cwd: '/tmp/w' })
  await session.send([{ type: 'text', text: 'sandbox site' }])
  const approval = requested(await until(event => event.type === 'approval/requested'))
  assert.ok(approval.type === 'permission' && approval.networkAccess)
  await session.interrupt()
  const done = await until(event => event.type === 'turn/completed')
  assert.ok(done.type === 'turn/completed')
  assert.equal(done.turn.status, 'interrupted')
  const site = done.turn.items.find(item => item.type === 'toolCall' && item.networkAccess)
  assert.ok(site, JSON.stringify(done.turn.items))
  assert.ok(done.turn.interruptedItems?.includes(site.id), JSON.stringify(done.turn.interruptedItems))
})
