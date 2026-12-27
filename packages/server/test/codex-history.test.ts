import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CodexRuntime } from '@harnessdesk/adapter-codex'
import { wireCodeOf, type Session } from '@harnessdesk/protocol'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import { startPhoneLink } from '../src/phone-link.js'

import { Client, silent, start, stop, until } from './fixtures/harness.js'

/*
 * A branch whose history could not be read, through the host.
 *
 * The Codex adapter opens such a fork without its turns and says so in a
 * notice that tells the person to choose it in the sidebar. Choosing a
 * conversation there is `openSession`, which asks the host for `session/read`
 * even when it is the one on screen. So the promise holds only if the notice
 * reaches the window and that read, through the host, reaches Codex again
 * rather than the empty record the fork was opened with. This runs the real
 * adapter over its fake, 0.155.0's, with the first turn listing refused.
 */

const CODEX_FAKE = fileURLToPath(new URL('../../../adapter-codex/dist/test/fixtures/fake-codex.mjs', import.meta.url))

test('over Codex: a branch whose history could not be read says so, and choosing it again reads it whole', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const runtime = new CodexRuntime({
    binaryPath: CODEX_FAKE,
    clientName: 'harnessdesk-test',
    env: { FAKE_CODEX_VERSION: '0.155.0', FAKE_CODEX_FAIL_TURNS_LISTS: '1' },
  })
  harness.host.register(runtime)
  await runtime.start()
  t.after(() => runtime.dispose())
  const client = await Client.connect(harness.server)
  t.after(() => client.close())

  const fork = (await client.call('session/fork', { runtime: 'codex', sessionId: 'thread-paged' })) as Session
  assert.deepEqual(fork.turns.flatMap(turn => turn.items).map(item => item.type), ['notice'])
  assert.equal(fork.turns[0]?.items[0]?.type === 'notice' && fork.turns[0].items[0].kind, 'conversation:fork')
  assert.equal(fork.itemsLoaded, false, 'the branch is opened unloaded, not as an empty conversation')

  const told = client.events.filter((event) => event.type === 'notice' && event.sessionId === fork.id)
  assert.deepEqual(
    told.map((event) => event.type === 'notice' && event.message),
    ['The branch was made, but its history could not be read. Choose it in the sidebar to load it.'],
  )

  // What choosing it in the sidebar asks the host.
  const read = (await client.call('session/read', { runtime: 'codex', sessionId: fork.id })) as Session
  assert.equal(read.itemsLoaded, true)
  assert.deepEqual(
    read.turns.filter(turn => !String(turn.id).startsWith('notice:')).map((turn) => String(turn.id)),
    ['turn-p1', 'turn-p2', 'turn-p3'],
  )
  assert.equal(read.turns.flatMap(turn => turn.items).filter(item => item.type === 'notice' && item.kind === 'conversation:fork').length, 1, 'choosing the fork keeps its quiet warning once')
})


const heldChat = async (t: TestContext) => {
  const desk = await start()
  const cwd = join(await realpath(desk.stateDir), 'project')
  const codexHome = join(desk.stateDir, 'codex')
  await mkdir(cwd)
  await mkdir(codexHome)
  const writer = join(desk.stateDir, 'writer')
  const env = {
    HARNESSDESK_CODEX_PROCESS_GROUP: 'held-copy',
    FAKE_CODEX_MCP_CHILDREN: join(desk.stateDir, 'children'),
    FAKE_CODEX_WORKSPACE: cwd,
    FAKE_CODEX_QUIET_TOOLS: '1',
  }
  const runtime = new CodexRuntime({ binaryPath: CODEX_FAKE, codexHome, env: { ...env, FAKE_CODEX_EXTERNAL_WRITER: writer } })
  const otherApp = new CodexRuntime({ binaryPath: CODEX_FAKE, codexHome, env })
  desk.host.register(runtime)
  t.after(async () => { await otherApp.dispose(); await stop(desk) })
  const original = await desk.host.call('session/create', {
    runtime: runtime.info.id, options: { cwd, model: 'gpt-6.3-astra', options: { approvals: 'untrusted', permissions: ':read-only' } },
  })
  const address = { runtime: runtime.info.id, sessionId: original.id }
  await desk.host.call('turn/send', { ...address, input: [{ type: 'text', text: 'The first message' }] })
  const approvals = () => desk.host.registry.get(address.runtime, address.sessionId)?.approvals
  await until(() => (approvals()?.size ?? 0) > 0, 5_000, 'original turn asks for approval')
  const approval = [...approvals()!.values()][0]!
  assert.ok('options' in approval)
  const allow = approval.options.find(option => option.intent === 'approve')
  assert.ok(allow)
  await desk.host.call('approval/respond', { ...address, approvalId: approval.id, decision: { type: 'option', optionId: allow.id } })
  await until(() => desk.host.registry.get(address.runtime, address.sessionId)?.session.turns.some(turn => turn.status === 'completed') === true, 5_000, 'original turn completed')
  await desk.host.call('session/close', address)
  await otherApp.start()
  const held = await otherApp.resumeSession(original.id)
  // Simulate the external writer refusal without depending on a system lock implementation.
  await writeFile(writer, original.id)
  const originalRead = await otherApp.readSession(original.id)
  return { ...desk, address, held, original: originalRead, otherApp }
}

