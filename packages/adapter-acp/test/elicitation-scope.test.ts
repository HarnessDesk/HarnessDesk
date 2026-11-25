import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { AgentEvent } from '@harnessdesk/protocol'
import { AcpRuntime } from '../src/index.js'

const FAKE = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url))
const until = async (check: () => boolean | Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 2_000
  while (!await check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for elicitation')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}
const read = (file: string) => readFile(file, 'utf8').catch(() => '')

for (const decision of ['answer', 'cancel', 'dispose'] as const) {
  test(`a form during sign-in has a visible owner without an agent session: ${decision} (#2484)`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'hd-acp-request-form-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const runtime = new AcpRuntime({
      id: 'setup-form', name: 'Setup agent', command: process.execPath, args: [FAKE],
      env: { FAKE_ACP_AUTH_REQUIRED: '1', FAKE_ACP_AUTH_FORM: '1', FAKE_ACP_AUTH_FORM_RESULT: join(dir, 'answer.json'), FAKE_ACP_OPENS: join(dir, 'opens.jsonl'), FAKE_ACP_CLOSES: join(dir, 'closes.log') },
    })
    t.after(() => runtime.dispose())
    const events: AgentEvent[] = []
    runtime.subscribe(event => events.push(event))
    await runtime.start()
    await runtime.login('acp:device')
    await until(() => events.some(event => event.type === 'approval/requested'))
    const requested = events.find(event => event.type === 'approval/requested')!
    assert.ok(requested.type === 'approval/requested' && requested.approval.type === 'userInput')
    const owner = events.find(event => event.type === 'session/started' && event.session.id === requested.approval.sessionId)
    assert.ok(owner?.type === 'session/started', 'the host sees the owner before its question')
    assert.ok(events.indexOf(owner) < events.indexOf(requested))
    assert.equal(owner.session.title, 'Setup agent setup')
    const handle = await runtime.resumeSession(owner.session.id)
    await assert.rejects(handle.send([{ type: 'text', text: 'hello' }]), /setup question/i)
    if (decision === 'dispose') {
      await runtime.dispose()
      assert.ok(events.some(event => event.type === 'approval/resolved' && event.approvalId === requested.approval.id && event.resolution.outcome === 'abandoned'))
      return
    }
    await handle.respondToApproval(requested.approval.id, decision === 'answer'
      ? { type: 'answers', answers: { workspace: ['1'] } } : { type: 'cancel' })
    await until(async () => await read(join(dir, 'answer.json')) !== '')
    assert.deepEqual(JSON.parse(await read(join(dir, 'answer.json'))), decision === 'answer'
      ? { action: 'accept', content: { workspace: 'team' } } : { action: 'cancel' })
    await until(() => events.some(event => event.type === 'account/loginCompleted'))
    assert.equal(await read(join(dir, 'opens.jsonl')), '', 'no session/new is needed before authentication')
    assert.equal(await read(join(dir, 'closes.log')), '', 'the local owner is never closed on the peer')
    assert.ok(events.some(event => event.type === 'session/closed' && event.sessionId === owner.session.id))
  })
}

test('an unsupported form arriving while idle leaves a session notice (#2484)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-idle-form-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const runtime = new AcpRuntime({
    id: 'idle-form', name: 'Idle agent', command: process.execPath, args: [FAKE],
    env: { FAKE_ACP_IDLE_FORM_RESULT: join(dir, 'answer.json') },
  })
  t.after(() => runtime.dispose())
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  await runtime.start()
  const session = await runtime.createSession({ cwd: dir })
  await session.send([{ type: 'text', text: 'ask an idle unshowable form' }])
  await until(async () => await read(join(dir, 'answer.json')) !== '')
  assert.deepEqual(JSON.parse(await read(join(dir, 'answer.json'))), { action: 'cancel' })
  assert.ok(events.some(event => event.type === 'turn/completed'))
  assert.ok(events.some(event => event.type === 'notice' && event.sessionId === session.id && event.message.includes('question was withdrawn')))
})
