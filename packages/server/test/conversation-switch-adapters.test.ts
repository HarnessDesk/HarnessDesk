import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { CodexRuntime } from '@harnessdesk/adapter-codex'
import { runtimeId, splitContextContent } from '@harnessdesk/protocol'
import { start, stop } from './fixtures/harness.js'

for (const direction of ['ACP to native', 'native to ACP'] as const) test(`${direction} preserves the folder and delivers the first message with its context`, async t => {
  const desk = await start()
  t.after(() => stop(desk))
  const project = join(desk.stateDir, 'project')
  const codexHome = join(desk.stateDir, 'codex')
  await Promise.all([mkdir(project), mkdir(codexHome)])
  const acp = new AcpRuntime({
    id: 'source-acp', name: 'Source agent', command: process.execPath,
    args: [fileURLToPath(new URL('../../../adapter-acp/test/fixtures/fake-acp-agent.mjs', import.meta.url))],
    env: { FAKE_ACP_STORE: join(desk.stateDir, 'peer.json') },
  })
  const codex = new CodexRuntime({
    id: runtimeId('target-native'), name: 'Target agent', codexHome,
    binaryPath: fileURLToPath(new URL('../../../adapter-codex/test/fixtures/fake-codex.mjs', import.meta.url)),
    env: { HARNESSDESK_CODEX_PROCESS_GROUP: randomUUID(), HARNESSDESK_CODEX_GENERATION: '0', FAKE_CODEX_MODERATION_ITEMS: '[]', FAKE_CODEX_WORKSPACE: await realpath(project) },
  })
  desk.host.register(acp)
  desk.host.register(codex)
  const [from, to] = direction === 'ACP to native' ? [acp, codex] : [codex, acp]
  const source = await desk.host.call('session/create', { runtime: from.info.id, options: { cwd: project } })
  const ref = { runtime: source.runtime, sessionId: source.id }
  await desk.host.call('turn/send', { ...ref, input: [{ type: 'text', text: 'Remember the renderer package.' }] })
  const deadline = Date.now() + 8_000
  for (;;) {
    const current = desk.host.registry.get(ref.runtime, ref.sessionId)
    if (current && !current.running.size && current.session.status.type === 'idle' &&
        current.session.turns.some(turn => turn.status === 'completed' && turn.items.some(item => item.type === 'userMessage'))) break
    assert.ok(Date.now() < deadline, 'the scripted source finishes its turn')
    await delay(20)
  }
  const line = await desk.host.call('session/switchAgent', { ...ref, targetRuntime: to.info.id, attemptId: 'switch-to-native' })
  const active = line.segments.at(-1)!
  assert.equal(active.runtime, to.info.id)
  assert.deepEqual(await desk.host.call('session/conversation', ref), line)
  assert.equal((await desk.host.call('session/read', active)).cwd, await realpath(project))
  await desk.host.call('turn/send', { ...active, input: [{ type: 'text', text: 'Continue here.' }] })
  const until = Date.now() + 8_000
  for (;;) {
    const item = desk.host.registry.get(active.runtime, active.sessionId)?.session.turns
      .flatMap(turn => turn.items).find(one => one.type === 'userMessage')
    if (item?.type === 'userMessage') {
      const received = splitContextContent(item.content)
      assert.equal(received.text.trim(), 'Continue here.')
      assert.match(received.injections[0]?.text ?? '', /Remember the renderer package/)
      break
    }
    assert.ok(Date.now() < until, 'the target echoes the person message and attributed context')
    await delay(20)
  }
})