test('the window can fork a thread while a second fake app-server keeps the original open', async t => {
  const { host, server, address, original, otherApp, held } = await heldChat(t)
  const client = await Client.connect(server)
  t.after(() => client.close())
  await assert.rejects(client.call('session/resume', address), { code: 'sessionBusy' })
  const copy = await client.call('session/fork', address) as Session
  assert.notEqual(copy.id, original.id)
  assert.equal(copy.cwd, original.cwd)
  assert.equal(copy.settings?.model, held.settings().model)
  assert.equal(copy.settings?.model, 'gpt-6.3-astra')
  const copyOptions = host.registry.get(copy.runtime, copy.id)?.live?.options()
  for (const [id, value] of [['approvals', 'untrusted'], ['permissions', ':read-only']]) {
    assert.equal(copyOptions?.find(option => option.id === id)?.currentValue, value)
    assert.equal(held.options().find(option => option.id === id)?.currentValue, value)
  }
  assert.deepEqual(copy.turns, original.turns)
  await client.call('turn/send', {
    runtime: copy.runtime, sessionId: copy.id, input: [{ type: 'text', text: 'Carry on in the copy' }],
  })
  await assert.rejects(client.call('session/resume', address), { code: 'sessionBusy' })
  assert.equal(held.id, original.id)
  assert.deepEqual((await otherApp.readSession(original.id)).turns, original.turns)
  assert.equal(host.registry.get(address.runtime, address.sessionId)?.live, null)
})

test('the phone gets a typed refusal and can send the same words to one fork through its link', async t => {
  const { host, stateDir, address, original, otherApp } = await heldChat(t)
  const link = await startPhoneLink(host, silent, { home: stateDir, name: 'Test desk', host: '127.0.0.1', includeLoopback: true })
  t.after(() => link.close())
  const code = await link.control.pairing()
  const phone = await PhoneSim.fromCode(code.url)
  await phone.open(link.service.port, phone.offer!.deskPub)
  t.after(() => phone.close())
  await phone.enroll(phone.offer!.enroll, 'Jane’s phone')
  await until(() => link.control.state().pending.length > 0, 5_000, 'phone enrollment')
  link.control.allow(link.control.state().pending[0]!.id, ['read', 'run'])
  await phone.next(message => message.t === 'enroll.ok')

  const id = `${address.runtime}:${address.sessionId}`
  const text = 'Continue the earlier work'
  const reply = await phone.request('workspace/session/send', { id, text, key: 'reply-held' })
  assert.equal(reply.error?.code, 'sessionBusy', JSON.stringify(reply))
  const request = () => phone.request('workspace/session/continueInCopy', { id, text, key: 'continue-held' })
  const [one, two] = await Promise.all([request(), request()])
  assert.equal(one.ok, true, JSON.stringify(one))
  assert.deepEqual(two.result, one.result)
  assert.deepEqual((await request()).result, one.result)
  assert.deepEqual(Object.keys(one.result), ['id'])
  assert.notEqual(one.result.id, id)
  const sessions = await host.call('workspace/sessions/list', {})
  assert.deepEqual(sessions.items.map(item => item.id).sort(), [id, one.result.id].sort())
  const copy = host.registry.all().find(record => `${record.runtime}:${record.session.id}` === String(one.result.id))
  assert.ok(copy)
  assert.equal(copy.session.cwd, original.cwd)
  await until(() => copy.session.turns.some(turn => turn.items.some(item => item.type === 'userMessage' &&
    item.content.some(part => part.type === 'text' && part.text === text))), 5_000, 'first reply echoed in the fork')
  assert.deepEqual((await otherApp.readSession(original.id)).turns, original.turns)
  await assert.rejects(host.call('session/resume', address), error => wireCodeOf(error) === 'sessionBusy')
})
